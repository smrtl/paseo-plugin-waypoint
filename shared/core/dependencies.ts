import { fail, type Draft } from "./change";
import { isClosed } from "./lifecycle";
import type { Task } from "./model";

export function isSatisfied(task: Task, byId: (id: string) => Task | undefined): boolean {
  return task.dependsOn.every((id) => {
    const target = byId(id);
    return !target || isClosed(target.status);
  });
}

/** The unmet dependencies, for "waits on PRJ-2". */
export function waitingOn(task: Task, byId: (id: string) => Task | undefined): Task[] {
  return task.dependsOn.flatMap((id) => {
    const target = byId(id);
    return target && !isClosed(target.status) ? [target] : [];
  });
}

export function blocks(task: Task, all: Iterable<Task>): Task[] {
  return [...all].filter((other) => other.dependsOn.includes(task.id));
}

/** Replaces the dependencies of a task after checking them. */
export function setDependencies(draft: Draft, id: string, dependsOn: string[]): void {
  const task = draft.edit(id);
  const unique = [...new Set(dependsOn)];
  for (const targetId of unique) {
    const target = draft.find(targetId) ?? fail("not_found", `No task ${targetId}`);
    if (targetId === id) fail("invalid", `${task.key} cannot depend on itself`);
    if (target.parentId !== task.parentId) {
      fail("invalid", "Sub-tasks depend on siblings, and top-level tasks on top-level tasks");
    }
    if (reaches(draft, targetId, id)) {
      fail("invalid", `${task.key} -> ${target.key} would create a dependency cycle`);
    }
  }
  task.dependsOn = unique;
}

function reaches(draft: Draft, from: string, to: string): boolean {
  const seen = new Set<string>();
  const queue = [from];
  while (queue.length) {
    const id = queue.pop()!;
    if (id === to) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    queue.push(...(draft.find(id)?.dependsOn ?? []));
  }
  return false;
}
