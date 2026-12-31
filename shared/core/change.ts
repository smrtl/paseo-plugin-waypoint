import type { Activity, Actor, Comment, Effect, Settings, Task } from "./model";

export interface Project {
  prefix: string;
  nextNumber: number;
  automation: "running" | "paused";
  settings: Settings;
}

export interface State {
  project: Project;
  tasks: ReadonlyMap<string, Task>;
}

export interface Context {
  now: string;
  newId(): string;
  actor: Actor;
}

/** Takes back the effects of a type that a task still has waiting. */
export type Withdrawal = Pick<Effect, "taskId" | "type">;

export interface Changes {
  /** New and changed tasks. */
  tasks: Task[];
  comments: Comment[];
  activity: Activity[];
  effects: Effect[];
  /** Effects asked for earlier that are not wanted any more. */
  withdrawn: Withdrawal[];
  /** Set when a task key was allocated. */
  nextNumber: number;
}

export type ErrorCode = "not_found" | "invalid" | "not_allowed" | "frozen" | "limit";

export class DomainError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export type Result<T = object> =
  | ({ ok: true; changes: Changes } & T)
  | { ok: false; code: ErrorCode; error: string };

export function fail(code: ErrorCode, message: string): never {
  throw new DomainError(code, message);
}

/** Collects the edits of one command. Nothing escapes if the command fails. */
export class Draft {
  private readonly touched = new Map<string, Task>();
  private readonly comments: Comment[] = [];
  private readonly activity: Activity[] = [];
  private readonly effects: Effect[] = [];
  private readonly withdrawn: Withdrawal[] = [];
  private nextNumber: number;

  constructor(
    readonly state: State,
    readonly ctx: Context,
  ) {
    this.nextNumber = state.project.nextNumber;
  }

  get settings(): Settings {
    return this.state.project.settings;
  }

  get running(): boolean {
    return this.state.project.automation === "running";
  }

  find(id: string): Task | undefined {
    return this.touched.get(id) ?? this.state.tasks.get(id);
  }

  all(): Task[] {
    const merged = new Map(this.state.tasks);
    for (const [id, task] of this.touched) merged.set(id, task);
    return [...merged.values()];
  }

  children(id: string): Task[] {
    return this.all().filter((task) => task.parentId === id);
  }

  /** A private copy of the task that will be saved. */
  edit(id: string): Task {
    const existing = this.touched.get(id);
    if (existing) return existing;
    const task = this.state.tasks.get(id) ?? fail("not_found", `No task ${id}`);
    const copy = structuredClone(task);
    copy.version += 1;
    copy.updatedAt = this.ctx.now;
    this.touched.set(id, copy);
    return copy;
  }

  add(task: Task): Task {
    this.touched.set(task.id, task);
    return task;
  }

  allocateKey(): string {
    return `${this.state.project.prefix}-${this.nextNumber++}`;
  }

  comment(taskId: string, comment: Pick<Comment, "type" | "text"> & Partial<Comment>): void {
    this.comments.push({
      id: this.ctx.newId(),
      taskId,
      createdAt: this.ctx.now,
      author: this.ctx.actor,
      ...comment,
    });
  }

  log(taskId: string, kind: string, detail = ""): void {
    this.activity.push({ taskId, at: this.ctx.now, actor: this.ctx.actor, kind, detail });
  }

  effect(effect: Effect): void {
    this.effects.push(effect);
  }

  withdraw(withdrawal: Withdrawal): void {
    this.withdrawn.push(withdrawal);
  }

  changes(): Changes {
    return {
      tasks: [...this.touched.values()],
      comments: this.comments,
      activity: this.activity,
      effects: this.effects,
      withdrawn: this.withdrawn,
      nextNumber: this.nextNumber,
    };
  }
}

export function apply<T extends object>(
  state: State,
  ctx: Context,
  command: (draft: Draft) => T | void,
): Result<T> {
  const draft = new Draft(state, ctx);
  try {
    const extra = (command(draft) ?? {}) as T;
    return { ok: true, changes: draft.changes(), ...extra };
  } catch (error) {
    if (error instanceof DomainError) return { ok: false, code: error.code, error: error.message };
    throw error;
  }
}
