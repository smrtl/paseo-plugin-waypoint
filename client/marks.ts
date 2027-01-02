// What is shown of the checks and reviews of a pull request, on cards and in the task panel.
import type { PrStatus } from "../shared/core/engine-ports";

export interface Mark {
  icon: string;
  tone: "good" | "bad" | "muted";
  /** Shown beside the icon. */
  count?: number;
  /** The same in words. */
  label: string;
}

const REVIEW = {
  approved: "Approved on GitHub",
  changes_requested: "Changes requested on GitHub",
  required: "Review required on GitHub",
};

/** "Review required" has no mark, as it would be on every card of a protected repository. */
export function cardMarks(pr: PrStatus | null): Mark[] {
  if (!pr) return [];
  const marks: Mark[] = [];
  // Comments, unlike the icons of the phases, so that neither is read as the reviewer agent's verdict.
  if (pr.review === "changes_requested") marks.push({ icon: "MessageSquareDiff", tone: "bad", label: REVIEW.changes_requested });
  if (pr.review === "approved") marks.push({ icon: "MessageSquareCheck", tone: "good", label: REVIEW.approved });
  const failed = pr.failing.length;
  if (pr.checks === "passed") marks.push({ icon: "Check", tone: "good", label: "checks passed" });
  if (pr.checks === "pending") marks.push({ icon: "Clock", tone: "muted", label: "checks running" });
  if (pr.checks === "failed") {
    marks.push({ icon: "X", tone: "bad", count: failed, label: `${failed} ${failed === 1 ? "check" : "checks"} failed` });
  }
  return marks;
}

/** How many failing checks are named. */
const NAMED = 5;

/** The lines under the pull request in the task panel. */
export function prLines(pr: PrStatus | null): string[] {
  if (!pr) return [];
  const { counts, failing, review } = pr;
  const lines: string[] = [];
  if (!counts) lines.push("Checks could not be read");
  else {
    const said = (["passed", "failed", "running", "skipped"] as const).filter((k) => counts[k]).map((k) => `${counts[k]} ${k}`);
    if (said.length) lines.push(said.join(", "));
  }
  lines.push(...failing.slice(0, NAMED));
  if (failing.length > NAMED) lines.push(`and ${failing.length - NAMED} more`);
  if (review) lines.push(REVIEW[review]);
  return lines;
}
