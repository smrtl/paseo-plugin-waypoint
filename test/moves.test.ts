import { describe, expect, it } from "vitest";
import { moveWarning } from "../client/moves";

const task = {
  key: "PRJ-1",
  status: "in_progress" as const,
  parent: null,
  agent: null,
  branch: null,
  subtaskCount: { done: 0, total: 0 },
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
