import { isSatisfied } from "./dependencies";
import { PRIORITIES, type Task } from "./model";

type Ranked = Pick<Task, "priority" | "rank" | "createdAt">;

export function compareReady(a: Ranked, b: Ranked): number {
  return (
    PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority) ||
    a.rank - b.rank ||
    a.createdAt.localeCompare(b.createdAt)
  );
}

/** Ready tasks in the order the engine picks them. */
export function readyTasks(tasks: ReadonlyMap<string, Task>): Task[] {
  return [...tasks.values()]
    .filter((t) => !t.parentId && t.status === "todo" && isSatisfied(t, (id) => tasks.get(id)))
    .sort(compareReady);
}

/** The one the engine picks next, out of those it `can` start. */
export const nextReady = (tasks: ReadonlyMap<string, Task>, can: (task: Task) => boolean = () => true): Task | null =>
  readyTasks(tasks).find(can) ?? null;
