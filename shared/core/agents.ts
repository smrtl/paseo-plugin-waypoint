// The reporting tools. They check who is calling as well as the task state (spec 4.9).
import { apply, fail, type Context, type Draft, type Result, type State } from "./change";
import { clearAttention, isMergeFlag, moveTo, raiseAttention, reported, returnToDeveloper } from "./lifecycle";
import type { AttentionReason, Finding, FindingResponse, Role, Task, Verdict } from "./model";
import { statusName } from "./model";
import { inputQuestions, questionsAsMessage, questionsInMessage } from "./questions";

/** Flags that only a person can lift. Any other says the agent is stuck, which a report disproves. */
const DECISIONS: readonly AttentionReason[] = ["awaiting_merge", "merge_failed", "max_rounds", "pr_closed"];

function reporting(draft: Draft, id: string, role: Role | null, despiteAttention = false): Task {
  const actor = draft.ctx.actor;
  const task = draft.find(id) ?? fail("not_found", `No task ${id}`);
  const attachment = task.execution?.attachment;
  if (actor.kind !== "agent" || attachment?.session !== actor.session) {
    fail("not_allowed", `This session is not attached to ${task.key}`);
  }
  if (role && attachment.role !== role) fail("not_allowed", `Only the ${role} can do this`);
  if (task.attention && !despiteAttention) {
    if (DECISIONS.includes(task.attention.reason)) fail("not_allowed", `${task.key} is waiting for input`);
    // Sorted out with the agent in its own conversation.
    clearAttention(draft, id);
  }
  const execution = draft.edit(id).execution!;
  execution.attachment!.nudges = 0;
  execution.engine.retries = {};
  return draft.find(id)!;
}

export const findingLine = (f: Finding) => `- ${f.id} [${f.severity}] ${f.location}: ${f.text}`;

export function requestReview(
  state: State,
  ctx: Context,
  input: { id: string; summary: string; responses?: FindingResponse[]; branchPushed: boolean; head?: string; direct?: boolean },
): Result {
  return apply(state, ctx, (draft) => {
    const task = reporting(draft, input.id, "developer");
    if (task.status !== "in_progress") fail("not_allowed", `${task.key} is ${statusName(task.status)}`);
    const execution = draft.edit(task.id).execution!;
    if (!execution.prUrl && !input.direct) fail("not_allowed", "Record the pull request first");
    if (!input.branchPushed) fail("not_allowed", "Push the branch first");
    const round = execution.reviewRounds + 1;
    execution.currentReview = { round, requestedAt: ctx.now, verdict: null, ...(input.head ? { head: input.head } : {}) };
    draft.comment(task.id, {
      type: "comment",
      text: input.summary,
      reviewRequest: { round, responses: input.responses ?? [] },
    });
    reported(draft, task.id);
    moveTo(draft, task.id, "in_review");
  });
}

export function submitReview(
  state: State,
  ctx: Context,
  input: { id: string; verdict: Verdict; findings: Finding[]; direct?: boolean; checkFirst?: boolean },
): Result {
  return apply(state, ctx, (draft) => {
    // A reviewer may withdraw its approval until the merge, such as after talking with a person.
    const before = draft.find(input.id);
    const withdrawing =
      input.verdict === "changes_requested" &&
      before?.status === "in_review" &&
      before.execution?.currentReview?.verdict === "approved" &&
      (!before.attention || isMergeFlag(before));
    const task = reporting(draft, input.id, "reviewer", withdrawing);
    const review = task.execution!.currentReview;
    if (task.status !== "in_review" || !review || (review.verdict && !withdrawing)) {
      fail("not_allowed", `${task.key} is not waiting for a review`);
    }
    const blocking = input.findings.filter((f) => f.severity === "blocking");
    if (input.verdict === "approved" && blocking.length) {
      fail("invalid", "A review with blocking findings cannot approve");
    }
    if (input.verdict === "changes_requested" && !input.findings.length) {
      fail("invalid", "Say what to change, as findings");
    }
    if (new Set(input.findings.map((f) => f.id)).size !== input.findings.length) {
      fail("invalid", "Give each finding its own id");
    }
    const text = input.findings.map(findingLine).join("\n");
    // Approved, but with findings worth another round. Only while one is left after it, so that
    // optional fixes never end in asking for a person.
    const { fixFindings, maxRounds } = draft.settings;
    const sentBack =
      input.verdict === "approved" &&
      input.findings.length > 0 &&
      (fixFindings === "while_rounds_left" || (fixFindings === "first_review" && review.round === 1 && !task.execution!.approvedOnce)) &&
      task.execution!.reviewRounds + 1 < maxRounds;
    draft.comment(task.id, {
      type: "review",
      text: text || "No findings",
      review: { round: review.round, verdict: input.verdict, findings: input.findings, ...(sentBack ? { sentBack } : {}) },
    });
    reported(draft, task.id);
    if (input.verdict === "changes_requested") {
      if (withdrawing) clearAttention(draft, task.id);
      returnToDeveloper(draft, task.id, `Open findings:\n${text}`);
      return;
    }
    if (sentBack) {
      const what =
        "Approved, with findings to fix before it is merged. Fix each, or say why not in `responses` of `request_review`, then push.";
      draft.comment(task.id, { type: "system", text: what, author: { kind: "engine" } });
      returnToDeveloper(draft, task.id, what);
      return;
    }
    const execution = draft.edit(task.id).execution!;
    execution.currentReview!.verdict = "approved";
    // What comes after an approval, such as failing checks, gets rounds of its own. Only once, or
    // work that is approved and fails its checks each time would go round for ever.
    if (!execution.approvedOnce) {
      execution.approvedOnce = true;
      execution.reviewRounds = 0;
    }
    // With a check still to run, a person is asked once it has passed.
    if (draft.settings.mergeMode === "manual" && !input.checkFirst) {
      raiseAttention(draft, task.id, "awaiting_merge", input.direct ? "Approved. Merge it." : "Approved. Merge the PR.", {
        kind: "engine",
      });
    }
  });
}

export function requestInput(state: State, ctx: Context, id: string, message: string, asked?: unknown[]): Result {
  return apply(state, ctx, (draft) => {
    const task = reporting(draft, id, null);
    if (!message.trim()) fail("invalid", "Say what is needed");
    const given = asked?.length
      ? (inputQuestions(asked) ?? fail("invalid", "Each question needs its own text and header"))
      : null;
    const written = questionsInMessage(message);
    // JSON is no message to read, also where the same was passed properly.
    const text = written ? questionsAsMessage(given ?? written) : message;
    raiseAttention(draft, task.id, "question", text, undefined, given ?? written ?? undefined);
  });
}
