// Databases in use must keep working (spec 12). Each file in fixtures/ is one as a version of the
// schema left it: add one with every migration, and never edit one that is on master.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqlite } from "../server/adapters/sqlite";
import { Engine } from "../server/engine/engine";
import { createDispatcher, type Caller } from "../server/surfaces/handlers";
import { Service } from "../shared/core/service";
import type { TaskDetail } from "../shared/views";
import { FakeWorld, openPullRequest } from "./fake-ports";
import { person } from "./support";

const fixtures = join(__dirname, "fixtures");
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "waypoint-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function load(name: string): string {
  const path = join(dir, "waypoint.db");
  const db = new DatabaseSync(path);
  db.exec(readFileSync(join(fixtures, name), "utf8"));
  db.close();
  return path;
}

describe.each(readdirSync(fixtures))("a database from %s", (name) => {
  it("opens, shows everything and carries on", async () => {
    const storage = openSqlite(load(name));
    let ids = 1000;
    let clock = Date.parse("2026-02-01T00:00:00Z");
    const service = new Service(storage, () => new Date(clock).toISOString(), () => `new${++ids}`);
    const world = new FakeWorld();
    const engine = new Engine({
      service,
      ...world.ports,
      now: () => clock,
      newSessionId: () => `new${++ids}`,
      newWorkspaceId: () => `new${++ids}`,
    });
    const call = createDispatcher(service, engine);
    const app: Caller = { surface: "ui", actor: person, host: { projects: async () => [], projectOfAgent: async () => null, checkProvider: async () => {} } };
    const [project] = service.listProjects();
    // Saved from schema 3 on; before that, the default.
    expect(service.globalSettings()).toEqual({ maxAgents: name === "schema-2.sql" ? 4 : 6 });
    const all = () => Promise.all(service.listTasks(project.id).map((t) => call("task.get", { key: t.key }, app) as Promise<TaskDetail>));

    const before = await all();
    expect(before).toHaveLength(7);
    expect(before.flatMap((t) => t.comments).some((c) => c.review?.verdict === "changes_requested")).toBe(true);
    expect(service.listPresets().map((p) => p.name)).toContain("Careful");

    const merging = before.find((t) => t.attention?.reason === "awaiting_merge")!;
    world.prs.set(merging.prUrl!, { ...openPullRequest(merging.prUrl!, merging.execution!.branch!), state: "merged" });
    const asking = before.find((t) => t.attention?.reason === "question")!;
    await call("task.attention.answer", { key: asking.key, text: "That one" }, app);
    for (let i = 0; i < 3; i++) {
      clock += 60_000;
      await engine.tick();
    }
    expect(service.getTask(merging.id).status).toBe("done");
    expect(service.getTask(asking.id).attention).toBeNull();
    await call("task.create", { title: "New after the upgrade" }, app);
    expect(await all()).toHaveLength(8);
    storage.close();
  });
});

it("says so when a newer version wrote the database", () => {
  const path = join(dir, "waypoint.db");
  const db = new DatabaseSync(path);
  db.exec("PRAGMA user_version = 99");
  db.close();
  expect(() => openSqlite(path)).toThrow(/newer version of Waypoint \(schema 99/);
});
