import { describe, expect, it } from "vitest";
import { answer, detach, flag, forceDone, moveBlocker, retry, sendBackToRework, setStatus } from "../shared/core/manual";
import { STATUSES, type Status, type Surface } from "../shared/core/model";
import { accept, dismiss } from "../shared/core/proposals";
import { dev, refused, World } from "./support";

const move = (w: World, id: string, to: Status, surface: Surface = "ui") =>
  setStatus(w.state, w.ctx(), { id, to, surface });

describe("which manual moves are allowed (4.9)", () => {
  type Row = [from: Status, to: Status, mode: "running" | "paused", surface: Surface, pr: boolean, allowed: boolean];
  const rows: Row[] = [
    // any -> backlog, todo
    ...(["backlog", "todo", "in_progress", "in_review", "done", "cancelled"] as Status[]).flatMap(
      (from): Row[] => [
        [from, "backlog", "running", "cli", true, true],
        [from, "todo", "running", "mcp", true, true],
      ],
    ),
    // any -> cancelled
    ...(["backlog", "todo", "in_progress", "in_review", "done"] as Status[]).map(
      (from): Row => [from, "cancelled", "running", "cli", true, true],
    ),
    // a person may queue a task while running
    ["todo", "in_progress", "running", "ui", false, true],
    ["todo", "in_progress", "running", "cli", false, false],
    ["backlog", "in_progress", "running", "ui", false, false],
    // otherwise engine-owned while running
    ["in_progress", "in_review", "running", "ui", true, false],
    ["in_review", "in_progress", "running", "ui", true, false],
    ["done", "in_progress", "running", "ui", false, false],
    // free while paused
    ["todo", "in_progress", "paused", "cli", false, true],
    ["in_progress", "in_review", "paused", "cli", true, true],
    ["in_review", "in_progress", "paused", "ui", true, true],
    // done is evidence-based
    ["backlog", "done", "running", "cli", false, true],
    ["todo", "done", "running", "mcp", false, true],
    ["in_progress", "done", "running", "ui", false, true],
    ["in_review", "done", "running", "ui", false, true],
    ["in_progress", "done", "running", "cli", false, false],
    ["in_review", "done", "paused", "mcp", false, false],
    ["backlog", "done", "paused", "ui", true, false],
    ["in_review", "done", "running", "ui", true, false],
    ["cancelled", "done", "running", "ui", false, false],
    // proposals move only through accept and dismiss
    ["proposed", "backlog", "running", "ui", false, false],
    ["proposed", "todo", "paused", "ui", false, false],
    ["proposed", "cancelled", "paused", "ui", false, false],
    ["backlog", "proposed", "paused", "ui", false, false],
  ];

  it.each(rows)("%s -> %s (%s, %s, pr=%s): %s", (from, to, mode, surface, pr, allowed) => {
    const w = new World();
    w.project.automation = mode;
    const task = w.seed("A", { status: from });
    if (pr) task.execution!.prUrl = "https://example.test/pr/1";
    const result = move(w, "A", to, surface);
    expect(result.ok).toBe(allowed);
    if (allowed) {
      w.run(result);
      expect(w.get("A").status).toBe(to);
    }
  });

  it("does not queue a task that waits on another", () => {
    const w = new World();
    w.seed("B", { status: "todo" });
    w.seed("A", { status: "todo", dependsOn: ["B"] });
    refused(move(w, "A", "in_progress"), /Waits on/);
  });

  it("has a reason for every refusal", () => {
    const w = new World();
    for (const from of STATUSES) {
      const task = w.seed("A", { status: from });
      for (const to of STATUSES) {
        const blocker = moveBlocker(task, to, { automation: "running", surface: "cli" });
        expect(blocker === null || blocker.length > 0).toBe(true);
      }
    }
  });
});

describe("effects of manual moves", () => {
  it.each(["todo", "backlog"] as const)("to %s: cancels the run, clears attention, keeps work", (to) => {
    const w = new World();
    w.started("A", "in_review", {
      patch: { attention: { reason: "stalled", message: "m", raisedBy: { kind: "engine" }, since: "now" } },
    });
    w.run(move(w, "A", to));
    const { execution, attention } = w.get("A");
    expect(attention).toBeNull();
    expect(execution!.currentReview).toBeNull();
    expect(execution!.attachment?.session).toBe("rev-1");
    expect(execution!.prUrl).not.toBeNull();
    expect(w.effects).toEqual([{ type: "cancel_run", taskId: "A", session: "rev-1" }]);
    expect(w.comments).toEqual([]);
  });

  it("cancel closes open sub-tasks, releases the workspace and can close the PR", () => {
    const w = new World();
    w.started("A", "in_progress");
    w.seed("A1", { parentId: "A", status: "in_progress" });
    w.seed("A2", { parentId: "A", status: "done" });
    w.run(setStatus(w.state, w.ctx(), { id: "A", to: "cancelled", surface: "ui", closePr: true }));
    expect([w.get("A1").status, w.get("A2").status]).toEqual(["cancelled", "done"]);
    expect(w.get("A").execution!.attachment).toBeNull();
    expect(w.get("A").execution!.sessions[0].outcome).toBe("cancelled");
    expect(w.effects.map((e) => e.type)).toEqual(["cancel_run", "close_pr", "archive_workspace"]);

    w.run(move(w, "A", "backlog"));
    expect(w.get("A1").status).toBe("cancelled");
  });

  it("keeps the workspace when archiving is off", () => {
    const w = new World().settings({ archiveWorkspaceOnDone: false });
    w.started("A", "in_progress", { pr: false });
    w.run(move(w, "A", "done"));
    expect(w.effects.map((e) => e.type)).toEqual(["cancel_run"]);
    expect(w.get("A").execution!.attachment).toBeNull();
  });

  it("closing a parent as done closes open sub-tasks as done", () => {
    const w = new World();
    w.seed("A", { status: "todo" });
    w.seed("A1", { parentId: "A", status: "todo" });
    w.run(move(w, "A", "done"));
    expect(w.get("A1").status).toBe("done");
  });

  it("moving a parent to backlog leaves sub-tasks alone", () => {
    const w = new World();
    w.seed("A", { status: "todo" });
    w.seed("A1", { parentId: "A", status: "in_progress" });
    w.run(move(w, "A", "backlog"));
    expect(w.get("A1").status).toBe("in_progress");
  });

  it.each(["todo", "backlog", "in_progress"] as const)("reopening to %s forgets the merged PR", (to) => {
    const w = new World().paused();
    const task = w.seed("A", { status: "done" });
    task.execution!.prUrl = "pr-1";
    task.execution!.reviewRounds = 2;
    w.run(move(w, "A", to));
    expect(w.get("A").execution).toMatchObject({ prUrl: null, previousPrs: ["pr-1"], reviewRounds: 0 });
  });

  it("refuses a stale expected status", () => {
    const w = new World();
    w.seed("A", { status: "todo" });
    refused(setStatus(w.state, w.ctx(), { id: "A", to: "done", expectedFrom: "backlog", surface: "ui" }), /not backlog/);
  });

  it("limits sub-task statuses and ignores engine ownership for them", () => {
    const w = new World();
    w.seed("A", { status: "in_progress" });
    w.seed("A1", { parentId: "A", status: "todo" });
    w.run(move(w, "A1", "in_progress", "mcp"));
    refused(move(w, "A1", "backlog"), /cannot be backlog/);
    w.seed("A", { status: "done" });
    refused(move(w, "A1", "todo"), /A is done/);
  });

  it("leaves the state untouched when refused", () => {
    const w = new World();
    const task = w.started("A", "in_progress");
    const before = structuredClone(task);
    move(w, "A", "in_review");
    expect(w.get("A")).toEqual(before);
  });
});

describe("attention", () => {
  it("flag keeps the status and attachment and cancels the run", () => {
    const w = new World();
    w.started("A", "in_progress");
    w.run(flag(w.state, w.ctx(), "A", "Please check"));
    expect(w.get("A")).toMatchObject({ status: "in_progress", attention: { reason: "other" } });
    expect(w.get("A").execution!.attachment).not.toBeNull();
    expect(w.effects.map((e) => e.type)).toEqual(["cancel_run"]);
    refused(flag(w.state, w.ctx(), "A", "again"), /already/);
  });

  it("is only valid on started tasks and needs a message", () => {
    const w = new World();
    w.seed("A", { status: "todo" });
    refused(flag(w.state, w.ctx(), "A", "x"), /cannot need input/);
    w.started("B", "in_progress");
    refused(flag(w.state, w.ctx(), "B", " "), /what is needed/);
  });

  const flagged = (reason: string, rounds = 3) => {
    const w = new World();
    w.started("A", "in_progress", {
      rounds,
      patch: { attention: { reason: reason as never, message: "m", raisedBy: { kind: "engine" }, since: "now" } },
    });
    w.get("A").execution!.engine.retries = { crash: 2 };
    return w;
  };

  it("answering adds a comment and resets counters, but not the status", () => {
    const w = flagged("question");
    w.run(answer(w.state, w.ctx(), "A", "Use SQLite"));
    expect(w.get("A")).toMatchObject({ status: "in_progress", attention: null });
    expect(w.get("A").execution).toMatchObject({ reviewRounds: 3, engine: { retries: {} }, attachment: { nudges: 0 } });
    expect(w.comments[0]).toMatchObject({ type: "comment", text: "Use SQLite" });
  });

  it("answering max_rounds resets the rounds", () => {
    const w = flagged("max_rounds");
    w.run(answer(w.state, w.ctx(), "A", "Try again"));
    expect(w.get("A").execution!.reviewRounds).toBe(0);
  });

  it.each(["awaiting_merge", "permission"])("answering does not resolve %s", (reason) => {
    const w = flagged(reason);
    refused(answer(w.state, w.ctx(), "A", "ok"), /does not resolve/);
  });

  it.each([
    ["merge_failed", true],
    ["pr_closed", true],
    ["permission", true],
    ["max_rounds", false],
    ["question", true],
    ["awaiting_merge", false],
  ])("retry on %s: %s", (reason, allowed) => {
    const w = flagged(reason);
    expect(retry(w.state, w.ctx(), "A").ok).toBe(allowed);
  });

  it.each(["merge_failed", "other"] as const)("an answer to %s on an approved task goes to the developer", (reason) => {
    const w = new World();
    w.started("A", "in_review", {
      verdict: "approved",
      rounds: 2,
      patch: { attention: { reason, message: "m", raisedBy: { kind: "engine" }, since: "now" } },
    });
    w.run(answer(w.state, w.ctx(), "A", "Rename it"));
    expect(w.get("A")).toMatchObject({ status: "in_progress", attention: null });
    expect(w.get("A").execution).toMatchObject({ reviewRounds: 0, currentReview: null });
  });

  it("send back to rework restarts the loop and needs a comment", () => {
    const w = new World();
    w.started("A", "in_review", {
      verdict: "approved",
      rounds: 2,
      patch: { attention: { reason: "awaiting_merge", message: "m", raisedBy: { kind: "engine" }, since: "now" } },
    });
    refused(sendBackToRework(w.state, w.ctx(), "A", ""), /comment is required/);
    w.run(sendBackToRework(w.state, w.ctx(), "A", "Not quite"));
    expect(w.get("A")).toMatchObject({ status: "in_progress", attention: null });
    expect(w.get("A").execution).toMatchObject({ reviewRounds: 0, currentReview: null });
  });

  it("detach releases the agent and holds the task for a person", () => {
    const w = new World();
    w.started("A", "in_progress");
    w.run(detach(w.state, w.ctx(), "A"));
    expect(w.get("A").execution!.attachment).toBeNull();
    expect(w.get("A").attention).toMatchObject({ reason: "other", message: "Agent detached by sam" });
    refused(detach(w.state, w.ctx(), "A"), /no agent/);
  });
});

describe("force done", () => {
  it("is app only and closes sub-tasks", () => {
    const w = new World();
    w.started("A", "in_review");
    w.seed("A1", { parentId: "A", status: "todo" });
    refused(forceDone(w.state, w.ctx(), { id: "A", surface: "cli", closePr: false }), /Only the app/);
    const { changes } = w.run(forceDone(w.state, w.ctx(), { id: "A", surface: "ui", closePr: true }));
    expect([w.get("A").status, w.get("A1").status]).toEqual(["done", "done"]);
    expect(changes.activity.map((a) => a.kind)).toContain("manual_override");
    expect(w.effects.map((e) => e.type)).toContain("close_pr");
  });
});

describe("accept and dismiss", () => {
  it("moves only proposals", () => {
    const w = new World();
    w.seed("A", { status: "proposed" });
    w.seed("B", { status: "proposed" });
    w.run(accept(w.state, w.ctx(), { id: "A", to: "todo", edit: { priority: "high" } }));
    expect(w.get("A")).toMatchObject({ status: "todo", priority: "high" });
    w.run(dismiss(w.state, w.ctx(), "B", "Not now"));
    expect(w.get("B").status).toBe("cancelled");
    expect(w.comments[0]).toMatchObject({ type: "comment", text: "Dismissed: Not now" });
    refused(accept(w.state, w.ctx(), { id: "A", to: "todo" }), /Only a proposal/);
    refused(dismiss(w.state, w.ctx(), "A"), /Only a proposal/);
  });
});

it("lets no agent finish its own work by way of todo", () => {
  const w = new World();
  w.started("A", "in_progress", { pr: false });
  w.run(setStatus(w.state, w.ctx(dev), { id: "A", to: "todo", surface: "mcp" }));
  refused(setStatus(w.state, w.ctx(dev), { id: "A", to: "done", surface: "mcp" }), /Only the app/);
  w.run(setStatus(w.state, w.ctx(), { id: "A", to: "done", surface: "ui" }));
});
