// The engine's rules (spec 7 and 8): what to do next, and how to record it. Pure.
import { apply, fail, type Context, type Draft, type Project, type Result, type State } from "./change";
import { attach, cancelRun, clearAttention, holdsTask, isMergeFlag, moveTo, raiseAttention, wantedRole } from "./lifecycle";
import type { Attachment, PresetSnapshot, Role, Task } from "./model";
import { compareReady, readyTasks } from "./ordering";
import { statusName } from "./model";
import type { Question } from "./questions";

export interface PermissionRequest {
  id: string;
  title: string;
  /** What exactly would be allowed, such as the command. */
  detail: string;
  /** False for questions Waypoint cannot read, which are answered in the conversation. */
  answerable: boolean;
  /** Set when the agent asks questions rather than for leave to do something. */
  questions?: Question[];
}

export interface Observation {
  /** `working` covers an active turn and background work still running. */
  state: "missing" | "working" | "idle" | "error";
  /** What the agent is asking permission for. */
  permission: PermissionRequest | null;
  error: string | null;
  /** Milliseconds. Only known while working. */
  lastActivityAt: number | null;
  /** Milliseconds since when the engine has seen it idle. */
  idleSince: number | null;
}

export type Action = {
  type:
    | "provision"
    | "resume"
    | "nudge"
    | "no_report"
    | "crashed"
    | "lost"
    | "stalled"
    | "park"
    | "permission"
    | "permission_cleared"
    | "review"
    | "rework"
    | "cut_off"
    | "reconcile"
    | "await_merge"
    | "drop_merge_flag"
    | "start";
  taskId: string;
};

const started = (t: Task) => !t.parentId && (t.status === "in_progress" || t.status === "in_review");

/** How long an agent may keep working after its report before it is cut off (spec 8.2). */
export const HANDOVER_MS = 2 * 60_000;

/** From when the handover is waited for. A cancel takes a moment to show, so it starts the wait anew. */
const handoverSince = ({ reportedAt, attachedAt, cutOffAt }: Attachment) =>
  Math.max(Date.parse(reportedAt ?? attachedAt), cutOffAt ? Date.parse(cutOffAt) : 0);

/** Whether the task's agent holds a slot (spec 7.2). */
export function isActive(task: Task, observed: Observation | undefined): boolean {
  const attachment = task.execution?.attachment;
  // One that is gone runs nothing; its replacement takes a slot of its own.
  if (!attachment || observed?.state === "missing") return false;
  // A finishing turn still counts, even after the task moved on. So does one a person started on a
  // task that needs input.
  if (observed?.state === "working" && !suspended(task, observed)) return true;
  return !task.attention && holdsTask(task) && !attachment.parked && !!(attachment.awaiting || attachment.provisioned === false);
}

/** A turn that is under way for the agent system, with nothing running in it. */
function suspended(task: Task, observed: Observation): boolean {
  const { attention } = task;
  if (attention?.reason === "permission") return true;
  // A stalled turn holds no one up, unless it has shown life since.
  return attention?.reason === "stalled" && !((observed.lastActivityAt ?? 0) > Date.parse(attention.since));
}

const due = (task: Task, now: number) => {
  const at = task.execution?.engine.nextRetryAt;
  return !at || Date.parse(at) <= now;
};

export function decide(input: {
  project: Project;
  tasks: ReadonlyMap<string, Task>;
  observed: ReadonlyMap<string, Observation>;
  now: number;
  /** Agent slots this project may still fill. */
  free: number;
  /** Tasks already dealt with, which get nothing more for now. */
  skip?: ReadonlySet<string>;
  /** Tasks whose next agent waits for a usage limit. They take no slot. */
  held?: ReadonlySet<string>;
  /** Tasks that wait for an approval on their pull request, maybe for days. They do not count as open. */
  outside?: ReadonlySet<string>;
}): Action[] {
  const { project, tasks, observed, now, skip, held, outside } = input;
  const running = project.automation === "running";
  const { settings } = project;
  const actions: Action[] = [];
  const act = (type: Action["type"], task: Task) => actions.push({ type, taskId: task.id });
  let free = input.free;
  const all = [...tasks.values()];

  // Reviews come before rework (spec 7.3).
  const order = (a: Task, b: Task) =>
    Number(a.status !== "in_review") - Number(b.status !== "in_review") || compareReady(a, b);
  const auto = settings.mergeMode === "auto";
  const fill = (type: Action["type"], task: Task, allowed = running) => {
    if (!allowed || free <= 0 || !due(task, now) || held?.has(task.id)) return;
    act(type, task);
    free -= 1;
  };

  for (const task of all.filter((t) => started(t) && !skip?.has(t.id)).sort(order)) {
    const attachment = task.execution?.attachment;
    const wanted = wantedRole(task);
    const approved = task.status === "in_review" && task.execution?.currentReview?.verdict === "approved";
    // A flag about merging means nothing without an approval, and would block the task for good.
    if (isMergeFlag(task) && !approved) {
      act("drop_merge_flag", task);
      continue;
    }
    // Answered in the conversation. Also in a review nobody was asked for yet.
    const seen = observed.get(task.id);
    if (task.attention?.reason === "permission" && seen && !seen.permission) {
      act("permission_cleared", task);
      continue;
    }
    if (task.status === "in_review" && !task.execution?.currentReview) {
      // Put there by hand while paused.
      if (running && !task.attention) act("reconcile", task);
      continue;
    }
    if (!attachment) {
      if (task.attention) continue;
      // Nobody attached: give it a fresh agent. An approval needs none, only a person to merge.
      if (wanted) fill(wanted === "reviewer" ? "review" : "resume", task);
      else if (task.status === "in_review" && !(auto && running)) act("await_merge", task);
      continue;
    }
    if (task.attention) {
      // Only asked for because automation was paused.
      if (task.attention.reason === "awaiting_merge" && auto && running) act("drop_merge_flag", task);
      continue;
    }
    // An adopted agent is someone's own: it is not watched or nudged, only handed over from.
    const holds = holdsTask(task);
    if (seen?.permission && !attachment.adopted) {
      act("permission", task);
      continue;
    }
    if (!wanted) {
      // In manual mode, or while paused, an approval waits on a person.
      if (!(auto && running) && seen?.state !== "working") act("await_merge", task);
      continue;
    }
    if (!holds) {
      if (!seen && attachment.provisioned !== false) continue;
      if (seen?.state !== "working") fill(wanted === "reviewer" ? "review" : "rework", task);
      else if ((running || attachment.byHand) && due(task, now) && now - handoverSince(attachment) >= HANDOVER_MS) {
        act("cut_off", task);
      }
      continue;
    }
    if (attachment.adopted) continue;
    // Pausing starts nothing new, but a run a person asked for is seen through to its report.
    const supervised = running || (!!attachment.byHand && !attachment.reportedAt);
    if (attachment.provisioned === false) {
      if (attachment.parked) fill("provision", task, supervised);
      else if (held?.has(task.id)) act("park", task);
      else if (supervised && due(task, now)) act("provision", task);
      continue;
    }
    if (!seen) continue;

    if (seen.state === "missing") fill("lost", task, supervised);
    else if (seen.state === "working") {
      if (seen.lastActivityAt !== null && now - seen.lastActivityAt >= settings.stalledAfterMs) act("stalled", task);
    } else if (attachment.awaiting) {
      if (seen.state === "error") act("crashed", task);
      else if (seen.idleSince === null || now - seen.idleSince < settings.idleNudgeAfterMs) continue;
      // It would hold up agents that can work. Once released it is resumed instead of reminded.
      else if (held?.has(task.id)) act("park", task);
      else if (supervised) {
        act(attachment.nudges < settings.maxNudges ? "nudge" : "no_report", task);
      }
    } else fill("resume", task, supervised);
  }

  if (running) {
    let open = all.filter((t) => started(t) && !outside?.has(t.id)).length;
    for (const task of readyTasks(tasks)) {
      if (skip?.has(task.id) || held?.has(task.id)) continue;
      if (free <= 0 || open >= settings.maxOpenTasks) break;
      act("start", task);
      free -= 1;
      open += 1;
    }
  }
  return actions;
}

/** What a person can start by hand on a task: while automation is paused, or past the agent limit. */
export interface HandRun {
  role: Role;
  /** Why it cannot be started yet. */
  blocked: string | null;
  /** Set while the task waits for nothing but a free agent: the limit it waits at. */
  full?: { active: number; max: number };
}

export function handRun(input: {
  project: Pick<Project, "automation">;
  task: Task;
  /** Keys of unmet dependencies. */
  waitingOn: string[];
  /** Its agent is in a turn now. */
  working: boolean;
  /** Its branch is reviewed as it is, without a pull request. */
  direct?: boolean;
}): HandRun | null {
  const { task, project, waitingOn, working } = input;
  if (project.automation === "running" || task.parentId || task.attention || working) return null;
  const attachment = task.execution?.attachment;
  if (task.status === "todo") {
    return { role: "developer", blocked: waitingOn.length ? `Waits on ${waitingOn.join(", ")}` : null };
  }
  // Already started by hand, and not done yet.
  if (attachment?.byHand && !attachment.reportedAt && holdsTask(task)) return null;
  if (task.status === "in_progress") {
    return attachment?.adopted && attachment.role === "developer" ? null : { role: "developer", blocked: null };
  }
  if (task.status !== "in_review" || task.execution?.currentReview?.verdict) return null;
  const reviewable = task.execution?.prUrl || (input.direct && task.execution?.branch);
  const missing = input.direct ? "There is no branch to review" : "There is no pull request to review";
  return { role: "reviewer", blocked: reviewable ? null : missing };
}

export function branchName(pattern: string, task: Task): string {
  const slug = task.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 40)
    .replace(/^-+|-+$/g, "");
  return pattern.replace("{key}", task.key.toLowerCase()).replace("{slug}", slug).replace(/-+$/, "");
}

export interface Assignment {
  session: string;
  workspace: string;
  preset: PresetSnapshot;
  /** A developer unless said otherwise. */
  role?: Role;
}

/** Attaches an agent to be created. Recorded first, so a crash cannot create a second one. */
function assign(draft: Draft, id: string, input: Assignment): void {
  attach(draft, id, {
    ...input,
    role: input.role ?? "developer",
    attachedAt: draft.ctx.now,
    adopted: false,
    nudges: 0,
    provisioned: false,
    awaiting: true,
  });
  const execution = draft.edit(id).execution!;
  execution.branch ??= branchName(draft.settings.branchPattern, draft.find(id)!);
}

/** `todo` to `in_progress`. A task that already has its agent keeps it. */
export function startTask(state: State, ctx: Context, id: string, input: Assignment): Result {
  return apply(state, ctx, (draft) => {
    const task = draft.find(id) ?? fail("not_found", `No task ${id}`);
    if (task.status !== "todo") fail("not_allowed", `${task.key} is ${statusName(task.status)}`);
    if (!draft.running) fail("not_allowed", "Automation is paused");
    moveTo(draft, id, "in_progress");
    if (!task.execution?.attachment) assign(draft, id, input);
  });
}

export function assignAgent(state: State, ctx: Context, id: string, input: Assignment): Result {
  return apply(state, ctx, (draft) => assign(draft, id, input));
}

function attachmentOf(draft: Draft, id: string) {
  return draft.edit(id).execution!.attachment ?? fail("not_allowed", "No agent is attached");
}

export function markProvisioned(state: State, ctx: Context, id: string): Result {
  return apply(state, ctx, (draft) => {
    const attachment = attachmentOf(draft, id);
    attachment.provisioned = true;
    const task = draft.edit(id);
    // The task may have moved on while the agent was being created.
    attachment.awaiting = holdsTask(task) && !task.attention;
    task.execution!.engine.nextRetryAt = null;
    draft.log(id, "agent_started");
  });
}

/** Hands the task back to the developer that worked on it before. */
export function reattachDeveloper(state: State, ctx: Context, id: string, workspace: string): Result {
  return apply(state, ctx, (draft) => {
    const task = draft.find(id) ?? fail("not_found", `No task ${id}`);
    const record =
      [...(task.execution?.sessions ?? [])].reverse().find((r) => r.role === "developer") ??
      fail("not_allowed", `${task.key} had no developer`);
    attach(draft, id, {
      // Its own, which is not the one another agent was given after it was detached.
      workspace: record.workspace ?? workspace,
      session: record.session,
      role: "developer",
      preset: record.preset,
      attachedAt: ctx.now,
      adopted: record.adopted ?? false,
      nudges: 0,
      provisioned: true,
      awaiting: !record.adopted,
    });
  });
}

/** A task in review that nobody asked a review for gets one, or goes back without a PR. */
export function reconcileReview(state: State, ctx: Context, id: string, direct = false): Result {
  return apply(state, ctx, (draft) => {
    const task = draft.edit(id);
    const execution = task.execution;
    if (task.status !== "in_review" || !execution || execution.currentReview) return;
    if (!execution.prUrl && !(direct && execution.branch)) return moveTo(draft, id, "in_progress");
    execution.currentReview = { round: execution.reviewRounds + 1, requestedAt: ctx.now, verdict: null };
  });
}

/** Fixes the commit of a review that began without one, as when a person put the task in review. */
export function recordReviewHead(state: State, ctx: Context, id: string, head: string): Result {
  return apply(state, ctx, (draft) => {
    const review = draft.edit(id).execution?.currentReview;
    if (review) review.head ??= head;
  });
}

export function recordCutOff(state: State, ctx: Context, id: string): Result {
  return apply(state, ctx, (draft) => {
    attachmentOf(draft, id).cutOffAt = ctx.now;
    draft.log(id, "handover_cancelled", "The turn did not end after the report, so it was cancelled");
  });
}

export function markByHand(state: State, ctx: Context, id: string, byHand: boolean): Result {
  return apply(state, ctx, (draft) => {
    const attachment = draft.edit(id).execution?.attachment;
    if (!attachment) return;
    if (byHand) attachment.byHand = true;
    else delete attachment.byHand;
  });
}

/** For an approval the engine merges itself again, or a flag left without one. */
export function dropMergeFlag(state: State, ctx: Context, id: string): Result {
  return apply(state, ctx, (draft) => {
    const task = draft.find(id);
    if (task && isMergeFlag(task)) clearAttention(draft, id);
  });
}

/** The agent was sent work, either to resume or to remind it to report. */
export function markPrompted(state: State, ctx: Context, id: string, kind: "resume" | "nudge"): Result {
  return apply(state, ctx, (draft) => {
    const attachment = attachmentOf(draft, id);
    attachment.awaiting = true;
    delete attachment.reportedAt;
    delete attachment.hold;
    if (kind === "nudge") attachment.nudges += 1;
    draft.edit(id).execution!.engine.nextRetryAt = null;
    draft.log(id, kind === "nudge" ? "agent_nudged" : "agent_resumed");
  });
}

const MINUTE = 60_000;
/** Spec 8.4. One wait per retry. */
const BACKOFF = {
  agent: [MINUTE / 2, 2 * MINUTE, 10 * MINUTE],
  lost: [0],
  merge: [MINUTE / 6, MINUTE, 5 * MINUTE],
};
export type Failure = keyof typeof BACKOFF;

/** Counts a failure, and either schedules another try or asks for help. */
export function recordFailure(
  state: State,
  ctx: Context,
  id: string,
  kind: Failure,
  message: string,
  jitter = 0,
): Result {
  return apply(state, ctx, (draft) => {
    const task = draft.edit(id);
    const engine = task.execution!.engine;
    const count = (engine.retries[kind] ?? 0) + 1;
    engine.retries[kind] = count;
    engine.lastFailure = { kind, message, time: ctx.now };
    const wait = BACKOFF[kind][count - 1];
    if (task.execution!.attachment) task.execution!.attachment.awaiting = false;
    draft.log(id, "failure", `${kind}: ${message}`);
    if (wait === undefined) {
      const text = `Gave up after ${count} failures: ${message}`;
      const reason = { agent: "retries_exhausted", lost: "workspace_lost", merge: "merge_failed" } as const;
      raiseAttention(draft, id, reason[kind], text);
      return;
    }
    engine.nextRetryAt = new Date(Date.parse(ctx.now) + Math.round(wait * (1 + jitter))).toISOString();
  });
}

/**
 * The turn was cut off by a usage limit. That is no fault of the agent, so it costs no retry. Its
 * preset waits, or with `own` only this agent.
 */
export function recordLimit(state: State, ctx: Context, id: string, reason: string, own: Attachment["hold"] | null): Result {
  return apply(state, ctx, (draft) => {
    const attachment = attachmentOf(draft, id);
    attachment.awaiting = false;
    if (own) attachment.hold = own;
    else delete attachment.hold;
    draft.log(id, "usage_limit", reason);
  });
}

/** Lets an agent that waits for a limit of its own be tried again. */
export function releaseAgent(state: State, ctx: Context, id: string): Result {
  return apply(state, ctx, (draft) => {
    if (!draft.find(id)?.execution?.attachment?.hold) return;
    delete attachmentOf(draft, id).hold;
    draft.log(id, "usage_limit_released");
  });
}

/** An agent that does nothing while it is on hold gives up its slot, and takes one again later. */
export function park(state: State, ctx: Context, id: string): Result {
  return apply(state, ctx, (draft) => {
    const attachment = attachmentOf(draft, id);
    if (attachment.provisioned === false) attachment.parked = true;
    else attachment.awaiting = false;
  });
}

export function unpark(state: State, ctx: Context, id: string): Result {
  return apply(state, ctx, (draft) => {
    if (draft.find(id)?.execution?.attachment?.parked) delete attachmentOf(draft, id).parked;
  });
}

/** Cancels a running turn, for "stop now". The agent stays attached and resumes later. */
export function stopRun(state: State, ctx: Context, id: string): Result {
  return apply(state, ctx, (draft) => {
    cancelRun(draft, draft.find(id) ?? fail("not_found", `No task ${id}`));
  });
}

export function escalate(
  state: State,
  ctx: Context,
  id: string,
  reason: "stalled" | "no_report" | "permission" | "awaiting_merge" | "merge_failed" | "other",
  message: string,
): Result {
  return apply(state, ctx, (draft) => {
    raiseAttention(draft, id, reason, message);
  });
}

/** `reply` is what a person answered to the agent's questions, kept on the task for whoever works on it next. */
export function permissionAnswered(state: State, ctx: Context, id: string, reply?: string): Result {
  return apply(state, ctx, (draft) => {
    if (reply) draft.comment(id, { type: "comment", text: reply });
    if (draft.find(id)?.attention?.reason === "permission") clearAttention(draft, id);
  });
}

export function setPullRequest(state: State, ctx: Context, id: string, url: string): Result {
  return apply(state, ctx, (draft) => {
    const task = draft.edit(id);
    const execution = task.execution ?? fail("invalid", `${task.key} is a sub-task; use its parent`);
    if (task.status === "done" || task.status === "cancelled") fail("not_allowed", `${task.key} is ${statusName(task.status)}`);
    if (execution.prUrl === url) return;
    if (execution.prUrl) execution.previousPrs.push(execution.prUrl);
    execution.prUrl = url;
    draft.log(id, "pr_recorded", url);
  });
}
