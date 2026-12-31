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

/** What moving the task would stop, close or leave behind, each as the rest of a sentence. */
function effectsOf(task: Moved, to: Status): string[] {
  if (task.parent) return [];
  const effects: string[] = [];
  const started = task.status === "in_progress" || task.status === "in_review";
  // Starting a task leaves the agent it has.
  if (task.agent && (started || (to !== "in_progress" && to !== "in_review"))) effects.push("stops its agent");
  const open = task.subtaskCount.total - task.subtaskCount.done;
  if (open && (to === "done" || to === "cancelled")) {
    effects.push(`marks ${open} open sub-task${open === 1 ? "" : "s"} ${to}`);
  }
  if (to === "done" && started && task.branch) effects.push("may leave unmerged work behind");
  return effects;
}

/** The effects of a move in one sentence, or null when it needs no confirmation. */
export function moveWarning(task: Moved, to: Status): string | null {
  const effects = effectsOf(task, to);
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

export interface DropZone {
  /** `effects` is a move that is asked about first. */
  kind: "free" | "effects" | "blocked";
  /** Why it is refused, or what follows from it. */
  lines: string[];
}

type Dropped = WithPr & Pick<TaskSummary, "blocked" | "waitingOn">;

/** What a column says while the task is dragged over the board. */
export function dropZone(task: Dropped, to: Status, running: boolean): DropZone {
  const why = task.blocked[to];
  if (why) return { kind: "blocked", lines: [why] };
  const asked = confirmation(task, to);
  const lines = effectsOf(task, to).map((effect) => effect[0].toUpperCase() + effect.slice(1));
  if (asked?.offerClose) lines.push("Its pull request may still be open");
  // What a running automation does next, which is nothing to ask about.
  if (running && !task.parent) {
    if (to === "in_progress" && task.status === "todo") lines.push("Queues it for an agent");
    if (to === "todo" && !task.waitingOn.length) lines.push("An agent may pick it up");
  }
  return { kind: asked ? "effects" : "free", lines };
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
