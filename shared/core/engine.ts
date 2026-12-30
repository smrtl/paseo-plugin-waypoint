// The engine's rules (spec 7 and 8): what to do next, and how to record it. Pure.
import { apply, fail, type Context, type Draft, type Project, type Result, type State } from "./change";
import { attach, cancelRun, clearAttention, moveTo, raiseAttention } from "./lifecycle";
import type { PresetSnapshot, Task } from "./model";
import { compareReady, readyTasks } from "./ordering";

export interface Observation {
  /** `working` covers an active turn and background work still running. */
  state: "missing" | "working" | "idle" | "error";
  /** What the agent is asking permission for. */
  permission: string | null;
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
    | "permission"
    | "permission_cleared"
    | "start";
  taskId: string;
};

const started = (t: Task) => !t.parentId && (t.status === "in_progress" || t.status === "in_review");

/** Whether the task's agent holds a slot (spec 7.2). */
export function isActive(task: Task, observed: Observation | undefined): boolean {
  const attachment = task.execution?.attachment;
  if (!attachment) return false;
  // A finishing turn still counts, even after the task moved on.
  if (observed?.state === "working" && !task.attention) return true;
  return task.status === "in_progress" && !task.attention && !!(attachment.awaiting || attachment.provisioned === false);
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
}): Action[] {
  const { project, tasks, observed, now } = input;
  const running = project.automation === "running";
  const { settings } = project;
  const actions: Action[] = [];
  const act = (type: Action["type"], task: Task) => actions.push({ type, taskId: task.id });
  let free = input.free;
  const all = [...tasks.values()];

  for (const task of all.filter(started).sort(compareReady)) {
    const attachment = task.execution?.attachment;
    if (!attachment) {
      // Rework with nobody attached: give it a fresh agent.
      if (running && task.status === "in_progress" && !task.attention && free > 0 && due(task, now)) {
        act("resume", task);
        free -= 1;
      }
      continue;
    }
    if (attachment.adopted) continue;
    const seen = observed.get(task.id);
    if (attachment.provisioned === false) {
      if (running && !task.attention && task.status === "in_progress" && due(task, now)) act("provision", task);
      continue;
    }
    if (!seen) continue;
    if (task.attention) {
      if (task.attention.reason === "permission" && !seen.permission) act("permission_cleared", task);
      continue;
    }
    if (seen.permission) {
      act("permission", task);
      continue;
    }
    // Reviewers are M6; until then a person reviews.
    if (task.status !== "in_progress") continue;

    if (seen.state === "missing") act("lost", task);
    else if (seen.state === "working") {
      if (seen.lastActivityAt !== null && now - seen.lastActivityAt >= settings.stalledAfterMs) act("stalled", task);
    } else if (attachment.awaiting) {
      if (seen.state === "error") act("crashed", task);
      else if (running && seen.idleSince !== null && now - seen.idleSince >= settings.idleNudgeAfterMs) {
        act(attachment.nudges < settings.maxNudges ? "nudge" : "no_report", task);
      }
    } else if (running && free > 0 && due(task, now)) {
      act("resume", task);
      free -= 1;
    }
  }

  if (running) {
    let open = all.filter(started).length;
    for (const task of readyTasks(tasks)) {
      if (free <= 0 || open >= settings.maxOpenTasks) break;
      act("start", task);
      free -= 1;
      open += 1;
    }
  }
  return actions;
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
}

/** Attaches a developer to be created. Recorded first, so a crash cannot create a second one. */
function assign(draft: Draft, id: string, input: Assignment): void {
  attach(draft, id, {
    ...input,
    role: "developer",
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
    if (task.status !== "todo") fail("not_allowed", `${task.key} is ${task.status}`);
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
    attachment.awaiting = task.status === "in_progress" && !task.attention;
    draft.edit(id).execution!.engine.nextRetryAt = null;
    draft.log(id, "agent_started");
  });
}

/** The agent was sent work, either to resume or to remind it to report. */
export function markPrompted(state: State, ctx: Context, id: string, kind: "resume" | "nudge"): Result {
  return apply(state, ctx, (draft) => {
    const attachment = attachmentOf(draft, id);
    attachment.awaiting = true;
    if (kind === "nudge") attachment.nudges += 1;
    draft.edit(id).execution!.engine.nextRetryAt = null;
    draft.log(id, kind === "nudge" ? "agent_nudged" : "agent_resumed");
  });
}

const MINUTE = 60_000;
/** Spec 8.4. One wait per retry. */
const BACKOFF = { agent: [MINUTE / 2, 2 * MINUTE, 10 * MINUTE], lost: [0] };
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
      draft.comment(id, { type: "system", text });
      raiseAttention(draft, id, kind === "lost" ? "workspace_lost" : "retries_exhausted", text);
      return;
    }
    draft.comment(id, { type: "system", text: `Will retry: ${message}` });
    engine.nextRetryAt = new Date(Date.parse(ctx.now) + Math.round(wait * (1 + jitter))).toISOString();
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
  reason: "stalled" | "no_report" | "permission" | "other",
  message: string,
): Result {
  return apply(state, ctx, (draft) => {
    raiseAttention(draft, id, reason, message);
    draft.comment(id, { type: "system", text: message });
  });
}

export function permissionAnswered(state: State, ctx: Context, id: string): Result {
  return apply(state, ctx, (draft) => {
    if (draft.find(id)?.attention?.reason === "permission") clearAttention(draft, id);
  });
}

export function setPullRequest(state: State, ctx: Context, id: string, url: string): Result {
  return apply(state, ctx, (draft) => {
    const task = draft.edit(id);
    const execution = task.execution ?? fail("invalid", `${task.key} is a sub-task; use its parent`);
    if (task.status === "done" || task.status === "cancelled") fail("not_allowed", `${task.key} is ${task.status}`);
    if (execution.prUrl === url) return;
    if (execution.prUrl) execution.previousPrs.push(execution.prUrl);
    execution.prUrl = url;
    draft.log(id, "pr_recorded", url);
  });
}
