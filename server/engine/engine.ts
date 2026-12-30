// Carries out what the engine rules decide: observe, decide, act (spec 8). No rules live here.
import {
  assignAgent,
  decide,
  escalate,
  isActive,
  markPrompted,
  markProvisioned,
  permissionAnswered,
  reattachDeveloper,
  reconcileReview,
  recordCutOff,
  recordFailure,
  setPullRequest,
  startTask,
  stopRun,
  type Action,
  type Assignment,
  type Observation,
  type PermissionRequest,
} from "../../shared/core/engine";
import type { AgentRuntime, Forge, PullRequest, Workspaces } from "../../shared/core/engine-ports";
import { requestInput, requestReview, submitReview } from "../../shared/core/agents";
import { holdsTask, wantedRole } from "../../shared/core/lifecycle";
import type { Actor, Attachment, Finding, FindingResponse, Role, Task, Verdict } from "../../shared/core/model";
import { compareReady, readyTasks } from "../../shared/core/ordering";
import type { PendingEffect, ProjectRecord } from "../../shared/core/ports";
import { developerPrompt, nudgePrompt, resumePrompt, reviewerPrompt } from "../../shared/core/prompts";
import { pullRequestEvent } from "../../shared/core/pull-requests";
import type { Command, Service } from "../../shared/core/service";
import type { EngineStatus } from "../../shared/views";

export const MAX_AGENTS_PER_HOST = 4;
const PR_POLL_MS = 30_000;
const CHECK_FORGE_MS = 60_000;
const ARCHIVE_RETRIES = [60_000, 300_000, 900_000];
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

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class Engine {
  private observed = new Map<string, Observation>();
  /** Of the agents on tasks that need input. */
  private readonly lastSaid = new Map<string, string>();
  private readonly idleSince = new Map<string, number>();
  /** By project, then by `source:taskId`. */
  private readonly errors = new Map<string, Map<string, string>>();
  private readonly prStates = new Map<string, PullRequest["state"]>();
  private readonly archiveTries = new Map<number, { count: number; after: number }>();
  /** So that a failure repeated every pass is logged once. */
  private readonly logged = new Map<string, string>();
  private readonly forgeChecked = new Map<string, { at: number; problem: string | null }>();
  private lastPrPoll = 0;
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

  /** Resolves when no pass is running. */
  async idle(): Promise<void> {
    this.again = false;
    await this.current?.catch(() => undefined);
  }

  private async pass(): Promise<void> {
    const { service } = this.deps;
    await this.runEffects();
    await this.pollPullRequests();
    await this.observe();

    let hostActive = service
      .listProjects()
      .flatMap((p) => service.listTasks(p.id))
      .filter((t) => isActive(t, this.observed.get(t.id))).length;

    for (const project of service.listProjects()) {
      const tasks = new Map(service.listTasks(project.id).map((t) => [t.id, t]));
      const active = [...tasks.values()].filter((t) => isActive(t, this.observed.get(t.id))).length;
      const free = Math.max(0, Math.min(project.settings.maxAgents - active, MAX_AGENTS_PER_HOST - hostActive));
      // What is still wrong is reported again below.
      this.clearErrors(project.id, "action");
      const actions = decide({ project, tasks, observed: this.observed, now: this.deps.now(), free });
      for (const action of actions) {
        if (["start", "resume", "review", "rework"].includes(action.type)) hostActive += 1;
        // The state may have changed while an earlier action was awaiting.
        const fresh = service.listProjects().find((p) => p.id === project.id);
        if (!fresh) break;
        try {
          await this.perform(fresh, action);
        } catch (error) {
          this.setError(project.id, "action", action.taskId, message(error));
        }
      }
    }
    this.lastTick = this.deps.now();
  }

  private async observe(): Promise<void> {
    const { service, runtime, now } = this.deps;
    const next = new Map<string, Observation>();
    const changed: [string, string][] = [];
    for (const project of service.listProjects()) {
      for (const task of service.listTasks(project.id)) {
        const attachment = task.execution?.attachment;
        // One still being created is left alone, unless the task has moved past it.
        if (!attachment || (attachment.provisioned === false && holdsTask(task))) continue;
        try {
          const seen = await runtime.observe(attachment.session);
          this.clearErrors(project.id, "observe", task.id);
          let idleSince: number | null = null;
          if (seen.state === "idle" || seen.state === "error") {
            idleSince = this.idleSince.get(attachment.session) ?? now();
            this.idleSince.set(attachment.session, idleSince);
          } else this.idleSince.delete(attachment.session);
          next.set(task.id, { ...seen, idleSince });
          if (task.attention) {
            const said = await runtime.lastActivity(attachment.session).catch(() => null);
            if (said && said !== this.lastSaid.get(task.id)) changed.push([project.id, task.id]);
            if (said) this.lastSaid.set(task.id, said);
          } else this.lastSaid.delete(task.id);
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
    // The phase shown depends on who is working.
    for (const [projectId, taskId] of changed) service.notify(projectId, [taskId]);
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

    switch (action.type) {
      case "start": {
        if (task.status !== "todo" || project.automation !== "running") return;
        const assignment = await this.assignment(project, task);
        this.run(project.id, (s, c) => startTask(s, c, id, assignment));
        return this.provision(project, id);
      }
      case "resume": {
        if (!attachment) return this.hire(project, task, "developer");
        await this.requireForge(project);
        const text = resumePrompt(task, service.comments(id), attachment.role);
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
          return this.fail(project.id, id, "agent", message(error));
        }
        return this.run(project.id, (s, c) => recordCutOff(s, c, id));
      case "reconcile":
        return this.run(project.id, (s, c) => reconcileReview(s, c, id));
      case "await_merge":
        return this.run(project.id, (s, c) =>
          escalate(s, c, id, "awaiting_merge", "Approved. Automatic merging is not built yet: merge the PR."),
        );
      case "nudge":
        return this.prompt(project, id, "nudge", nudgePrompt(task, (attachment?.nudges ?? 0) > 0, attachment?.role));
      case "provision":
        return this.provision(project, id);
      case "no_report":
        return this.run(project.id, (s, c) =>
          escalate(s, c, id, "no_report", "The agent stopped without reporting, even after reminders"),
        );
      case "stalled":
        if (attachment) await runtime.cancel(attachment.session);
        return this.run(project.id, (s, c) =>
          escalate(s, c, id, "stalled", "The agent showed no activity for too long, so its turn was cancelled"),
        );
      case "crashed":
        return this.fail(project.id, id, "agent", seen?.error ?? "The agent session failed");
      case "lost":
        return this.replace(project, task);
      case "permission":
        return this.run(project.id, (s, c) =>
          escalate(s, c, id, "permission", `The agent asks for permission: ${seen?.permission?.title}`),
        );
      case "permission_cleared":
        return this.run(project.id, (s, c) => permissionAnswered(s, c, id));
    }
  }

  private fail(projectId: string, id: string, kind: "agent" | "lost", text: string): void {
    this.run(projectId, (s, c) => recordFailure(s, c, id, kind, text, Math.random() * 0.2));
  }

  private async prompt(project: ProjectRecord, id: string, kind: "resume" | "nudge", text: string) {
    const session = this.deps.service.getTask(id).execution!.attachment!.session;
    // Recorded first: if sending is interrupted, the idle agent is reminded later.
    this.run(project.id, (s, c) => markPrompted(s, c, id, kind));
    this.idleSince.delete(session);
    try {
      await this.deps.runtime.send(session, text);
    } catch (error) {
      this.fail(project.id, id, "agent", message(error));
    }
  }

  /** The session is gone. Try once with a new one, in the same workspace if that survived. */
  private async replace(project: ProjectRecord, task: Task): Promise<void> {
    const old = task.execution!.attachment!;
    const kept = await this.deps.workspaces.get(old.workspace);
    this.fail(project.id, task.id, "lost", kept ? "The agent session is gone" : "The workspace is gone");
    const now = this.deps.service.getTask(task.id);
    if (now.attention || project.automation !== "running") return;
    return this.hire(project, now, old.role);
  }

  /** A new agent for a role, in the task's workspace if it still has one. */
  private async hire(project: ProjectRecord, task: Task, role: Role): Promise<void> {
    const old = task.execution?.attachment;
    const assignment = await this.assignment(project, task, role);
    if (old && (await this.deps.workspaces.get(old.workspace))) assignment.workspace = old.workspace;
    this.run(project.id, (s, c) => assignAgent(s, c, task.id, assignment));
    return this.provision(project, task.id);
  }

  /** Back to the developer: the same agent if it is still there, otherwise a new one. */
  private async rework(project: ProjectRecord, task: Task): Promise<void> {
    const { runtime, workspaces, service } = this.deps;
    const workspace = task.execution!.attachment!.workspace;
    const previous = [...task.execution!.sessions].reverse().find((r) => r.role === "developer");
    const reusable =
      !!previous &&
      !!(await workspaces.get(workspace)) &&
      (await runtime.observe(previous.session)).state !== "missing";
    if (!reusable) return this.hire(project, task, "developer");
    await this.requireForge(project);
    this.run(project.id, (s, c) => reattachDeveloper(s, c, task.id, workspace));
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
    const name =
      role === "reviewer"
        ? (task.reviewerPreset ?? project.defaultReviewerPreset)
        : (task.developerPreset ?? project.defaultDeveloperPreset);
    const preset = this.deps.service.listPresets().find((p) => p.name === name);
    if (!preset) throw new Error(`There is no preset ${name}`);
    if (!preset.provider) throw new Error(`Choose a model for the preset ${name}`);
    await this.requireForge(project);
    return {
      role,
      session: this.deps.newSessionId(),
      workspace: this.deps.newWorkspaceId(),
      preset: {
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

  /** Makes the recorded workspace and session exist. Safe to repeat after any interruption. */
  private async provision(project: ProjectRecord, id: string): Promise<void> {
    const { service, runtime, workspaces, forge } = this.deps;
    const task = service.getTask(id);
    const attachment = task.execution?.attachment;
    if (!attachment || attachment.provisioned !== false) return;
    const preset = attachment.preset!;
    const branch = task.execution!.branch!;
    try {
      const repo = await this.repositoryOf(project);
      const base = project.settings.baseBranch || (await forge.defaultBranch(repo));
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
      const tasks = service.listTasks(project.id);
      const url = task.execution!.prUrl;
      const brief = {
        task,
        subtasks: tasks.filter((t) => t.parentId === id && t.status !== "cancelled"),
        comments: service.comments(id),
        base,
        branch,
        instructions: preset.prompt,
      };
      const prompt =
        attachment.role === "reviewer"
          ? reviewerPrompt({ ...brief, diff: url ? await forge.diff(repo, url) : "" })
          : developerPrompt(brief);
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
    if (now.attention || moved) await runtime.cancel(attachment.session);
  }

  private holds(id: string, attachment: Attachment): boolean {
    return this.deps.service.getTask(id).execution?.attachment?.session === attachment.session;
  }

  private async runEffects(): Promise<void> {
    const { service } = this.deps;
    for (const pending of service.pendingEffects()) {
      try {
        if (await this.runEffect(pending)) service.completeEffect(pending.id);
        this.clearErrors(pending.projectId, "effect", pending.effect.taskId);
      } catch (error) {
        this.setError(pending.projectId, "effect", pending.effect.taskId, message(error));
      }
    }
  }

  /** Returns whether the effect is finished with. */
  private async runEffect({ id, projectId, effect }: PendingEffect): Promise<boolean> {
    const { service, runtime, workspaces, forge, now } = this.deps;
    if (effect.type === "cancel_run") {
      await runtime.cancel(effect.session);
      return true;
    }
    const project = service.listProjects().find((p) => p.id === projectId);
    if (!project) return true;
    if (effect.type === "close_pr") {
      await forge.close(await this.repositoryOf(project), effect.prUrl);
      return true;
    }
    const task = service.listTasks(projectId).find((t) => t.id === effect.taskId);
    const tries = this.archiveTries.get(id);
    if (tries && now() < tries.after) return false;
    // Let the agent finish its turn first.
    const session = task?.execution?.sessions.at(-1)?.session;
    if (session && (await runtime.observe(session)).state === "working") return false;
    const refusal = await workspaces.archive(effect.workspace);
    if (!refusal) return true;
    const count = (tries?.count ?? 0) + 1;
    if (count > ARCHIVE_RETRIES.length) {
      this.setError(projectId, "cleanup", effect.taskId, `The workspace was left in place: ${refusal}`);
      return true;
    }
    this.archiveTries.set(id, { count, after: now() + ARCHIVE_RETRIES[count - 1] });
    return false;
  }

  private async pollPullRequests(): Promise<void> {
    const { service, forge, now } = this.deps;
    if (now() - this.lastPrPoll < PR_POLL_MS) return;
    this.lastPrPoll = now();
    for (const project of service.listProjects()) {
      for (const task of service.listTasks(project.id)) {
        const url = task.execution?.prUrl;
        if (!url || task.status === "done" || task.status === "cancelled" || task.status === "proposed") continue;
        try {
          const { state } = await forge.pullRequest(await this.repositoryOf(project), url);
          this.clearErrors(project.id, "pr", task.id);
          // Each change is acted on once, so a person can resolve a closed PR.
          if (this.prStates.get(url) === state) continue;
          if (state !== "open") {
            this.run(project.id, (s, c) => pullRequestEvent(s, c, task.id, state));
          }
          this.prStates.set(url, state);
        } catch (error) {
          this.setError(project.id, "pr", task.id, message(error));
        }
      }
    }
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
    this.deps.service.execute(projectId, { kind: "agent", session }, (s, c) =>
      requestReview(s, c, { id: task.id, summary, responses, branchPushed: true }),
    );
    return `${task.key} is in review. End your turn now.`;
  }

  async submitReview(session: string, verdict: Verdict, findings: Finding[]): Promise<string> {
    const { projectId, task } = this.taskOf(session);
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
  live(taskId: string): { permission: PermissionRequest | null; lastActivity: string | null } {
    return {
      permission: this.observed.get(taskId)?.permission ?? null,
      lastActivity: this.lastSaid.get(taskId) ?? null,
    };
  }

  start(projectId: string): void {
    this.deps.service.setAutomation({ kind: "person", name: "you" }, projectId, "running");
  }

  pause(projectId: string): void {
    this.deps.service.setAutomation({ kind: "person", name: "you" }, projectId, "paused");
  }

  /** Pauses and cancels what is running. */
  stop(projectId: string): void {
    this.pause(projectId);
    for (const task of this.deps.service.listTasks(projectId)) {
      if (this.observed.get(task.id)?.state === "working") {
        this.run(projectId, (s, c) => stopRun(s, c, task.id));
      }
    }
  }

  activeRole(taskId: string): Role | null {
    if (this.observed.get(taskId)?.state !== "working") return null;
    return this.deps.service.getTask(taskId).execution?.attachment?.role ?? null;
  }

  status(projectId: string): EngineStatus {
    const project = this.deps.service.getProject(projectId);
    const tasks = new Map(this.deps.service.listTasks(projectId).map((t) => [t.id, t]));
    const all = [...tasks.values()];
    const keys = (list: Task[]) => list.map((t) => t.key);
    return {
      automation: project.automation,
      activeAgents: all.filter((t) => isActive(t, this.observed.get(t.id))).length,
      maxAgents: Math.min(project.settings.maxAgents, MAX_AGENTS_PER_HOST),
      openTasks: all.filter((t) => !t.parentId && (t.status === "in_progress" || t.status === "in_review")).length,
      maxOpenTasks: project.settings.maxOpenTasks,
      working: keys(all.filter((t) => this.observed.get(t.id)?.state === "working")),
      // Unfinished work resumes before anything new starts.
      queue: keys([...all.filter((t) => this.waitsToResume(t)).sort(compareReady), ...readyTasks(tasks)]),
      lastTick: this.lastTick === null ? null : new Date(this.lastTick).toISOString(),
      errors: [...(this.errors.get(projectId) ?? [])].map(([at, text]) => ({
        key: tasks.get(at.slice(at.indexOf(":") + 1))?.key ?? null,
        message: text,
      })),
    };
  }

  private waitsToResume(task: Task): boolean {
    const attachment = task.execution?.attachment;
    if (task.parentId || !wantedRole(task) || task.attention) return false;
    if (!attachment || !holdsTask(task)) return true;
    return !attachment.adopted && !attachment.awaiting && attachment.provisioned !== false;
  }

  private setError(projectId: string, source: ErrorSource, taskId: string, text: string): void {
    const errors = this.errors.get(projectId) ?? new Map<string, string>();
    const at = `${source}:${taskId}`;
    if (this.logged.get(at) !== text) console.error(`Waypoint engine: ${taskId}: ${text}`);
    this.logged.set(at, text);
    errors.set(at, text);
    this.errors.set(projectId, errors);
  }

  private clearErrors(projectId: string, source: ErrorSource, taskId?: string): void {
    const errors = this.errors.get(projectId);
    for (const at of errors?.keys() ?? []) {
      if (taskId ? at === `${source}:${taskId}` : at.startsWith(`${source}:`)) errors!.delete(at);
    }
  }
}
