// Creating and editing tasks and comments.
import { apply, fail, type Context, type Draft, type Result, type State } from "./change";
import { setDependencies } from "./dependencies";
import { isClosed, isStarted } from "./lifecycle";
import type { Priority, Status, Task } from "./model";

export interface NewTask {
  title: string;
  description?: string;
  acceptance?: string;
  status?: Status;
  priority?: Priority;
  rank?: number;
  labels?: string[];
  dependsOn?: string[];
  parentId?: string | null;
  developerPreset?: string | null;
  reviewerPreset?: string | null;
}

export function emptyExecution(): NonNullable<Task["execution"]> {
  return {
    attachment: null,
    branch: null,
    prUrl: null,
    reviewRounds: 0,
    currentReview: null,
    previousPrs: [],
    sessions: [],
    engine: { retries: {}, nextRetryAt: null, lastFailure: null },
  };
}

function requireTitle(title: string): string {
  return title.trim() || fail("invalid", "A title is required");
}

/** Adds a task to the draft. The caller has already decided that the status is allowed. */
export function insertTask(draft: Draft, input: NewTask & { status: Status }): Task {
  const parentId = input.parentId ?? null;
  if (parentId) {
    const parent = draft.find(parentId) ?? fail("not_found", `No task ${parentId}`);
    if (parent.parentId) fail("invalid", "Only one level of sub-tasks is supported");
    if (isClosed(parent.status)) fail("not_allowed", `${parent.key} is ${parent.status}`);
    if (input.labels?.length || input.developerPreset || input.reviewerPreset) {
      fail("invalid", "Sub-tasks have no labels or preset overrides");
    }
  }
  const ranks = draft.all().map((t) => t.rank);
  const task = draft.add({
    id: draft.ctx.newId(),
    key: draft.allocateKey(),
    title: requireTitle(input.title),
    description: input.description ?? "",
    acceptance: input.acceptance ?? "",
    status: input.status,
    priority: input.priority ?? "medium",
    rank: input.rank ?? Math.max(0, ...ranks) + 1,
    labels: input.labels ?? [],
    dependsOn: [],
    parentId,
    developerPreset: input.developerPreset ?? null,
    reviewerPreset: input.reviewerPreset ?? null,
    execution: parentId ? null : emptyExecution(),
    attention: null,
    proposal: null,
    createdAt: draft.ctx.now,
    updatedAt: draft.ctx.now,
    version: 1,
  });
  if (input.dependsOn?.length) setDependencies(draft, task.id, input.dependsOn);
  draft.log(task.id, "created", task.status);
  return task;
}

export function createTask(state: State, ctx: Context, input: NewTask): Result<{ id: string }> {
  return apply(state, ctx, (draft) => {
    const status = input.status ?? (input.parentId ? "todo" : "backlog");
    const allowed: Status[] = input.parentId ? ["todo"] : ["backlog", "todo"];
    if (!allowed.includes(status)) fail("not_allowed", `A task cannot be created as ${status}`);
    return { id: insertTask(draft, { ...input, status }).id };
  });
}

export type TaskEdit = Partial<Omit<NewTask, "status" | "parentId">>;

const FROZEN_FIELDS = ["title", "description", "acceptance", "dependsOn"] as const;

export function editTask(draft: Draft, id: string, edit: TaskEdit): void {
  const task = draft.edit(id);
  const touchesFrozen = FROZEN_FIELDS.some((field) => edit[field] !== undefined);
  // The criteria a reviewer judges against must not move under a working agent.
  if (touchesFrozen && !task.parentId && isStarted(task.status) && draft.running && !task.attention) {
    fail("frozen", `${task.key} is ${task.status}; pause automation or flag it to edit it`);
  }
  if (task.parentId && (edit.labels?.length || edit.developerPreset || edit.reviewerPreset)) {
    fail("invalid", "Sub-tasks have no labels or preset overrides");
  }
  const { dependsOn, title, ...rest } = edit;
  Object.assign(task, Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)));
  if (title !== undefined) task.title = requireTitle(title);
  if (dependsOn !== undefined) setDependencies(draft, id, dependsOn);
  draft.log(id, "edited", Object.keys(edit).join(", "));
}

export function updateTask(state: State, ctx: Context, id: string, edit: TaskEdit): Result {
  return apply(state, ctx, (draft) => editTask(draft, id, edit));
}

export function addComment(state: State, ctx: Context, id: string, text: string): Result {
  return apply(state, ctx, (draft) => {
    if (!draft.find(id)) fail("not_found", `No task ${id}`);
    if (!text.trim()) fail("invalid", "A comment needs text");
    draft.comment(id, { type: "comment", text });
  });
}
