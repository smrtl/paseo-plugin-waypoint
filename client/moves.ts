// What a person should know before moving a task (spec 4.9).
import type { Status } from "../shared/core/model";
import type { TaskSummary } from "../shared/views";

type Moved = Pick<TaskSummary, "key" | "status" | "parent" | "agent" | "branch" | "subtaskCount">;

/** What moving the task would stop, close or leave behind, or null when it needs no confirmation. */
export function moveWarning(task: Moved, to: Status): string | null {
  if (task.parent) return null;
  const effects: string[] = [];
  if (task.agent) effects.push("stops its agent");
  const open = task.subtaskCount.total - task.subtaskCount.done;
  if (open && (to === "done" || to === "cancelled")) {
    effects.push(`marks ${open} open sub-task${open === 1 ? "" : "s"} ${to}`);
  }
  const started = task.status === "in_progress" || task.status === "in_review";
  if (to === "done" && started && task.branch) effects.push("may leave unmerged work behind");
  if (!effects.length) return null;
  const last = effects.pop()!;
  return `Moving ${task.key} ${effects.length ? `${effects.join(", ")} and ${last}` : last}.`;
}
