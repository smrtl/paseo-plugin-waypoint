// Follow-up work suggested by agents or people (spec 4.8).
import { apply, fail, type Context, type Result, type State } from "./change";
import { isClosed, moveTo } from "./lifecycle";
import type { Priority, Task } from "./model";
import { editTask, insertTask, type TaskEdit } from "./tasks";

export interface NewProposal {
  title: string;
  description: string;
  rationale: string;
  suggestedPriority?: Priority;
  sourceTask?: string;
  dependsOnSource?: boolean;
}

export function propose(
  state: State,
  ctx: Context,
  input: NewProposal,
): Result<{ id: string; similar: string[] }> {
  return apply(state, ctx, (draft) => {
    const session = ctx.actor.kind === "agent" ? ctx.actor.session : null;
    const limit = state.project.settings.maxProposalsPerSession;
    if (session) {
      const made = draft.all().filter((t) => t.proposal?.sourceSession === session).length;
      if (made >= limit) fail("limit", `This session already made ${limit} proposals, the limit`);
    }
    if (!input.rationale.trim()) fail("invalid", "Say why this is needed");
    const source = input.sourceTask ? draft.find(input.sourceTask) : undefined;
    if (input.sourceTask && !source) fail("not_found", `No task ${input.sourceTask}`);
    // A sub-task's follow-up belongs to its parent's line of work.
    const sourceId = source ? (source.parentId ?? source.id) : null;

    const similar = similarTasks(input.title, draft.all()).map((t) => t.id);
    const task = insertTask(draft, {
      title: input.title,
      description: input.description,
      priority: input.suggestedPriority,
      status: "proposed",
      dependsOn: input.dependsOnSource && sourceId ? [sourceId] : [],
    });
    task.proposal = {
      rationale: input.rationale,
      sourceTask: sourceId,
      sourceSession: session,
      suggestedPriority: input.suggestedPriority ?? null,
    };
    return { id: task.id, similar };
  });
}

export function accept(
  state: State,
  ctx: Context,
  input: { id: string; to: "backlog" | "todo"; edit?: TaskEdit },
): Result {
  return apply(state, ctx, (draft) => {
    const task = draft.find(input.id);
    if (task?.status !== "proposed") fail("not_allowed", "Only a proposal can be accepted");
    if (input.edit) editTask(draft, input.id, input.edit);
    moveTo(draft, input.id, input.to);
  });
}

export function dismiss(state: State, ctx: Context, id: string, reason?: string): Result {
  return apply(state, ctx, (draft) => {
    if (draft.find(id)?.status !== "proposed") fail("not_allowed", "Only a proposal can be dismissed");
    if (reason?.trim()) draft.comment(id, { type: "comment", text: `Dismissed: ${reason}` });
    moveTo(draft, id, "cancelled");
  });
}

const words = (title: string) =>
  new Set(title.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2));

/** Open tasks sharing at least half of their title words. A hint, never a block. */
export function similarTasks(title: string, tasks: Iterable<Task>): Task[] {
  const wanted = words(title);
  return [...tasks].filter((task) => {
    if (isClosed(task.status)) return false;
    const other = words(task.title);
    const shared = [...wanted].filter((w) => other.has(w)).length;
    return shared > 0 && shared / (wanted.size + other.size - shared) >= 0.5;
  });
}
