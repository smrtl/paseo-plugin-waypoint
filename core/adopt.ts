// Tasks for agents that Waypoint did not start (spec 4.6).
import { apply, fail, type Context, type Draft, type Result, type State } from "./change";
import { attach, moveTo } from "./lifecycle";
import { insertTask, type NewTask } from "./tasks";

/** The service checks beforehand that the session and workspace exist. */
export interface Session {
  session: string;
  workspace: string;
  branch: string | null;
}

function adopt(draft: Draft, id: string, input: Session): void {
  attach(draft, id, {
    session: input.session,
    workspace: input.workspace,
    role: "developer",
    preset: null,
    attachedAt: draft.ctx.now,
    adopted: true,
    nudges: 0,
  });
  draft.edit(id).execution!.branch = input.branch;
}

export function createAttached(
  state: State,
  ctx: Context,
  task: Omit<NewTask, "status" | "parentId">,
  session: Session,
): Result<{ id: string }> {
  return apply(state, ctx, (draft) => {
    const { id } = insertTask(draft, { ...task, status: "in_progress" });
    adopt(draft, id, session);
    return { id };
  });
}

export function attachExisting(state: State, ctx: Context, id: string, session: Session): Result {
  return apply(state, ctx, (draft) => {
    const task = draft.find(id) ?? fail("not_found", `No task ${id}`);
    if (task.parentId || (task.status !== "backlog" && task.status !== "todo")) {
      fail("not_allowed", "Only a backlog or todo task can be adopted");
    }
    if (task.execution?.attachment) fail("not_allowed", `${task.key} already has an agent`);
    adopt(draft, id, session);
    moveTo(draft, id, "in_progress");
  });
}
