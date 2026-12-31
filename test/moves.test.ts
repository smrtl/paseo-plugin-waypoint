import { describe, expect, it } from "vitest";
import { canForceDone, confirmation, dropZone, forceDoneConfirmation, moveWarning } from "../client/moves";

const task = {
  key: "PRJ-1",
  status: "in_progress" as const,
  parent: null,
  agent: null,
  branch: null,
  subtaskCount: { done: 0, total: 0 },
  prUrl: null,
  attention: null,
};

describe("moving a task", () => {
  it("warns about the agent, open sub-tasks and unmerged work", () => {
    const busy = { ...task, agent: "developer" as const, branch: "prj-1-a", subtaskCount: { done: 1, total: 3 } };
    expect(moveWarning(busy, "done")).toBe(
      "Moving PRJ-1 stops its agent, marks 2 open sub-tasks done and may leave unmerged work behind.",
    );
    expect(moveWarning(busy, "todo")).toBe("Moving PRJ-1 stops its agent.");
    expect(moveWarning({ ...task, branch: "prj-1-a" }, "done")).toBe("Moving PRJ-1 may leave unmerged work behind.");
  });

  it("asks nothing when nothing is lost", () => {
    expect(moveWarning(task, "done")).toBeNull();
    expect(moveWarning({ ...task, branch: "prj-1-a" }, "todo")).toBeNull();
    expect(moveWarning({ ...task, parent: "PRJ-2" }, "done")).toBeNull();
  });
});

const withPr = { ...task, status: "todo" as const, prUrl: "https://forge.test/pr/1" };
const closed = { reason: "pr_closed" as const, message: "", raisedBy: { kind: "engine" as const }, since: "" };

describe("cancelling a task with a pull request", () => {
  it("always asks, and offers to close it", () => {
    expect(confirmation(withPr, "cancelled")).toEqual({
      text: "Cancel PRJ-1? Its pull request may still be open.",
      offerClose: true,
    });
    expect(confirmation({ ...withPr, agent: "developer" }, "cancelled")).toEqual({
      text: "Moving PRJ-1 stops its agent. Its pull request may still be open.",
      offerClose: true,
    });
  });

  it("does not offer to close one that is closed or merged", () => {
    const flagged = { ...withPr, status: "in_review" as const, attention: closed };
    expect(confirmation(flagged, "cancelled")).toBeNull();
    expect(confirmation({ ...flagged, agent: "developer" }, "cancelled")).toMatchObject({ offerClose: false });
    expect(confirmation({ ...withPr, status: "done" }, "cancelled")).toBeNull();
  });

  it("asks only about what else is lost on other moves", () => {
    expect(confirmation(withPr, "backlog")).toBeNull();
    expect(confirmation({ ...withPr, agent: "developer" }, "backlog")).toEqual({
      text: "Moving PRJ-1 stops its agent.",
      offerClose: false,
    });
    expect(confirmation(task, "cancelled")).toBeNull();
  });
});

describe("forcing a task to done", () => {
  it("is offered for an unfinished top-level task with a pull request", () => {
    expect(canForceDone(withPr)).toBe(true);
    expect(canForceDone({ ...withPr, status: "in_review" })).toBe(true);
    for (const status of ["proposed", "done", "cancelled"] as const) {
      expect(canForceDone({ ...withPr, status })).toBe(false);
    }
    expect(canForceDone({ ...withPr, prUrl: null })).toBe(false);
    expect(canForceDone({ ...withPr, parent: "PRJ-2" })).toBe(false);
  });

  it("always asks, naming what it unblocks and what it stops", () => {
    expect(forceDoneConfirmation({ ...withPr, blocks: [] })).toEqual({
      text: "PRJ-1 will be done without its pull request being merged.",
      offerClose: true,
    });
    expect(forceDoneConfirmation({ ...withPr, agent: "developer", blocks: ["PRJ-2", "PRJ-3"] }).text).toBe(
      "PRJ-1 will be done without its pull request being merged. This unblocks PRJ-2, PRJ-3. Moving PRJ-1 stops its agent.",
    );
    expect(forceDoneConfirmation({ ...withPr, attention: closed, blocks: [] }).offerClose).toBe(false);
  });
});

describe("a column while a task is dragged", () => {
  const dragged = { ...task, blocked: {}, waitingOn: [] as string[] };

  it("says why a move is refused", () => {
    const refused = { ...dragged, blocked: { in_review: "The engine decides what is in review" } };
    expect(dropZone(refused, "in_review", true)).toEqual({
      kind: "blocked",
      lines: ["The engine decides what is in review"],
    });
  });

  it("lists what a move that is asked about does", () => {
    expect(dropZone({ ...dragged, agent: "developer" }, "backlog", true)).toEqual({
      kind: "effects",
      lines: ["Stops its agent"],
    });
    expect(dropZone({ ...dragged, ...withPr, agent: null }, "cancelled", false)).toEqual({
      kind: "effects",
      lines: ["Its pull request may still be open"],
    });
  });

  it("says what a running automation does with the task", () => {
    const queued = { ...dragged, status: "todo" as const };
    expect(dropZone(queued, "in_progress", true)).toEqual({ kind: "free", lines: ["Queues it for an agent"] });
    expect(dropZone(queued, "in_progress", false)).toEqual({ kind: "free", lines: [] });
    const done = { ...dragged, status: "done" as const };
    expect(dropZone(done, "todo", true)).toEqual({ kind: "free", lines: ["An agent may pick it up"] });
    expect(dropZone({ ...done, waitingOn: ["PRJ-2"] }, "todo", true).lines).toEqual([]);
  });
});
