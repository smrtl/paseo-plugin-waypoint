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
import { NeedsPerson, Unreachable, type AgentRuntime, type Forge, type FormerWorkspace, type Git, type PrStatus, type PullRequest, type Workspaces } from "../../shared/core/engine-ports";
import { DomainError } from "../../shared/core/change";
import { requestInput, requestReview, submitReview } from "../../shared/core/agents";
import { holdsTask, isClosed, wantedRole } from "../../shared/core/lifecycle";
import { setStatus } from "../../shared/core/manual";
import type { Actor, Attachment, Finding, FindingResponse, PresetSnapshot, Role, Route, SessionRecord, Task, Verdict } from "../../shared/core/model";
import { waitingOn } from "../../shared/core/dependencies";
import { compareReady, readyTasks } from "../../shared/core/ordering";
import type { PendingEffect, Preset, PresetHold, ProjectRecord } from "../../shared/core/ports";
import { developerPrompt, nudgePrompt, resumePrompt, reviewerPrompt } from "../../shared/core/prompts";
import { needsPullRequest, prStatus, pullRequestEvent, pullRequestReopened, pullRequestReviewed, recordMergeTry, reviewAgain, reviewRequested, reviewsToTake, startMerge, unhandledReviews } from "../../shared/core/pull-requests";
import type { Command, Service } from "../../shared/core/service";
import type { AgentStatus, EngineStatus, MergeState, TaskHold } from "../../shared/views";
import { isAnswered, toReply } from "../../shared/core/questions";

const PR_POLL_MS = 30_000;
/** The longest wait before a pull request that cannot be read is tried again. */
const PR_RETRY_MS = 10 * 60_000;
/** How long a merge that was sent is waited for, looking at every pass, before it can be sent again. */
const MERGE_SENT_MS = 5 * 60_000;
const CHECK_FORGE_MS = 60_000;
/** How long a pass goes by what was last seen of a repository. Each look starts about ten processes. */
const REPO_MS = 60_000;
/** The waits before cleaning up is tried again, after which it is given up. */
const CLEANUP_RETRIES = [60_000, 300_000, 900_000];
/** How often to see whether a person has dealt with what was given up. */
const LEFT_MS = 5 * 60_000;
const ENGINE: Actor = { kind: "engine" };
type ErrorSource = "action" | "observe" | "effect" | "cleanup" | "pr" | "repository" | "check" | "review";
/** How long after a check could not be run it is tried again. */
const CHECK_RETRY_MS = 5 * 60_000;
/** How long a merge may be blocked for no known reason before a person is asked. */
const BLOCKED_MS = 30 * 60_000;
const UNREAD = "`gh` may not read the checks of this pull request, and GitHub does not allow the merge yet or says a check has not passed. Look at the pull request, and give the login on this machine access to checks.";
const BLOCKED =
  "GitHub does not allow the merge, though no check has failed. A required check may never have reported or gone stale, a conversation may be unresolved, a bot may still ask for changes, or the pull request may be a draft. Look at the pull request.";
const MERGE_SENT = "The merge has been sent already";
const CHECK_UNABLE = "Approved, but the check command cannot run";
/** What stands for the pull request of a branch that is merged without one. */
const BRANCH_REF = "branch:";

export interface EngineDeps {
  service: Service;
  runtime: AgentRuntime;
  workspaces: Workspaces;
  forge: Forge;
  git: Git;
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
  /** It failed for want of an answer, which says nothing about the pull request. */
  offline?: boolean;
}

/** What was last seen of a project's repository. */
interface Seen {
  detected: Route;
  /** The remote of the base branch, if there is one. */
  remote: string | null;
  /** The server it is on, or null for a path. */
  host: string | null;
  /** The base on the remote, as `remote/branch`. */
  tracked: string | null;
  base: string;
}

/** The project's check command, run on the commit of one approval. */
interface Checked {
  key: string;
  state: "running" | "passed" | "failed" | "unable";
  output: string;
  at: number;
  /** A failure was handed to the developer. */
  told?: boolean;
}

/** Tells effects apart for good: the id alone is given out again once the row is gone. */
const effectKey = (p: PendingEffect) => JSON.stringify([p.id, p.projectId, p.effect]);

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What puts an agent to work, and so waits while its preset is on hold. */
const WORK = new Set<Action["type"]>(["start", "resume", "review", "rework", "nudge", "provision", "lost"]);

/** What `decide` asks for only while an agent is free. */
const FILL = new Set<Action["type"]>(["resume", "review", "rework", "provision", "lost"]);

/** No workspace was made for its agent yet, or none is known. */
const unmade = (task: Task) => (task.execution?.attachment ? task.execution.attachment.provisioned === false : true);

/** Waits for a workspace to be made, and for a slot. */
const needsSpace = (task: Task) =>
  unmade(task) && (task.execution?.attachment ? !!task.execution.attachment.parked : task.status === "todo" || !!wantedRole(task));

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
  /** Approved tasks whose merge is blocked for no known reason, and since when, by task. */
  private readonly blocked = new Map<string, number>();
  /** Who was asked to look again, by task and login: in which review, and if it failed, when to try again. */
  private readonly askedAgain = new Map<string, Map<string, { since: string; after?: number }>>();
  /** What the last look at a task's pull request was for, as `lookKey`. Tasks may share a pull request. */
  private readonly looked = new Map<string, string>();
  /** Pull requests being merged right now, whose polls are not to be acted on. */
  private readonly merging = new Set<string>();
  /** Set on shutdown, after which storage may be closed at any time. */
  private closing = false;
  /** Effects that failed, by `effectKey`: how often, and when to try again. */
  private readonly tries = new Map<string, { count: number; after: number }>();
  /** Work on the forge under way, by `effectKey`. Passes do not wait for it, as for polls. */
  private readonly cleaning = new Map<string, Promise<void>>();
  /** Making an agent or sending to one, under way, by task. Paseo may take any time over it, so no pass waits. */
  private readonly busy = new Map<string, Promise<void>>();
  /** Tasks that were busy since the last observation began, of whose agents it may have seen what was before. */
  private unseen = new Set<string>();
  /** The last one in line to change each project's repository. */
  private readonly lines = new Map<string, Promise<unknown>>();
  /** Tasks whose workspace is being made, or looked for, by the project they are in. */
  private readonly making = new Map<string, string>();
  /** The automatic merges under way in each project. Passes do not wait for them either. */
  private readonly mergers = new Map<string, Promise<void>>();
  /** Effects given up, by `effectKey`, and when to look again whether they still matter. */
  private readonly left = new Map<string, { given: PendingEffect; after: number }>();
  private readonly repos = new Map<string, Seen>();
  /** When each project's repository was last looked at without trouble, and under which settings. */
  private readonly repoLooks = new Map<string, { key: string; at: number }>();
  /** By task. */
  private readonly checks = new Map<string, Checked>();
  private readonly checking = new Map<string, Promise<void>>();
  /** So that a failure repeated every pass is logged once. */
  private readonly logged = new Map<string, string>();
  private readonly forgeChecked = new Map<string, { at: number; problem: string | null }>();
  /** Tasks being started by hand right now. "Stop now" takes them out. */
  private readonly starting = new Set<string>();
  /** How often each project was stopped, to notice it after a wait. */
  private readonly stops = new Map<string, number>();
  /** Running projects that no agent was free for when last looked at. */
  private readonly full = new Set<string>();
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
   * For shutdown: resolves when no pass and no merge is running. The rest that runs beside a pass is
   * not waited for, as it may hang; none is started any more, and what runs leaves its results alone.
   * What was being made is recorded, and asked for again under the same name after the next start.
   */
  async idle(): Promise<void> {
    this.closing = true;
    this.again = false;
    await this.current?.catch(() => undefined);
    await Promise.all(this.mergers.values());
  }

  /** Resolves when nothing that passes do not wait for is running. */
  async polled(): Promise<void> {
    const beside = [this.polls, this.cleaning, this.checking, this.busy, this.mergers];
    while (beside.some((running) => running.size)) {
      await Promise.all(beside.flatMap((running) => [...running.values()]));
    }
  }

  /** Does work with a task's agent without the pass waiting for it, after what is under way for it already. */
  private launch(projectId: string, taskId: string, work: () => Promise<void>): void {
    if (this.closing) return;
    const before = this.busy.get(taskId);
    const running = (async () => {
      await before;
      if (!this.closing) await work();
    })()
      .catch((error) => {
        if (!this.closing) this.setError(projectId, "action", taskId, message(error));
      })
      .finally(() => {
        if (this.busy.get(taskId) === running) this.busy.delete(taskId);
      });
    this.busy.set(taskId, running);
    this.unseen.add(taskId);
  }

  /** Lets one at a time change a project's repository, as git locks it. */
  private inLine<T>(projectId: string, work: () => Promise<T>): Promise<T> {
    const running = (this.lines.get(projectId) ?? Promise.resolve()).then(work);
    this.lines.set(projectId, running.catch(() => undefined));
    return running;
  }

  private async pass(): Promise<void> {
    const { service } = this.deps;
    this.releasePresets();
    await this.lookAtRepositories();
    await this.runEffects();
    this.pollPullRequests();
    await this.observe();
    await this.runChecks();
    this.watchBlocked();
    this.mergeApproved();
    this.waitForPeople();

    for (const project of service.listProjects()) {
      // What is still wrong is reported again below.
      this.clearErrors(project.id, "action");
      // A task no agent can be hired for gives its slot to the next one, which takes another round.
      const skip = new Set<string>();
      while (await this.act(project.id, skip));
    }
    this.lastTick = this.deps.now();
  }

  /** How a project's work reaches the base branch. A pull request where nothing says otherwise. */
  private route(project: ProjectRecord): Route {
    const set = project.settings.forge;
    return set !== "auto" ? set : (this.repos.get(project.id)?.detected ?? "github");
  }

  /** A task with a pull request keeps to it, for as long as there is a remote. */
  private routeOf(project: ProjectRecord, task: Task): Route {
    const route = this.route(project);
    return route !== "local" && task.execution?.prUrl ? "github" : route;
  }

  /** Whether a task's branch is reviewed and merged as it is, without a pull request. */
  direct(project: ProjectRecord, task: Task): boolean {
    return this.routeOf(project, task) !== "github";
  }

  /** The remote that work goes to without pull requests. Null when it stays on this machine. */
  private remoteOf(project: ProjectRecord): string | null {
    if (this.route(project) !== "remote") return null;
    const remote = this.repos.get(project.id)?.remote;
    if (!remote) throw new Error("The repository has no remote. Add one, or change the project setting");
    return remote;
  }

  /**
   * A server that was only guessed to take no pull requests is not pushed to on Waypoint's own
   * account: a GitHub server `gh` has no login for looks just the same. Choosing how work is
   * merged, or merging there once by hand, settles it.
   */
  private unsettled(project: ProjectRecord): string | null {
    const host = this.repos.get(project.id)?.host;
    if (project.settings.forge !== "auto" || this.route(project) !== "remote" || !host) return null;
    const pushed = this.deps.service.listTasks(project.id).some((t) => t.execution?.pushedTo === host);
    return pushed ? null : host;
  }

  /** What stands for the task's pull request, real or not. Null if there is nothing to merge yet. */
  private refOf(project: ProjectRecord, task: Task): string | null {
    const execution = task.execution;
    if (!this.direct(project, task)) return execution?.prUrl ?? null;
    return execution?.branch ? `${BRANCH_REF}${task.id}` : null;
  }

  /** The settings that what is seen of a repository depends on. */
  private repoKey(project: ProjectRecord): string {
    return JSON.stringify([project.paseoProjectId, project.settings.baseBranch, project.settings.forge]);
  }

  private async lookAtRepository(project: ProjectRecord): Promise<void> {
    try {
      const { git } = this.deps;
      const repo = await this.repositoryOf(project);
      const remote = await git.remote(repo, project.settings.baseBranch, project.settings.forge === "auto");
      let detected: Route = !remote ? "local" : remote.github ? "github" : "remote";
      // A host that pull requests were recorded on is a forge, even if `gh` has no login for it now.
      const onHost = (url: string | null) => !!url && !!remote?.host && url.startsWith(`https://${remote.host}/`);
      if (detected === "remote") {
        const known = this.deps.service
          .listTasks(project.id)
          .some((t) => onHost(t.execution?.prUrl ?? null) || t.execution?.previousPrs.some(onHost));
        if (known) detected = "github";
      }
      const set = project.settings.forge;
      const route = set === "auto" ? detected : set;
      let base = project.settings.baseBranch;
      // Only to be shown, and only needed where Waypoint merges itself.
      if (!base && route !== "github") {
        const from = route === "remote" ? (remote?.name ?? null) : null;
        base = await git.defaultBranch(repo, from).catch(() => "");
      }
      const tracked = remote && base ? await git.tracked(repo, base, remote.name) : null;
      this.repos.set(project.id, { detected, remote: remote?.name ?? null, host: remote?.host ?? null, base, tracked });
      // A remote that is missing is looked for again at once, as adding it is what a person is asked to do.
      if (remote || route === "local") this.repoLooks.set(project.id, { key: this.repoKey(project), at: this.deps.now() });
      else this.repoLooks.delete(project.id);
      this.clearErrors(project.id, "repository", project.id);
    } catch (error) {
      this.repoLooks.delete(project.id);
      // What was seen before still holds. Without that, this is reported by what needs the repository.
      if (this.repos.has(project.id)) this.setError(project.id, "repository", project.id, message(error));
    }
  }

  private async lookAtRepositories(): Promise<void> {
    const { service, now } = this.deps;
    for (const project of service.listProjects()) {
      const last = this.repoLooks.get(project.id);
      if (!last || last.key !== this.repoKey(project) || now() - last.at >= REPO_MS) await this.lookAtRepository(project);
      // A review without a pull request cannot go on in a project that now wants them.
      if (project.automation !== "running" || !this.repos.has(project.id) || this.route(project) !== "github") continue;
      for (const task of service.listTasks(project.id)) {
        if (task.status !== "in_review" || task.execution?.prUrl || !task.execution?.currentReview) continue;
        this.run(project.id, (s, c) => needsPullRequest(s, c, task.id));
      }
    }
  }

  /** The pull request of a task, or what stands for it. */
  private async read(project: ProjectRecord, task: Task, repo: string): Promise<PullRequest> {
    if (!this.direct(project, task)) return this.deps.forge.pullRequest(repo, task.execution!.prUrl!);
    const branch = task.execution!.branch!;
    const review = task.execution!.currentReview;
    const tries = review?.mergeTries;
    const state = await this.deps.git.state(repo, {
      base: await this.baseOf(project, repo),
      branch,
      remote: this.remoteOf(project),
      head: review?.head,
      made: tries && review.mergeSha ? { sha: review.mergeSha, commits: tries.map((t) => t.commit) } : undefined,
    });
    return {
      url: `${BRANCH_REF}${task.id}`,
      state: state.merged ? "merged" : "open",
      head: branch,
      sha: state.sha,
      conflict: state.conflict,
      checks: "passed",
      failing: [],
      blocked: false,
      behind: false,
      checksUnread: false,
      checkCounts: { passed: 0, failed: 0, running: 0, skipped: 0 },
      review: null,
      needsReview: false,
      changesRequested: [],
      reviewRequests: [],
      mergedAs: state.mergedAs,
    };
  }

  // The project's check command

  private checkKey(project: ProjectRecord, task: Task): string | null {
    const review = task.execution?.currentReview;
    const command = project.settings.checkCommand.trim();
    return command && review?.head ? JSON.stringify([review.head, command, review.requestedAt]) : null;
  }

  /** Whether an approval still waits for the project's check to pass. */
  awaitingCheck(project: ProjectRecord, task: Task): boolean {
    const key = this.approved(task) ? this.checkKey(project, task) : null;
    if (!key) return false;
    const found = this.checks.get(task.id);
    return found?.key !== key || found.state !== "passed";
  }

  /** Whether the check could not be run on this approval. */
  private unchecked(project: ProjectRecord, task: Task): boolean {
    const key = this.checkKey(project, task);
    const found = this.checks.get(task.id);
    return !!key && found?.key === key && found.state === "unable";
  }

  /** The pull request with what the project's own check says added to it. */
  private withCheck(project: ProjectRecord, task: Task, pr: PullRequest): PullRequest {
    if (!project.settings.checkCommand.trim() || pr.state !== "open") return pr;
    const found = this.checks.get(task.id);
    const state = found && found.key === this.checkKey(project, task) ? found.state : "running";
    if (state === "passed") return pr;
    if (state === "failed") return { ...pr, checks: "failed", failing: [...pr.failing, "check command"] };
    return pr.checks === "failed" ? pr : { ...pr, checks: "pending" };
  }

  /** Runs the check on what is approved, and hands a failure to the developer. Passes do not wait. */
  private async runChecks(): Promise<void> {
    const { service, now } = this.deps;
    for (const project of service.listProjects()) {
      for (const task of service.listTasks(project.id)) {
        const key = this.approved(task) ? this.checkKey(project, task) : null;
        if (!key || this.reviewing(task)) {
          if (!key) this.clearErrors(project.id, "check", task.id);
          continue;
        }
        if (task.attention && !["awaiting_merge", "merge_failed"].includes(task.attention.reason)) continue;
        const found = this.checks.get(task.id);
        let told = false;
        if (found?.key === key) {
          if (found.state === "failed" && !found.told && !this.closing) {
            found.told = true;
            const text = `The check command \`${project.settings.checkCommand.trim()}\` failed. Fix the cause and commit.\n\n${found.output}`;
            this.run(project.id, (s, c) => pullRequestEvent(s, c, task.id, "checks_failed", [], { text }));
          }
          if (found.state !== "unable") continue;
          // Nothing else would say that this approval is going nowhere.
          // Whether an approval is missing is not known yet, as after a restart.
          if (!found.told && !task.attention && this.approvalUnknown(project, task)) continue;
          // Nor is a person needed while an approval is missing on the forge. It is tried now and then.
          if (!found.told && !task.attention && this.pullRequestToApprove(project, task)) {
            if (now() - found.at < CHECK_RETRY_MS) continue;
          } else if (!found.told && !task.attention) {
            found.told = true;
            const reason = this.merges(project) ? "merge_failed" : "awaiting_merge";
            const text = `${CHECK_UNABLE}: ${found.output}. Merge now merges without it.`;
            this.run(project.id, (s, c) => escalate(s, c, task.id, reason, text));
            continue;
          }
          // Cleared by a person, it is tried again at once.
          if (task.attention && now() - found.at < CHECK_RETRY_MS) continue;
          told = !!found.told && !!task.attention;
        }
        if (this.closing || this.checking.has(task.id)) continue;
        const checked: Checked = { key, state: "running", output: "", at: now(), told };
        this.checks.set(task.id, checked);
        const running = this.check(project, task)
          .then(({ passed, output }) => {
            if (this.closing) return;
            // What was asked of a person because it could not run no longer holds.
            if (passed && checked.told && !this.closing) this.run(project.id, (s, c) => dropMergeFlag(s, c, task.id));
            Object.assign(checked, { state: passed ? "passed" : "failed", output, at: now(), told: false });
            this.clearErrors(project.id, "check", task.id);
          })
          .catch(async (error) => {
            if (this.closing) return;
            // A check that finds another commit than was approved is no reason to go without one.
            if (await this.reviewAgainIfMoved(project, task).catch(() => false)) return;
            Object.assign(checked, { state: "unable", output: message(error), at: now() });
            this.setError(project.id, "check", task.id, `The check command cannot run: ${message(error)}`);
          })
          .finally(() => {
            this.checking.delete(task.id);
            if (!this.closing) service.notify(project.id, [task.id]);
          });
        this.checking.set(task.id, running);
      }
    }
  }

  /** Sends an approval back to review if the branch has moved on from the commit approved. */
  private async reviewAgainIfMoved(project: ProjectRecord, task: Task): Promise<boolean> {
    const url = this.refOf(project, task);
    const pr = await this.read(project, task, await this.repositoryOf(project));
    const now = this.deps.service.getTask(task.id);
    const head = now.execution?.currentReview?.head;
    if (this.closing || !this.approved(now) || this.refOf(project, now) !== url) return false;
    if (!head || pr.state !== "open" || pr.sha === head) return false;
    this.run(project.id, (s, c) => reviewAgain(s, c, task.id, pr.sha));
    return true;
  }

  private async check(project: ProjectRecord, task: Task): Promise<{ passed: boolean; output: string }> {
    const execution = task.execution!;
    const id = execution.attachment?.workspace ?? execution.sessions.at(-1)?.workspace;
    const directory = id ? (await this.deps.workspaces.get(id))?.directory : null;
    if (!directory) throw new Error("The workspace is gone");
    return this.deps.git.check(directory, project.settings.checkCommand.trim(), execution.currentReview!.head!);
  }

  /** Does what the rules ask for, except on tasks in `skip`, and adds those it dealt with. */
  private async act(projectId: string, skip: Set<string>): Promise<boolean> {
    const { service } = this.deps;
    const project = this.projectNow(projectId);
    if (!project) return false;
    const tasks = service.listTasks(projectId);
    const presets = service.listPresets();
    const { free } = this.slots(project);
    // What can be run by hand depends on it, and agents of other projects count as well.
    const full = project.automation === "running" && !free;
    if (full !== this.full.has(projectId)) {
      if (full) this.full.add(projectId);
      else this.full.delete(projectId);
      service.notify(projectId, []);
    }
    const actions = decide({
      project,
      tasks: new Map(tasks.map((t) => [t.id, t])),
      held: new Set(tasks.filter((t) => this.presetHold(project, t, presets)).map((t) => t.id)),
      observed: this.observed,
      now: this.deps.now(),
      free,
      skip: new Set([...skip, ...this.unseen, ...(this.isMaking(projectId) ? tasks.filter(needsSpace).map((t) => t.id) : [])]),
      outside: new Set(tasks.filter((t) => this.awaitingApproval(project, t)).map((t) => t.id)),
    });
    let freed = false;
    for (const action of actions) {
      skip.add(action.taskId);
      // A person is starting it, and a second agent must not be started beside theirs.
      if (this.starting.has(action.taskId) && WORK.has(action.type)) continue;
      if (this.busy.has(action.taskId)) continue;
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
      // Workspaces are made one at a time. One that waited in line for that would hold a slot and run nothing.
      if (decided && WORK.has(action.type) && unmade(decided) && this.isMaking(projectId)) continue;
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
    const blocked =
      role === "reviewer" && !this.refOf(project, task)
        ? `There is no ${this.direct(project, task) ? "branch" : "pull request"} to review`
        : null;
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

  /** Whether an agent that is being made is still to be started. Not once its model has reached a usage limit, unless a person insists. */
  private mayStart(projectId: string, before: Task, role: Role): boolean {
    if (this.closing || !this.stillWants(projectId, before, role)) return false;
    const { service } = this.deps;
    return this.starting.has(before.id) || !this.presetHold(service.getProject(projectId), service.getTask(before.id));
  }

  private isMaking(projectId: string): boolean {
    return [...this.making.values()].includes(projectId);
  }

  private async observe(): Promise<void> {
    const { service, runtime, now } = this.deps;
    this.unseen = new Set(this.busy.keys());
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
        const route = this.routeOf(project, task);
        const text = resumePrompt(service.getTask(id), service.comments(id), attachment.role, base, route, this.compareWith(project, task, base));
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
      case "reconcile": {
        const direct = this.direct(project, task);
        return this.run(project.id, (s, c) => reconcileReview(s, c, id, direct));
      }
      case "await_merge": {
        // Not ready until the check has passed. One that fails or cannot run is seen to apart.
        if (this.awaitingCheck(project, task)) return;
        // Nor while it is being merged.
        if (this.merging.has(this.refOf(project, task) ?? "")) return;
        // Nor while someone has yet to approve it on the forge.
        if (this.pullRequestToApprove(project, task) || this.approvalUnknown(project, task)) return;
        const ask = this.direct(project, task) ? "Approved. Merge it." : "Approved. Merge the PR.";
        return this.run(project.id, (s, c) => escalate(s, c, id, "awaiting_merge", ask));
      }
      case "nudge":
        if (!attachment || !wants(attachment.role)) return;
        return this.prompt(project, id, "nudge", nudgePrompt(task, attachment.nudges > 0, attachment.role, this.routeOf(project, task)));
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
    // The repository may have changed under it, so the next try goes by a fresh look.
    this.repoLooks.delete(projectId);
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
    if (now.attention || !this.holds(projectId, task.id, attachment) || !now.execution!.attachment!.awaiting) return;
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

  /** Gives a task's agent something to do. Returns before it is sent. */
  private prompt(project: ProjectRecord, id: string, kind: "resume" | "nudge", text: string): void {
    // The task may have lost its agent while this action was on its way.
    const session = this.deps.service.getTask(id).execution?.attachment?.session;
    if (!session) return;
    // Recorded first: if sending is interrupted, the idle agent is reminded later.
    this.run(project.id, (s, c) => markPrompted(s, c, id, kind));
    this.idleSince.delete(session);
    const stops = this.stops.get(project.id);
    const sending = this.deps.service.getTask(id);
    this.launch(project.id, id, async () => {
      try {
        await this.deps.runtime.send(session, text);
      } catch (error) {
        if (this.closing || this.movedOn(project.id, sending)) return;
        return this.fail(project.id, id, "agent", message(error));
      }
      // It may have been seen idle while this was on its way.
      this.idleSince.delete(session);
      if (this.stops.get(project.id) !== stops) await this.deps.runtime.cancel(session);
    });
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
    return this.hire(project, now, old.role, old.byHand);
  }

  /** A new agent for a role, in the task's workspace if it still has one. */
  private async hire(project: ProjectRecord, task: Task, role: Role, byHand = false): Promise<void> {
    const old = task.execution?.attachment;
    const assignment = await this.assignment(project, task, role);
    if (old && (await this.deps.workspaces.get(old.workspace))) assignment.workspace = old.workspace;
    if (!this.stillWants(project.id, task, role)) return;
    // The agent before this one may have been on another preset. A person who presses Run insists.
    const hold = this.deps.service.listPresets().find((p) => p.id === assignment.preset.id)?.hold;
    if (hold && Date.parse(hold.until) > this.deps.now() && !this.starting.has(task.id)) return;
    this.run(project.id, (s, c) => assignAgent(s, c, task.id, assignment));
    if (byHand) this.run(project.id, (s, c) => markByHand(s, c, task.id, true));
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
    const route = this.routeOf(project, now);
    return this.prompt(project, task.id, "resume", resumePrompt(now, service.comments(task.id), "developer", undefined, route));
  }

  private async requireForge(project: ProjectRecord): Promise<void> {
    const repo = await this.repositoryOf(project);
    if (this.route(project) !== "github") return void this.remoteOf(project);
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
    if (project.settings.baseBranch) return project.settings.baseBranch;
    if (this.route(project) === "github") return this.deps.forge.defaultBranch(repo);
    return this.deps.git.defaultBranch(repo, this.remoteOf(project));
  }

  /** The ref a reviewer compares with: the base as the branch was taken from it. */
  private compareWith(project: ProjectRecord, task: Task, base: string | undefined): string | undefined {
    if (!base) return undefined;
    if (this.routeOf(project, task) === "github") return `origin/${base}`;
    const remote = this.remoteOf(project);
    if (!remote) return base;
    const seen = this.repos.get(project.id);
    return seen?.tracked && seen.base === base ? seen.tracked : `${remote}/${base}`;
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
    const direct = this.direct(project, task);
    if (!direct && !url) throw new Error("There is no pull request to review");
    let sha: string;
    if (direct) {
      const found = await this.read(project, task, repo);
      if (found.state === "merged") throw new Error("There is nothing to review: the base branch has all of it");
      sha = found.sha;
    } else ({ sha } = await forge.pullRequest(repo, url!));
    const now = service.getTask(task.id);
    const same =
      now.execution?.prUrl === url &&
      now.execution.currentReview?.requestedAt === review?.requestedAt &&
      now.execution.currentReview?.round === review?.round;
    if (!same || !this.stillWants(project.id, task, "reviewer")) return null;
    this.run(project.id, (s, c) => recordReviewHead(s, c, task.id, sha));
    return service.getTask(task.id).execution!.currentReview?.head ?? null;
  }

  /** Makes the recorded workspace and session exist. Returns before they do. */
  private provision(project: ProjectRecord, id: string): void {
    if (this.deps.service.getTask(id).execution?.attachment?.provisioned !== false) return;
    this.run(project.id, (s, c) => unpark(s, c, id));
    const stops = this.stops.get(project.id);
    this.making.set(id, project.id);
    this.launch(project.id, id, () => this.create(project.id, id, stops).finally(() => this.making.delete(id)));
  }

  /** Safe to repeat after any interruption. `stops` is how often the project was stopped when this was decided. */
  private async create(projectId: string, id: string, stops: number | undefined): Promise<void> {
    const { service, runtime } = this.deps;
    const project = this.projectNow(projectId);
    const task = service.listTasks(projectId).find((t) => t.id === id);
    const attachment = task?.execution?.attachment;
    if (!project || !task || !attachment || attachment.provisioned !== false) return;
    const preset = attachment.preset!;
    const branch = task.execution!.branch!;
    try {
      // The last workspace of a task that was taken up again may be on its way out, and still have the branch.
      const leaving = service.pendingEffects().filter((p) => p.effect.type === "archive_workspace" && p.effect.taskId === id);
      await Promise.all(leaving.map((p) => this.cleaning.get(effectKey(p))));
      const repo = await this.repositoryOf(project);
      const base = await this.baseOf(project, repo);
      // A reviewer changes nothing about the workspace it is given.
      const given = attachment.role === "reviewer" && (await this.deps.workspaces.get(attachment.workspace));
      if (!given && !(await this.inLine(projectId, () => this.makeWorkspace(project, task, repo, base)))) return;
      this.making.delete(id);
      const commit = attachment.role === "reviewer" ? await this.commitUnderReview(project, task, repo) : undefined;
      // Left for a later pass to decide again.
      if (commit === null || this.closing) return;
      const tasks = service.listTasks(projectId);
      const brief = {
        task,
        subtasks: tasks.filter((t) => t.parentId === id && t.status !== "cancelled"),
        comments: service.comments(id),
        base,
        branch,
        instructions: preset.prompt,
        setupNotice: project.settings.setupNotice,
        route: this.routeOf(project, task),
        compare: this.compareWith(project, task, base),
      };
      const prompt = commit ? reviewerPrompt({ ...brief, commit }) : developerPrompt(brief);
      // Left to be created later, if the task still needs it then.
      if (!this.mayStart(projectId, task, attachment.role)) return;
      await runtime.start({
        session: attachment.session,
        workspace: attachment.workspace,
        title: `${task.key} ${attachment.role}`,
        preset,
        labels: { "waypoint.task": task.key, "waypoint.role": attachment.role },
        prompt,
      });
    } catch (error) {
      // Nor is it a failure of a task that was moved on meanwhile.
      if (this.closing || !this.holds(projectId, id, attachment) || wantedRole(service.getTask(id)) !== attachment.role) return;
      if (error instanceof NeedsPerson) {
        this.run(projectId, (s, c) => escalate(s, c, id, "other", message(error)));
      } else this.fail(projectId, id, "agent", message(error));
      return;
    }
    if (this.closing) return;
    if (!this.holds(projectId, id, attachment)) {
      // Someone released the task meanwhile; do not leave an agent running for nobody.
      await runtime.cancel(attachment.session);
      return;
    }
    this.run(projectId, (s, c) => markProvisioned(s, c, id));
    // Cancel one the task moved past, but not one that has already reported.
    const now = service.getTask(id);
    const moved = wantedRole(now) !== attachment.role && !now.execution!.attachment!.reportedAt;
    const stopped = this.stops.get(projectId) !== stops;
    if (stopped) this.run(projectId, (s, c) => stopRun(s, c, id));
    else if (now.attention || moved) await runtime.cancel(attachment.session);
  }

  /** Makes the recorded workspace exist, on the task's branch. False if the task no longer wants it. */
  private async makeWorkspace(project: ProjectRecord, task: Task, repo: string, base: string): Promise<boolean> {
    const { workspaces, forge, git } = this.deps;
    const attachment = task.execution!.attachment!;
    const branch = task.execution!.branch!;
    // It may have waited in line for a while.
    const wanted = () => this.mayStart(project.id, task, attachment.role);
    if (!wanted()) return false;
    const developing = attachment.role === "developer";
    const kept = await workspaces.get(attachment.workspace);
    // It may have been a reviewer's, which can be on a branch of another name.
    const take = async (directory?: string) =>
      git.takeBranch(repo, branch, {
        former: await this.formerWorkspaces(task),
        directory,
        remote: this.repos.get(project.id)?.remote ?? null,
      });
    if (kept?.directory && developing) await take(kept.directory);
    if (kept) return true;
    // The branch is taken from the remote, which may have been added or removed just now.
    await this.lookAtRepository(project);
    const github = this.route(project) === "github";
    const remote = github ? null : this.remoteOf(project);
    const existing = github ? await forge.branchExists(repo, branch) : await git.branchExists(repo, branch, remote);
    if (!existing) await this.requirePublished(project, repo, base);
    // Paseo would otherwise make a branch of another name. A reviewer can do with that, and the
    // developer it hands back to may still have the branch.
    else if (developing) await take();
    const from = github ? await forge.startPoint(repo, base) : await git.startPoint(repo, base, remote);
    if (!wanted()) return false;
    await workspaces.create({
      id: attachment.workspace,
      projectId: project.paseoProjectId,
      branch,
      base: from,
      existing,
      title: `${task.key} ${task.title}`,
    });
    return true;
  }

  /** Where Waypoint's agents worked on a task before, as far as those workspaces are still there. */
  private async formerWorkspaces(task: Task): Promise<FormerWorkspace[]> {
    const { sessions, attachment } = task.execution!;
    const ids = new Set(sessions.flatMap((s) => (s.workspace && s.workspace !== attachment?.workspace ? [s.workspace] : [])));
    const found = await Promise.all(
      [...ids].map(async (id) => {
        const there = sessions.filter((s) => s.workspace === id);
        // An adopted agent's workspace is a person's own.
        if (there.some((s) => s.adopted)) return [];
        const directory = (await this.deps.workspaces.get(id))?.directory;
        return directory ? [{ directory, developer: there.some((s) => s.role === "developer") }] : [];
      }),
    );
    return found.flat();
  }

  /**
   * Work that was merged here and not pushed is missing from a branch taken from the remote, as
   * after a remote was added. Only what Waypoint merged is looked for: a person's own commits are
   * theirs to push when they like.
   */
  private async requirePublished(project: ProjectRecord, repo: string, base: string): Promise<void> {
    const remote = this.repos.get(project.id)?.remote;
    if (!remote || this.route(project) === "local") return;
    const merged = this.deps.service.listTasks(project.id).flatMap((t) => (t.execution?.mergedSha ? [t] : []));
    if (!merged.length) return;
    const commits = merged.map((t) => t.execution!.mergedSha!);
    const missing = await this.deps.git.unpublished(repo, base, remote, commits);
    if (!missing.length) return;
    const keys = merged.filter((t) => missing.includes(t.execution!.mergedSha!)).map((t) => t.key);
    throw new NeedsPerson(
      `${keys.join(", ")} was merged into ${base} here but is not on ${remote}. Push ${base} first, then press Retry`,
    );
  }

  private holds(projectId: string, id: string, attachment: Attachment): boolean {
    const task = this.deps.service.listTasks(projectId).find((t) => t.id === id);
    return task?.execution?.attachment?.session === attachment.session;
  }

  private async runEffects(): Promise<void> {
    const { service, now } = this.deps;
    const all = service.pendingEffects();
    this.forgetEffects(new Set(all.map(effectKey)));
    for (const pending of all) {
      const key = effectKey(pending);
      const tries = this.tries.get(key);
      if (tries && now() < tries.after) continue;
      const { type, taskId } = pending.effect;
      // What is under way for the task comes first, or it would undo this.
      if ((type === "cancel_run" || type === "archive_workspace") && this.busy.has(taskId)) continue;
      if (type === "cancel_run") await this.settle(pending);
      else this.beside(key, () => this.settle(pending));
    }
    for (const [key, { given, after }] of this.left) {
      if (now() >= after) this.beside(key, () => this.lookAgain(given));
    }
  }

  /** Cleans up, or does work on the forge, without the pass waiting for it, unless it is under way already. */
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
    if (effect.type !== "delete_branch") return false;
    if (this.route(project) === "github") return forge.onRemote(repo, effect.branch);
    return this.deps.git.branchExists(repo, effect.branch, null);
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
      const repo = await this.repositoryOf(project);
      // Branches that are merged without a pull request were never pushed.
      if (this.route(project) === "github") await forge.deleteBranch(repo, effect.branch, effect.head);
      else await this.deps.git.deleteBranch(repo, effect.branch, effect.head);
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
        // A branch without a pull request is only looked at once it is approved.
        const url = this.direct(project, task) && !this.approved(task) ? null : this.refOf(project, task);
        if (!url || task.status === "done" || task.status === "cancelled" || task.status === "proposed") {
          // Nothing tries this one any more, so a failure to read it is no longer news.
          this.clearErrors(project.id, "pr", task.id);
          continue;
        }
        // Looked at again at once when a verdict arrives.
        const verdict = task.execution!.currentReview?.verdict ?? "none";
        const last = this.prs.get(url);
        const sentAt = this.sent.get(url);
        if (sentAt !== undefined && !this.merging.has(url) && now() - sentAt >= MERGE_SENT_MS) this.unsend(project.id, task.id, url);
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
    for (const all of groups) {
      const urls = all.filter((url) => !url.startsWith(BRANCH_REF));
      for (const url of all.filter((u) => u.startsWith(BRANCH_REF))) {
        const task = service.listTasks(project.id).find((t) => `${BRANCH_REF}${t.id}` === url);
        try {
          if (task) found.set(url, await this.read(project, task, await this.repositoryOf(project)));
        } catch (error) {
          found.set(url, error as Error);
        }
        if (this.closing) return;
      }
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
    const texts = await this.readReviews(project, asked, found);
    if (this.closing || !this.projectNow(project.id)) return;
    // Settled for all before any is applied, as two tasks may share a pull request.
    const current = asked.filter(({ url }) => this.prs.get(url) === before.get(url) && !this.merging.has(url));
    for (const { taskId, url, verdict } of current) {
      // The answer took a while: the task may be finished, or have another pull request or a verdict.
      const task = service.listTasks(project.id).find((t) => t.id === taskId);
      if (!task || this.refOf(project, task) !== url || task.status === "done" || task.status === "cancelled") continue;
      if ((task.execution!.currentReview?.verdict ?? "none") !== verdict) {
        // What was asked before a verdict is not acted on for it. Forgotten, so it is asked again.
        this.prs.delete(url);
        continue;
      }
      try {
        const pr = found.get(url) ?? new Error("The pull request was not looked up");
        if (pr instanceof Error) throw pr;
        const said = pr.changesRequested.flatMap((r) => (texts.has(r.id) ? [{ ...r, text: texts.get(r.id)! }] : []));
        // Before the rest, so that what a person asked for is not held up by a conflict.
        if (pr.state === "open" && !this.sent.has(url) && reviewsToTake(task, said).length) {
          this.run(project.id, (s, c) => pullRequestReviewed(s, c, taskId, said));
        }
        this.see(project.id, taskId, pr, url, verdict);
      } catch (error) {
        this.unread(project.id, taskId, url, verdict, error);
      }
    }
  }

  /**
   * What the reviews say that send a task back, by review. A pull request whose reviews cannot be
   * read counts as not read at all, so that it is tried again and nothing is missed.
   */
  private async readReviews(project: ProjectRecord, asked: Asked[], found: Map<string, PullRequest | Error>): Promise<Map<string, string>> {
    const texts = new Map<string, string>();
    for (const { taskId, url } of asked) {
      const pr = found.get(url);
      const task = this.deps.service.listTasks(project.id).find((t) => t.id === taskId);
      if (!task || !pr || pr instanceof Error || pr.state !== "open") continue;
      const ids = reviewsToTake(task, pr.changesRequested).map((r) => r.id);
      if (!ids.length) continue;
      try {
        const read = await this.deps.forge.reviewTexts(await this.repositoryOf(project), url, ids, task.execution?.handledReviews ?? []);
        for (const [id, text] of read) texts.set(id, text);
      } catch (error) {
        found.set(url, error as Error);
      }
      if (this.closing) break;
    }
    return texts;
  }

  /** Records that a pull request could not be read, and when to try again. */
  private unread(projectId: string, taskId: string, url: string, verdict: string, error: unknown): void {
    const last = this.prs.get(url);
    // Longer after each failure, as trying again at once helps nobody, least of all at a rate
    // limit. A lost connection is different: it should be noticed soon after it is back.
    const retryIn =
      error instanceof Unreachable ? PR_POLL_MS : Math.min(last?.retryIn ? last.retryIn * 2 : PR_POLL_MS, PR_RETRY_MS);
    this.prs.set(url, { pr: last?.pr ?? null, at: this.deps.now(), verdict, retryIn, offline: error instanceof Unreachable });
    this.noteLook(taskId, url, verdict);
    this.setError(projectId, "pr", taskId, message(error));
  }

  private noteLook(taskId: string, url: string, verdict: string): void {
    const task = this.deps.service.getTask(taskId);
    // One that was for another verdict than the task has by now says nothing about this one.
    if ((task.execution?.currentReview?.verdict ?? "none") === verdict) this.looked.set(taskId, this.lookKey(task, url));
  }

  /** Records what the forge said about a pull request, and acts on it. */
  private see(projectId: string, taskId: string, pr: PullRequest, url: string, verdict: string): void {
    // It was read, whoever asked.
    this.clearErrors(projectId, "pr", taskId);
    const before = this.prs.get(url)?.pr;
    this.prs.set(url, { pr, at: this.deps.now(), verdict });
    this.noteLook(taskId, url, verdict);
    if (pr.state !== "open") this.sent.delete(url);
    if (JSON.stringify(before) !== JSON.stringify(pr)) this.deps.service.notify(projectId, [taskId]);
    const told = this.deps.service.getTask(taskId).execution?.closedPr === url;
    if (pr.state === "open") {
      if (told) this.run(projectId, (s, c) => pullRequestReopened(s, c, taskId));
      // Only an approved task is moved by these; the rule is in the event itself.
      if (verdict === "approved" && (pr.conflict || pr.checks === "failed")) {
        const event = pr.conflict ? "conflict" : "checks_failed";
        const project = this.projectNow(projectId);
        let text: string | undefined;
        if (url.startsWith(BRANCH_REF) && project) {
          const compare = this.compareWith(project, this.deps.service.getTask(taskId), this.repos.get(projectId)?.base);
          text = `The branch has a merge conflict with the base branch. Merge ${compare ? `\`${compare}\`` : "the base branch"} into your branch, resolve it, test and commit.`;
        }
        this.run(projectId, (s, c) => pullRequestEvent(s, c, taskId, event, pr.failing, { text }));
      }
      return;
    }
    // Closing is said once, so a person can resolve it. An approval of one that stays closed leads
    // nowhere, though, so that is said again.
    if (pr.state === "closed" && told && verdict !== "approved") return;
    const event = pr.state;
    // A merge of Waypoint's own that was cut off, and got through all the same.
    const execution = this.deps.service.getTask(taskId).execution;
    const made = pr.mergedAs ? execution?.currentReview?.mergeTries?.find((t) => t.commit === pr.mergedAs) : undefined;
    // A fast-forward leaves the task's own commit, which a person may have pushed as well.
    const own = made?.commit !== execution?.currentReview?.mergeSha;
    const extra = made && { mergedSha: made.commit, pushedTo: own ? made.host : undefined, leftPr: !!execution!.prUrl };
    this.run(projectId, (s, c) => pullRequestEvent(s, c, taskId, event, [], extra));
  }

  /** The reviewer may still be writing; the merge waits for its turn to end (spec 8.2). */
  private reviewing(task: Task): boolean {
    return this.observed.get(task.id)?.state === "working" || this.unseen.has(task.id);
  }

  private approved(task: Task): boolean {
    return task.status === "in_review" && task.execution?.currentReview?.verdict === "approved";
  }

  /** Whether an approved task waits for nothing but a person's approval on its pull request. */
  awaitingApproval(project: ProjectRecord, task: Task): boolean {
    if (!this.approved(task) || (task.attention && task.attention.reason !== "awaiting_merge")) return false;
    const pr = this.pullRequestToApprove(project, task);
    // Checks that cannot be read, or a check command that cannot run, would be waited for in vain.
    // A person is asked about those once the approval is there.
    const checked = !this.awaitingCheck(project, task) || this.unchecked(project, task);
    return !!pr && !pr.conflict && checked && (pr.checks === "passed" || pr.checksUnread);
  }

  /** What a look at a task's pull request was for: the review it was in, and its verdict. */
  private lookKey(task: Task, url: string): string {
    const review = task.execution?.currentReview;
    return JSON.stringify([url, review?.requestedAt, review?.verdict]);
  }

  /** Whether the pull request was looked at, or tried to be, since the task got the verdict it has. */
  private lookedAt(project: ProjectRecord, task: Task): boolean {
    const url = this.refOf(project, task);
    return !url || this.looked.get(task.id) === this.lookKey(task, url);
  }

  /**
   * Whether nothing is known of the task's pull request so far, but should be soon. One that cannot
   * be read for another reason is not waited for.
   */
  private neverRead(project: ProjectRecord, task: Task): boolean {
    const url = this.direct(project, task) ? null : this.refOf(project, task);
    const last = url ? this.prs.get(url) : undefined;
    return !!url && (!last || (!last.pr && !!last.offline));
  }

  /** Whether it has yet to be seen if an approval is missing on the forge. */
  private approvalUnknown(project: ProjectRecord, task: Task): boolean {
    return !this.direct(project, task) && (!this.lookedAt(project, task) || this.neverRead(project, task));
  }

  /** The task's pull request, if a person has yet to approve it on the forge. */
  private pullRequestToApprove(project: ProjectRecord, task: Task): PullRequest | null {
    const url = this.refOf(project, task);
    const pr = url ? this.prs.get(url)?.pr : null;
    return pr?.state === "open" && pr.needsReview ? pr : null;
  }

  /**
   * While an approval is missing on the forge, nobody here is asked to merge, and those who asked
   * for changes are asked to look again, once what they asked for is done and approved here.
   */
  private waitForPeople(): void {
    const { service } = this.deps;
    for (const project of service.listProjects()) {
      for (const task of service.listTasks(project.id)) {
        const pr = this.approved(task) ? this.pullRequestToApprove(project, task) : null;
        if (!pr) {
          this.askedAgain.delete(task.id);
          this.clearErrors(project.id, "review", task.id);
          continue;
        }
        const { attention } = task;
        const early = attention?.reason === "awaiting_merge" || (attention?.reason === "merge_failed" && attention.message.startsWith(CHECK_UNABLE));
        if (early) this.run(project.id, (s, c) => dropMergeFlag(s, c, task.id));
        const handled = task.execution!.handledReviews ?? [];
        const people = pr.changesRequested
          .filter((r) => !r.bot && handled.includes(r.id) && !pr.reviewRequests.includes(r.author))
          .map((r) => r.author);
        if (!people.length) this.clearErrors(project.id, "review", task.id);
        // Writing to people is automation, so pausing stops it.
        if (project.automation !== "running" || !this.awaitingApproval(project, task) || this.sent.has(pr.url)) continue;
        // What was seen before the approval may be of an earlier commit or its checks.
        if (!this.lookedAt(project, task)) continue;
        // In auto mode later commits are reviewed here first. Otherwise a person decides about them.
        if (this.merges(project) && pr.sha !== task.execution!.currentReview!.head) continue;
        const due = people.filter((login) => this.mayAskAgain(project.id, task, login));
        if (due.length) this.beside(`review:${task.id}`, () => this.askAgain(project, task, pr.url, due));
      }
    }
  }

  /** Whether someone was not asked yet since this review began, or that failed a while ago. */
  private mayAskAgain(projectId: string, task: Task, login: string): boolean {
    const since = task.execution!.currentReview!.requestedAt;
    const asked = this.askedAgain.get(task.id)?.get(login);
    if (asked?.since === since) return asked.after !== undefined && this.deps.now() >= asked.after;
    // Before a restart. They may have answered with no more than a comment.
    const before = this.deps.service
      .activity(projectId, task.id)
      .some((e) => e.kind === "pr_review_requested" && e.detail === login && e.at >= since);
    if (before) this.noteAsked(task.id, login, { since });
    return !before;
  }

  private noteAsked(taskId: string, login: string, asked: { since: string; after?: number }): void {
    this.askedAgain.set(taskId, (this.askedAgain.get(taskId) ?? new Map()).set(login, asked));
  }

  /** One by one, as the forge refuses a request as a whole for one person it cannot ask. */
  private async askAgain(project: ProjectRecord, task: Task, url: string, logins: string[]): Promise<void> {
    const since = task.execution!.currentReview!.requestedAt;
    const failed: string[] = [];
    for (const login of logins) {
      // Noted first: the next look at the pull request may still be from before.
      this.noteAsked(task.id, login, { since });
      try {
        await this.deps.forge.requestReview(await this.repositoryOf(project), url, login);
      } catch (error) {
        this.noteAsked(task.id, login, { since, after: this.deps.now() + CHECK_RETRY_MS });
        failed.push(`Cannot ask ${login} for another review: ${message(error)}`);
        continue;
      }
      if (this.closing || !this.projectNow(project.id)) return;
      if (this.deps.service.listTasks(project.id).some((t) => t.id === task.id)) {
        this.run(project.id, (s, c) => reviewRequested(s, c, task.id, login));
      }
    }
    if (failed.length) this.setError(project.id, "review", task.id, failed.join(". "));
    else this.clearErrors(project.id, "review", task.id);
  }

  /** Asks a person about a merge that is blocked for no reason Waypoint can see, as it may never end. */
  private watchBlocked(): void {
    const { service, now } = this.deps;
    const watched = new Set<string>();
    for (const project of service.listProjects()) {
      if (!this.merges(project)) continue;
      for (const task of service.listTasks(project.id)) {
        const url = this.approved(task) ? this.refOf(project, task) : null;
        const last = url ? this.prs.get(url) : undefined;
        if (!last?.pr || !this.lookedAt(project, task)) continue;
        const { pr } = last;
        const known = pr.state !== "open" || pr.conflict || pr.behind || pr.needsReview || pr.checks === "failed" || this.sent.has(url!);
        const stuck = known ? null : pr.checksUnread && (pr.blocked || pr.checks === "pending") ? UNREAD : pr.blocked && pr.checks === "passed" ? BLOCKED : null;
        const told = task.attention?.reason === "merge_failed" && [UNREAD, BLOCKED].includes(task.attention.message);
        // It sorted itself out, so the person need not press anything.
        if (told && !stuck) this.run(project.id, (s, c) => dropMergeFlag(s, c, task.id));
        if (!stuck || task.attention) continue;
        watched.add(task.id);
        const since = this.blocked.get(task.id) ?? now();
        this.blocked.set(task.id, since);
        if (now() - since < BLOCKED_MS) continue;
        watched.delete(task.id);
        this.run(project.id, (s, c) => escalate(s, c, task.id, "merge_failed", stuck));
      }
    }
    for (const id of this.blocked.keys()) if (!watched.has(id)) this.blocked.delete(id);
  }

  /**
   * Merges what was approved, in auto mode. Merging is automation, so pausing stops it. One after the
   * other in each project, and without the pass waiting, as a push can take minutes.
   */
  private mergeApproved(): void {
    for (const project of this.deps.service.listProjects()) {
      if (this.closing || !this.merges(project) || this.mergers.has(project.id)) continue;
      const running = this.mergeProject(project.id)
        .catch((error) => console.error(`Waypoint engine: merging in ${project.name} failed`, error))
        .finally(() => this.mergers.delete(project.id));
      this.mergers.set(project.id, running);
    }
  }

  private async mergeProject(projectId: string): Promise<void> {
    const { service, now } = this.deps;
    for (const { id } of service.listTasks(projectId).filter((t) => this.approved(t))) {
      // As they are by now: the merge before this one may have taken a while.
      const project = this.projectNow(projectId);
      const task = service.listTasks(projectId).find((t) => t.id === id);
      if (this.closing || !project || !this.merges(project)) return;
      if (!task || !this.approved(task) || this.reviewing(task)) continue;
      const execution = task.execution!;
      if (task.attention && task.attention.reason !== "awaiting_merge") continue;
      const retryAt = execution.engine.nextRetryAt;
      if (retryAt && Date.parse(retryAt) > now()) continue;
      const url = this.refOf(project, task);
      if (!url) continue;
      const host = url.startsWith(BRANCH_REF) ? this.unsettled(project) : null;
      /** Looks again at the repository, which may have changed since the last look. */
      const still = async () => {
        await this.lookAtRepository(project);
        const fresh = this.closing ? null : service.listTasks(projectId).find((t) => t.id === id);
        if (!fresh || !this.approved(fresh) || this.refOf(project, fresh) !== url) return false;
        // The request for a merge is dropped meanwhile, as the engine merges by itself again.
        if (fresh.attention && fresh.attention.reason !== "awaiting_merge") return false;
        return host === (url.startsWith(BRANCH_REF) ? this.unsettled(project) : null);
      };
      // Merging here what has a pull request leaves that behind, which only a person decides.
      if (execution.prUrl && url.startsWith(BRANCH_REF)) {
        const why = "The remote is gone, so the pull request cannot be merged. Press Merge now to merge the branch here, or restore the remote and press Retry.";
        if (!task.attention && (await still())) this.run(projectId, (s, c) => escalate(s, c, id, "merge_failed", why));
        continue;
      }
      if (host) {
        const why = `Waypoint has not pushed to ${host} by itself. Press Merge now to merge and push, or choose How work is merged in the project settings and press Retry.`;
        if (!task.attention && (await still())) this.run(projectId, (s, c) => escalate(s, c, id, "merge_failed", why));
        continue;
      }
      const last = this.prs.get(url);
      // Polls run behind, so the last look may be from before the approval.
      if (!last || !this.lookedAt(project, task)) continue;
      const pr = last.pr && this.withCheck(project, task, last.pr);
      if (!pr || pr.state !== "open" || this.sent.has(url)) continue;
      const head = execution.currentReview!.head;
      // Without a known commit nothing is merged: the approval is given again, for one.
      if (!head || pr.sha !== head) {
        // After a failure the polls try again, not every pass.
        if (last.retryIn === undefined) await this.reviewIfPushed(project, task);
        continue;
      }
      if (pr.conflict || pr.checks !== "passed") continue;
      // A review not handed over yet is about to send the task back.
      if (pr.needsReview || unhandledReviews(task, pr.changesRequested).length) continue;
      // Only a person can bring the branch up to date, so waiting would be for ever.
      if (pr.behind) {
        if (!task.attention) await this.askToUpdate(project, task);
        continue;
      }
      if (pr.blocked) continue;
      try {
        if (await still()) await this.merge(project, task, false);
      } catch (error) {
        // A poll or a person may have sent it back meanwhile, and then this is not the rework's failure.
        const now = service.listTasks(projectId).find((t) => t.id === id);
        if (now && this.approved(now) && now.execution!.prUrl === execution.prUrl) {
          if (error instanceof NeedsPerson) {
            this.run(projectId, (s, c) => escalate(s, c, id, "merge_failed", message(error)));
          } else this.fail(projectId, id, "merge", message(error));
        }
      }
    }
  }

  /** Sends a task back to review if its approval really does not cover what would be merged. */
  private async reviewIfPushed(project: ProjectRecord, task: Task): Promise<void> {
    const { service } = this.deps;
    const url = this.refOf(project, task)!;
    try {
      // Looked at afresh: the last poll may be older than the commit that was reviewed.
      const pr = await this.read(project, task, await this.repositoryOf(project));
      this.see(project.id, task.id, pr, url, "approved");
      const fresh = service.getTask(task.id);
      const current = this.projectNow(project.id);
      if (!this.approved(fresh) || this.refOf(project, fresh) !== url || !current || !this.merges(current)) return;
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
    const url = this.refOf(project, task)!;
    const direct = url.startsWith(BRANCH_REF);
    const repo = await this.repositoryOf(project);
    const found = await this.read(project, task, repo);
    this.see(project.id, task.id, found, url, "approved");
    const fresh = service.getTask(task.id);
    // A person may go without a check that cannot run, never one that failed.
    const pr = byHand && this.unchecked(project, fresh) ? found : this.withCheck(project, fresh, found);
    if (pr.state === "merged" || !this.approved(fresh)) return;
    // The check ran, or could not, on the approved commit; it says nothing about later ones.
    const approved = fresh.execution!.currentReview!.head;
    if (project.settings.checkCommand.trim() && approved && found.state === "open" && found.sha !== approved) {
      this.run(project.id, (s, c) => reviewAgain(s, c, task.id, found.sha));
      throw new Error("Commits were added after the approval, so they are reviewed and checked first");
    }
    const current = this.projectNow(project.id);
    if (!byHand && !(current && this.merges(current))) return;
    if (pr.state !== "open") throw new Error("The pull request is closed");
    if (pr.conflict) throw new Error("The pull request has a merge conflict");
    if (pr.checks !== "passed") throw new Error(`The checks are ${pr.checks}`);
    const head = fresh.execution!.currentReview!.head;
    if (!byHand && !head) return;
    if (this.merges(project) && head && pr.sha !== head) return;
    // Someone may have asked for changes since the last poll. A person may merge all the same.
    if (!byHand && (pr.needsReview || unhandledReviews(fresh, pr.changesRequested).length)) return;
    // Another one began while this one looked.
    if (this.sent.has(url) || this.merging.has(url)) {
      if (byHand) throw new Error(MERGE_SENT);
      return;
    }
    // A poll answered while this is under way says nothing about what comes of it.
    this.merging.add(url);
    try {
      this.run(project.id, (s, c) => startMerge(s, c, task.id, pr.sha));
      // Noted before anything is waited for, so the approval cannot be withdrawn meanwhile.
      this.sent.set(url, this.deps.now());
      if (direct) return await this.mergeHere(project, service.getTask(task.id), repo, url, pr.sha);
      try {
        await forge.merge(repo, url, project.settings.mergeMethod, pr.sha);
      } catch (error) {
        this.unsend(project.id, task.id, url);
        throw error;
      }
      service.notify(project.id, [task.id]);
      this.see(project.id, task.id, await forge.pullRequest(repo, url), url, "approved");
    } finally {
      this.merging.delete(url);
    }
  }

  /** Merges a branch without a pull request. It is done once this returns: there is nothing to wait for. */
  private async mergeHere(project: ProjectRecord, task: Task, repo: string, url: string, sha: string): Promise<void> {
    try {
      const remote = this.remoteOf(project);
      const host = (remote && this.repos.get(project.id)?.host) || undefined;
      const input = {
        base: await this.baseOf(project, repo),
        branch: task.execution!.branch!,
        remote,
        sha,
        method: project.settings.mergeMethod,
        title: `${task.key} ${task.title}`,
        made: task.execution!.currentReview?.mergeTries?.map((t) => t.commit),
        making: (commit: string) => this.run(project.id, (s, c) => recordMergeTry(s, c, task.id, commit, host)),
      };
      const { commit: mergedSha, behind: note } = await this.deps.git.merge(repo, input);
      const leftPr = !!task.execution!.prUrl;
      this.run(project.id, (s, c) => pullRequestEvent(s, c, task.id, "merged", [], { mergedSha, pushedTo: host, leftPr, note }));
      this.prs.delete(url);
    } finally {
      this.unsend(project.id, task.id, url);
    }
  }

  /** The merge is over, or was refused. Told, as the app keeps a task where it is while it is under way. */
  private unsend(projectId: string, taskId: string, url: string): void {
    if (this.sent.delete(url)) this.deps.service.notify(projectId, [taskId]);
  }

  /**
   * Why a task cannot be moved now, if its merge is under way: its work would be merged all the same.
   * One sent back since, as for a conflict, is not merged any more.
   */
  heldByMerge(project: ProjectRecord, task: Task): string | null {
    const url = this.approved(task) ? this.refOf(project, task) : null;
    return url && this.sent.has(url) ? "The merge has been sent, so the task can no longer be moved" : null;
  }

  refuseOnceSent(ref: string): void {
    const { service } = this.deps;
    const { projectId, id } = service.resolve(ref);
    const why = this.heldByMerge(service.getProject(projectId), service.getTask(id));
    if (why) throw new DomainError("not_allowed", why);
  }

  /** A person merges an approved pull request from the app. */
  async mergeNow(ref: string): Promise<void> {
    const { service } = this.deps;
    const { projectId, id } = service.resolve(ref);
    const task = service.getTask(id);
    if (!this.approved(task)) throw new Error(`${task.key} is not an approved review`);
    await this.lookAtRepository(service.getProject(projectId));
    const url = this.refOf(service.getProject(projectId), task);
    if (!url) throw new Error("There is nothing to merge");
    if (this.sent.has(url)) throw new Error(MERGE_SENT);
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
    const project = this.deps.service.getProject(projectId);
    await this.lookAtRepository(project);
    const direct = this.direct(project, task);
    const workspace = await this.deps.workspaces.get(task.execution!.attachment!.workspace);
    let problem: string | null = "The workspace is gone";
    if (workspace?.directory && task.execution!.branch) {
      problem = direct
        ? await this.deps.git.uncommitted(
            workspace.directory,
            await this.baseOf(project, await this.repositoryOf(project)),
            task.execution!.branch,
          )
        : await this.deps.forge.unpushed(workspace.directory, task.execution!.branch);
    }
    if (problem) throw new Error(`${problem}. ${direct ? "Commit your work" : "Push the branch"}, then call request_review again`);
    if (!direct && !task.execution!.prUrl) {
      throw new Error("Record the pull request first: push the branch, open one with `gh pr create`, then call `task_execution_set_pr`");
    }
    const head = direct
      ? await this.deps.git.headOf(workspace!.directory!)
      : await this.deps.forge.headOf(workspace!.directory!);
    this.deps.service.execute(projectId, { kind: "agent", session }, (s, c) =>
      requestReview(s, c, { id: task.id, summary, responses, branchPushed: true, head, direct }),
    );
    return `${task.key} is in review. End your turn now.`;
  }

  async submitReview(session: string, verdict: Verdict, findings: Finding[]): Promise<string> {
    const { projectId, task } = this.taskOf(session);
    const project = this.deps.service.getProject(projectId);
    const direct = this.direct(project, task);
    const url = this.refOf(project, task);
    if (verdict === "changes_requested" && url && this.sent.has(url)) {
      throw new Error("The merge has been sent, so the approval can no longer be withdrawn");
    }
    // A person is asked to merge only once nothing else is waited for.
    const checkFirst = !!project.settings.checkCommand.trim() || this.neverRead(project, task) || !!this.pullRequestToApprove(project, task);
    this.deps.service.execute(projectId, { kind: "agent", session }, (s, c) =>
      submitReview(s, c, { id: task.id, verdict, findings, direct, checkFirst }),
    );
    return `The review of ${task.key} is recorded. End your turn now.`;
  }

  requestInput(session: string, text: string, questions?: unknown[]): string {
    const { projectId, task } = this.taskOf(session);
    this.deps.service.execute(projectId, { kind: "agent", session }, (s, c) =>
      requestInput(s, c, task.id, text, questions),
    );
    return `${task.key} is waiting for a person. End your turn now.`;
  }

  /** Records a task's pull request, after checking it is one for the task's branch. */
  async setPullRequest(ref: string, url: string, actor: Actor): Promise<void> {
    const { service, forge } = this.deps;
    const { projectId, id } = service.resolve(ref);
    const task = service.getTask(id);
    const project = service.getProject(projectId);
    await this.lookAtRepository(project);
    if (this.route(project) === "local") throw new Error("This project has no remote, so it takes no pull requests");
    const found = await forge.pullRequest(await this.repositoryOf(project), url);
    const branch = task.execution?.branch;
    if (branch && found.head !== branch) {
      throw new Error(`That pull request is for ${found.head}, but ${task.key} works on ${branch}`);
    }
    service.execute(projectId, actor, (s, c) => setPullRequest(s, c, id, found.url));
    // A pull request on record tells that its server is a forge.
    this.repoLooks.delete(projectId);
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
  async answerPermission(
    ref: string,
    requestId: string,
    allow: boolean,
    answers?: Record<string, string>,
    actor: Actor = ENGINE,
  ): Promise<void> {
    const { service, runtime } = this.deps;
    const { projectId, id } = service.resolve(ref);
    const session = service.getTask(id).execution?.attachment?.session;
    const asked = session ? (await runtime.observe(session)).permission : null;
    if (!session || asked?.id !== requestId) throw new Error("That permission request is no longer waiting");
    if (allow && asked.questions && !isAnswered(asked.questions, answers ?? {})) {
      throw new Error("Answer every question first");
    }
    await runtime.answerPermission(session, requestId, allow, answers);
    const seen = this.observed.get(id);
    if (seen) seen.permission = null;
    const reply = allow && asked.questions ? toReply(asked.questions, answers ?? {}) : undefined;
    service.execute(projectId, actor, (s, c) => permissionAnswered(s, c, id, reply));
  }

  /** What the forge says of the pull request of a task that is being worked on. */
  pullRequestStatus(project: ProjectRecord, task: Task): PrStatus | null {
    if ((task.status !== "in_progress" && task.status !== "in_review") || this.direct(project, task)) return null;
    const url = task.execution?.prUrl;
    const pr = url ? this.prs.get(url)?.pr : null;
    return pr ? prStatus(pr) : null;
  }

  /** What the surfaces show of a task's agent beyond its stored state. */
  live(task: Task): {
    permission: PermissionRequest | null;
    merge: MergeState | null;
  } {
    const project = this.approved(task) ? this.projectFor(task) : undefined;
    const url = project ? this.refOf(project, task) : null;
    const found = url ? this.prs.get(url)?.pr : null;
    const pr = found ? this.withCheck(project!, task, found) : null;
    const direct = !!url?.startsWith(BRANCH_REF);
    const head = task.execution?.currentReview?.head;
    return {
      merge: pr
        ? {
            checks: pr.checks,
            conflict: pr.conflict,
            blocked: pr.blocked,
            behind: pr.behind,
            needsReview: pr.needsReview,
            newCommits: !!head && pr.sha !== head,
            sent: this.sent.has(url!),
            unchecked: this.unchecked(project!, task),
            into: direct ? (this.repos.get(project!.id)?.base || "the base branch") : null,
            leavesPr: direct && !!task.execution!.prUrl,
          }
        : null,
      permission: this.observed.get(task.id)?.permission ?? null,
    };
  }

  private projectFor(task: Task): ProjectRecord | undefined {
    return this.deps.service.listProjects().find((p) => this.deps.service.listTasks(p.id).some((t) => t.id === task.id));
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
      const started = this.busy.get(id);
      if (started) {
        // The engine was at it, and only goes on with it in a paused project because of this.
        await started;
        await this.tick();
        if (this.starting.has(id) && isActive(this.deps.service.getTask(id), this.observed.get(id))) {
          if (this.projectNow(projectId)?.automation !== "running") this.run(projectId, (s, c) => markByHand(s, c, id, true));
          return;
        }
      }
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
    const direct = this.direct(project, task);
    const run = handRun({ project, task, waitingOn: unmet, working, direct }) ?? this.startable(project, task);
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
    if (service.getTask(id).status === "in_review") this.run(projectId, (s, c) => reconcileReview(s, c, id, direct));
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
    await this.busy.get(id);
    // Unless it was stopped meanwhile.
    if (this.starting.has(id)) this.run(projectId, (s, c) => markByHand(s, c, id, true));
  }

  start(projectId: string): void {
    this.repoLooks.delete(projectId);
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
      forge: { route: this.route(project), detected: this.repos.get(projectId)?.detected ?? null },
      automation: project.automation,
      activeAgents: all.filter((t) => isActive(t, this.observed.get(t.id))).length,
      maxAgents: Math.min(project.settings.maxAgents, this.deps.service.globalSettings().maxAgents),
      openTasks: all.filter((t) => !t.parentId && (t.status === "in_progress" || t.status === "in_review") && !this.awaitingApproval(project, t)).length,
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
        if (!t.attention && this.awaitingApproval(project, t)) return [{ key: t.key, message: "Waiting for an approval on the pull request" }];
        if (!t.attention && this.awaitingCheck(project, t)) return [{ key: t.key, message: "Waiting for the check command" }];
        const url = this.approved(t) && !t.attention ? this.refOf(project, t) : null;
        const found = url ? this.prs.get(url)?.pr : null;
        const pr = found ? this.withCheck(project, t, found) : null;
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
    return !attachment.adopted && (!!attachment.parked || (!attachment.awaiting && attachment.provisioned !== false));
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
