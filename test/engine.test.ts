import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqlite } from "../server/adapters/sqlite";
import { Engine } from "../server/engine/engine";
import { answer, detach, setStatus } from "../shared/core/manual";
import type { Settings, Task } from "../shared/core/model";
import { Service, type Command } from "../shared/core/service";
import { createTask } from "../shared/core/tasks";
import { FakeWorld } from "./fake-ports";
import { person } from "./support";

const MINUTE = 60_000;

let dir: string;
let storage: ReturnType<typeof openSqlite>;
let service: Service;
let world: FakeWorld;
let engine: Engine;
let clock: number;
let ids: number;
let projectId: string;

const build = () =>
  new Engine({
    service,
    ...world.ports,
    now: () => clock,
    newSessionId: () => `session-${++ids}`,
    newWorkspaceId: () => `wks-${++ids}`,
  });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "waypoint-"));
  storage = openSqlite(join(dir, "waypoint.db"));
  clock = Date.parse("2026-01-01T00:00:00Z");
  ids = 0;
  let serviceIds = 0;
  service = new Service(storage, () => new Date(clock).toISOString(), () => `id${++serviceIds}`);
  world = new FakeWorld();
  engine = build();
  projectId = service.createProject(person, { paseoProjectId: "p", name: "P", prefix: "PRJ" }).id;
  service.updatePreset(person, projectId, "Developer", { provider: "claude/m", prompt: "Be brief." });
  engine.start(projectId);
});

afterEach(() => {
  storage.close();
  rmSync(dir, { recursive: true, force: true });
});

const run = (command: Command<object>) => service.execute(projectId, person, command);
const settings = (patch: Partial<Settings>) => service.updateProject(person, projectId, { settings: patch });
const add = (title: string) =>
  run((s, c) => createTask(s, c, { title, status: "todo" })).changes.tasks[0].id;
const task = (id: string): Task => service.getTask(id);
const attached = (id: string) => task(id).execution!.attachment!;
const agentOf = (id: string) => world.agents.get(attached(id).session)!;
const tick = async (after = 0) => {
  clock += after;
  await engine.tick();
};
/** The agent ends its turn and the engine sees it. */
const finishTurn = async (id: string) => {
  agentOf(id).state = "idle";
  await tick(1000);
};
const openPr = async (id: string) => {
  const url = `https://forge.test/pr/${id}`;
  world.prs.set(url, { url, state: "open", head: task(id).execution!.branch! });
  await engine.setPullRequest(id, url, { kind: "agent", session: attached(id).session });
  return url;
};
const live = () => [...world.agents.keys()];

describe("starting work", () => {
  it("takes a todo task to review and to done when the pull request merges", async () => {
    const id = add("Add a greeting");
    await tick();
    expect(task(id)).toMatchObject({ status: "in_progress", execution: { branch: "prj-1-add-a-greeting" } });
    expect(attached(id)).toMatchObject({ provisioned: true, awaiting: true, role: "developer" });
    expect(world.spaces.get(attached(id).workspace)).toMatchObject({ base: "origin/main", existing: false });
    expect(agentOf(id).inbox[0]).toContain("git push -u origin prj-1-add-a-greeting");
    expect(agentOf(id).inbox[0]).toContain("Be brief.");

    const session = attached(id).session;
    await expect(engine.requestReview(session, "Done")).rejects.toThrow(/pull request first/);
    const url = await openPr(id);
    world.notPushed = "There are uncommitted changes";
    await expect(engine.requestReview(session, "Done")).rejects.toThrow(/uncommitted/);
    world.notPushed = null;
    await engine.requestReview(session, "Done");
    expect(task(id).status).toBe("in_review");

    await finishTurn(id);
    expect(world.agents.get(session)!.inbox).toHaveLength(1);

    const workspace = attached(id).workspace;
    world.prs.get(url)!.state = "merged";
    await tick(MINUTE);
    await tick();
    expect(task(id)).toMatchObject({ status: "done", execution: { attachment: null } });
    expect(world.spaces.get(workspace)!.archived).toBe(true);
  });

  it("refuses a pull request for another branch", async () => {
    const id = add("One");
    await tick();
    world.prs.set("https://forge.test/pr/9", { url: "https://forge.test/pr/9", state: "open", head: "other" });
    await expect(engine.setPullRequest(id, "https://forge.test/pr/9", person)).rejects.toThrow(/for other/);
  });

  it("keeps to the agent and open-task limits, counting tasks waiting for review", async () => {
    settings({ maxOpenTasks: 2 });
    const [a, b, c] = [add("a"), add("b"), add("c")];
    await tick();
    await tick();
    expect([a, b, c].map((id) => task(id).status)).toEqual(["in_progress", "todo", "todo"]);

    await openPr(a);
    await engine.requestReview(attached(a).session, "Done");
    await finishTurn(a);
    expect(task(b).status).toBe("in_progress");

    await openPr(b);
    await engine.requestReview(attached(b).session, "Done");
    await finishTurn(b);
    expect(task(c).status).toBe("todo");
  });

  it("runs at most four agents on the host", async () => {
    settings({ maxAgents: 6, maxOpenTasks: 10 });
    for (let i = 0; i < 6; i++) add(`t${i}`);
    await tick();
    expect(live()).toHaveLength(4);
  });

  it("forgets an error once nothing tries the step any more", async () => {
    const id = add("a");
    world.forgeProblem = "no access";
    await tick();
    expect(engine.status(projectId).errors).toHaveLength(1);
    run((s, c) => setStatus(s, c, { id, to: "cancelled", surface: "ui" }));
    await tick();
    expect(engine.status(projectId).errors).toEqual([]);
  });

  it("starts nothing while paused, without a model, or without gh", async () => {
    const id = add("a");
    engine.pause(projectId);
    await tick();
    engine.start(projectId);
    world.forgeProblem = "`gh` is not logged in";
    await tick();
    expect(task(id).status).toBe("todo");
    expect(engine.status(projectId).errors).toEqual([{ key: "PRJ-1", message: "`gh` is not logged in" }]);
    world.forgeProblem = null;
    service.updatePreset(person, projectId, "Developer", { provider: "" });
    await tick();
    expect(engine.status(projectId).errors[0].message).toMatch(/Choose a model/);
    service.updatePreset(person, projectId, "Developer", { provider: "claude/m" });
    await tick();
    expect(task(id).status).toBe("in_progress");
    expect(engine.status(projectId).errors).toEqual([]);
  });
});

describe("interruptions", () => {
  // Every point at which the plugin could be killed between recording and doing.
  for (const step of ["workspace", "start"]) {
    for (const when of ["before", "after"] as const) {
      it(`creates one workspace and one agent when stopped ${when} the ${step} step`, async () => {
        const id = add("a");
        world.failures.set(step, when);
        await tick();
        world.failures.clear();
        engine = build();
        await tick(MINUTE);
        await tick();
        expect(world.spaces.size).toBe(1);
        expect(live()).toEqual([attached(id).session]);
        expect(attached(id).provisioned).toBe(true);
      });
    }
  }

  it("gives up after three retries and says why", async () => {
    const id = add("a");
    world.failures.set("start", "before");
    for (let i = 0; i < 4; i++) await tick(13 * MINUTE);
    expect(task(id).attention).toMatchObject({ reason: "retries_exhausted" });
    expect(task(id).attention!.message).toContain("start failed");
    await tick(13 * MINUTE);
    expect(live()).toEqual([]);
  });

  it("replaces a lost agent once, in the same workspace", async () => {
    const id = add("a");
    await tick();
    const { session, workspace } = attached(id);
    world.agents.delete(session);
    await tick();
    expect(attached(id).workspace).toBe(workspace);
    expect(attached(id).session).not.toBe(session);
    world.agents.delete(attached(id).session);
    await tick();
    expect(task(id).attention).toMatchObject({ reason: "workspace_lost" });
  });

  it("does not leave an agent running for a released task", async () => {
    const id = add("a");
    const start = world.ports.runtime.start;
    world.ports.runtime.start = async (input) => {
      await start(input);
      run((s, c) => detach(s, c, id));
    };
    await tick();
    expect(task(id).execution!.attachment).toBeNull();
    expect(world.cancelled).toHaveLength(1);
  });
});

describe("agents that do not report", () => {
  it("reminds twice, then asks a person", async () => {
    const id = add("a");
    await tick();
    for (let i = 0; i < 2; i++) {
      await finishTurn(id);
      await tick(10_000);
    }
    expect(agentOf(id).inbox).toHaveLength(3);
    await finishTurn(id);
    await tick(10_000);
    expect(task(id).attention).toMatchObject({ reason: "no_report" });
  });

  it("asks a person, then resumes the same agent with the answer", async () => {
    const id = add("a");
    await tick();
    engine.requestInput(attached(id).session, "Which greeting?");
    await finishTurn(id);
    await tick(MINUTE);
    expect(agentOf(id).inbox).toHaveLength(1);
    run((s, c) => answer(s, c, id, "Say hello"));
    await tick();
    expect(agentOf(id).inbox[1]).toContain("Say hello");
    expect(attached(id).awaiting).toBe(true);
  });

  it("raises and clears a permission request without ending the turn", async () => {
    const id = add("a");
    await tick();
    agentOf(id).permission = "Run rm";
    await tick();
    expect(task(id).attention).toMatchObject({ reason: "permission" });
    agentOf(id).permission = null;
    await tick();
    expect(task(id).attention).toBeNull();
    expect(attached(id).awaiting).toBe(true);
  });

  it("cancels a turn that shows no activity", async () => {
    const id = add("a");
    await tick();
    agentOf(id).lastActivityAt = clock;
    await tick(31 * MINUTE);
    expect(task(id).attention).toMatchObject({ reason: "stalled" });
    expect(world.cancelled).toContain(attached(id).session);
  });

  it("retries a crashed session", async () => {
    const id = add("a");
    await tick();
    agentOf(id).state = "error";
    await tick();
    expect(task(id).execution!.engine.retries.agent).toBe(1);
    await tick(MINUTE);
    await tick();
    expect(agentOf(id).inbox).toHaveLength(2);
  });
});

describe("stopping", () => {
  it("cancels running turns and resumes them when started again", async () => {
    const id = add("a");
    await tick();
    await tick();
    engine.stop(projectId);
    await tick();
    expect(world.cancelled).toEqual([attached(id).session]);
    expect(engine.status(projectId).queue).toEqual(["PRJ-1"]);
    await tick(MINUTE);
    expect(agentOf(id).inbox).toHaveLength(1);
    engine.start(projectId);
    await tick();
    expect(agentOf(id).inbox).toHaveLength(2);
  });

  it("cancels the agent of a task moved back", async () => {
    const id = add("a");
    await tick();
    engine.pause(projectId);
    run((s, c) => setStatus(s, c, { id, to: "backlog", surface: "ui" }));
    await tick();
    expect(world.cancelled).toEqual([attached(id).session]);
  });

  it("raises a closed pull request once", async () => {
    const id = add("a");
    await tick();
    const url = await openPr(id);
    world.prs.get(url)!.state = "closed";
    await tick(MINUTE);
    expect(task(id).attention).toMatchObject({ reason: "pr_closed" });
  });
});
