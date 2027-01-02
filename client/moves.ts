// What a person should know, and is asked, before moving a task, and which moves can be taken back (spec 4.9).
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

/**
 * Whether moving the task back would restore it, decided from the task as it is before the move.
 * `running` is its project's automation.
 */
export function undoable(task: WithPr, to: Status, running: boolean): boolean {
  if (task.parent || task.agent || task.attention || confirmation(task, to)) return false;
  const waiting = (status: Status) => status === "backlog" || status === "todo";
  if (to === task.status) return false;
  if (waiting(task.status)) {
    if (waiting(to)) return true;
    // What waited on a done or cancelled task, or a queued one itself, may be started at once.
    if (running) return false;
    if (to === "cancelled") return true;
    if (to === "done") return !task.branch;
    return to === "in_progress" || to === "in_review";
  }
  // Restoring one with a pull request keeps it from being closed.
  if (task.status === "cancelled") return waiting(to) && !task.prUrl;
  // Out of In Review the review is dropped, and out of Done the task is reopened.
  return task.status === "in_progress" && !running && (waiting(to) || to === "in_review");
}

/** The last move, while it can be taken back. */
export interface Offer {
  projectId: string;
  /** The project's automation as the move was made. */
  running: boolean;
  to: Status;
  /** How many tasks were moved. */
  count: number;
  /** Those still where the move put them. `seen` once the list has shown one there. */
  tasks: { id: string; key: string; from: Status; seen: boolean }[];
}

/**
 * The offer as it stands now that the tasks and projects read this, or null once there is nothing
 * to offer. The same object when nothing changed.
 */
export function standing(
  offer: Offer,
  tasks: { id: string; status: Status }[],
  projects: { id: string; automation: "running" | "paused" }[],
): Offer | null {
  const project = projects.find((p) => p.id === offer.projectId);
  if (project && (project.automation === "running") !== offer.running) return null;
  let changed = false;
  const left = offer.tasks.flatMap((moved) => {
    const now = tasks.find((t) => t.id === moved.id)?.status;
    // One that is not listed, as while another project is shown, says nothing.
    if (!now || (now === offer.to && moved.seen)) return [moved];
    if (now === offer.to) {
      changed = true;
      return [{ ...moved, seen: true }];
    }
    // The list may not have been read since the move.
    if (now === moved.from && !moved.seen) return [moved];
    changed = true;
    return [];
  });
  if (!left.length) return null;
  return changed ? { ...offer, tasks: left } : offer;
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
