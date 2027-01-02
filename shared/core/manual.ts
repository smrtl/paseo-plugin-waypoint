// Actions taken by people, and by agents through the CLI and MCP (spec 4.9 and 10).
import { apply, fail, type Context, type Draft, type Result, type State } from "./change";
import { waitingOn } from "./dependencies";
import {
  cancelRun,
  clearAttachment,
  clearAttention,
  isClosed,
  isMergeFlag,
  isStarted,
  moveTo,
  raiseAttention,
} from "./lifecycle";
import { statusName, SUBTASK_STATUSES, type Status, type Surface, type Task } from "./model";

const find = (draft: Draft, id: string): Task => draft.find(id) ?? fail("not_found", `No task ${id}`);

/** Why a manual move is refused, or null. The board uses it for tooltips. */
export function moveBlocker(
  task: Task,
  to: Status,
  /** `waitingOn` has the keys of unmet dependencies. */
  options: { automation: "running" | "paused"; surface: Surface; waitingOn?: string[] },
): string | null {
  const from = task.status;
  if (task.parentId) {
    return SUBTASK_STATUSES.includes(to) ? null : `A sub-task cannot be ${statusName(to)}`;
  }
  if (from === "proposed" || to === "proposed") return "Use accept, dismiss or propose";
  if (to === "done") {
    if (task.execution?.prUrl) return "A task with a PR is done when the PR is merged";
    if (options.surface !== "ui") {
      if (isStarted(from)) return `Only the app can finish a task ${statusName(from)}`;
      // Or an agent could finish its own work by way of todo.
      if (task.execution?.sessions.length) return "Only the app can finish a task an agent has worked on";
    }
    if (from === "cancelled" && options.automation === "running") return "Restore the task first";
    return null;
  }
  if (options.automation === "running" && isStarted(to)) {
    // A person may queue a ready task, which the engine then starts when an agent is free.
    const queues = from === "todo" && to === "in_progress" && options.surface === "ui";
    if (!queues) return `The engine decides what is ${statusName(to)}`;
    if (options.waitingOn?.length) return `Waits on ${options.waitingOn.join(", ")}`;
  }
  return null;
}

export function setStatus(
  state: State,
  ctx: Context,
  input: {
    id: string;
    to: Status;
    expectedFrom?: Status;
    /** Refuse once an agent is on the task or it needs input, as taking a move back would undo that too. */
    untouched?: boolean;
    surface: Surface;
    closePr?: boolean;
    comment?: string;
  },
): Result {
  return apply(state, ctx, (draft) => {
    if (input.closePr && input.surface !== "ui") fail("not_allowed", "Only the app can close a pull request");
    const task = find(draft, input.id);
    const { to } = input;
    if (input.expectedFrom && task.status !== input.expectedFrom) {
      fail("not_allowed", `${task.key} is ${statusName(task.status)}, not ${statusName(input.expectedFrom)}`);
    }
    if (input.untouched && task.execution?.attachment) fail("not_allowed", `${task.key} has an agent on it now`);
    if (input.untouched && task.attention) fail("not_allowed", `${task.key} needs input now`);
    if (task.status === to) return;
    const blocker = moveBlocker(task, to, {
      automation: state.project.automation,
      surface: input.surface,
      waitingOn: waitingOn(task, (id) => draft.find(id)).map((t) => t.key),
    });
    if (blocker) fail("not_allowed", blocker);
    remark(draft, task.id, input.comment);
    if (task.parentId) {
      const parent = find(draft, task.parentId);
      if (isClosed(parent.status)) fail("not_allowed", `${parent.key} is ${statusName(parent.status)}`);
      moveTo(draft, task.id, to);
      return;
    }

    // Leaving the current stage stops whoever is working on it.
    if (isStarted(task.status) || !isStarted(to)) cancelRun(draft, task);
    // A merged PR must not stay recorded, or the watcher would mark the task done again.
    if (task.status === "done") reopen(draft, task.id);
    // Restored, it goes on with the pull request that was to be closed.
    if (task.status === "cancelled" && !isClosed(to)) draft.withdraw({ taskId: task.id, type: "close_pr" });
    if (input.closePr && to === "cancelled" && task.execution?.prUrl) {
      draft.effect({ type: "close_pr", taskId: task.id, prUrl: task.execution.prUrl });
    }
    const leavingReview = task.status === "in_review" && to === "in_progress";
    const queuing = task.status === "todo" && to === "in_progress";
    moveTo(draft, task.id, to);
    // An agent that was never created waits for a free slot, like any other yet to be started.
    const unmade = queuing ? draft.edit(task.id).execution?.attachment : null;
    if (unmade?.provisioned === false) unmade.parked = true;
    if (leavingReview) {
      // The approval goes with the review, and so does everything asked because of it.
      draft.edit(task.id).execution!.currentReview = null;
      if (isMergeFlag(draft.find(task.id)!)) clearAttention(draft, task.id);
    }
  });
}

/** Keeps what a person typed along with an action that does not need it. */
function remark(draft: Draft, id: string, text?: string): void {
  if (text?.trim()) draft.comment(id, { type: "comment", text });
}

function reopen(draft: Draft, id: string): void {
  const execution = draft.edit(id).execution!;
  if (execution.prUrl) execution.previousPrs.push(execution.prUrl);
  execution.prUrl = null;
  execution.reviewRounds = 0;
  delete execution.approvedOnce;
}

/** The escape hatch for PR-backed tasks. App only. */
export function forceDone(
  state: State,
  ctx: Context,
  input: { id: string; surface: Surface; closePr: boolean },
): Result {
  return apply(state, ctx, (draft) => {
    if (input.surface !== "ui") fail("not_allowed", "Only the app can force a task to done");
    const task = find(draft, input.id);
    if (task.parentId || task.status === "proposed" || isClosed(task.status)) {
      fail("not_allowed", `${task.key} cannot be forced to done`);
    }
    cancelRun(draft, task);
    if (input.closePr && task.execution?.prUrl) {
      draft.effect({ type: "close_pr", taskId: task.id, prUrl: task.execution.prUrl });
    }
    draft.log(task.id, "manual_override", "Forced to done");
    moveTo(draft, task.id, "done");
  });
}

export function flag(state: State, ctx: Context, id: string, message: string): Result {
  return apply(state, ctx, (draft) => {
    const task = find(draft, id);
    if (!message.trim()) fail("invalid", "Say what is needed");
    if (task.attention) fail("not_allowed", `${task.key} already needs input`);
    raiseAttention(draft, id, "other", message);
    cancelRun(draft, task);
  });
}

/**
 * Answer and resume. The status does not change, except that an approved task goes back to the
 * developer: nobody else would read the answer, and it would be merged without it.
 */
export function answer(state: State, ctx: Context, id: string, text: string): Result {
  return apply(state, ctx, (draft) => {
    const task = find(draft, id);
    const reason = task.attention?.reason ?? fail("not_allowed", `${task.key} does not need input`);
    if (reason === "awaiting_merge" || reason === "permission") {
      fail("not_allowed", `Answering does not resolve ${reason}`);
    }
    if (!text.trim()) fail("invalid", "An answer needs text");
    draft.comment(id, { type: "comment", text });
    clearAttention(draft, id);
    if (task.execution?.currentReview?.verdict === "approved") restartWork(draft, id);
    else if (reason === "max_rounds") draft.edit(id).execution!.reviewRounds = 0;
  });
}

/** Carry on without an answer: after a failure, or once it was settled in the agent's conversation. */
export function retry(state: State, ctx: Context, id: string, comment?: string): Result {
  return apply(state, ctx, (draft) => {
    const task = find(draft, id);
    const reason = task.attention?.reason ?? fail("not_allowed", `${task.key} does not need input`);
    if (reason === "awaiting_merge" || reason === "max_rounds") {
      fail("not_allowed", `Retrying does not resolve ${reason}`);
    }
    remark(draft, id, comment);
    clearAttention(draft, id);
  });
}

export function sendBackToRework(state: State, ctx: Context, id: string, text: string): Result {
  return apply(state, ctx, (draft) => {
    const task = find(draft, id);
    const approved =
      task.attention?.reason === "awaiting_merge" ||
      task.execution?.currentReview?.verdict === "approved";
    // With no reviewer agent on it, a person is the reviewer.
    const byHand = !task.attention && task.execution?.attachment?.role !== "reviewer";
    if (task.status !== "in_review" || !(approved || byHand)) {
      fail("not_allowed", `${task.key} is not an approved review`);
    }
    if (!text.trim()) fail("invalid", "A comment is required");
    draft.comment(id, { type: "comment", text });
    clearAttention(draft, id);
    restartWork(draft, id);
  });
}

/** Drops the review and hands the task to the developer, with all its rounds ahead again. */
function restartWork(draft: Draft, id: string): void {
  const execution = draft.edit(id).execution!;
  execution.reviewRounds = 0;
  execution.currentReview = null;
  moveTo(draft, id, "in_progress");
}

export function detach(state: State, ctx: Context, id: string): Result {
  return apply(state, ctx, (draft) => {
    const task = find(draft, id);
    if (!task.execution?.attachment) fail("not_allowed", `${task.key} has no agent attached`);
    cancelRun(draft, task);
    clearAttachment(draft, id, "detached");
    if (isStarted(task.status)) {
      const by = ctx.actor.kind === "person" ? ctx.actor.name : ctx.actor.kind;
      raiseAttention(draft, id, "other", `Agent detached by ${by}`);
    }
  });
}
