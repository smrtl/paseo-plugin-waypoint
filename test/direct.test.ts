// Work that is merged without pull requests, and the switch between the two ways.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqlite } from "../server/adapters/sqlite";
import { Engine } from "../server/engine/engine";
import { NeedsPerson, Unreachable, type Remote } from "../shared/core/engine-ports";
import type { Settings, Task } from "../shared/core/model";
import { Service, type Command } from "../shared/core/service";
import { retry } from "../shared/core/manual";
import { createTask } from "../shared/core/tasks";
import { FakeWorld, openPullRequest } from "./fake-ports";
import { person } from "./support";

const GITHUB: Remote = { name: "origin", github: true, host: "forge.test" };
const PLAIN: Remote = { name: "origin", github: false, host: "git.test" };

let dir: string;
let storage: ReturnType<typeof openSqlite>;
let service: Service;
let world: FakeWorld;
let engine: Engine;
let clock: number;
let projectId: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "waypoint-"));
  storage = openSqlite(join(dir, "waypoint.db"));
  clock = Date.parse("2026-01-01T00:00:00Z");
  let ids = 0;
  let serviceIds = 0;
  service = new Service(storage, () => new Date(clock).toISOString(), () => `id${++serviceIds}`);
  world = new FakeWorld();
  world.remote = null;
  engine = new Engine({
    service,
    ...world.ports,
    now: () => clock,
    newSessionId: () => `session-${++ids}`,
    newWorkspaceId: () => `wks-${++ids}`,
  });
  projectId = service.createProject(person, { paseoProjectId: "p", name: "P", prefix: "PRJ" }).id;
  service.updatePreset(person, "Developer", { provider: "claude/m" });
  service.updatePreset(person, "Reviewer", { provider: "claude/r" });
  engine.start(projectId);
});

afterEach(() => {
  storage.close();
  rmSync(dir, { recursive: true, force: true });
});

const run = (command: Command<object>) => service.execute(projectId, person, command);
const settings = (patch: Partial<Settings>) => service.updateProject(person, projectId, { settings: patch });
const add = (title: string) => run((s, c) => createTask(s, c, { title, status: "todo" })).changes.tasks[0].id;
const task = (id: string): Task => service.getTask(id);
const attached = (id: string) => task(id).execution!.attachment!;
const agent = (id: string) => world.agents.get(attached(id).session)!;
const tick = async (after = 0) => {
  clock += after;
  await engine.tick();
  await engine.polled();
};
const finishTurn = async (id: string) => {
  agent(id).state = "idle";
  await tick(1000);
};
/** Takes a new task to an approval, without a pull request. */
const approve = async () => {
  const id = add("Greet");
  await tick();
  await engine.requestReview(attached(id).session, "Done");
  await finishTurn(id);
  await tick();
  await engine.submitReview(attached(id).session, "approved", []);
  await finishTurn(id);
  await tick(31_000);
  return id;
};

describe("a project without a remote", () => {
  it("is reviewed as a branch and merged by a person", async () => {
    const id = add("Greet");
    await tick();
    expect(world.spaces.get(attached(id).workspace)!.base).toBe("main");
    const prompt = agent(id).inbox[0];
    expect(prompt).toContain("Do not push");
    expect(prompt).not.toMatch(/gh pr|git push/);
    await engine.requestReview(attached(id).session, "Done");
    await finishTurn(id);
    await tick();
    const review = agent(id).inbox[0];
    expect(review).toContain("git diff main...c1");
    expect(review).not.toMatch(/origin|git fetch/);
    await engine.submitReview(attached(id).session, "approved", []);
    await finishTurn(id);
    await tick(31_000);
    expect(task(id).attention).toMatchObject({ reason: "awaiting_merge", message: "Approved. Merge it." });
    expect(engine.live(task(id)).merge).toMatchObject({ into: "main", conflict: false, leavesPr: false });

    await engine.mergeNow(id);
    expect(world.mergedHere).toMatchObject([{ base: "main", sha: "c1", remote: null }]);
    expect(task(id).status).toBe("done");
    expect(task(id).execution).toMatchObject({ prUrl: null, mergedSha: "m1" });
    await tick();
    await tick();
    expect(world.deleted).toEqual([task(id).execution!.branch]);
  });

  it("merges by itself in auto mode, and pushes where there is a remote", async () => {
    world.remote = { ...PLAIN, host: null };
    settings({ mergeMode: "auto" });
    const id = await approve();
    await tick();
    expect(world.mergedHere).toMatchObject([{ remote: "origin" }]);
    expect(task(id).status).toBe("done");
  });

  it("does not push to a server by itself until a person has", async () => {
    world.remote = PLAIN;
    settings({ mergeMode: "auto" });
    const first = await approve();
    expect(world.mergedHere).toEqual([]);
    expect(task(first).attention?.message).toContain("has not pushed to git.test");
    await engine.mergeNow(first);
    expect(task(first).status).toBe("done");
    const second = await approve();
    await tick();
    expect(task(second).status).toBe("done");
  });

  it("does not count what was merged here as pushed to a server", async () => {
    const first = await approve();
    await engine.mergeNow(first);
    world.remote = PLAIN;
    settings({ mergeMode: "auto" });
    const second = await approve();
    expect(world.mergedHere).toHaveLength(1);
    expect(task(second).attention?.message).toContain("has not pushed to git.test");
  });

  it("pushes to a server once it was chosen in the settings", async () => {
    world.remote = PLAIN;
    settings({ mergeMode: "auto", forge: "remote" });
    const id = await approve();
    await tick();
    expect(task(id).status).toBe("done");
  });

  it("asks for a person at once when only they can clear the way", async () => {
    settings({ mergeMode: "auto" });
    world.mergeError = new NeedsPerson("main has uncommitted changes");
    const id = await approve();
    expect(task(id).attention).toMatchObject({ reason: "merge_failed", message: "main has uncommitted changes" });
    world.mergeError = null;
    await engine.mergeNow(id);
    expect(task(id).status).toBe("done");
  });

  it("says on the task that the local base is behind what was pushed", async () => {
    world.remote = { ...PLAIN, host: null };
    world.behind = "main here is behind";
    const id = await approve();
    await engine.mergeNow(id);
    expect(task(id).status).toBe("done");
    expect(service.comments(id).at(-1)!.text).toBe("main here is behind");
  });

  it("knows its own merge again when the push was cut off but arrived", async () => {
    world.remote = PLAIN;
    const id = await approve();
    world.mergeError = new Unreachable("did not finish");
    await expect(engine.mergeNow(id)).rejects.toThrow(/did not finish/);
    expect(task(id).status).toBe("in_review");
    expect(task(id).execution).not.toHaveProperty("mergedSha");
    world.branchState = { sha: "c1", merged: true, mergedAs: "m1", conflict: false };
    await tick(31_000);
    expect(task(id).status).toBe("done");
    expect(task(id).execution).toMatchObject({ mergedSha: "m1", pushedTo: "git.test" });
    // So the next one goes by itself.
    world.mergeError = null;
    world.branchState = { sha: "c1", merged: false, conflict: false };
    settings({ mergeMode: "auto" });
    const second = await approve();
    await tick();
    expect(task(second).status).toBe("done");
  });

  it("knows its own merge again after a crash", async () => {
    world.remote = PLAIN;
    const id = await approve();
    let recorded!: () => void;
    const made = new Promise<void>((resolve) => (recorded = resolve));
    const { merge, state } = world.ports.git;
    world.ports.git.merge = async (_, input) => {
      await input.making?.("m1");
      recorded();
      return new Promise(() => {});
    };
    void engine.mergeNow(id);
    await made;
    world.ports.git.merge = merge;
    const asked: unknown[] = [];
    world.ports.git.state = async (repo, input) => (asked.push(input.made), state(repo, input));
    world.branchState = { sha: "c1", merged: true, mergedAs: "m1", conflict: false };
    engine = new Engine({ service, ...world.ports, now: () => clock, newSessionId: () => "s", newWorkspaceId: () => "w" });
    await tick(31_000);
    await tick();
    expect(asked[0]).toEqual({ sha: "c1", commits: ["m1"] });
    expect(task(id).status).toBe("done");
    expect(task(id).execution).toMatchObject({ mergedSha: "m1", pushedTo: "git.test" });
    expect(world.mergedHere).toEqual([]);
  });

  it("claims no push for a branch someone else merged after its own failed", async () => {
    world.remote = PLAIN;
    const id = await approve();
    world.mergeError = new NeedsPerson("protected");
    await expect(engine.mergeNow(id)).rejects.toThrow(/protected/);
    world.branchState.merged = true;
    await tick(31_000);
    expect(task(id).status).toBe("done");
    expect(task(id).execution!.pushedTo).toBeUndefined();
  });

  it("claims no push of the task's own commit, which a person may have made", async () => {
    world.remote = PLAIN;
    const id = await approve();
    world.ports.git.merge = async (_, input) => {
      await input.making?.(input.sha);
      throw new NeedsPerson("protected");
    };
    await expect(engine.mergeNow(id)).rejects.toThrow(/protected/);
    world.branchState = { sha: "c1", merged: true, mergedAs: "c1", conflict: false };
    await tick(31_000);
    expect(task(id)).toMatchObject({ status: "done", execution: { mergedSha: "c1" } });
    expect(task(id).execution!.pushedTo).toBeUndefined();
  });

  it("cannot be sent back for as long as the merge runs", async () => {
    const id = await approve();
    let finish!: () => void;
    let begun!: () => void;
    const running = new Promise<void>((resolve) => (begun = resolve));
    world.duringMerge = () => (begun(), new Promise((resolve) => (finish = resolve)));
    const merged = engine.mergeNow(id);
    await running;
    await tick(6 * 60_000);
    await tick(31_000);
    expect(() => engine.refuseOnceSent(id)).toThrow(/has been sent/);
    finish();
    await merged;
    expect(task(id).status).toBe("done");
  });

  it("forgets what it made of a commit once another is merged", async () => {
    const id = await approve();
    world.mergeError = new Error("no");
    await expect(engine.mergeNow(id)).rejects.toThrow();
    await expect(engine.mergeNow(id)).rejects.toThrow();
    expect(task(id).execution!.currentReview!.mergeTries).toHaveLength(2);
    world.branchState.sha = "c2";
    await expect(engine.mergeNow(id)).rejects.toThrow();
    expect(task(id).execution!.currentReview).toMatchObject({ mergeSha: "c2", mergeTries: [{ commit: "m1" }] });
  });

  it("finishes a task merged by hand", async () => {
    const id = await approve();
    world.branchState.merged = true;
    await tick(31_000);
    expect(task(id).status).toBe("done");
    expect(world.mergedHere).toEqual([]);
  });

  it("sends an approved branch back over a conflict", async () => {
    const id = await approve();
    world.branchState.conflict = true;
    await tick(31_000);
    expect(task(id).status).toBe("in_progress");
    expect(service.comments(id).at(-1)!.text).toContain("merge conflict");
  });

  it("takes no review of a branch with nothing committed", async () => {
    const id = add("Greet");
    await tick();
    world.notCommitted = "There are uncommitted changes";
    await expect(engine.requestReview(attached(id).session, "Done")).rejects.toThrow(/Commit your work/);
  });
});

describe("the check command", () => {
  it("must pass before the merge", async () => {
    settings({ mergeMode: "auto", checkCommand: "npm test" });
    const id = await approve();
    await tick();
    expect(world.checked).toEqual(["c1"]);
    expect(task(id).status).toBe("done");
  });

  it("asks a person to merge only once it has passed", async () => {
    settings({ checkCommand: "npm test" });
    let finish!: () => void;
    world.ports.git.check = () => new Promise((resolve) => (finish = () => resolve({ passed: true, output: "" })));
    const id = add("Greet");
    await tick();
    await engine.requestReview(attached(id).session, "Done");
    await finishTurn(id);
    await tick();
    await engine.submitReview(attached(id).session, "approved", []);
    expect(task(id).attention).toBeNull();
    agent(id).state = "idle";
    await engine.tick();
    await engine.tick();
    expect(task(id).attention).toBeNull();
    expect(engine.awaitingCheck(service.getProject(projectId), task(id))).toBe(true);
    finish();
    await engine.polled();
    await tick();
    expect(task(id).attention).toMatchObject({ reason: "awaiting_merge" });
  });

  it("says why when it cannot be run", async () => {
    settings({ checkCommand: "npm test" });
    world.ports.git.check = async () => {
      throw new Error("The workspace has uncommitted changes");
    };
    const id = await approve();
    await tick();
    expect(task(id).attention?.message).toContain("cannot run: The workspace has uncommitted changes");
  });

  it.each(["manual", "auto"] as const)("can be gone without by hand when it cannot run (%s)", async (mergeMode) => {
    settings({ mergeMode, checkCommand: "npm test" });
    world.ports.git.check = async () => {
      throw new Error("The workspace is gone");
    };
    const id = await approve();
    await tick();
    expect(task(id).attention).toMatchObject({ reason: mergeMode === "auto" ? "merge_failed" : "awaiting_merge" });
    expect(engine.live(task(id)).merge).toMatchObject({ unchecked: true });
    expect(world.mergedHere).toEqual([]);
    await engine.mergeNow(id);
    expect(task(id).status).toBe("done");
  });

  it.each(["manual", "auto"] as const)("reviews again what was committed after the approval (%s)", async (mergeMode) => {
    settings({ mergeMode, checkCommand: "npm test" });
    world.ports.git.check = async () => {
      throw new Error("The workspace does not have the approved commit checked out");
    };
    const id = add("Greet");
    await tick();
    await engine.requestReview(attached(id).session, "Done");
    await finishTurn(id);
    await tick();
    await engine.submitReview(attached(id).session, "approved", []);
    world.branchState.sha = "c2";
    await finishTurn(id);
    await tick();
    expect(task(id).execution!.currentReview).toMatchObject({ verdict: null, head: "c2" });
    expect(world.mergedHere).toEqual([]);
  });

  it("does not merge by hand what was committed after the approval", async () => {
    settings({ checkCommand: "npm test" });
    const id = await approve();
    await tick();
    world.branchState.sha = "c2";
    await expect(engine.mergeNow(id)).rejects.toThrow(/reviewed and checked first/);
    expect(world.mergedHere).toEqual([]);
    expect(task(id).execution!.currentReview).toMatchObject({ verdict: null, head: "c2" });
  });

  it("takes nothing from a check that the shutdown stopped", async () => {
    settings({ mergeMode: "auto", checkCommand: "npm test" });
    let stop!: () => void;
    world.ports.git.check = () => new Promise((_, reject) => (stop = () => reject(new Error("The check was stopped"))));
    const id = add("Greet");
    await tick();
    await engine.requestReview(attached(id).session, "Done");
    await finishTurn(id);
    await tick();
    await engine.submitReview(attached(id).session, "approved", []);
    agent(id).state = "idle";
    await engine.tick();
    const idle = engine.idle();
    stop();
    await idle;
    await engine.polled();
    expect(task(id).status).toBe("in_review");
    expect(task(id).attention).toBeNull();
  });

  it("is tried again on Retry, and merges once it passes", async () => {
    settings({ mergeMode: "auto", checkCommand: "npm test" });
    const { check } = world.ports.git;
    world.ports.git.check = async () => {
      throw new Error("The workspace is gone");
    };
    const id = await approve();
    await tick();
    world.ports.git.check = check;
    run((s, c) => retry(s, c, id));
    await tick();
    await tick();
    await tick(31_000);
    expect(task(id).status).toBe("done");
  });

  it("sends the work back with what it said when it fails", async () => {
    settings({ mergeMode: "auto", checkCommand: "npm test" });
    world.checkResult = { passed: false, output: "1 test failed" };
    const id = await approve();
    await tick();
    expect(world.mergedHere).toEqual([]);
    expect(task(id).status).toBe("in_progress");
    expect(service.comments(id).some((c) => c.text.includes("1 test failed"))).toBe(true);
    // Nobody was asked to merge what then went back.
    expect(service.activity(projectId, id).some((a) => a.detail.startsWith("awaiting_merge"))).toBe(false);
  });

  it("also holds up a merge by hand", async () => {
    settings({ checkCommand: "npm test" });
    world.checkResult = { passed: false, output: "" };
    const id = add("Greet");
    await tick();
    await engine.requestReview(attached(id).session, "Done");
    await finishTurn(id);
    await tick();
    await engine.submitReview(attached(id).session, "approved", []);
    agent(id).state = "idle";
    await expect(engine.mergeNow(id)).rejects.toThrow(/checks are pending/);
  });
});

describe("adding and removing a remote", () => {
  const url = "https://forge.test/o/r/pull/1";
  const withPr = async () => {
    world.remote = GITHUB;
    const id = add("Greet");
    await tick();
    world.prs.set(url, openPullRequest(url, task(id).execution!.branch!));
    await engine.setPullRequest(id, url, { kind: "agent", session: attached(id).session });
    await engine.requestReview(attached(id).session, "Done");
    await finishTurn(id);
    await tick();
    await engine.submitReview(attached(id).session, "approved", []);
    await finishTurn(id);
    await tick(31_000);
    return id;
  };

  it("sends a review back for a pull request once the project uses them", async () => {
    const id = add("Greet");
    await tick();
    await engine.requestReview(attached(id).session, "Done");
    world.remote = GITHUB;
    await tick(60_000);
    expect(task(id).status).toBe("in_progress");
    expect(task(id).execution!.reviewRounds).toBe(0);
    await finishTurn(id);
    await expect(engine.requestReview(attached(id).session, "Done")).rejects.toThrow(/Record the pull request/);
  });

  it("merges a pull request's branch here only when a person says so", async () => {
    settings({ mergeMode: "auto" });
    world.prs.clear();
    // Held back by its checks, so that the remote can go first.
    const { pullRequests } = world.ports.forge;
    world.ports.forge.pullRequests = async (repo, urls) =>
      new Map([...(await pullRequests(repo, urls))].map(([u, pr]) => [u, pr instanceof Error ? pr : { ...pr, checks: "pending" as const }]));
    const id = await withPr();
    world.remote = null;
    await tick(31_000);
    expect(world.mergedHere).toEqual([]);
    expect(task(id).attention).toMatchObject({ reason: "merge_failed" });
    expect(engine.live(task(id)).merge).toMatchObject({ leavesPr: true });
    await engine.mergeNow(id);
    expect(task(id).status).toBe("done");
    expect(task(id).execution).toMatchObject({ prUrl: null, previousPrs: [url] });
  });

  it("notices at once that the remote is back when a person presses Retry", async () => {
    settings({ mergeMode: "auto" });
    const { pullRequests } = world.ports.forge;
    let checks: "pending" | "passed" = "pending";
    world.ports.forge.pullRequests = async (repo, urls) =>
      new Map([...(await pullRequests(repo, urls))].map(([u, pr]) => [u, pr instanceof Error ? pr : { ...pr, checks }]));
    const id = await withPr();
    world.remote = null;
    await tick(60_000);
    expect(task(id).attention).toMatchObject({ reason: "merge_failed" });
    world.remote = GITHUB;
    checks = "passed";
    service.execute(projectId, person, (s, c) => retry(s, c, id));
    await tick(1000);
    expect(task(id).attention).toBeNull();
    await tick(31_000);
    await tick();
    expect(task(id).status).toBe("done");
    expect(world.mergedHere).toEqual([]);
  });

  it("stays on pull requests where the host is known to take them", async () => {
    const id = await withPr();
    world.remote = { ...GITHUB, github: false };
    await tick(60_000);
    expect(engine.status(projectId).forge).toEqual({ route: "github", detected: "github" });
    expect(task(id).execution!.prUrl).toBe(url);
  });

  it("does not start work that would miss what was merged but not pushed", async () => {
    const first = await approve();
    await engine.mergeNow(first);
    world.remote = PLAIN;
    world.unpublished = ["m1"];
    const second = add("Wave");
    await tick();
    await tick();
    expect(task(second).attention?.message).toContain("Push main first");
  });

  it("follows the setting over the repository", async () => {
    world.remote = GITHUB;
    settings({ forge: "local" });
    const id = await approve();
    await engine.mergeNow(id);
    expect(world.mergedHere).toMatchObject([{ remote: null }]);
  });
});
