// What a person should know, and is asked, before moving a task (spec 4.9).
import type { Status } from "../shared/core/model";
import type { TaskSummary } from "../shared/views";

type Moved = Pick<TaskSummary, "key" | "status" | "parent" | "agent" | "branch" | "subtaskCount">;
type WithPr = Moved & Pick<TaskSummary, "prUrl" | "attention">;

export interface Confirmation {
  text: string;
  /** Whether to offer closing the pull request along with it. */
  offerClose: boolean;
}

/** Whether there is a pull request that may still be open. A done task's was merged or given up on. */
const mayBeOpen = (task: WithPr) => !!task.prUrl && task.status !== "done" && task.attention?.reason !== "pr_closed";

/** What moving the task would stop, close or leave behind, or null when it needs no confirmation. */
export function moveWarning(task: Moved, to: Status): string | null {
  if (task.parent) return null;
  const effects: string[] = [];
  const started = task.status === "in_progress" || task.status === "in_review";
  // Starting a task leaves the agent it has.
  if (task.agent && (started || (to !== "in_progress" && to !== "in_review"))) effects.push("stops its agent");
  const open = task.subtaskCount.total - task.subtaskCount.done;
  if (open && (to === "done" || to === "cancelled")) {
    effects.push(`marks ${open} open sub-task${open === 1 ? "" : "s"} ${to}`);
  }
  if (to === "done" && started && task.branch) effects.push("may leave unmerged work behind");
  if (!effects.length) return null;
  const last = effects.pop()!;
  return `Moving ${task.key} ${effects.length ? `${effects.join(", ")} and ${last}` : last}.`;
}

/** What to ask before moving the task, or null to move it at once. */
export function confirmation(task: WithPr, to: Status): Confirmation | null {
  const warning = moveWarning(task, to);
  // Its pull request is asked about even when nothing else is at stake.
  if (to === "cancelled" && !task.parent && mayBeOpen(task)) {
    return { text: `${warning ?? `Cancel ${task.key}?`} Its pull request may still be open.`, offerClose: true };
  }
  return warning ? { text: warning, offerClose: false } : null;
}

/** Whether the app offers to finish a task without its pull request being merged. */
export function canForceDone(task: WithPr): boolean {
  return !task.parent && !!task.prUrl && !["proposed", "done", "cancelled"].includes(task.status);
}

export function forceDoneConfirmation(task: WithPr & { blocks: string[] }): Confirmation {
  const parts = [`${task.key} will be done without its pull request being merged.`];
  if (task.blocks.length) parts.push(`This unblocks ${task.blocks.join(", ")}.`);
  const warning = moveWarning(task, "done");
  if (warning) parts.push(warning);
  return { text: parts.join(" "), offerClose: mayBeOpen(task) };
}
