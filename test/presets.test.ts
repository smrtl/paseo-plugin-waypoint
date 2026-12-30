import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqlite } from "../server/adapters/sqlite";
import { Service } from "../shared/core/service";

const person = { kind: "person", name: "you" } as const;
let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "waypoint-"));
  path = join(dir, "waypoint.db");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** The schema as first released, when every project had presets of its own. */
function firstRelease(projects: { id: string; prefix: string; presets: Record<string, object>; task?: object }[]) {
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE prefixes (prefix TEXT PRIMARY KEY, project_id TEXT NOT NULL);
    CREATE TABLE tasks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, number INTEGER NOT NULL, data TEXT NOT NULL,
      UNIQUE (project_id, number));
    CREATE TABLE comments (seq INTEGER PRIMARY KEY, task_id TEXT NOT NULL, data TEXT NOT NULL);
    CREATE TABLE activity (seq INTEGER PRIMARY KEY, project_id TEXT NOT NULL, task_id TEXT, data TEXT NOT NULL);
    CREATE TABLE presets (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, data TEXT NOT NULL);
    CREATE TABLE effects (id INTEGER PRIMARY KEY, project_id TEXT NOT NULL, data TEXT NOT NULL);
    PRAGMA user_version = 1;`);
  for (const { id, prefix, presets, task } of projects) {
    const project = { id, prefix, name: prefix, defaultDeveloperPreset: "Developer", defaultReviewerPreset: "Reviewer" };
    db.prepare("INSERT INTO projects VALUES (?, ?)").run(id, JSON.stringify(project));
    for (const [name, values] of Object.entries(presets)) {
      const preset = { id: `${id}-${name}`, projectId: id, name, description: "", provider: "", prompt: "", mode: null, thinking: null, ...values };
      db.prepare("INSERT INTO presets VALUES (?, ?, ?)").run(preset.id, id, JSON.stringify(preset));
    }
    if (task) db.prepare("INSERT INTO tasks VALUES (?, ?, 1, ?)").run(`${id}-task`, id, JSON.stringify(task));
  }
  db.close();
}

describe("making presets shared", () => {
  it("merges same names, keeps what was configured and renames what differs", () => {
    firstRelease([
      { id: "a", prefix: "ONE", presets: { Developer: {}, Reviewer: { provider: "claude/opus" } } },
      { id: "b", prefix: "TWO", presets: { Developer: { provider: "claude/haiku" }, Reviewer: { provider: "claude/opus" } } },
      {
        id: "c",
        prefix: "SIX",
        presets: { Developer: { provider: "claude/sonnet" }, Reviewer: {} },
        task: { developerPreset: "Developer", reviewerPreset: null },
      },
    ]);
    const storage = openSqlite(path);
    expect(storage.presets().map((p) => [p.name, p.provider])).toEqual([
      ["Developer", "claude/haiku"],
      ["Reviewer", "claude/opus"],
      ["Developer (SIX)", "claude/sonnet"],
    ]);
    expect(storage.project("c")).toMatchObject({
      defaultDeveloperPreset: "Developer (SIX)",
      defaultReviewerPreset: "Reviewer",
    });
    expect(storage.project("b")).toMatchObject({ defaultDeveloperPreset: "Developer" });
    expect(storage.tasks("c")[0]).toMatchObject({ developerPreset: "Developer (SIX)", reviewerPreset: null });
    storage.close();
    // What was there before is kept.
    const backup = new DatabaseSync(`${path}.v1.backup`);
    expect(backup.prepare("SELECT COUNT(*) AS n FROM presets").get()).toMatchObject({ n: 6 });
    backup.close();
    // Once only.
    const again = openSqlite(path);
    expect(again.presets()).toHaveLength(3);
    again.close();
  });
});

describe("shared presets", () => {
  it("serve every project, and follow a rename into each", () => {
    let ids = 0;
    const storage = openSqlite(path);
    const service = new Service(storage, () => "2026-01-01T00:00:00Z", () => `id${++ids}`);
    const one = service.createProject(person, { paseoProjectId: "1", name: "One", prefix: "ONE" });
    service.updatePreset(person, "Developer", { name: "Coder", provider: "claude/haiku" });
    const two = service.createProject(person, { paseoProjectId: "2", name: "Two", prefix: "TWO" });
    expect(service.listPresets().map((p) => p.name).sort()).toEqual(["Coder", "Reviewer"]);
    expect(two.defaultDeveloperPreset).toBe("Coder");

    service.updatePreset(person, "Coder", { name: "Builder" });
    expect([one, two].map((p) => service.getProject(p.id).defaultDeveloperPreset)).toEqual(["Builder", "Builder"]);
    expect(() => service.deletePreset(person, "Builder")).toThrow(/developer of One.*developer of Two/);
    storage.close();
  });
});
