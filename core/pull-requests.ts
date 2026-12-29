// The only writer of PR-driven transitions (spec 8.1).
import { apply, fail, type Context, type Result, type State } from "./change";
import { cancelRun, clearAttention, isStarted, moveTo, raiseAttention, returnToDeveloper } from "./lifecycle";

export type PrEvent = "merged" | "closed" | "conflict" | "checks_failed";

export function pullRequestEvent(state: State, ctx: Context, id: string, event: PrEvent): Result {
  return apply(state, ctx, (draft) => {
    const task = draft.find(id) ?? fail("not_found", `No task ${id}`);
    const execution = task.execution;
    if (!execution?.prUrl || task.status === "done" || task.status === "cancelled") return;

    if (event === "merged") {
      if (task.status === "proposed") return;
      cancelRun(draft, task);
      draft.log(id, "merged", execution.prUrl);
      moveTo(draft, id, "done");
      return;
    }

    if (event === "closed") {
      // Backlog and todo tasks cannot need input; a flagged task keeps its reason.
      if (!isStarted(task.status) || task.attention) return;
      draft.comment(id, { type: "system", text: "The PR was closed without merging" });
      raiseAttention(draft, id, "pr_closed", "The PR was closed without merging");
      cancelRun(draft, task);
      return;
    }

    // Conflicts and failing checks matter once approved. Before that they are expected.
    if (task.status !== "in_review" || execution.currentReview?.verdict !== "approved") return;
    const reason = task.attention?.reason;
    if (reason && reason !== "awaiting_merge" && reason !== "merge_failed") return;
    const what = event === "conflict" ? "The PR has a merge conflict" : "The PR checks failed";
    draft.comment(id, { type: "system", text: what });
    clearAttention(draft, id);
    returnToDeveloper(draft, id, what);
  });
}
