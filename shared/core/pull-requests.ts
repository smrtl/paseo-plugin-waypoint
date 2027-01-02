// The only writer of PR-driven transitions (spec 8.1).
import { apply, fail, type Context, type Result, type State } from "./change";
import { cancelRun, clearAttention, isMergeFlag, isStarted, moveTo, raiseAttention, returnToDeveloper } from "./lifecycle";
import type { PrStatus, PullRequest } from "./engine-ports";
import type { Task } from "./model";

export type PrEvent = "merged" | "closed" | "conflict" | "checks_failed";

/** What the app shows of a pull request. Null once it is merged or closed. */
export function prStatus({ state, checks, checkCounts, failing, review }: PullRequest): PrStatus | null {
  if (state !== "open") return null;
  // Without a single check, and where they cannot be read, `checks` does not speak of any.
  const any = !!checkCounts && Object.values(checkCounts).some((n) => n > 0);
  return { checks: any ? checks : null, counts: checkCounts, failing, review };
}

export function pullRequestEvent(
  state: State,
  ctx: Context,
  id: string,
  event: PrEvent,
  /** Names of the failed checks, when known. */
  failing: string[] = [],
  extra: {
    /** What to tell the developer, where the usual words about a pull request do not fit. */
    text?: string;
    /** The commit of the base branch with the work, when Waypoint merged it itself. */
    mergedSha?: string;
    /** Something a person should know about that merge. */
    note?: string;
    /** The server it was pushed to. */
    pushedTo?: string;
    /** The pull request is left behind: the work was merged without it. */
    leftPr?: boolean;
  } = {},
): Result {
  return apply(state, ctx, (draft) => {
    const task = draft.find(id) ?? fail("not_found", `No task ${id}`);
    const execution = task.execution;
    if (!(execution?.prUrl || execution?.branch) || task.status === "done" || task.status === "cancelled") return;

    if (event === "merged") {
      if (task.status === "proposed") return;
      cancelRun(draft, task);
      draft.log(id, "merged", (!extra.leftPr && execution.prUrl) || execution.branch!);
      const { branch, currentReview } = execution;
      if (extra.note) draft.comment(id, { type: "system", text: extra.note });
      if (extra.mergedSha) draft.edit(id).execution!.mergedSha = extra.mergedSha;
      if (extra.pushedTo) draft.edit(id).execution!.pushedTo = extra.pushedTo;
      if (extra.leftPr && execution.prUrl) {
        const left = draft.edit(id).execution!;
        left.previousPrs.push(left.prUrl!);
        left.prUrl = null;
      }
      moveTo(draft, id, "done");
      // After the workspace is archived, so the branch is no longer checked out.
      const head = currentReview?.mergeSha ?? currentReview?.head;
      if (currentReview?.merging && head && branch) {
        draft.effect({ type: "delete_branch", taskId: id, branch, head });
      }
      return;
    }

    if (event === "closed") {
      if (!execution.prUrl) return;
      // Backlog and todo tasks cannot need input; a flagged task keeps its reason.
      const waitingToMerge = ["awaiting_merge", "merge_failed"].includes(task.attention?.reason ?? "");
      const told = task.attention?.reason === "pr_closed";
      if (!isStarted(task.status) || (task.attention && !waitingToMerge && !told)) return;
      if (execution.closedPr !== execution.prUrl) draft.edit(id).execution!.closedPr = execution.prUrl!;
      if (told) return;
      clearAttention(draft, id);
      raiseAttention(draft, id, "pr_closed", "The PR was closed without merging");
      cancelRun(draft, task);
      return;
    }

    // Conflicts and failing checks matter once approved. Before that they are expected.
    if (task.status !== "in_review" || execution.currentReview?.verdict !== "approved") return;
    const reason = task.attention?.reason;
    if (reason && reason !== "awaiting_merge" && reason !== "merge_failed") return;
    const what =
      extra.text ??
      (event === "conflict"
        ? "The PR has a merge conflict. Merge the latest base branch from origin into your branch, resolve it, test and push."
        : `The PR checks failed${failing.length ? `: ${failing.join(", ")}` : ""}. Fix them and push.`);
    draft.comment(id, { type: "system", text: what });
    clearAttention(draft, id);
    returnToDeveloper(draft, id, what);
  });
}

/** A review on the pull request that asks for changes. */
export interface OutsideReview {
  id: string;
  author: string;
  bot: boolean;
}

/** Which of the reviews the developer has not been given yet. */
export const unhandledReviews = <T extends OutsideReview>(task: Task, reviews: T[]): T[] =>
  reviews.filter((r) => !task.execution?.handledReviews?.includes(r.id));

/**
 * The reviews to send the task back for now. Others wait: for a developer at work to report, or for
 * a person to settle what the task needs. A person's review settles that the rounds have run out.
 */
export function reviewsToTake<T extends OutsideReview>(task: Task, reviews: T[]): T[] {
  const reason = task.attention?.reason;
  const found = unhandledReviews(task, reviews);
  const { attachment } = task.execution ?? {};
  // Someone's own agent is not watched, so it is let finish its turn and hand over first.
  if (task.status === "in_review" && attachment?.adopted) return [];
  if (task.status === "in_review" && (!reason || isMergeFlag(task))) return found;
  return reason === "max_rounds" && found.some((r) => !r.bot) ? found : [];
}

/**
 * Hands reviews made on the pull request to the developer. The limit on rounds is there to stop
 * agents from going back and forth, so a person's review starts the count again. A bot's does not:
 * it may come with every push.
 */
export function pullRequestReviewed(state: State, ctx: Context, id: string, reviews: (OutsideReview & { text: string })[]): Result {
  return apply(state, ctx, (draft) => {
    const task = draft.find(id) ?? fail("not_found", `No task ${id}`);
    const taken = reviewsToTake(task, reviews);
    if (!taken.length) return;
    for (const { author, bot, text } of taken) {
      draft.comment(id, {
        type: bot ? "system" : "comment",
        text: `${author} requested changes on the pull request:\n\n${text}`,
        ...(bot ? {} : { author: { kind: "person", name: author } }),
      });
      draft.log(id, "pr_changes_requested", author);
    }
    clearAttention(draft, id);
    // A reviewer still at work has nothing left to judge.
    if (task.execution!.attachment?.role === "reviewer" && !task.execution!.currentReview?.verdict) cancelRun(draft, task);
    const execution = draft.edit(id).execution!;
    execution.handledReviews = [...(execution.handledReviews ?? []), ...taken.map((r) => r.id)];
    const authors = taken.map((r) => r.author).join(", ");
    if (taken.every((r) => r.bot)) return returnToDeveloper(draft, id, `Changes requested on the pull request by ${authors}`);
    execution.reviewRounds = 0;
    execution.currentReview = null;
    moveTo(draft, id, "in_progress");
  });
}

/** Notes that someone was asked on the forge to look again. The engine reads this back after a restart. */
export function reviewRequested(state: State, ctx: Context, id: string, login: string): Result {
  return apply(state, ctx, (draft) => draft.log(id, "pr_review_requested", login));
}

/** A closed pull request is open again, so closing it once more is news. */
export function pullRequestReopened(state: State, ctx: Context, id: string): Result {
  return apply(state, ctx, (draft) => {
    if (draft.find(id)?.execution?.closedPr) delete draft.edit(id).execution!.closedPr;
  });
}

/** Recorded before the merge call, so the branch is still deleted if the plugin stops in between. */
export function startMerge(state: State, ctx: Context, id: string, sha: string): Result {
  return apply(state, ctx, (draft) => {
    const task = draft.edit(id);
    const review = task.execution?.currentReview;
    if (task.status !== "in_review" || review?.verdict !== "approved") {
      fail("not_allowed", `${task.key} is not an approved review`);
    }
    review.merging = true;
    // What gets merged, which is what the branch can be deleted at. Kept apart from the approved
    // commit: a merge that fails must not leave later commits looking reviewed.
    if (review.mergeSha !== sha) delete review.mergeTries;
    review.mergeSha = sha;
    draft.log(id, "merge_started");
  });
}

/** Recorded before the base can get the commit, so that it is recognised there whatever happens next. */
export function recordMergeTry(state: State, ctx: Context, id: string, commit: string, host?: string): Result {
  return apply(state, ctx, (draft) => {
    const review = draft.edit(id).execution?.currentReview;
    if (!review?.merging) return fail("not_allowed", "The merge was called off");
    review.mergeTries = [...(review.mergeTries ?? []), host ? { commit, host } : { commit }];
  });
}

/**
 * For a review without a pull request, in a project that has come to use them: it goes back to the
 * developer to open one. That is nobody's fault, so it costs no review round.
 */
export function needsPullRequest(state: State, ctx: Context, id: string): Result {
  return apply(state, ctx, (draft) => {
    const task = draft.find(id);
    if (task?.status !== "in_review" || !task.execution?.currentReview || task.execution.prUrl) return;
    draft.comment(id, {
      type: "system",
      text: "This project now uses pull requests. Push the branch, open a pull request and record it with `task_execution_set_pr`, then ask for a review again.",
    });
    clearAttention(draft, id);
    draft.edit(id).execution!.currentReview = null;
    moveTo(draft, id, "in_progress");
  });
}

/** An approval covers the commits that were reviewed, not ones pushed since. */
export function reviewAgain(state: State, ctx: Context, id: string, head: string): Result {
  return apply(state, ctx, (draft) => {
    const task = draft.edit(id);
    const execution = task.execution;
    if (task.status !== "in_review" || execution?.currentReview?.verdict !== "approved") return;
    const text = execution.currentReview.head
      ? "Commits were pushed after the approval, so they are reviewed too."
      : "The reviewed commit is not known, so it is reviewed again before the merge.";
    draft.comment(id, { type: "system", text });
    clearAttention(draft, id);
    execution.currentReview = { round: execution.reviewRounds + 1, requestedAt: ctx.now, verdict: null, head };
  });
}
