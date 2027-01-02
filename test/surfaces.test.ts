import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openSqlite } from "../server/adapters/sqlite";
import { Engine } from "../server/engine/engine";
import { startBridge } from "../server/surfaces/bridge";
import { createDispatcher, type Caller, type Dispatch } from "../server/surfaces/handlers";
import type { Host } from "../server/surfaces/host";
import { apply } from "../shared/core/change";
import { setPullRequest } from "../shared/core/engine";
import { attach, clearAttachment } from "../shared/core/lifecycle";
import { Service } from "../shared/core/service";
import { OPERATIONS, type Operation, type OperationName } from "../shared/operations";
import { FakeWorld } from "./fake-ports";
import { dev, person } from "./support";

describe("the operation table", () => {
  // One entry per row of spec section 10. An empty list is not built yet, or never on these surfaces.
  const rows: [row: string, access: "all" | "ui" | "none", ops: OperationName[]][] = [
    ["`engine` start, pause, stop now", "ui", ["engine.start", "engine.pause", "engine.stop"]],
    [
      "`project` create, update, archive, delete, `preset`",
      "ui",
      ["project.create", "project.update", "project.archive", "project.unarchive", "project.delete", "preset.create", "preset.update", "preset.delete", "preset.release", "preset.set-default"],
    ],
    [
      "`task` create",
      "all",
      ["task.create", "task.create-batch", "task.get", "task.list", "task.update", "task.cancel"],
    ],
    ["`task set_status`", "all", ["task.set_status"]],
    [
      "`task depends`",
      "all",
      ["task.depends.add", "task.depends.remove", "task.comment.add", "task.comment.list", "task.next"],
    ],
    ["`task propose`", "all", ["task.propose", "task.accept", "task.dismiss"]],
    ["`task execution`", "none", []],
    ["`task create --attach`", "all", []],
    ["`task detach`", "all", ["task.detach"]],
    ["`task execution set --pr`", "all", ["task.execution.set_pr"]],
    [
      "Flag as needs input",
      "all",
      ["task.attention.flag", "task.attention.answer", "task.attention.resolve"],
    ],
    ["Permission approve or deny", "ui", ["task.permission", "task.release", "task.run", "task.merge", "task.force-done"]],
    ["Global settings", "ui", ["settings.update"]],
    ["Agent reporting tools", "none", []],
    ["Agent tool `propose_task", "all", []],
  ];
  // Reads the rows above do not spell out: "get and list are read-only".
  const reads: OperationName[] = ["project.list", "project.get", "preset.list", "preset.get", "settings.get", "engine.status"];
  const appHelpers: OperationName[] = ["project.paseo", "task.of_session", "task.search"];

  it("offers each operation on the surfaces the spec gives it", () => {
    const expected = new Map<OperationName, readonly string[]>([
      ...reads.map((op) => [op, ["ui", "cli", "mcp"]] as const),
      ...appHelpers.map((op) => [op, ["ui"]] as const),
      ...rows.flatMap(([, access, ops]) =>
        ops.map((op) => [op, access === "all" ? ["ui", "cli", "mcp"] : ["ui"]] as const),
      ),
    ]);
    const actual = Object.entries(OPERATIONS as Record<string, Operation>).map(([n, op]) => [n, op.surfaces]);
    expect(Object.fromEntries(actual)).toEqual(Object.fromEntries(expected));
  });
});

describe("surfaces", () => {
  let dir: string;
  let storage: ReturnType<typeof openSqlite>;
  let service: Service;
  let call: Dispatch;
  let now: string;
  let bridge: Awaited<ReturnType<typeof startBridge>>;

  const host: Host = {
    projects: async () => [{ id: "paseo-1", name: "One", path: "/one" }],
    projectOfAgent: async (agent) => (agent === "dev-1" ? "paseo-1" : null),
    checkProvider: async (provider) => {
      if (provider !== "claude/haiku") throw new Error(`This host has no model ${provider}`);
    },
  };
  const app: Caller = { surface: "ui", actor: person, host };
  const agent: Caller = { surface: "mcp", actor: dev, host };
  const track = (paseoProjectId: string, prefix: string) =>
    call("project.create", { paseoProjectId, name: prefix, prefix }, app);

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "waypoint-"));
    storage = openSqlite(join(dir, "waypoint.db"));
    let ids = 0;
    now = "2026-01-01T00:00:00Z";
    service = new Service(storage, () => now, () => `id${++ids}`);
    const engine = new Engine({ service, ...new FakeWorld().ports, now: () => 0, newSessionId: randomUUID, newWorkspaceId: randomUUID });
    call = createDispatcher(service, engine);
    bridge = await startBridge(dir, call, host);
    await track("paseo-1", "ONE");
  });

  afterEach(async () => {
    await bridge.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const env = () => {
    const { PASEO_AGENT_ID: _, ...rest } = process.env;
    return rest;
  };
  const cli = async (...args: string[]) =>
    (await promisify(execFile)(join(bridge.binDir, "waypoint"), args, { env: env() })).stdout;

  it("keeps app-only operations from the CLI and agents", async () => {
    await expect(call("project.update", { project: "ONE" }, agent)).rejects.toThrow(/only available in the app/);
    await expect(call("task.force-done", { key: "ONE-1" }, agent)).rejects.toThrow(/only available in the app/);
    await expect(call("task.create", { title: "x", nonsense: true }, agent)).rejects.toThrow(/nonsense/);
  });

  it("refuses to accept a proposal over an edit its reader has not seen", async () => {
    await call("task.propose", { title: "Tidy", description: "", rationale: "Messy" }, app);
    await call("task.update", { key: "ONE-1", acceptance: "All tidy" }, app);
    const accept = (seen: string) =>
      call("task.accept", { key: "ONE-1", to: "backlog", acceptance: `${seen}!`, was: { acceptance: seen } }, app);
    await expect(accept("")).rejects.toThrow(/acceptance changed/);
    await expect(accept("All tidy")).resolves.toMatchObject({ status: "backlog", acceptance: "All tidy!" });
  });

  it.each(["retry", "todo"])("keeps what was typed when a request for input is resolved with %s", async (action) => {
    await call("task.create", { title: "x", status: "todo" }, app);
    await call("task.set_status", { key: "ONE-1", status: "in_progress" }, app);
    await call("task.attention.flag", { key: "ONE-1", message: "Which?" }, app);
    await expect(
      call("task.attention.resolve", { key: "ONE-1", action, comment: "The first" }, app),
    ).resolves.toMatchObject({ attention: null, comments: [{ text: "The first" }] });
  });

  it("passes on that a move is only to be made while no agent or request is on the task", async () => {
    await call("task.create", { title: "x", status: "todo" }, app);
    await call("task.set_status", { key: "ONE-1", status: "in_progress" }, app);
    await call("task.attention.flag", { key: "ONE-1", message: "Which?" }, app);
    const back = { key: "ONE-1", status: "todo", from: "in_progress", untouched: true } as const;
    await expect(call("task.set_status", back, app)).rejects.toThrow(/needs input now/);
  });

  it("checks the model of a preset only when it changes", async () => {
    service.updatePreset(person, "Developer", { provider: "claude/retired" });
    const save = (provider: string) => call("preset.update", { name: "Developer", provider, prompt: "New" }, app);
    await expect(save("claude/retired")).resolves.toMatchObject({ prompt: "New" });
    await expect(save("claude/other")).rejects.toThrow(/no model claude\/other/);
  });

  it("finds the project from the calling agent, or asks which", async () => {
    await track("paseo-2", "TWO");
    await expect(call("task.create", { title: "x" }, app)).rejects.toThrow(/Say which project: ONE, TWO/);
    await expect(call("task.create", { title: "x" }, agent)).resolves.toMatchObject({ key: "ONE-1" });
    await expect(call("task.create", { title: "y", project: "two" }, agent)).resolves.toMatchObject({
      key: "TWO-1",
    });
  });

  it("plans a batch, all or nothing", async () => {
    const tasks = [
      { ref: "b", title: "Second", dependsOn: ["a"] },
      { ref: "a", title: "First", acceptance: "It works", subtasks: [{ title: "Step" }] },
    ];
    await expect(
      call("task.create-batch", { tasks: [...tasks, { title: "Bad", dependsOn: ["ONE-99"] }] }, agent),
    ).rejects.toThrow(/ONE-99/);
    expect(service.listTasks(service.listProjects()[0].id)).toHaveLength(0);

    await expect(call("task.create-batch", { tasks }, agent)).resolves.toMatchObject([
      { key: "ONE-1", status: "backlog", dependsOn: ["ONE-2"], waitingOn: ["ONE-2"] },
      { key: "ONE-2", status: "backlog" },
    ]);
    await expect(call("task.get", { key: "ONE-2" }, agent)).resolves.toMatchObject({
      subtasks: [{ key: "ONE-3", parent: "ONE-2" }],
    });
  });

  it("tracks several projects, and archives one without losing its tasks", async () => {
    await track("paseo-2", "TWO");
    await call("task.create", { title: "Kept", project: "TWO" }, app);
    await call("project.update", { project: "TWO", prefix: "NEW" }, app);
    await expect(call("task.get", { key: "TWO-1" }, app)).resolves.toMatchObject({ key: "NEW-1" });

    await expect(call("project.delete", { project: "NEW" }, app)).rejects.toThrow(/No archived/);
    await call("project.archive", { project: "NEW" }, app);
    await expect(call("project.list", {}, app)).resolves.toMatchObject([{ prefix: "ONE" }]);
    await expect(call("task.get", { key: "NEW-1" }, app)).rejects.toThrow(/No task/);
    await expect(track("paseo-3", "NEW")).rejects.toThrow(/taken/);

    const [archived] = (await call("project.list", { archived: true }, app)) as { id: string }[];
    await call("project.unarchive", { project: archived.id }, app);
    await expect(call("task.get", { key: "NEW-1" }, app)).resolves.toMatchObject({ title: "Kept" });

    await call("project.archive", { project: "NEW" }, app);
    await call("project.delete", { project: archived.id }, app);
    await expect(call("project.list", { archived: true }, app)).resolves.toEqual([]);
    // Its prefixes are free again, and it starts from nothing.
    await track("paseo-2", "TWO");
    await expect(call("task.list", { project: "TWO" }, app)).resolves.toEqual([]);
  });

  /** Attaches a developer session to a task, or releases the task's session. */
  function hold(key: string, session: string | null) {
    const { projectId, id } = service.resolve(key);
    service.execute(projectId, person, (s, c) =>
      apply(s, c, (draft) => {
        if (!session) return clearAttachment(draft, id, "released");
        attach(draft, id, { workspace: `ws-${key}`, session, role: "developer", preset: null, attachedAt: c.now, adopted: false, nudges: 0 });
      }),
    );
  }
  const taskOf = (session: string) => call("task.of_session", { session }, app);

  it("finds the task of a session, attached or past", async () => {
    await call("task.create", { title: "First", status: "todo" }, app);
    await expect(taskOf("dev-9")).resolves.toBeNull();
    hold("ONE-1", "dev-9");
    await expect(taskOf("dev-9")).resolves.toMatchObject({ key: "ONE-1", title: "First" });
    hold("ONE-1", null);
    await expect(taskOf("dev-9")).resolves.toMatchObject({ key: "ONE-1" });
  });

  it("prefers the task a session is attached to, then the one it worked on last", async () => {
    for (const title of ["a", "b", "c"]) await call("task.create", { title, status: "todo" }, app);
    const work = (key: string, day: number) => {
      now = `2026-01-0${day}T00:00:00Z`;
      hold(key, "dev-9");
      hold(key, null);
    };
    // The latest is neither the first nor the last to be looked at.
    work("ONE-1", 2);
    work("ONE-2", 4);
    work("ONE-3", 3);
    await expect(taskOf("dev-9")).resolves.toMatchObject({ key: "ONE-2" });

    now = "2026-01-01T00:00:00Z";
    hold("ONE-3", "dev-9");
    await expect(taskOf("dev-9")).resolves.toMatchObject({ key: "ONE-3" });
  });

  it("leaves the tasks of archived projects out of the session lookup", async () => {
    await call("task.create", { title: "x", status: "todo" }, app);
    hold("ONE-1", "dev-9");
    hold("ONE-1", null);
    await call("project.archive", { project: "ONE" }, app);
    await expect(taskOf("dev-9")).resolves.toBeNull();
  });

  it("lists tasks without reading the task table for each one", async () => {
    for (const title of ["a", "b", "c", "d", "e"]) await call("task.create", { title }, app);
    const reads = vi.spyOn(storage, "tasks");
    await expect(call("task.list", {}, app)).resolves.toHaveLength(5);
    expect(reads).toHaveBeenCalledTimes(1);
    // Nor while they wait for a usage limit.
    service.holdPreset(person, "Developer", { until: "2999-01-01T00:00:00.000Z", reason: "Session limit" });
    reads.mockClear();
    const presets = vi.spyOn(storage, "presets");
    await call("task.list", {}, app);
    expect([reads.mock.calls.length, presets.mock.calls.length]).toEqual([1, 1]);
  });

  it("names no task as the next one while its preset waits for a usage limit", async () => {
    await call("preset.create", { name: "Other" }, app);
    for (const title of ["a", "b"]) await call("task.create", { title, status: "todo" }, app);
    await call("task.update", { key: "ONE-2", developerPreset: "Other" }, app);
    await call("engine.start", { project: "ONE" }, app);
    await expect(call("task.next", {}, app)).resolves.toMatchObject({ key: "ONE-1" });
    service.holdPreset(person, "Developer", { until: "2999-01-01T00:00:00.000Z", reason: "Session limit" });
    await expect(call("task.next", {}, app)).resolves.toMatchObject({ key: "ONE-2", next: true });
    service.holdPreset(person, "Other", { until: "2999-01-01T00:00:00.000Z", reason: "Session limit" });
    await expect(call("task.next", {}, app)).resolves.toBeNull();
  });

  it("refuses a save over text that changed since the edit started", async () => {
    await call("task.create", { title: "Old" }, app);
    await call("task.update", { key: "ONE-1", title: "Theirs" }, app);
    const mine = { key: "ONE-1", title: "Mine" };
    await expect(call("task.update", { ...mine, was: { title: "Old" } }, app)).rejects.toThrow(/title changed/);
    await expect(call("task.update", { ...mine, was: { title: "Theirs" } }, app)).resolves.toMatchObject({ title: "Mine" });
  });

  /** A task in To Do with a pull request on record. */
  const withPr = async (url = "https://forge.test/pr/1") => {
    await call("task.create", { title: "x", status: "todo" }, app);
    const { projectId, id } = service.resolve("ONE-1");
    service.execute(projectId, person, (s, c) => setPullRequest(s, c, id, url));
    return url;
  };
  const closing = () => service.pendingEffects().flatMap((p) => (p.effect.type === "close_pr" ? [p.effect.prUrl] : []));

  it("closes the pull request of a cancelled task only when the app asks", async () => {
    const url = await withPr();
    const cancel = { key: "ONE-1", status: "cancelled", closePr: true };
    for (const surface of ["cli", "mcp"] as const) {
      await expect(call("task.set_status", cancel, { ...agent, surface })).rejects.toThrow(/Only the app/);
    }
    await expect(call("task.get", { key: "ONE-1" }, app)).resolves.toMatchObject({ status: "todo" });
    expect(closing()).toEqual([]);
    await call("task.set_status", cancel, app);
    expect(closing()).toEqual([url]);
  });

  it.each([
    [false, 0],
    [true, 1],
  ])("forces a task to done, closing its pull request: %s", async (closePr, closed) => {
    await withPr();
    await expect(call("task.force-done", { key: "ONE-1", closePr }, app)).resolves.toMatchObject({ status: "done" });
    expect(closing()).toHaveLength(closed);
  });

  it("tells the app what it may do with a task, and reorders and accepts", async () => {
    await call("task.create", { title: "First" }, app);
    await call("task.create", { title: "Second" }, app);
    await call("task.update", { key: "ONE-2", rank: 0.5 }, app);
    await expect(call("task.list", {}, app)).resolves.toMatchObject([
      { key: "ONE-2", blocked: { proposed: expect.any(String) } },
      { key: "ONE-1" },
    ]);
    await call("task.propose", { title: "Follow up", description: "d", rationale: "why" }, agent);
    await expect(call("task.accept", { key: "ONE-3", to: "todo", title: "Better" }, app)).resolves.toMatchObject({
      title: "Better",
      status: "todo",
      next: true,
    });
  });

  it("checks a preset's model against the host", async () => {
    const preset = { name: "Fast" };
    await expect(call("preset.create", { ...preset, provider: "claude/nope" }, app)).rejects.toThrow(/no model/);
    await expect(call("preset.create", { ...preset, provider: "claude/haiku" }, app)).resolves.toMatchObject({ name: "Fast" });
  });

  it("serves the CLI", async () => {
    expect((statSync(join(dir, "bridge.json")).mode & 0o777).toString(8)).toBe("600");
    expect(await cli("task", "list")).toBe("Nothing found\n");
    await cli("task", "create", "--title", "First", "--labels", "a,b");
    await cli("task", "create", "--title", "Second", "--depends-on", "ONE-1");
    await cli("task", "set_status", "ONE-1", "--status", "todo");
    expect(await cli("task", "list")).toMatch(/ONE-1 +todo +medium +First\nONE-2 +backlog/);
    expect(JSON.parse(await cli("task", "get", "ONE-2", "--json"))).toMatchObject({ dependsOn: ["ONE-1"] });
    expect(await cli("help")).toContain("task create-batch");
    expect(await cli("help")).not.toContain("force-done");
    await expect(cli("task", "force-done", "ONE-1")).rejects.toThrow(/Unknown command/);
    await expect(cli("task", "get", "ONE-9")).rejects.toThrow(/ONE-9/);
  });

  it("refuses the bridge without the token, and never acts as the app", async () => {
    const { url, token } = JSON.parse(readFileSync(join(dir, "bridge.json"), "utf8"));
    expect((await fetch(`${url}/operations`)).status).toBe(401);
    const asApp = await fetch(`${url}/call`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({ op: "project.list", surface: "ui" }),
    });
    expect(asApp.status).toBe(400);
  });

  it("keeps a character whole when its bytes arrive in two parts", async () => {
    const { url, token } = JSON.parse(readFileSync(join(dir, "bridge.json"), "utf8"));
    const title = "Grüße 👋";
    const body = Buffer.from(JSON.stringify({ op: "task.create", input: { title }, surface: "cli" }));
    // In the middle of the ü.
    const at = body.indexOf("ü") + 1;
    await new Promise<void>((resolve, reject) => {
      const sent = request(`${url}/call`, { method: "POST", headers: { authorization: `Bearer ${token}` } }, (response) => {
        response.resume().on("end", resolve);
      });
      sent.on("error", reject);
      sent.write(body.subarray(0, at), () => setTimeout(() => sent.end(body.subarray(at)), 50));
    });
    await expect(call("task.get", { key: "ONE-1" }, app)).resolves.toMatchObject({ title });
  });

  it("serves MCP", async () => {
    const child = spawn(join(bridge.binDir, "waypoint"), ["mcp"], { env: env() });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const ask = async (id: number, method: string, params: object = {}) => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      return JSON.parse((await lines.next()).value!).result;
    };
    try {
      expect((await ask(1, "initialize")).instructions).toContain("backlog");
      const names = (await ask(2, "tools/list")).tools.map((t: { name: string }) => t.name);
      expect(names).toContain("task_create_batch");
      expect(names).not.toContain("project_update");
      const made = await ask(3, "tools/call", { name: "task_create", arguments: { title: "From MCP" } });
      expect(JSON.parse(made.content[0].text)).toMatchObject({ key: "ONE-1", status: "backlog" });
      const bad = await ask(4, "tools/call", { name: "task_create", arguments: {} });
      expect(bad.isError).toBe(true);
    } finally {
      child.kill();
    }
  });
});
