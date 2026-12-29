import { execFile, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqlite } from "../server/adapters/sqlite";
import { startBridge } from "../server/surfaces/bridge";
import { createDispatcher, type Caller, type Dispatch } from "../server/surfaces/handlers";
import type { Host } from "../server/surfaces/host";
import { Service } from "../shared/core/service";
import { OPERATIONS, type Operation, type OperationName } from "../shared/operations";
import { dev, person } from "./support";

describe("the operation table", () => {
  // One entry per row of spec section 10. An empty list is not built yet, or never on these surfaces.
  const rows: [row: string, access: "all" | "ui" | "none", ops: OperationName[]][] = [
    ["`engine` start, pause, stop now", "ui", []],
    [
      "`project` create, update, remove, `preset`",
      "ui",
      ["project.create", "project.update", "project.remove", "preset.create", "preset.update", "preset.delete", "preset.set-default"],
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
    ["`task execution set --pr`", "all", []],
    [
      "Flag as needs input",
      "all",
      ["task.attention.flag", "task.attention.answer", "task.attention.resolve"],
    ],
    ["Permission approve or deny", "ui", ["task.force-done"]],
    ["Agent reporting tools", "none", []],
    ["Agent tool `propose_task", "all", []],
  ];
  // Reads the rows above do not spell out: "get and list are read-only".
  const reads: OperationName[] = ["project.list", "project.get", "preset.list", "preset.get"];
  const appHelpers: OperationName[] = ["project.paseo"];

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
    service = new Service(storage, () => "2026-01-01T00:00:00Z", () => `id${++ids}`);
    call = createDispatcher(service);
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

  it("tracks several projects, and removes one without losing its tasks", async () => {
    await track("paseo-2", "TWO");
    await call("task.create", { title: "Kept", project: "TWO" }, app);
    await call("project.update", { project: "TWO", prefix: "NEW" }, app);
    await expect(call("task.get", { key: "TWO-1" }, app)).resolves.toMatchObject({ key: "NEW-1" });

    await call("project.remove", { project: "NEW" }, app);
    await expect(call("project.list", {}, app)).resolves.toMatchObject([{ prefix: "ONE" }]);
    await expect(call("task.get", { key: "NEW-1" }, app)).rejects.toThrow(/No task/);
    await expect(track("paseo-3", "NEW")).rejects.toThrow(/taken/);

    await track("paseo-2", "NEW");
    await expect(call("task.get", { key: "NEW-1" }, app)).resolves.toMatchObject({ title: "Kept" });
  });

  it("checks a preset's model against the host", async () => {
    const preset = { project: "ONE", name: "Fast" };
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
