import { expect } from "vitest";
import type { Context, Project, Result, State } from "../shared/core/change";
import { DEFAULT_SETTINGS, type Actor, type Comment, type Effect, type Settings, type Task } from "../shared/core/model";
import { emptyExecution } from "../shared/core/tasks";

export const person: Actor = { kind: "person", name: "sam" };
export const dev: Actor = { kind: "agent", session: "dev-1" };
export const reviewer: Actor = { kind: "agent", session: "rev-1" };
export const engine: Actor = { kind: "engine" };

/** A small in-memory stand-in for the service: applies results to the state. */
export class World {
  tasks = new Map<string, Task>();
  comments: Comment[] = [];
  effects: Effect[] = [];
  project: Project = {
    prefix: "PRJ",
    nextNumber: 1,
    automation: "running",
    settings: { ...DEFAULT_SETTINGS },
  };
  private ids = 0;

  get state(): State {
    return { project: this.project, tasks: this.tasks };
  }

  ctx(actor: Actor = person): Context {
    return { actor, now: "2026-01-01T00:00:00Z", newId: () => `id${++this.ids}` };
  }

  settings(patch: Partial<Settings>) {
    Object.assign(this.project.settings, patch);
    return this;
  }

  paused() {
    this.project.automation = "paused";
    return this;
  }

  /** Puts a task straight into the world, bypassing the rules. */
  seed(id: string, patch: Partial<Task> = {}): Task {
    const task: Task = {
      id,
      key: id,
      title: id,
      description: "",
      acceptance: "",
      status: "backlog",
      priority: "medium",
      rank: 1,
      labels: [],
      dependsOn: [],
      parentId: null,
      developerPreset: null,
      reviewerPreset: null,
      execution: patch.parentId ? null : emptyExecution(),
      attention: null,
      proposal: null,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      version: 1,
      ...patch,
    };
    this.tasks.set(id, task);
    return task;
  }

  /** A started task with an agent attached. */
  started(
    id: string,
    status: "in_progress" | "in_review",
    options: { pr?: boolean; verdict?: "approved" | null; rounds?: number; patch?: Partial<Task> } = {},
  ): Task {
    const role = status === "in_review" ? "reviewer" : "developer";
    const session = role === "reviewer" ? "rev-1" : "dev-1";
    const execution = emptyExecution();
    execution.attachment = {
      workspace: `ws-${id}`,
      session,
      role,
      preset: null,
      attachedAt: "2026-01-01T00:00:00Z",
      adopted: false,
      nudges: 1,
    };
    execution.sessions = [
      { session, role, preset: null, startedAt: "2026-01-01T00:00:00Z", endedAt: null, outcome: null },
    ];
    execution.prUrl = options.pr === false ? null : `https://example.test/pr/${id}`;
    execution.reviewRounds = options.rounds ?? 0;
    if (status === "in_review") {
      execution.currentReview = { round: 1, requestedAt: "now", verdict: options.verdict ?? null };
    }
    return this.seed(id, { status, execution, ...options.patch });
  }

  run<R extends Result<object>>(result: R): Extract<R, { ok: true }> {
    if (!result.ok) throw new Error(result.error);
    for (const task of result.changes.tasks) this.tasks.set(task.id, task);
    this.comments.push(...result.changes.comments);
    this.effects.push(...result.changes.effects);
    this.project.nextNumber = result.changes.nextNumber;
    return result as Extract<R, { ok: true }>;
  }

  get(id: string): Task {
    return this.tasks.get(id)!;
  }
}

export function refused(result: Result<object>, pattern: RegExp) {
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error).toMatch(pattern);
}
