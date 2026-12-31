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

export const nextReady = (tasks: ReadonlyMap<string, Task>): Task | null =>
  readyTasks(tasks)[0] ?? null;
