import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { blocks, waitingOn } from "../shared/core/dependencies";
import { DEFAULT_SETTINGS } from "../shared/core/model";
import { nextReady, readyTasks } from "../shared/core/ordering";
import { phase, type Live } from "../shared/core/phase";
import { propose, similarTasks } from "../shared/core/proposals";
import { addComment, createTask, updateTask } from "../shared/core/tasks";
import { dev, refused, World } from "./support";

describe("creating tasks", () => {
  it("allocates keys and defaults", () => {
    const w = new World();
    const a = w.run(createTask(w.state, w.ctx(), { title: " First " })).id;
    const b = w.run(createTask(w.state, w.ctx(), { title: "Step", parentId: a })).id;
    expect(w.get(a)).toMatchObject({ key: "PRJ-1", title: "First", status: "backlog", priority: "medium" });
    expect(w.get(b)).toMatchObject({ key: "PRJ-2", status: "todo", execution: null });
    expect(w.project.nextNumber).toBe(3);
  });

  it("refuses bad input", () => {
    const w = new World();
    w.seed("A");
    w.seed("A1", { parentId: "A", status: "todo" });
    refused(createTask(w.state, w.ctx(), { title: " " }), /title/);
    refused(createTask(w.state, w.ctx(), { title: "x", status: "in_progress" }), /cannot be created/);
    refused(createTask(w.state, w.ctx(), { title: "x", parentId: "A1" }), /one level/);
    refused(createTask(w.state, w.ctx(), { title: "x", parentId: "A", labels: ["l"] }), /no labels/);
    expect(w.project.nextNumber).toBe(1);
  });
});

describe("content freeze", () => {
  const edit = (w: World, value: Parameters<typeof updateTask>[3]) => updateTask(w.state, w.ctx(), "A", value);

  it.each([
    [{ title: "x" }],
    [{ description: "x" }],
    [{ acceptance: "x" }],
    [{ dependsOn: [] }],
  ])("freezes %o on a started task", (value) => {
    const w = new World();
    w.started("A", "in_progress");
    refused(edit(w, value), /pause automation/);
    w.paused();
    w.run(edit(w, value));
  });

  it("allows other fields, comments, flagged tasks and sub-tasks", () => {
    const w = new World();
    w.started("A", "in_review");
    w.seed("A1", { parentId: "A", status: "todo" });
    w.run(edit(w, { priority: "high" }));
    w.run(addComment(w.state, w.ctx(), "A", "note"));
    w.run(updateTask(w.state, w.ctx(), "A1", { title: "renamed" }));
    w.get("A").attention = { reason: "question", message: "?", raisedBy: dev, since: "now" };
    w.run(edit(w, { acceptance: "clearer" }));
  });
});

describe("an edit that says what it started from", () => {
  const edit = (w: World, value: Parameters<typeof updateTask>[3]) => updateTask(w.state, w.ctx(), "A", value);
  const seeded = () => {
    const w = new World();
    w.seed("A", { title: "Old", description: "d", acceptance: "a" });
    return w;
  };

  it.each(["title", "description", "acceptance"] as const)("is refused if the %s changed meanwhile", (field) => {
    const w = seeded();
    w.run(edit(w, { [field]: "theirs" }));
    const before = structuredClone(w.get("A"));
    const result = edit(w, { [field]: "mine", priority: "high", was: { [field]: "stale" } });
    refused(result, new RegExp(`The ${field} changed while you were editing it`));
    expect(result).toMatchObject({ code: "not_allowed" });
    expect(w.get("A")).toEqual(before);
  });

  it("is saved if the text is still what it was, and does not keep `was`", () => {
    const w = seeded();
    // Another field changing does not matter.
    w.run(edit(w, { priority: "high" }));
    const result = w.run(edit(w, { title: "New", was: { title: "Old" } }));
    expect(w.get("A")).toMatchObject({ title: "New", priority: "high" });
    expect(w.get("A")).not.toHaveProperty("was");
    expect(result.changes.activity.map((e) => e.detail)).toEqual(["title"]);
  });
});

describe("dependencies", () => {
  const depend = (w: World, id: string, on: string[]) => updateTask(w.state, w.ctx(), id, { dependsOn: on });

  it("rejects cycles, self and mixed levels", () => {
    const w = new World();
    ["A", "B", "C"].forEach((id) => w.seed(id));
    w.seed("A1", { parentId: "A", status: "todo" });
    w.run(depend(w, "B", ["A"]));
    w.run(depend(w, "C", ["B", "B"]));
    expect(w.get("C").dependsOn).toEqual(["B"]);
    refused(depend(w, "A", ["C"]), /cycle/);
    refused(depend(w, "A", ["A"]), /itself/);
    refused(depend(w, "B", ["A1"]), /siblings/);
    refused(depend(w, "A1", ["B"]), /siblings/);
    refused(depend(w, "A", ["nope"]), /No task/);
    expect(blocks(w.get("A"), w.tasks.values()).map((t) => t.id)).toEqual(["B"]);
  });
});

describe("next ready (6)", () => {
  it("orders ready todo tasks by priority, rank and age", () => {
    const w = new World();
    w.seed("low", { status: "todo", priority: "low" });
    w.seed("late", { status: "todo", rank: 2 });
    w.seed("early", { status: "todo", rank: 1, createdAt: "2025-01-01" });
    w.seed("newer", { status: "todo", rank: 1 });
    w.seed("backlog", { priority: "highest" });
    w.seed("blocked", { status: "todo", priority: "highest", dependsOn: ["backlog"] });
    w.seed("sub", { status: "todo", priority: "highest", parentId: "late" });
    expect(readyTasks(w.tasks).map((t) => t.id)).toEqual(["early", "newer", "late", "low"]);
    expect(waitingOn(w.get("blocked"), (id) => w.tasks.get(id)).map((t) => t.id)).toEqual(["backlog"]);
    w.get("backlog").status = "cancelled";
    expect(nextReady(w.tasks)?.id).toBe("blocked");
  });
});

describe("phase (4.10)", () => {
  const idle: Live = { activeRole: null, mergeBlocked: false };
  type Row = [string, "in_progress" | "in_review", string | null, "approved" | null, Partial<Live>, "manual" | "auto", string];
  const rows: Row[] = [
    ["no developer", "in_progress", null, null, {}, "manual", "queued"],
    ["developer active", "in_progress", null, null, { activeRole: "developer" }, "manual", "working"],
    ["flagged", "in_progress", "stalled", null, { activeRole: "developer" }, "manual", "needs input"],
    ["awaiting reviewer", "in_review", null, null, {}, "manual", "queued"],
    ["developer still finishing", "in_review", null, null, { activeRole: "developer" }, "manual", "queued"],
    ["reviewer active", "in_review", null, null, { activeRole: "reviewer" }, "manual", "reviewing"],
    ["checks pending", "in_review", null, "approved", { mergeBlocked: true }, "auto", "waiting for checks"],
    ["approval missing", "in_review", null, "approved", { mergeBlocked: true, needsReview: true }, "auto", "waiting for approval"],
    ["merging", "in_review", null, "approved", {}, "auto", "merging"],
    ["manual approval", "in_review", "awaiting_merge", "approved", {}, "manual", "approved"],
    ["manual, approval missing", "in_review", "awaiting_merge", "approved", { needsReview: true }, "manual", "waiting for approval"],
    ["review flagged", "in_review", "merge_failed", "approved", {}, "auto", "needs input"],
  ];

  it.each(rows)("%s", (_, status, reason, verdict, live, mergeMode, name) => {
    const w = new World();
    const task = w.started("A", status, { verdict, rounds: 1 });
    if (reason) task.attention = { reason: reason as never, message: "m", raisedBy: dev, since: "now" };
    expect(phase(task, { ...idle, ...live }, { ...DEFAULT_SETTINGS, mergeMode })).toEqual({
      name,
      round: 2,
      maxRounds: 3,
    });
  });

  it.each(["proposed", "backlog", "todo", "done", "cancelled"] as const)("none for %s", (status) => {
    const w = new World();
    expect(phase(w.seed("A", { status }), idle, DEFAULT_SETTINGS)).toBeNull();
  });
});

describe("proposals (4.8)", () => {
  const input = { title: "Add retry to the sync job", description: "d", rationale: "flaky" };

  it("records the source and suggests similar tasks", () => {
    const w = new World();
    w.seed("A", { title: "Retry for sync job", status: "todo" });
    w.seed("A1", { parentId: "A", status: "todo" });
    const result = w.run(
      propose(w.state, w.ctx(dev), { ...input, sourceTask: "A1", dependsOnSource: true, suggestedPriority: "low" }),
    );
    expect(w.get(result.id)).toMatchObject({
      status: "proposed",
      priority: "low",
      dependsOn: ["A"],
      proposal: { sourceTask: "A", sourceSession: "dev-1" },
    });
    expect(result.similar).toEqual(["A"]);
    expect(readyTasks(w.tasks).map((t) => t.id)).toEqual(["A"]);
  });

  it("limits each session but not people", () => {
    const w = new World().settings({ maxProposalsPerSession: 1 });
    w.run(propose(w.state, w.ctx(dev), input));
    refused(propose(w.state, w.ctx(dev), input), /limit/);
    w.run(propose(w.state, w.ctx(), input));
    w.run(propose(w.state, w.ctx(), input));
  });

  it("ignores closed tasks and unrelated titles", () => {
    const w = new World();
    w.seed("A", { title: input.title, status: "done" });
    w.seed("B", { title: "Dark theme colours" });
    expect(similarTasks(input.title, w.tasks.values())).toEqual([]);
  });
});

describe("portability", () => {
  it("core imports only itself", () => {
    const dir = join(__dirname, "../shared/core");
    for (const file of readdirSync(dir)) {
      const source = readFileSync(join(dir, file), "utf8");
      for (const [, from] of source.matchAll(/(?:from|import)\s*\(?\s*"([^"]+)"/g)) {
        expect(from, `${file} imports ${from}`).toMatch(/^\.\//);
      }
    }
  });
});
