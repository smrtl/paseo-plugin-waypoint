import type { Role, Settings, Task } from "./model";

export type PhaseName =
  | "queued"
  | "working"
  | "needs input"
  | "reviewing"
  | "waiting for checks"
  | "waiting for approval"
  | "merging"
  | "approved";

export interface Phase {
  name: PhaseName;
  round: number;
  maxRounds: number;
}

export interface Live {
  /** Role of the attached agent if it is working now. */
  activeRole: Role | null;
  /** The forge still waits on checks or branch protection. */
  mergeBlocked: boolean;
  /** Nothing but a person's approval on the pull request is missing. */
  needsReview?: boolean;
}

/** Computed for display and the API. Never stored. Null for tasks that have not started. */
export function phase(
  task: Task,
  live: Live,
  settings: Pick<Settings, "maxRounds" | "mergeMode">,
): Phase | null {
  if (task.parentId || (task.status !== "in_progress" && task.status !== "in_review")) return null;
  return {
    name: phaseName(task, live, settings.mergeMode),
    round: (task.execution?.reviewRounds ?? 0) + 1,
    maxRounds: settings.maxRounds,
  };
}

function phaseName(task: Task, live: Live, mergeMode: Settings["mergeMode"]): PhaseName {
  if (task.attention) {
    if (task.attention.reason !== "awaiting_merge") return "needs input";
    return live.needsReview ? "waiting for approval" : "approved";
  }
  if (task.status === "in_progress") {
    return live.activeRole === "developer" ? "working" : "queued";
  }
  if (task.execution?.currentReview?.verdict === "approved") {
    if (live.needsReview) return "waiting for approval";
    if (live.mergeBlocked) return "waiting for checks";
    return mergeMode === "auto" ? "merging" : "approved";
  }
  return live.activeRole === "reviewer" ? "reviewing" : "queued";
}
