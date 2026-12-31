// Carries out what the engine rules decide: observe, decide, act (spec 8). No rules live here.
import {
  assignAgent,
  decide,
  dropMergeFlag,
  escalate,
  handRun,
  isActive,
  markByHand,
  markPrompted,
  markProvisioned,
  park,
  permissionAnswered,
  reattachDeveloper,
  reconcileReview,
  recordCutOff,
  recordFailure,
  recordLimit,
  recordReviewHead,
  releaseAgent,
  setPullRequest,
  startTask,
  stopRun,
  unpark,
  type Action,
  type Assignment,
  type HandRun,
  type Observation,
  type PermissionRequest,
} from "../../shared/core/engine";
import { Unreachable, type AgentRuntime, type Forge, type PullRequest, type Workspaces } from "../../shared/core/engine-ports";
import { requestInput, requestReview, submitReview } from "../../shared/core/agents";
import { holdsTask, isClosed, wantedRole } from "../../shared/core/lifecycle";
import { setStatus } from "../../shared/core/manual";
import type { Actor, Attachment, Finding, FindingResponse, PresetSnapshot, Role, SessionRecord, Task, Verdict } from "../../shared/core/model";
import { waitingOn } from "../../shared/core/dependencies";
import { compareReady, readyTasks } from "../../shared/core/ordering";
import type { PendingEffect, Preset, PresetHold, ProjectRecord } from "../../shared/core/ports";
import { developerPrompt, nudgePrompt, resumePrompt, reviewerPrompt } from "../../shared/core/prompts";
import { pullRequestEvent, pullRequestReopened, reviewAgain, startMerge } from "../../shared/core/pull-requests";
import type { Command, Service } from "../../shared/core/service";
import type { AgentStatus, EngineStatus, MergeState, TaskHold } from "../../shared/views";

const PR_POLL_MS = 30_000;
/** The longest wait before a pull request that cannot be read is tried again. */
const PR_RETRY_MS = 10 * 60_000;
/** How long a merge that was sent is waited for, looking at every pass, before it can be sent again. */
const MERGE_SENT_MS = 5 * 60_000;
const CHECK_FORGE_MS = 60_000;
/** The waits before cleaning up is tried again, after which it is given up. */
const CLEANUP_RETRIES = [60_000, 300_000, 900_000];
/** How often to see whether a person has dealt with what was given up. */
const LEFT_MS = 5 * 60_000;
const ENGINE: Actor = { kind: "engine" };
type ErrorSource = "action" | "observe" | "effect" | "cleanup" | "pr";

export interface EngineDeps {
  service: Service;
  runtime: AgentRuntime;
  workspaces: Workspaces;
  forge: Forge;
  /** Root directory of a Paseo project, or null when the host no longer has it. */
  repository(paseoProjectId: string): Promise<string | null>;
  now(): number;
  newSessionId(): string;
  newWorkspaceId(): string;
}

/** A pull request to ask about, for a task, at the verdict it had when asked. */
interface Asked {
  taskId: string;
  url: string;
  verdict: string;
}

/** The last look at a pull request, at which verdict it was taken, and if it failed, when to try again. */
interface Look {
  pr: PullRequest | null;
  at: number;
  verdict: string;
  retryIn?: number;
}

/** Tells effects apart for good: the id alone is given out again once the row is gone. */
const effectKey = (p: PendingEffect) => JSON.stringify([p.id, p.projectId, p.effect]);

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What puts an agent to work, and so waits while its preset is on hold. */
const WORK = new Set<Action["type"]>(["start", "resume", "review", "rework", "nudge", "provision", "lost"]);

/** What `decide` asks for only while an agent is free. */
const FILL = new Set<Action["type"]>(["resume", "review", "rework", "provision", "lost"]);

/** The preset an agent was started with, as it is now. */
const presetOf = (used: PresetSnapshot, presets: Preset[]) =>
  presets.find((p) => (used.id ? p.id === used.id : p.name === used.name));

const presetName = (project: ProjectRecord, task: Task, role: Role) =>
  role === "reviewer"
    ? (task.reviewerPreset ?? project.defaultReviewerPreset)
    : (task.developerPreset ?? project.defaultDeveloperPreset);

const developerBefore = (task: Task) =>
  [...(task.execution?.sessions ?? [])].reverse().find((r) => r.role === "developer");

/** No agent can be hired for one task, as its preset is unusable. Others are not affected. */
class PresetProblem extends Error {}

export class Engine {
  private observed = new Map<string, Observation>();
  /** Former developers that rework cannot go back to. Only kept while a preset is on hold. */
  private gone = new Set<string>();
  private readonly idleSince = new Map<string, number>();
  /** By project, then by source and what it is about: a task, or one effect of it. */
  private readonly errors = new Map<string, Map<string, { taskId: string; text: string }>>();
  /** Pull requests whose merge the forge accepted but does not show yet, by when it was sent. */
  private readonly sent = new Map<string, number>();
  /** Replaced, never changed, so that a poll can tell whether someone else looked meanwhile. */
  private readonly prs = new Map<string, Look>();
  /** The poll under way for each project. Passes do not wait for them. */
  private readonly polls = new Map<string, Promise<void>>();
  /** Pull requests being merged right now, whose polls are not to be acted on. */
  private readonly merging = new Set<string>();
  /** Set on shutdown, after which storage may be closed at any time. */
  private closing = false;
  /** Effects that failed, by `effectKey`: how often, and when to try again. */
  private readonly tries = new Map<string, { count: number; after: number }>();
  /** Work on the forge under way, by `effectKey`. Passes do not wait for it, as for polls. */
  private readonly cleaning = new Map<string, Promise<void>>();
  /** Effects given up, by `effectKey`, and when to look again whether they still matter. */
  private readonly left = new Map<string, { given: PendingEffect; after: number }>();
  /** So that a failure repeated every pass is logged once. */
  private readonly logged = new Map<string, string>();
  private readonly forgeChecked = new Map<string, { at: number; problem: string | null }>();
  /** Tasks being started by hand right now. "Stop now" takes them out. */
  private readonly starting = new Set<string>();
  /** How often each project was stopped, to notice it after a wait. */
  private readonly stops = new Map<string, number>();
  private lastTick: number | null = null;
  private current: Promise<void> | null = null;
  private again = false;

  constructor(private readonly deps: EngineDeps) {}

  /** Runs one pass. Calls made during a pass share it and cause one more. */
  tick(): Promise<void> {
    if (this.current) {
      this.again = true;
      return this.current;
    }
    this.current = (async () => {
      try {
        do {
          this.again = false;
          await this.pass();
        } while (this.again);
      } finally {
        this.current = null;
      }
    })();
    return this.current;
  }

  /**
   * For shutdown: resolves when no pass is running. Polls and effects on the forge are not waited
   * for, as one may hang; none is started any more, and those running leave their results alone.
   */
  async idle(): Promise<void> {
    this.closing = true;
    this.again = false;
    await this.current?.catch(() => undefined);
  }

  /** Resolves when no poll and no effect on the forge is running. */
  async polled(): Promise<void> {
    while (this.polls.size || this.cleaning.size) await Promise.all([...this.polls.values(), ...this.cleaning.values()]);
  }

  private async pass(): Promise<void> {
    const { service } = this.deps;
    this.releasePresets();
    await this.runEffects();
    this.pollPullRequests();
    await this.observe();
    await this.mergeApproved();

    for (const project of service.listProjects()) {
      // What is still wrong is reported again below.
      this.clearErrors(project.id, "action");
      // A task no agent can be hired for gives its slot to the next one, which takes another round.
      const skip = new Set<string>();
      while (await this.act(project.id, skip));
    }
    this.lastTick = this.deps.now();
  }

  /** Does what the rules ask for, except on tasks in `skip`, and adds those it dealt with. */
  private async act(projectId: string, skip: Set<string>): Promise<boolean> {
    const { service } = this.deps;
    const project = this.projectNow(projectId);
    if (!project) return false;
    const tasks = service.listTasks(projectId);
    const presets = service.listPresets();
    const actions = decide({
      project,
      tasks: new Map(tasks.map((t) => [t.id, t])),
      held: new Set(tasks.filter((t) => this.presetHold(project, t, presets)).map((t) => t.id)),
      observed: this.observed,
      now: this.deps.now(),
      free: this.slots(project).free,
      skip,
    });
    let freed = false;
    for (const action of actions) {
      skip.add(action.taskId);
      // A person is starting it, and a second agent must not be started beside theirs.
      if (this.starting.has(action.taskId) && WORK.has(action.type)) continue;
      // The state may have changed while an earlier action was awaiting.
      const fresh = this.projectNow(projectId);
      if (!fresh) return false;
      // An earlier action may have found the preset's limit.
      const task = WORK.has(action.type) && service.listTasks(projectId).find((t) => t.id === action.taskId);
      if (task && this.presetHold(fresh, task)) continue;
      // Polls and people do not wait for the pass. What was decided for a task that has moved on
      // since is left for the next pass to decide again.
      const decided = tasks.find((t) => t.id === action.taskId);
      if (decided && this.movedOn(projectId, decided)) continue;
      try {
        await this.perform(fresh, action);
      } catch (error) {
        this.setError(projectId, "action", action.taskId, message(error));
        freed ||= error instanceof PresetProblem;
      }
    }
    return freed;
  }

  /** How many agents a project may still start, and the limit that is nearest. */
  private slots(project: ProjectRecord, list?: Task[]): { free: number; active: number; max: number } {
    const { service } = this.deps;
    const count = (id: string) =>
      (id === project.id && list ? list : service.listTasks(id)).filter((t) => isActive(t, this.observed.get(t.id))).length;
    const own = { active: count(project.id), max: project.settings.maxAgents };
    const host = {
      active: service.listProjects().reduce((sum, p) => sum + count(p.id), 0),
      max: service.globalSettings().maxAgents,
    };
    const nearest = host.max - host.active < own.max - own.active ? host : own;
    return { ...nearest, free: Math.max(0, nearest.max - nearest.active) };
  }

  /** What a running engine would start on a task, were an agent free for it. */
  private startable(project: ProjectRecord, task: Task): HandRun | null {
    const role = wantedRole(task);
    if (project.automation !== "running" || task.parentId || !role || task.attention) return null;
    if (this.observed.get(task.id)?.state === "working") return null;
    const fills = (free: number) =>
      decide({ project, tasks: new Map([[task.id, task]]), observed: this.observed, now: this.deps.now(), free }).some(
        (a) => FILL.has(a.type),
      );
    if (!fills(1) || fills(0)) return null;
    const blocked = role === "reviewer" && !task.execution?.prUrl ? "There is no pull request to review" : null;
    return { role, blocked };
  }

  /** Tasks of a running project that wait for nothing but a free agent, by task id. */
  queued(projectId: string, list = this.deps.service.listTasks(projectId)): Map<string, HandRun> {
    const project = this.deps.service.getProject(projectId);
    const found = new Map<string, HandRun>();
    if (project.automation !== "running") return found;
    const { free, active, max } = this.slots(project, list);
    if (free > 0) return found;
    const presets = this.deps.service.listPresets();
    for (const task of list) {
      const run = this.startable(project, task);
      if (run && !this.presetHold(project, task, presets)) found.set(task.id, { ...run, full: { active, max } });
    }
    return found;
  }

  /** Whether a task is no longer where it was: its status, what it waits for, its agent or review. */
  private movedOn(projectId: string, before: Task): boolean {
    const where = (t: Task) =>
      JSON.stringify([
        t.status,
        t.attention?.reason,
        t.execution?.attachment?.session,
        t.execution?.prUrl,
        t.execution?.currentReview?.round,
        t.execution?.currentReview?.verdict,
      ]);
    const now = this.deps.service.listTasks(projectId).find((t) => t.id === before.id);
    return !now || where(now) !== where(before);
  }

  private projectNow(id: string): ProjectRecord | undefined {
    return this.deps.service.listProjects().find((p) => p.id === id);
  }

  /** Whether agents may be put to work on a task now: by the engine, or because a person asked. */
  private mayRun(projectId: string, task: Task): boolean {
    const attachment = task.execution?.attachment;
    return (
      this.projectNow(projectId)?.automation === "running" ||
      this.starting.has(task.id) ||
      (!!attachment?.byHand && !attachment.reportedAt)
    );
  }

  /**
   * Whether a task still wants what was decided for it. Asked again after every wait, as a person
   * may have moved the task or stopped the engine meanwhile.
   */
  private stillWants(projectId: string, before: Task, role: Role): boolean {
    const now = this.deps.service.listTasks(projectId).find((t) => t.id === before.id);
    return (
      !!now &&
      !now.attention &&
      wantedRole(now) === role &&
      now.execution?.attachment?.session === before.execution?.attachment?.session &&
      this.mayRun(projectId, now)
    );
  }

  private async observe(): Promise<void> {
    const { service, runtime, now } = this.deps;
    const next = new Map<string, Observation>();
    const changed: [string, string][] = [];
    for (const project of service.listProjects()) {
      for (const task of service.listTasks(project.id)) {
        const attachment = task.execution?.attachment;
        // One still being created is left alone, unless the task has moved past it.
        if (!attachment || (attachment.provisioned === false && holdsTask(task))) {
          // Nobody is looked at any more, so a failure to do so is no longer news.
          this.clearErrors(project.id, "observe", task.id);
          continue;
        }
        try {
          const seen = await runtime.observe(attachment.session);
          this.clearErrors(project.id, "observe", task.id);
          let idleSince: number | null = null;
          if (seen.state === "idle" || seen.state === "error") {
            idleSince = this.idleSince.get(attachment.session) ?? now();
            this.idleSince.set(attachment.session, idleSince);
          } else this.idleSince.delete(attachment.session);
          next.set(task.id, { ...seen, idleSince });
          if (seen.permission?.id !== this.observed.get(task.id)?.permission?.id) {
            changed.push([project.id, task.id]);
          }
          if ((seen.state === "working") !== (this.observed.get(task.id)?.state === "working")) {
            changed.push([project.id, task.id]);
          }
        } catch (error) {
          this.setError(project.id, "observe", task.id, message(error));
        }
      }
    }
    this.observed = next;
    this.gone = await this.findGone();
    // The phase shown depends on who is working.
    for (const [projectId, taskId] of changed) service.notify(projectId, [taskId]);
  }

  /** Tells who would do the rework of a task, and so whose limit counts. */
  private async findGone(): Promise<Set<string>> {
    const { service } = this.deps;
    const gone = new Set<string>();
    if (!service.listPresets().some((p) => p.hold)) return gone;
    for (const project of service.listProjects()) {
      for (const task of service.listTasks(project.id)) {
        if (!task.execution?.attachment || holdsTask(task)) continue;
        if (task.status !== "todo" && wantedRole(task) !== "developer") continue;
        const before = developerBefore(task);
        // One that cannot be looked at now is taken to be there.
        const there = await this.formerDeveloper(task).catch(() => true);
        if (before && !there) gone.add(before.session);
      }
    }
    return gone;
  }

  private run(projectId: string, command: Command<object>): void {
    this.deps.service.execute(projectId, ENGINE, command);
  }

  private async perform(project: ProjectRecord, action: Action): Promise<void> {
    const { service, runtime } = this.deps;
    const id = action.taskId;
    const task = service.listTasks(project.id).find((t) => t.id === id);
    if (!task) return;
    const attachment = task.execution?.attachment;
    const seen = this.observed.get(id);
    const wants = (as: Role) => this.stillWants(project.id, task, as);

    switch (action.type) {
      case "start": {
        if (task.status !== "todo" || project.automation !== "running") return;
        const assignment = await this.assignment(project, task);
        if (service.getTask(id).status !== "todo" || this.projectNow(project.id)?.automation !== "running") return;
        this.run(project.id, (s, c) => startTask(s, c, id, assignment));
        return this.provision(project, id);
      }
      case "resume": {
        if (!attachment) return this.hire(project, task, "developer");
        await this.requireForge(project);
        const commit = attachment.role === "reviewer" && task.execution?.currentReview?.head;
        const base = commit ? await this.baseOf(project, await this.repositoryOf(project)) : undefined;
        if (!wants(attachment.role)) return;
        const text = resumePrompt(service.getTask(id), service.comments(id), attachment.role, base);
        return this.prompt(project, id, "resume", text);
      }
      case "review":
        return this.hire(project, task, "reviewer");
      case "rework":
        return this.rework(project, task);
      case "cut_off":
        if (!attachment) return;
        try {
          await runtime.cancel(attachment.session);
        } catch (error) {
          if (this.movedOn(project.id, task)) return;
          return this.fail(project.id, id, "agent", message(error));
        }
        if (this.movedOn(project.id, task)) return;
        return this.run(project.id, (s, c) => recordCutOff(s, c, id));
      case "reconcile":
        return this.run(project.id, (s, c) => reconcileReview(s, c, id));
      case "await_merge":
        return this.run(project.id, (s, c) =>
          escalate(s, c, id, "awaiting_merge", "Approved. Merge the PR."),
        );
      case "nudge":
        if (!attachment || !wants(attachment.role)) return;
        return this.prompt(project, id, "nudge", nudgePrompt(task, attachment.nudges > 0, attachment.role));
      case "provision":
        return this.provision(project, id);
      case "no_report":
        return this.run(project.id, (s, c) =>
          escalate(s, c, id, "no_report", "The agent stopped without reporting, even after reminders"),
        );
      case "stalled":
        if (attachment) await runtime.cancel(attachment.session);
        if (this.movedOn(project.id, task)) return;
        return this.run(project.id, (s, c) =>
          escalate(s, c, id, "stalled", "The agent showed no activity for too long, so its turn was cancelled"),
        );
      case "park":
        return this.run(project.id, (s, c) => park(s, c, id));
      case "crashed":
        return this.crashed(project.id, task, seen?.error ?? "The agent session failed");
      case "lost":
        if (!attachment || !wants(attachment.role)) return;
        return this.replace(project, task);
      case "permission":
        return this.run(project.id, (s, c) =>
          escalate(s, c, id, "permission", `The agent asks for permission: ${seen?.permission?.title}`),
        );
      case "permission_cleared":
        return this.run(project.id, (s, c) => permissionAnswered(s, c, id));
      case "drop_merge_flag":
        return this.run(project.id, (s, c) => dropMergeFlag(s, c, id));
    }
  }

  private fail(projectId: string, id: string, kind: "agent" | "lost" | "merge", text: string): void {
    this.run(projectId, (s, c) => recordFailure(s, c, id, kind, text, Math.random() * 0.2));
  }

  /** A turn failed. For a usage limit the preset waits until it resets; anything else is retried. */
  private async crashed(projectId: string, task: Task, text: string): Promise<void> {
    const { service, runtime } = this.deps;
    const attachment = task.execution!.attachment!;
    const limit = await runtime.limit(attachment.session).catch((error) => {
      console.error(`Waypoint engine: cannot read the usage of ${task.key}: ${message(error)}`);
      return null;
    });
    // Someone may have taken over the task, or stopped it, while the usage was read.
    const now = service.getTask(task.id);
    if (now.attention || !this.holds(task.id, attachment) || !now.execution!.attachment!.awaiting) return;
    if (!limit) return this.fail(projectId, task.id, "agent", text);
    const used = attachment.preset;
    const preset = used && presetOf(used, service.listPresets());
    const same = preset && preset.provider === used.provider;
    if (same) service.holdPreset(ENGINE, preset.name, limit);
    // Without its preset, or with that on another model by now, only this agent has to wait.
    this.run(projectId, (s, c) => recordLimit(s, c, task.id, limit.reason, same ? null : limit));
  }

  private releasePresets(): void {
    const { service, now } = this.deps;
    for (const { name, hold } of service.listPresets()) {
      if (hold && Date.parse(hold.until) <= now()) service.releasePreset(ENGINE, name);
    }
  }

  /** The developer that rework goes back to, unless it or its workspace is gone. */
  private async formerDeveloper(task: Task): Promise<{ session: SessionRecord; workspace: string } | null> {
    const { runtime, workspaces } = this.deps;
    const session = developerBefore(task);
    if (!session) return null;
    const workspace = session.workspace ?? task.execution!.attachment!.workspace;
    if (!(await workspaces.get(workspace))) return null;
    return (await runtime.observe(session.session)).state === "missing" ? null : { session, workspace };
  }

  /** Why no agent can be put to work on a task now, if its model has reached a usage limit. */
  private presetHold(project: ProjectRecord, task: Task, presets = this.deps.service.listPresets()): TaskHold | null {
    const role = task.status === "todo" ? "developer" : wantedRole(task);
    if (!role || task.parentId) return null;
    const active = (hold?: PresetHold | null) => (hold && Date.parse(hold.until) > this.deps.now() ? hold : null);
    const attachment = task.execution?.attachment;
    // The agent that goes on with it, if there is one and it still exists. It keeps the model it
    // started with, whatever became of its preset.
    let used: PresetSnapshot | null | undefined;
    // A task moved back to todo keeps its developer when it starts again.
    if (attachment && (holdsTask(task) || (task.status === "todo" && attachment.role === role))) {
      // One not created yet is missing too, but will be, as it was meant to.
      if (attachment.provisioned === false || this.observed.get(task.id)?.state !== "missing") {
        used = attachment.preset;
        const own = active(attachment.hold);
        if (own) return { ...own, preset: (used && presetOf(used, presets)?.name) ?? used?.name ?? "its agent", own: true };
      }
    } else if (attachment && role === "developer") {
      const before = developerBefore(task);
      if (before && !this.gone.has(before.session)) used = before.preset;
    }
    if (used === null) return null;
    const preset = used
      ? presetOf(used, presets)
      : presets.find((p) => p.name === presetName(project, task, role));
    const hold = active(preset?.hold);
    if (!hold || (used && used.provider !== preset!.provider)) return null;
    return { ...hold, preset: preset!.name, own: false };
  }

  /** What each task of a project waits for, by task id, where a usage limit is all that keeps it from going on. */
  limits(projectId: string, list = this.deps.service.listTasks(projectId)): Map<string, TaskHold> {
    const { service } = this.deps;
    const project = service.getProject(projectId);
    const presets = service.listPresets();
    const tasks = new Map(list.map((t) => [t.id, t]));
    const found = new Map<string, TaskHold>();
    for (const task of tasks.values()) {
      const hold = this.presetHold(project, task, presets);
      if (!hold || task.attention || this.observed.get(task.id)?.state === "working") continue;
      if (project.automation !== "running" && !this.mayRun(projectId, task)) continue;
      if (task.status === "todo" && waitingOn(task, (id) => tasks.get(id)).length) continue;
      found.set(task.id, hold);
    }
    return found;
  }

  private async prompt(project: ProjectRecord, id: string, kind: "resume" | "nudge", text: string) {
    // The task may have lost its agent while this action was on its way.
    const session = this.deps.service.getTask(id).execution?.attachment?.session;
    if (!session) return;
    // Recorded first: if sending is interrupted, the idle agent is reminded later.
    this.run(project.id, (s, c) => markPrompted(s, c, id, kind));
    this.idleSince.delete(session);
    const stops = this.stops.get(project.id);
    const sending = this.deps.service.getTask(id);
    try {
      await this.deps.runtime.send(session, text);
    } catch (error) {
      if (this.movedOn(project.id, sending)) return;
      return this.fail(project.id, id, "agent", message(error));
    }
    if (this.stops.get(project.id) !== stops) await this.deps.runtime.cancel(session);
  }

  /** The session is gone. Try once with a new one, in the same workspace if that survived. */
  private async replace(project: ProjectRecord, task: Task): Promise<void> {
    const old = task.execution!.attachment!;
    const kept = await this.deps.workspaces.get(old.workspace);
    if (!this.stillWants(project.id, task, old.role)) return;
    // A person who presses Run asks for a new agent, however many were lost before.
    if (!this.starting.has(task.id)) {
      this.fail(project.id, task.id, "lost", kept ? "The agent session is gone" : "The workspace is gone");
    }
    const now = this.deps.service.getTask(task.id);
    if (now.attention) return;
    await this.hire(project, now, old.role);
    if (old.byHand) this.run(project.id, (s, c) => markByHand(s, c, task.id, true));
  }

  /** A new agent for a role, in the task's workspace if it still has one. */
  private async hire(project: ProjectRecord, task: Task, role: Role): Promise<void> {
    const old = task.execution?.attachment;
    const assignment = await this.assignment(project, task, role);
    if (old && (await this.deps.workspaces.get(old.workspace))) assignment.workspace = old.workspace;
    if (!this.stillWants(project.id, task, role)) return;
    // The agent before this one may have been on another preset. A person who presses Run insists.
    const hold = this.deps.service.listPresets().find((p) => p.id === assignment.preset.id)?.hold;
    if (hold && Date.parse(hold.until) > this.deps.now() && !this.starting.has(task.id)) return;
    this.run(project.id, (s, c) => assignAgent(s, c, task.id, assignment));
    // What was seen was the agent before this one; a lost one must not leave this one uncounted.
    this.observed.delete(task.id);
    return this.provision(project, task.id);
  }

  /** Back to the developer: the same agent if it is still there, otherwise a new one. */
  private async rework(project: ProjectRecord, task: Task): Promise<void> {
    const { service } = this.deps;
    const former = await this.formerDeveloper(task);
    if (!former) return this.hire(project, task, "developer");
    await this.requireForge(project);
    if (!this.stillWants(project.id, task, "developer")) return;
    this.run(project.id, (s, c) => reattachDeveloper(s, c, task.id, former.workspace));
    this.observed.delete(task.id);
    const now = service.getTask(task.id);
    return this.prompt(project, task.id, "resume", resumePrompt(now, service.comments(task.id)));
  }

  private async requireForge(project: ProjectRecord): Promise<void> {
    const repo = await this.repositoryOf(project);
    const at = this.deps.now();
    let checked = this.forgeChecked.get(repo);
    // A failure is rechecked at once, so fixing the login takes effect without waiting.
    if (!checked || checked.problem || at - checked.at > CHECK_FORGE_MS) {
      checked = { at, problem: await this.deps.forge.problem(repo) };
      this.forgeChecked.set(repo, checked);
    }
    if (checked.problem) throw new Error(checked.problem);
  }

  /** What a new agent gets. Fails before anything is changed if it could not work. */
  private async assignment(project: ProjectRecord, task: Task, role: Role = "developer"): Promise<Assignment> {
    const name = presetName(project, task, role);
    const preset = this.deps.service.listPresets().find((p) => p.name === name);
    if (!preset) throw new PresetProblem(`There is no preset ${name}`);
    if (!preset.provider) throw new PresetProblem(`Choose a model for the preset ${name}`);
    await this.requireForge(project);
    return {
      role,
      session: this.deps.newSessionId(),
      workspace: this.deps.newWorkspaceId(),
      preset: {
        id: preset.id,
        name,
        provider: preset.provider,
        prompt: preset.prompt,
        ...(preset.mode ? { mode: preset.mode } : {}),
        ...(preset.thinking ? { thinking: preset.thinking } : {}),
      },
    };
  }

  private async repositoryOf(project: ProjectRecord): Promise<string> {
    const path = await this.deps.repository(project.paseoProjectId);
    if (!path) throw new Error("Paseo no longer has this project");
    return path;
  }

  private async baseOf(project: ProjectRecord, repo: string): Promise<string> {
    return project.settings.baseBranch || (await this.deps.forge.defaultBranch(repo));
  }

  /**
   * The commit a review is of, fixed before its reviewer is started. Looked up for a review that
   * began without one. Null when the task no longer wants this reviewer for this review.
   */
  private async commitUnderReview(project: ProjectRecord, task: Task, repo: string): Promise<string | null> {
    const { service, forge } = this.deps;
    const review = task.execution!.currentReview;
    if (review?.head) return review.head;
    const url = task.execution!.prUrl;
    if (!url) throw new Error("There is no pull request to review");
    const { sha } = await forge.pullRequest(repo, url);
    const now = service.getTask(task.id);
    const same =
      now.execution?.prUrl === url &&
      now.execution.currentReview?.requestedAt === review?.requestedAt &&
      now.execution.currentReview?.round === review?.round;
    if (!same || !this.stillWants(project.id, task, "reviewer")) return null;
    this.run(project.id, (s, c) => recordReviewHead(s, c, task.id, sha));
    return service.getTask(task.id).execution!.currentReview?.head ?? null;
  }

  /** Makes the recorded workspace and session exist. Safe to repeat after any interruption. */
  private async provision(project: ProjectRecord, id: string): Promise<void> {
    const { service, runtime, workspaces, forge } = this.deps;
    const task = service.getTask(id);
    const attachment = task.execution?.attachment;
    if (!attachment || attachment.provisioned !== false) return;
    this.run(project.id, (s, c) => unpark(s, c, id));
    const preset = attachment.preset!;
    const branch = task.execution!.branch!;
    const stops = this.stops.get(project.id);
    try {
      const repo = await this.repositoryOf(project);
      const base = await this.baseOf(project, repo);
      if (!(await workspaces.get(attachment.workspace))) {
        await workspaces.create({
          id: attachment.workspace,
          projectId: project.paseoProjectId,
          branch,
          base: await forge.startPoint(repo, base),
          existing: await forge.branchExists(repo, branch),
          title: `${task.key} ${task.title}`,
        });
      }
      const commit = attachment.role === "reviewer" ? await this.commitUnderReview(project, task, repo) : undefined;
      // Left for a later pass to decide again.
      if (commit === null) return;
      const tasks = service.listTasks(project.id);
      const brief = {
        task,
        subtasks: tasks.filter((t) => t.parentId === id && t.status !== "cancelled"),
        comments: service.comments(id),
        base,
        branch,
        instructions: preset.prompt,
        setupNotice: project.settings.setupNotice,
      };
      const prompt = commit ? reviewerPrompt({ ...brief, commit }) : developerPrompt(brief);
      // Left to be created later, if the task still needs it then.
      if (!this.stillWants(project.id, task, attachment.role)) return;
      await runtime.start({
        session: attachment.session,
        workspace: attachment.workspace,
        title: `${task.key} ${attachment.role}`,
        preset,
        labels: { "waypoint.task": task.key, "waypoint.role": attachment.role },
        prompt,
      });
    } catch (error) {
      if (this.holds(id, attachment)) this.fail(project.id, id, "agent", message(error));
      return;
    }
    if (!this.holds(id, attachment)) {
      // Someone released the task meanwhile; do not leave an agent running for nobody.
      await runtime.cancel(attachment.session);
      return;
    }
    this.run(project.id, (s, c) => markProvisioned(s, c, id));
    // Cancel one the task moved past, but not one that has already reported.
    const now = service.getTask(id);
    const moved = wantedRole(now) !== attachment.role && !now.execution!.attachment!.reportedAt;
    const stopped = this.stops.get(project.id) !== stops;
    if (stopped) this.run(project.id, (s, c) => stopRun(s, c, id));
    else if (now.attention || moved) await runtime.cancel(attachment.session);
  }

  private holds(id: string, attachment: Attachment): boolean {
    return this.deps.service.getTask(id).execution?.attachment?.session === attachment.session;
  }

  private async runEffects(): Promise<void> {
    const { service, now } = this.deps;
    const all = service.pendingEffects();
    this.forgetEffects(new Set(all.map(effectKey)));
    for (const pending of all) {
      const key = effectKey(pending);
      const tries = this.tries.get(key);
      if (tries && now() < tries.after) continue;
      const { type } = pending.effect;
      if (type === "close_pr" || type === "delete_branch") this.beside(key, () => this.settle(pending));
      else await this.settle(pending);
    }
    for (const [key, { given, after }] of this.left) {
      if (now() >= after) this.beside(key, () => this.lookAgain(given));
    }
  }

  /** Does work on the forge without the pass waiting for it, unless it is under way already. */
  private beside(key: string, work: () => Promise<void>): void {
    if (this.closing || this.cleaning.has(key)) return;
    const running = work()
      .catch((error) => console.error("Waypoint engine: cleaning up failed", error))
      .finally(() => this.cleaning.delete(key));
    this.cleaning.set(key, running);
  }

  /** Drops what is known of effects that are gone, such as with their project. */
  private forgetEffects(pending: Set<string>): void {
    for (const key of this.tries.keys()) if (!pending.has(key)) this.tries.delete(key);
    for (const errors of this.errors.values()) {
      for (const at of errors.keys()) {
        if (at.startsWith("effect:") && !pending.has(at.slice("effect:".length))) errors.delete(at);
      }
    }
  }

  private isPending(key: string): boolean {
    return this.deps.service.pendingEffects().some((p) => effectKey(p) === key);
  }

  /** Carries out an effect, and forgets it once it is finished with or given up. */
  private async settle(pending: PendingEffect): Promise<void> {
    const { service, now } = this.deps;
    const { id, projectId, effect } = pending;
    const key = effectKey(pending);
    let outcome: "done" | "later" | { refused: string };
    let thrown = false;
    let passing = false;
    try {
      outcome = await this.runEffect(pending);
    } catch (error) {
      outcome = { refused: message(error) };
      thrown = true;
      passing = error instanceof Unreachable;
    }
    // Left for the next start: storage may be closed by now, and doing it twice does no harm.
    if (this.closing && this.cleaning.has(key)) return;
    // Withdrawn or deleted meanwhile, and its id may be another's by now.
    if (!this.isPending(key)) return;
    if (outcome === "later") return this.clearErrors(projectId, "effect", key);
    if (outcome === "done") {
      service.completeEffect(id);
      return this.clearErrors(projectId, "effect", key);
    }
    const { refused } = outcome;
    // The host failed to answer, which says nothing about the workspace. And a turn that should not
    // run is not left running for a wait, nor is a later one cut off by it.
    if (effect.type === "cancel_run" || (effect.type === "archive_workspace" && thrown)) {
      return this.setError(projectId, "effect", effect.taskId, refused, key);
    }
    const before = this.tries.get(key)?.count ?? 0;
    // Being offline says nothing about whether it can be done.
    const count = passing ? before : before + 1;
    if (count > CLEANUP_RETRIES.length) {
      const what = { archive_workspace: "The workspace was left in place", close_pr: "The pull request was left open", delete_branch: "The branch was left in place" };
      service.completeEffect(id);
      this.clearErrors(projectId, "effect", key);
      this.setError(projectId, "cleanup", effect.taskId, `${what[effect.type]}: ${refused}`, key);
      this.left.set(key, { given: pending, after: now() + LEFT_MS });
      return;
    }
    this.tries.set(key, { count, after: now() + CLEANUP_RETRIES[Math.max(0, count - 1)] });
    // An archive that is refused is often just early.
    if (effect.type === "archive_workspace") this.clearErrors(projectId, "effect", key);
    else this.setError(projectId, "effect", effect.taskId, refused, key);
  }

  /** Stops saying that something was left once it is gone, or its task is in use again. Changes nothing. */
  private async lookAgain(given: PendingEffect): Promise<void> {
    const { now } = this.deps;
    const key = effectKey(given);
    this.left.set(key, { given, after: now() + LEFT_MS });
    // What cannot be looked at now is taken to be there still.
    if (await this.isLeft(given).catch(() => true)) return;
    this.left.delete(key);
    this.clearErrors(given.projectId, "cleanup", key);
  }

  private async isLeft({ projectId, effect }: PendingEffect): Promise<boolean> {
    const { service, workspaces, forge } = this.deps;
    const project = this.projectOf(projectId);
    const task = project && service.listTasks(projectId).find((t) => t.id === effect.taskId);
    if (!task || !isClosed(task.status)) return false;
    if (effect.type === "archive_workspace") return !!(await workspaces.get(effect.workspace));
    const repo = await this.repositoryOf(project);
    if (effect.type === "close_pr") return (await forge.pullRequest(repo, effect.prUrl)).state === "open";
    return effect.type === "delete_branch" && (await forge.onRemote(repo, effect.branch));
  }

  /** Also an archived one: what was asked for before that is still carried out. */
  private projectOf(id: string): ProjectRecord | undefined {
    const { service } = this.deps;
    return [...service.listProjects(), ...service.listArchived()].find((p) => p.id === id);
  }

  /** Does what an effect asks for. "later" when its time has not come. */
  private async runEffect(pending: PendingEffect): Promise<"done" | "later" | { refused: string }> {
    const { service, runtime, workspaces, forge } = this.deps;
    const { projectId, effect } = pending;
    if (effect.type === "cancel_run") {
      await runtime.cancel(effect.session);
      return "done";
    }
    const project = this.projectOf(projectId);
    if (!project) return "done";
    const task = service.listTasks(projectId).find((t) => t.id === effect.taskId);
    if (effect.type === "close_pr") {
      const repo = await this.repositoryOf(project);
      // The task may have been restored during the wait, which withdraws this.
      if (this.isPending(effectKey(pending))) await forge.close(repo, effect.prUrl);
      return "done";
    }
    if (effect.type === "delete_branch") {
      const archiving = service
        .pendingEffects()
        .some((p) => p.effect.type === "archive_workspace" && p.effect.taskId === effect.taskId);
      if (archiving) return "later";
      await forge.deleteBranch(await this.repositoryOf(project), effect.branch, effect.head);
      return "done";
    }
    // Let the agent finish its turn first.
    const session = task?.execution?.sessions.at(-1)?.session;
    if (session && (await runtime.observe(session)).state === "working") return "later";
    const refused = await workspaces.archive(effect.workspace);
    return refused ? { refused } : "done";
  }

  /**
   * Starts a poll for each project with a pull request that is due, unless one is running: GitHub
   * can be slow or hang, which must hold up nothing but that project's pull requests.
   */
  private pollPullRequests(): void {
    const { service, now } = this.deps;
    for (const project of service.listProjects()) {
      const asked: Asked[] = [];
      let due = false;
      for (const task of service.listTasks(project.id)) {
        const url = task.execution?.prUrl;
        if (!url || task.status === "done" || task.status === "cancelled" || task.status === "proposed") {
          // Nothing tries this one any more, so a failure to read it is no longer news.
          this.clearErrors(project.id, "pr", task.id);
          continue;
        }
        // Looked at again at once when a verdict arrives.
        const verdict = task.execution!.currentReview?.verdict ?? "none";
        const last = this.prs.get(url);
        const sentAt = this.sent.get(url);
        if (sentAt !== undefined && now() - sentAt >= MERGE_SENT_MS) {
          this.sent.delete(url);
          service.notify(project.id, [task.id]);
        }
        const failing = last?.retryIn !== undefined;
        const dueNow = !last || last.verdict !== verdict || (!failing && this.sent.has(url)) || now() - last.at >= (last.retryIn ?? PR_POLL_MS);
        due ||= dueNow;
        // One that is failing keeps its own time.
        if (dueNow || !failing) asked.push({ taskId: task.id, url, verdict });
      }
      if (!due || this.closing || this.polls.has(project.id)) continue;
      const poll = this.poll(project, asked)
        .catch((error) => console.error(`Waypoint engine: polling ${project.name} failed`, error))
        .finally(() => this.polls.delete(project.id));
      this.polls.set(project.id, poll);
    }
  }

  /** Asks about a project's pull requests together, and acts on what is still current by then. */
  private async poll(project: ProjectRecord, asked: Asked[]): Promise<void> {
    const { service, forge, now } = this.deps;
    // Taken before the first wait, during which a direct look can replace any of these.
    const before = new Map(asked.map(({ url }) => [url, this.prs.get(url)]));
    // Those that are failing are asked about apart, so that one which makes GitHub give up does
    // not do so to the others' query again.
    const groups = [false, true].map((failing) =>
      asked.map((a) => a.url).filter((url) => (before.get(url)?.retryIn !== undefined) === failing),
    );
    const found = new Map<string, PullRequest | Error>();
    for (const urls of groups) {
      if (!urls.length) continue;
      try {
        const repo = await this.repositoryOf(project);
        if (this.closing) return;
        for (const [url, pr] of await forge.pullRequests(repo, urls)) found.set(url, pr);
      } catch (error) {
        for (const url of urls) found.set(url, error as Error);
      }
      if (this.closing) return;
    }
    if (!this.projectNow(project.id)) return;
    // Settled for all before any is applied, as two tasks may share a pull request.
    const current = asked.filter(({ url }) => this.prs.get(url) === before.get(url) && !this.merging.has(url));
    for (const { taskId, url, verdict } of current) {
      // The answer took a while: the task may be finished, or have another pull request or a verdict.
      const task = service.listTasks(project.id).find((t) => t.id === taskId);
      if (task?.execution?.prUrl !== url || task.status === "done" || task.status === "cancelled") continue;
      if ((task.execution.currentReview?.verdict ?? "none") !== verdict) {
        // What was asked before a verdict is not acted on for it. Forgotten, so it is asked again.
        this.prs.delete(url);
        continue;
      }
      try {
        const pr = found.get(url) ?? new Error("The pull request was not looked up");
        if (pr instanceof Error) throw pr;
        this.see(project.id, taskId, pr, url, verdict);
      } catch (error) {
        this.unread(project.id, taskId, url, verdict, error);
      }
    }
  }

  /** Records that a pull request could not be read, and when to try again. */
  private unread(projectId: string, taskId: string, url: string, verdict: string, error: unknown): void {
    const last = this.prs.get(url);
    // Longer after each failure, as trying again at once helps nobody, least of all at a rate
    // limit. A lost connection is different: it should be noticed soon after it is back.
    const retryIn =
      error instanceof Unreachable ? PR_POLL_MS : Math.min(last?.retryIn ? last.retryIn * 2 : PR_POLL_MS, PR_RETRY_MS);
    this.prs.set(url, { pr: last?.pr ?? null, at: this.deps.now(), verdict, retryIn });
    this.setError(projectId, "pr", taskId, message(error));
  }

  /** Records what the forge said about a pull request, and acts on it. */
  private see(projectId: string, taskId: string, pr: PullRequest, url: string, verdict: string): void {
    // It was read, whoever asked.
    this.clearErrors(projectId, "pr", taskId);
    const before = this.prs.get(url)?.pr;
    this.prs.set(url, { pr, at: this.deps.now(), verdict });
    if (pr.state !== "open") this.sent.delete(url);
    if (JSON.stringify(before) !== JSON.stringify(pr)) this.deps.service.notify(projectId, [taskId]);
    const told = this.deps.service.getTask(taskId).execution?.closedPr === url;
    if (pr.state === "open") {
      if (told) this.run(projectId, (s, c) => pullRequestReopened(s, c, taskId));
      // Only an approved task is moved by these; the rule is in the event itself.
      if (verdict === "approved" && (pr.conflict || pr.checks === "failed")) {
        const event = pr.conflict ? "conflict" : "checks_failed";
        this.run(projectId, (s, c) => pullRequestEvent(s, c, taskId, event, pr.failing));
      }
      return;
    }
    // Closing is said once, so a person can resolve it. An approval of one that stays closed leads
    // nowhere, though, so that is said again.
    if (pr.state === "closed" && told && verdict !== "approved") return;
    const event = pr.state;
    this.run(projectId, (s, c) => pullRequestEvent(s, c, taskId, event));
  }

  /** The reviewer may still be writing; the merge waits for its turn to end (spec 8.2). */
  private reviewing(task: Task): boolean {
    return this.observed.get(task.id)?.state === "working";
  }

  private approved(task: Task): boolean {
    return task.status === "in_review" && task.execution?.currentReview?.verdict === "approved";
  }

  /** Merges what was approved, in auto mode. Merging is automation, so pausing stops it. */
  private async mergeApproved(): Promise<void> {
    const { service, now } = this.deps;
    for (const project of service.listProjects()) {
      if (!this.merges(project)) continue;
      for (const task of service.listTasks(project.id)) {
        const execution = task.execution;
        if (!this.approved(task) || this.reviewing(task)) continue;
        if (task.attention && task.attention.reason !== "awaiting_merge") continue;
        const retryAt = execution!.engine.nextRetryAt;
        if (retryAt && Date.parse(retryAt) > now()) continue;
        const last = this.prs.get(execution!.prUrl!);
        // Polls run behind, so the last look may be from before the approval.
        if (last?.verdict !== "approved") continue;
        const pr = last.pr;
        if (!pr || pr.state !== "open" || this.sent.has(execution!.prUrl!)) continue;
        const head = execution!.currentReview!.head;
        // Without a known commit nothing is merged: the approval is given again, for one.
        if (!head || pr.sha !== head) {
          // After a failure the polls try again, not every pass.
          if (last.retryIn === undefined) await this.reviewIfPushed(project, task);
          continue;
        }
        if (pr.conflict || pr.checks !== "passed") continue;
        // Only a person can bring the branch up to date, so waiting would be for ever.
        if (pr.behind) {
          if (!task.attention) await this.askToUpdate(project, task);
          continue;
        }
        if (pr.blocked) continue;
        try {
          await this.merge(project, task, false);
        } catch (error) {
          // A poll or a person may have sent it back meanwhile, and then this is not the rework's failure.
          const now = service.listTasks(project.id).find((t) => t.id === task.id);
          if (now && this.approved(now) && now.execution!.prUrl === execution!.prUrl) {
            this.fail(project.id, task.id, "merge", message(error));
          }
        }
      }
    }
  }

  /** Sends a task back to review if its approval really does not cover what would be merged. */
  private async reviewIfPushed(project: ProjectRecord, task: Task): Promise<void> {
    const { service, forge } = this.deps;
    const url = task.execution!.prUrl!;
    try {
      // Looked at afresh: the last poll may be older than the commit that was reviewed.
      const pr = await forge.pullRequest(await this.repositoryOf(project), url);
      this.see(project.id, task.id, pr, url, "approved");
      const fresh = service.getTask(task.id);
      const current = this.projectNow(project.id);
      if (!this.approved(fresh) || fresh.execution!.prUrl !== url || !current || !this.merges(current)) return;
      if (fresh.attention && fresh.attention.reason !== "awaiting_merge") return;
      const head = fresh.execution!.currentReview!.head;
      if (pr.state !== "open" || pr.sha === head) return;
      this.run(project.id, (s, c) => reviewAgain(s, c, task.id, pr.sha));
    } catch (error) {
      this.unread(project.id, task.id, url, "approved", error);
    }
  }

  private async askToUpdate(project: ProjectRecord, task: Task): Promise<void> {
    const { service, forge } = this.deps;
    const url = task.execution!.prUrl!;
    try {
      // Looked at afresh: the branch may have been updated just before Retry was pressed.
      const pr = await forge.pullRequest(await this.repositoryOf(project), url);
      this.see(project.id, task.id, pr, url, "approved");
      const head = task.execution!.currentReview!.head;
      if (pr.state !== "open" || !pr.behind || (head && pr.sha !== head)) return;
    } catch (error) {
      return this.setError(project.id, "pr", task.id, message(error));
    }
    const now = service.getTask(task.id);
    const current = this.projectNow(project.id);
    if (!this.approved(now) || now.attention || !current || !this.merges(current)) return;
    this.run(project.id, (s, c) =>
      escalate(
        s,
        c,
        task.id,
        "merge_failed",
        "The branch is behind the base branch, and the repository requires it to be up to date. Update the branch on GitHub, then press Retry. Waypoint reviews the new commits before it merges.",
      ),
    );
  }

  /** Whether the engine merges by itself, or an approval waits for a person. */
  private merges(project: ProjectRecord): boolean {
    return project.settings.mergeMode === "auto" && project.automation === "running";
  }

  /** Checks the pull request afresh, then merges exactly the commit that was checked. */
  private async merge(project: ProjectRecord, task: Task, byHand: boolean): Promise<void> {
    const { service, forge } = this.deps;
    const url = task.execution!.prUrl!;
    const repo = await this.repositoryOf(project);
    const pr = await forge.pullRequest(repo, url);
    this.see(project.id, task.id, pr, url, "approved");
    const fresh = service.getTask(task.id);
    if (pr.state === "merged" || !this.approved(fresh)) return;
    const current = this.projectNow(project.id);
    if (!byHand && !(current && this.merges(current))) return;
    if (pr.state !== "open") throw new Error("The pull request is closed");
    if (pr.conflict) throw new Error("The pull request has a merge conflict");
    if (pr.checks !== "passed") throw new Error(`The checks are ${pr.checks}`);
    const head = fresh.execution!.currentReview!.head;
    if (!byHand && !head) return;
    if (this.merges(project) && head && pr.sha !== head) return;
    // A poll answered while this is under way says nothing about what comes of it.
    this.merging.add(url);
    try {
      this.run(project.id, (s, c) => startMerge(s, c, task.id, pr.sha));
      // Noted before the call, so the approval cannot be withdrawn while the forge is merging.
      this.sent.set(url, this.deps.now());
      try {
        await forge.merge(repo, url, project.settings.mergeMethod, pr.sha);
      } catch (error) {
        this.sent.delete(url);
        throw error;
      }
      service.notify(project.id, [task.id]);
      this.see(project.id, task.id, await forge.pullRequest(repo, url), url, "approved");
    } finally {
      this.merging.delete(url);
    }
  }

  /** A person merges an approved pull request from the app. */
  async mergeNow(ref: string): Promise<void> {
    const { service } = this.deps;
    const { projectId, id } = service.resolve(ref);
    const task = service.getTask(id);
    if (!this.approved(task)) throw new Error(`${task.key} is not an approved review`);
    if (this.sent.has(task.execution!.prUrl!)) throw new Error("The merge has been sent already");
    // Asked directly: what the last pass saw may be about the agent before this one.
    const session = task.execution!.attachment?.session;
    if (session && (await this.deps.runtime.observe(session)).state === "working") {
      throw new Error("The reviewer has not ended its turn yet");
    }
    await this.merge(service.getProject(projectId), task, true);
    // The merge can take a moment to show; the watcher finishes the task then.
    await this.tick();
  }

  // Reports from agents

  private taskOf(session: string): { projectId: string; task: Task } {
    for (const project of this.deps.service.listProjects()) {
      const task = this.deps.service
        .listTasks(project.id)
        .find((t) => t.execution?.attachment?.session === session);
      if (task) return { projectId: project.id, task };
    }
    throw new Error("This session is not attached to a Waypoint task");
  }

  async requestReview(session: string, summary: string, responses?: FindingResponse[]): Promise<string> {
    const { projectId, task } = this.taskOf(session);
    const workspace = await this.deps.workspaces.get(task.execution!.attachment!.workspace);
    const problem =
      workspace?.directory && task.execution!.branch
        ? await this.deps.forge.unpushed(workspace.directory, task.execution!.branch)
        : "The workspace is gone";
    if (problem) throw new Error(`${problem}. Push the branch, then call request_review again`);
    const head = await this.deps.forge.headOf(workspace!.directory!);
    this.deps.service.execute(projectId, { kind: "agent", session }, (s, c) =>
      requestReview(s, c, { id: task.id, summary, responses, branchPushed: true, head }),
    );
    return `${task.key} is in review. End your turn now.`;
  }

  async submitReview(session: string, verdict: Verdict, findings: Finding[]): Promise<string> {
    const { projectId, task } = this.taskOf(session);
    const url = task.execution!.prUrl;
    if (verdict === "changes_requested" && url && this.sent.has(url)) {
      throw new Error("The merge has been sent, so the approval can no longer be withdrawn");
    }
    this.deps.service.execute(projectId, { kind: "agent", session }, (s, c) =>
      submitReview(s, c, { id: task.id, verdict, findings }),
    );
    return `The review of ${task.key} is recorded. End your turn now.`;
  }

  requestInput(session: string, text: string): string {
    const { projectId, task } = this.taskOf(session);
    this.deps.service.execute(projectId, { kind: "agent", session }, (s, c) =>
      requestInput(s, c, task.id, text),
    );
    return `${task.key} is waiting for a person. End your turn now.`;
  }

  /** Records a task's pull request, after checking it is one for the task's branch. */
  async setPullRequest(ref: string, url: string, actor: Actor): Promise<void> {
    const { service, forge } = this.deps;
    const { projectId, id } = service.resolve(ref);
    const task = service.getTask(id);
    const found = await forge.pullRequest(await this.repositoryOf(service.getProject(projectId)), url);
    const branch = task.execution?.branch;
    if (branch && found.head !== branch) {
      throw new Error(`That pull request is for ${found.head}, but ${task.key} works on ${branch}`);
    }
    service.execute(projectId, actor, (s, c) => setPullRequest(s, c, id, found.url));
  }

  /** An agent that cannot be given the reporting tools can never finish. */
  toolsUnavailable(session: string): void {
    try {
      const { projectId, task } = this.taskOf(session);
      this.run(projectId, (s, c) =>
        escalate(s, c, task.id, "other", "This provider cannot use Waypoint's tools. Pick another preset"),
      );
    } catch {
      // Not one of ours, or already flagged.
    }
  }

  // Control

  /** Allows or denies the request a person was shown, and no other. */
  async answerPermission(ref: string, requestId: string, allow: boolean): Promise<void> {
    const { service, runtime } = this.deps;
    const { projectId, id } = service.resolve(ref);
    const session = service.getTask(id).execution?.attachment?.session;
    const asked = session ? (await runtime.observe(session)).permission : null;
    if (!session || asked?.id !== requestId) throw new Error("That permission request is no longer waiting");
    await runtime.answerPermission(session, requestId, allow);
    const seen = this.observed.get(id);
    if (seen) seen.permission = null;
    this.run(projectId, (s, c) => permissionAnswered(s, c, id));
  }

  /** What the surfaces show of a task's agent beyond its stored state. */
  live(task: Task): {
    permission: PermissionRequest | null;
    merge: MergeState | null;
  } {
    const pr = this.approved(task) ? this.prs.get(task.execution!.prUrl!)?.pr : null;
    const head = task.execution?.currentReview?.head;
    return {
      merge: pr
        ? {
            checks: pr.checks,
            conflict: pr.conflict,
            blocked: pr.blocked,
            behind: pr.behind,
            newCommits: !!head && pr.sha !== head,
            sent: this.sent.has(task.execution!.prUrl!),
          }
        : null,
      permission: this.observed.get(task.id)?.permission ?? null,
    };
  }

  /** Tries a task's agent again before its own usage limit resets. */
  release(ref: string, actor: Actor): void {
    const { projectId, id } = this.deps.service.resolve(ref);
    this.deps.service.execute(projectId, actor, (s, c) => releaseAgent(s, c, id));
  }

  /** Starts the agent one task is waiting for, because a person asked. No limit applies. */
  async runNow(ref: string): Promise<void> {
    const { projectId, id } = this.deps.service.resolve(ref);
    if (this.starting.has(id)) return;
    this.starting.add(id);
    try {
      // So that what is known about its agent is current.
      await this.tick();
      if (!this.starting.has(id)) return;
      await this.startByHand(projectId, id);
    } finally {
      this.starting.delete(id);
    }
    await this.tick();
  }

  private async startByHand(projectId: string, id: string): Promise<void> {
    const { service } = this.deps;
    const project = service.getProject(projectId);
    let task = service.getTask(id);
    const tasks = new Map(service.listTasks(projectId).map((t) => [t.id, t]));
    const unmet = waitingOn(task, (other) => tasks.get(other)).map((t) => t.key);
    const working = this.observed.get(id)?.state === "working";
    const run = handRun({ project, task, waitingOn: unmet, working }) ?? this.startable(project, task);
    if (!run) {
      // The engine got to it first.
      if (project.automation === "running" && isActive(task, this.observed.get(id))) return;
      throw new Error(`There is nothing to start on ${task.key}`);
    }
    if (run.blocked) throw new Error(run.blocked);
    if (task.status === "todo") {
      // Fails before the task is moved if no agent could work on it.
      await this.assignment(project, task);
      if (!this.starting.has(id)) return;
      this.deps.service.execute(projectId, { kind: "person", name: "you" }, (s, c) =>
        setStatus(s, c, { id, to: "in_progress", surface: "ui" }),
      );
    }
    if (service.getTask(id).status === "in_review") this.run(projectId, (s, c) => reconcileReview(s, c, id));
    task = service.getTask(id);
    // Ask the rules what a running engine would do for this task alone. An agent that stopped
    // without reporting is resumed at once rather than reminded later.
    // Nor does a person who asks wait for the next retry.
    const execution = task.execution!;
    const { attachment } = execution;
    const asked: Task = {
      ...task,
      execution: {
        ...execution,
        engine: { ...execution.engine, nextRetryAt: null },
        attachment: attachment && attachment.provisioned !== false ? { ...attachment, awaiting: false } : attachment,
      },
    };
    const [action] = decide({
      project: { ...project, automation: "running" },
      tasks: new Map([[id, asked]]),
      observed: this.observed,
      now: this.deps.now(),
      free: 1,
    }).filter((a) => FILL.has(a.type));
    if (!action) throw new Error(`The agent of ${task.key} cannot be started yet. Try again in a moment`);
    await this.perform(project, action);
    // Unless it was stopped meanwhile.
    if (this.starting.has(id)) this.run(projectId, (s, c) => markByHand(s, c, id, true));
  }

  start(projectId: string): void {
    // From here on every run is the engine's.
    for (const task of this.deps.service.listTasks(projectId)) {
      if (task.execution?.attachment?.byHand) this.run(projectId, (s, c) => markByHand(s, c, task.id, false));
    }
    this.deps.service.setAutomation({ kind: "person", name: "you" }, projectId, "running");
  }

  pause(projectId: string): void {
    this.deps.service.setAutomation({ kind: "person", name: "you" }, projectId, "paused");
  }

  /** Pauses and cancels what is running. */
  stop(projectId: string): void {
    this.pause(projectId);
    this.stops.set(projectId, (this.stops.get(projectId) ?? 0) + 1);
    for (const task of this.deps.service.listTasks(projectId)) {
      this.starting.delete(task.id);
      const seen = this.observed.get(task.id);
      // Also one being created or just sent work, which was not seen working yet.
      if (task.execution?.attachment && (seen?.state === "working" || isActive(task, seen))) {
        this.run(projectId, (s, c) => stopRun(s, c, task.id));
      }
    }
  }

  activeRole(task: Task): Role | null {
    if (this.observed.get(task.id)?.state !== "working") return null;
    return task.execution?.attachment?.role ?? null;
  }

  status(projectId: string): EngineStatus {
    const project = this.deps.service.getProject(projectId);
    const tasks = new Map(this.deps.service.listTasks(projectId).map((t) => [t.id, t]));
    const all = [...tasks.values()];
    const keys = (list: Task[]) => list.map((t) => t.key);
    const presets = this.deps.service.listPresets();
    return {
      automation: project.automation,
      activeAgents: all.filter((t) => isActive(t, this.observed.get(t.id))).length,
      maxAgents: Math.min(project.settings.maxAgents, this.deps.service.globalSettings().maxAgents),
      openTasks: all.filter((t) => !t.parentId && (t.status === "in_progress" || t.status === "in_review")).length,
      maxOpenTasks: project.settings.maxOpenTasks,
      working: keys(all.filter((t) => this.observed.get(t.id)?.state === "working")),
      // Unfinished work resumes before anything new starts.
      queue: keys(
        [...all.filter((t) => this.waitsToResume(t)).sort(compareReady), ...readyTasks(tasks)].filter(
          (t) => !this.presetHold(project, t, presets),
        ),
      ),
      agents: this.agents(project, all, presets),
      waiting: all.flatMap((t) => {
        const pr = this.approved(t) && !t.attention ? this.prs.get(t.execution!.prUrl!)?.pr : null;
        if (!pr || (pr.checks !== "pending" && !pr.blocked)) return [];
        const what = pr.checks === "pending" ? "its checks" : "the forge to allow the merge";
        return [{ key: t.key, message: `Waiting for ${what}` }];
      }),
      lastTick: this.lastTick === null ? null : new Date(this.lastTick).toISOString(),
      errors: [...(this.errors.get(projectId) ?? [])].map(([, { taskId, text }]) => ({
        key: tasks.get(taskId)?.key ?? null,
        message: text,
      })),
    };
  }

  /** The presets a project uses now, with what each is doing. */
  private agents(project: ProjectRecord, tasks: Task[], list: Preset[]): AgentStatus[] {
    const now = this.deps.now();
    const presets = new Map(list.map((p) => [p.name, p]));
    const agents = new Map<string | null, AgentStatus>();
    const agent = (preset: string | null) => {
      const hold = (preset !== null && presets.get(preset)?.hold) || null;
      const found = agents.get(preset) ?? { preset, hold: hold && Date.parse(hold.until) > now ? hold : null, working: [] };
      agents.set(preset, found);
      return found;
    };
    agent(project.defaultDeveloperPreset);
    agent(project.defaultReviewerPreset);
    for (const task of tasks) {
      if (task.parentId || !["todo", "in_progress", "in_review"].includes(task.status)) continue;
      if (task.developerPreset) agent(task.developerPreset);
      if (task.reviewerPreset) agent(task.reviewerPreset);
    }
    for (const task of tasks) {
      if (this.observed.get(task.id)?.state !== "working") continue;
      const used = task.execution?.attachment?.preset;
      agent((used && presetOf(used, list)?.name) ?? used?.name ?? null).working.push(task.key);
    }
    return [...agents.values()];
  }

  private waitsToResume(task: Task): boolean {
    const attachment = task.execution?.attachment;
    if (task.parentId || !wantedRole(task) || task.attention) return false;
    if (!attachment || !holdsTask(task)) return true;
    return !attachment.adopted && !attachment.awaiting && (attachment.provisioned !== false || !!attachment.parked);
  }

  /** `about` is what the error is of, where a task can have several. */
  private setError(projectId: string, source: ErrorSource, taskId: string, text: string, about = taskId): void {
    const errors = this.errors.get(projectId) ?? new Map<string, { taskId: string; text: string }>();
    const at = `${source}:${about}`;
    if (this.logged.get(at) !== text) console.error(`Waypoint engine: ${taskId}: ${text}`);
    this.logged.set(at, text);
    errors.set(at, { taskId, text });
    this.errors.set(projectId, errors);
  }

  private clearErrors(projectId: string, source: ErrorSource, about?: string): void {
    const errors = this.errors.get(projectId);
    for (const at of errors?.keys() ?? []) {
      if (about ? at === `${source}:${about}` : at.startsWith(`${source}:`)) errors!.delete(at);
    }
  }
}
