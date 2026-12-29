import { describe, expect, it } from "vitest";
import { attachExisting, createAttached } from "../shared/core/adopt";
import { requestInput, requestReview, submitReview } from "../shared/core/agents";
import type { Finding } from "../shared/core/model";
import { pullRequestEvent, type PrEvent } from "../shared/core/pull-requests";
import { dev, engine, person, refused, reviewer, World } from "./support";

const blocking: Finding = { id: "f1", severity: "blocking", location: "a.ts:1", text: "Broken" };
const minor: Finding = { id: "f2", severity: "non_blocking", location: "a.ts:2", text: "Nit" };

const request = (w: World, actor = dev, branchPushed = true) =>
  requestReview(w.state, w.ctx(actor), { id: "A", summary: "Done", branchPushed });
const submit = (w: World, verdict: "approved" | "changes_requested", findings: Finding[], actor = reviewer) =>
  submitReview(w.state, w.ctx(actor), { id: "A", verdict, findings });

describe("request_review", () => {
  it("moves to review and records the round", () => {
    const w = new World();
    w.started("A", "in_progress", { rounds: 1 });
    w.run(request(w));
    expect(w.get("A")).toMatchObject({ status: "in_review" });
    expect(w.get("A").execution).toMatchObject({
      currentReview: { round: 2, verdict: null },
      attachment: { nudges: 0 },
    });
  });

  it("is refused without the right caller, PR or push", () => {
    const w = new World();
    w.started("A", "in_progress");
    refused(request(w, reviewer), /not attached/);
    refused(requestReview(w.state, w.ctx(person), { id: "A", summary: "", branchPushed: true }), /not attached/);
    refused(request(w, dev, false), /Push/);
    w.get("A").execution!.prUrl = null;
    refused(request(w), /pull request/);
  });
});

describe("submit_review", () => {
  it("cannot be called by the developer on their own work", () => {
    const w = new World();
    w.started("A", "in_progress");
    w.run(request(w));
    refused(submit(w, "approved", [], dev), /Only the reviewer/);
  });

  it("rejects approval with blocking findings", () => {
    const w = new World();
    w.started("A", "in_review");
    refused(submit(w, "approved", [blocking]), /blocking/);
  });

  it("approval in manual mode waits for a person", () => {
    const w = new World();
    w.started("A", "in_review");
    w.run(submit(w, "approved", [minor]));
    expect(w.get("A")).toMatchObject({ status: "in_review", attention: { reason: "awaiting_merge" } });
    expect(w.comments[0].review).toMatchObject({ verdict: "approved", round: 1 });
    refused(submit(w, "approved", []), /waiting for input/);
  });

  it("approval in auto mode raises nothing, and counts once", () => {
    const w = new World().settings({ mergeMode: "auto" });
    w.started("A", "in_review");
    w.run(submit(w, "approved", []));
    expect(w.get("A").attention).toBeNull();
    refused(submit(w, "approved", []), /not waiting/);
  });

  it.each([
    [0, 1, null],
    [1, 2, null],
    [2, 3, "max_rounds"],
  ])("changes requested after %i rounds", (before, after, reason) => {
    const w = new World();
    w.started("A", "in_review", { rounds: before });
    w.run(submit(w, "changes_requested", [blocking]));
    expect(w.get("A").status).toBe("in_progress");
    expect(w.get("A").execution!.reviewRounds).toBe(after);
    expect(w.get("A").attention?.reason ?? null).toBe(reason);
  });
});

describe("request_input", () => {
  it.each(["in_progress", "in_review"] as const)("raises a question while %s", (status) => {
    const w = new World();
    w.started("A", status);
    w.run(requestInput(w.state, w.ctx(status === "in_progress" ? dev : reviewer), "A", "Which one?"));
    expect(w.get("A").attention).toMatchObject({ reason: "question", message: "Which one?" });
  });
});

describe("PR watcher (8.1)", () => {
  const event = (w: World, e: PrEvent) => pullRequestEvent(w.state, w.ctx(engine), "A", e);

  it.each(["backlog", "todo", "in_progress", "in_review"] as const)("merged while %s: done", (status) => {
    const w = new World().paused();
    w.seed("A", { status }).execution!.prUrl = "pr";
    w.seed("A1", { parentId: "A", status: "todo" });
    w.run(event(w, "merged"));
    expect([w.get("A").status, w.get("A1").status]).toEqual(["done", "done"]);
  });

  it("merged leaves a cancelled task cancelled", () => {
    const w = new World();
    w.seed("A", { status: "cancelled" }).execution!.prUrl = "pr";
    expect(w.run(event(w, "merged")).changes.tasks).toEqual([]);
  });

  it("closed raises pr_closed", () => {
    const w = new World();
    w.started("A", "in_review");
    w.run(event(w, "closed"));
    expect(w.get("A").attention?.reason).toBe("pr_closed");
    expect(w.run(event(w, "closed")).changes.tasks).toEqual([]);
  });

  it.each([
    ["conflict", null, true],
    ["checks_failed", "awaiting_merge", true],
    ["conflict", "merge_failed", true],
    ["conflict", "other", false],
  ] as const)("%s on an approved task with attention %s returns it: %s", (kind, reason, returns) => {
    const w = new World();
    w.started("A", "in_review", {
      verdict: "approved",
      patch: reason ? { attention: { reason, message: "m", raisedBy: engine, since: "now" } } : {},
    });
    w.run(event(w, kind));
    expect(w.get("A").status).toBe(returns ? "in_progress" : "in_review");
    expect(w.get("A").execution!.reviewRounds).toBe(returns ? 1 : 0);
    expect(w.get("A").attention?.reason ?? null).toBe(returns ? null : reason);
  });

  it("ignores conflicts before approval", () => {
    const w = new World();
    w.started("A", "in_review");
    expect(w.run(event(w, "conflict")).changes.tasks).toEqual([]);
  });

  it("a conflict in the last round asks for help", () => {
    const w = new World();
    w.started("A", "in_review", { verdict: "approved", rounds: 2 });
    w.run(event(w, "conflict"));
    expect(w.get("A").attention?.reason).toBe("max_rounds");
  });
});

describe("adopted tasks (4.6)", () => {
  const session = { session: "s", workspace: "w", branch: "feature" };

  it("creates a task in progress with the agent attached", () => {
    const w = new World();
    const { id } = w.run(createAttached(w.state, w.ctx(), { title: "Mine" }, session));
    expect(w.get(id)).toMatchObject({ status: "in_progress" });
    expect(w.get(id).execution).toMatchObject({
      branch: "feature",
      attachment: { adopted: true, role: "developer" },
    });
    refused(createAttached(w.state, w.ctx(), { title: "Other" }, session), /attached to PRJ-1/);
  });

  it("attaches an existing todo task only once", () => {
    const w = new World();
    w.seed("A", { status: "todo" });
    w.run(attachExisting(w.state, w.ctx(), "A", session));
    expect(w.get("A").status).toBe("in_progress");
    refused(attachExisting(w.state, w.ctx(), "A", session), /backlog or todo/);
  });
});
