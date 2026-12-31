// Shared building blocks for the commands: attention, attachment and closing tasks.
import { fail, type Draft } from "./change";
import type { Actor, AttentionReason, Attachment, Role, Status, Task } from "./model";
import { statusName } from "./model";
import type { Question } from "./questions";

export const isStarted = (status: Status) => status === "in_progress" || status === "in_review";
export const isClosed = (status: Status) => status === "done" || status === "cancelled";

/** A request for a person that only makes sense while there is an approval to merge. */
export const isMergeFlag = (task: Task) =>
  task.attention?.reason === "awaiting_merge" || task.attention?.reason === "merge_failed";

export function raiseAttention(
  draft: Draft,
  id: string,
  reason: AttentionReason,
  message: string,
  raisedBy: Actor = draft.ctx.actor,
  questions?: Question[],
): void {
  const task = draft.edit(id);
  if (task.parentId || !isStarted(task.status)) {
    fail("not_allowed", `${task.key} cannot need input while ${statusName(task.status)}`);
  }
  task.attention = { reason, message, raisedBy, since: draft.ctx.now, ...(questions ? { questions } : {}) };
  // A permission request pauses a turn that carries on once answered; anything else ends it.
  if (reason !== "permission") stopAwaiting(task);
  draft.log(id, "attention_raised", `${reason}: ${message}`);
}

/** The role the task's status calls for, if any agent is wanted at all. */
export function wantedRole(task: Task): Role | null {
  if (task.status === "in_progress") return "developer";
  const review = task.execution?.currentReview;
  return task.status === "in_review" && review && !review.verdict ? "reviewer" : null;
}

/**
 * Whether the attached agent is the one the task needs. A reviewer that has given its verdict
 * is done with it, so a later round gets a fresh one.
 */
export function holdsTask(task: Task): boolean {
  const attachment = task.execution?.attachment;
  if (!attachment || attachment.role !== wantedRole(task)) return false;
  return attachment.role !== "reviewer" || !attachment.reportedAt;
}

/** The agent has made its report and owes nothing more. */
export function reported(draft: Draft, id: string): void {
  const attachment = draft.edit(id).execution!.attachment!;
  attachment.awaiting = false;
  attachment.reportedAt = draft.ctx.now;
}

export function clearAttention(draft: Draft, id: string): void {
  const task = draft.edit(id);
  if (!task.attention) return;
  draft.log(id, "attention_cleared", `${task.attention.reason}: ${task.attention.message}`);
  task.attention = null;
  if (task.execution) {
    task.execution.engine.retries = {};
    // Whoever settled it does not want to sit out what is left of a wait.
    task.execution.engine.nextRetryAt = null;
    if (task.execution.attachment) task.execution.attachment.nudges = 0;
  }
}

export function cancelRun(draft: Draft, task: Task): void {
  const attachment = task.execution?.attachment;
  if (!attachment) return;
  draft.effect({ type: "cancel_run", taskId: task.id, session: attachment.session });
  const edited = draft.edit(task.id);
  stopAwaiting(edited);
  delete edited.execution!.attachment!.byHand;
}

function stopAwaiting(task: Task): void {
  const attachment = task.execution?.attachment;
  if (attachment?.awaiting) attachment.awaiting = false;
}

export function attach(draft: Draft, id: string, attachment: Attachment): void {
  const task = draft.edit(id);
  const execution = task.execution ?? fail("invalid", `${task.key} is a sub-task`);
  const taken = draft.all().find((other) => {
    const held = other.id === id ? null : other.execution?.attachment;
    return held && (held.session === attachment.session || held.workspace === attachment.workspace);
  });
  if (taken) fail("not_allowed", `That session or workspace is attached to ${taken.key}`);
  const handover = execution.attachment && execution.attachment.role !== attachment.role;
  endSession(draft, task, handover ? "handed over" : "replaced");
  execution.attachment = attachment;
  execution.sessions.push({
    session: attachment.session,
    workspace: attachment.workspace,
    role: attachment.role,
    preset: attachment.preset,
    startedAt: draft.ctx.now,
    endedAt: null,
    outcome: null,
    ...(attachment.adopted ? { adopted: true } : {}),
  });
  draft.log(id, "agent_attached", `${attachment.role} ${attachment.session}`);
}

function endSession(draft: Draft, task: Task, outcome: string): void {
  const current = task.execution?.attachment;
  if (!current) return;
  for (const record of task.execution!.sessions) {
    if (record.session === current.session && record.endedAt === null) {
      record.endedAt = draft.ctx.now;
      record.outcome = outcome;
    }
  }
}

export function clearAttachment(draft: Draft, id: string, outcome: string): void {
  const task = draft.edit(id);
  if (!task.execution?.attachment) return;
  endSession(draft, task, outcome);
  draft.log(id, "agent_detached", outcome);
  task.execution.attachment = null;
}

/**
 * Writes a status and keeps the invariants: attention and the current review only survive in
 * started statuses, and a closed task releases its workspace and closes its sub-tasks.
 */
export function moveTo(draft: Draft, id: string, status: Status): void {
  const task = draft.edit(id);
  const from = task.status;
  if (from === status) return;
  task.status = status;
  draft.log(id, "status_changed", `${from} -> ${status}`);
  if (status !== "in_progress") stopAwaiting(task);
  if (!isStarted(status)) {
    clearAttention(draft, id);
    if (task.execution) task.execution.currentReview = null;
  }
  if (!isClosed(status) || task.parentId) return;

  const attachment = task.execution?.attachment;
  if (attachment && draft.settings.archiveWorkspaceOnDone) {
    draft.effect({ type: "archive_workspace", taskId: id, workspace: attachment.workspace });
  }
  clearAttachment(draft, id, status);
  for (const child of draft.children(id)) {
    if (!isClosed(child.status)) moveTo(draft, child.id, status);
  }
}

/** Counts a round that sends the work back, and asks for help at the limit. */
export function returnToDeveloper(draft: Draft, id: string, summary: string): void {
  const execution = draft.edit(id).execution!;
  execution.reviewRounds += 1;
  execution.currentReview = null;
  moveTo(draft, id, "in_progress");
  if (execution.reviewRounds >= draft.settings.maxRounds) {
    raiseAttention(draft, id, "max_rounds", summary, { kind: "engine" });
  }
}
