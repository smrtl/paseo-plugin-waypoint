import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqlite } from "../server/adapters/sqlite";
import { createAttached } from "../shared/core/adopt";
import { requestReview, submitReview } from "../shared/core/agents";
import { apply } from "../shared/core/change";
import { attach } from "../shared/core/lifecycle";
import { setStatus } from "../shared/core/manual";
import { pullRequestEvent } from "../shared/core/pull-requests";
import { Service, type ChangeEvent } from "../shared/core/service";
import { createTask, updateTask, type NewTask } from "../shared/core/tasks";
import { dev, engine, person, reviewer } from "./support";

let dir: string;
let path: string;
let ids = 0;
const storages: ReturnType<typeof openSqlite>[] = [];

function open(): Service {
  const storage = openSqlite(path);
  storages.push(storage);
  return new Service(storage, () => "2026-01-01T00:00:00Z", () => `id${++ids}`);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "waypoint-"));
  path = join(dir, "waypoint.db");
});
afterEach(() => {
  for (const storage of storages.splice(0)) storage.close();
  rmSync(dir, { recursive: true, force: true });
});

const setup = (service = open(), prefix = "PRJ") =>
  service.createProject(person, { paseoProjectId: `paseo-${prefix}`, name: prefix, prefix });

const add = (service: Service, projectId: string, task: NewTask) =>
  service.execute(projectId, person, (s, c) => createTask(s, c, task)).id;

const move = (service: Service, projectId: string, id: string, to: "todo" | "done" | "cancelled") =>
  service.execute(projectId, person, (s, c) => setStatus(s, c, { id, to, surface: "ui" }));

describe("projects", () => {
  it("starts paused with default settings and two presets", () => {
    const service = open();
    const project = setup(service);
    expect(project).toMatchObject({ automation: "paused", nextNumber: 1 });
    expect(service.listPresets().map((p) => p.name)).toEqual(["Developer", "Reviewer"]);
  });

  it("keeps prefixes and Paseo projects unique", () => {
    const service = open();
    setup(service);
    expect(() => setup(service)).toThrow(/already tracked/);
    expect(() => service.createProject(person, { paseoProjectId: "other", name: "x", prefix: "prj" })).toThrow(/taken/);
    expect(() => service.createProject(person, { paseoProjectId: "other", name: "x", prefix: "a-b" })).toThrow(/prefix/);
  });

  const track = (service: Service, paseoProjectId: string, name: string, prefix?: string) =>
    service.createProject(person, { paseoProjectId, name, ...(prefix ? { prefix } : {}) });

  it("keeps a custom name and prefix when a project is added again", () => {
    const service = open();
    const { id } = track(service, "p", "web-app", "SHOP");
    service.updateProject(person, id, { name: "The shop" });
    service.archiveProject(person, id);
    expect(track(service, "p", "web-app")).toMatchObject({ id, name: "The shop", prefix: "SHOP" });
  });

  it("applies a prefix given when a project is added again, unless it is taken", () => {
    const service = open();
    const { id } = track(service, "p", "web-app", "SHOP");
    track(service, "other", "other", "OTHER");
    service.archiveProject(person, id);
    expect(() => track(service, "p", "renamed", "other")).toThrow(/taken/);
    expect(track(service, "p", "renamed", "new")).toMatchObject({ id, name: "web-app", prefix: "NEW" });
  });

  it("numbers a suggested prefix that is taken, also by a retired one", () => {
    const service = open();
    expect(track(service, "a", "web-app").prefix).toBe("WA");
    const second = track(service, "b", "web-admin");
    expect(second.prefix).toBe("WA2");
    service.updateProject(person, second.id, { prefix: "ADM" });
    expect(track(service, "c", "web-api").prefix).toBe("WA3");
    expect(() => track(service, "d", "web-auth", "WA")).toThrow(/taken/);
  });

  it("validates settings", () => {
    const service = open();
    const { id } = setup(service);
    service.updateProject(person, id, { settings: { maxAgents: 4, mergeMode: "auto", maxNudges: 0 } });
    expect(service.getProject(id).settings).toMatchObject({ maxAgents: 4, mergeMode: "auto", maxRounds: 3 });
    for (const bad of [{ maxAgents: 0 }, { maxRounds: 1.5 }, { mergeMode: "yolo" }, { branchPattern: "x" }, { nope: 1 }]) {
      expect(() => service.updateProject(person, id, { settings: bad as never })).toThrow();
    }
  });

  it("accepts only branch patterns that git accepts for any title", () => {
    const service = open();
    const { id } = setup(service);
    const save = (branchPattern: string) => service.updateProject(person, id, { settings: { branchPattern } });
    for (const good of ["{key}", "{slug}/{key}", "feature/{key}-{slug}", "wip_{key}.{slug}"]) {
      expect(save(good).settings.branchPattern).toBe(good);
    }
    for (const bad of ["my {key}", "{key}..{slug}", "{key}~1", "a:{key}", "{key}\\{slug}"]) expect(() => save(bad)).toThrow(/git does not accept/);
    expect(() => save("{key}-{title}")).toThrow(/not \{title\}/);
    expect(() => save("{slug}")).toThrow(/needs \{key\}/);
  });

  it("keeps a branch pattern saved before those rules, and what is saved along with it", () => {
    const service = open();
    const { id } = setup(service);
    const storage = storages.at(-1)!;
    const project = storage.project(id)!;
    storage.saveProject({ ...project, settings: { ...project.settings, branchPattern: "my {key}" } });
    const saved = service.updateProject(person, id, { settings: { branchPattern: "my {key}", maxAgents: 2 } });
    expect(saved.settings).toMatchObject({ branchPattern: "my {key}", maxAgents: 2 });
  });

  it("notes only what a save changed", () => {
    const service = open();
    const { id } = setup(service);
    const noted = () =>
      service.activity(id).filter((entry) => entry.kind === "project_updated").map((entry) => entry.detail);
    service.updateProject(person, id, { name: "Renamed", prefix: "PRJ", settings: {} });
    service.updateProject(person, id, { name: "Renamed", prefix: "PRJ", settings: { maxAgents: service.getProject(id).settings.maxAgents } });
    service.updateProject(person, id, { name: "Renamed", prefix: "NEW", settings: { maxAgents: 5 } });
    expect(noted().sort()).toEqual(["name", "prefix, settings"]);
  });

  it("keeps old keys working after a prefix change", () => {
    const service = open();
    const { id } = setup(service);
    const task = add(service, id, { title: "One" });
    service.updateProject(person, id, { prefix: "NEW" });
    expect(service.getTask("PRJ-1").id).toBe(task);
    expect(service.getTask("new-1").key).toBe("NEW-1");
    expect(service.getTask(task).key).toBe("NEW-1");
    expect(add(service, id, { title: "Two" })).toBeTruthy();
    expect(service.getTask("PRJ-2").title).toBe("Two");
    // A retired prefix stays with its project.
    expect(() => service.createProject(person, { paseoProjectId: "x", name: "x", prefix: "PRJ" })).toThrow(/taken/);
    expect(() => service.getTask("NEW-9")).toThrow(/No task/);
  });
});

describe("presets", () => {
  it("blocks deleting a preset in use and names the users", () => {
    const service = open();
    const { id } = setup(service);
    service.createPreset(person, { name: "Fast", provider: "claude/claude-haiku-4-5" });
    add(service, id, { title: "One", developerPreset: "Fast" });
    expect(() => service.deletePreset(person, "Fast")).toThrow(/used by PRJ-1/);
    expect(() => service.deletePreset(person, "Developer")).toThrow(/default developer/);
    expect(() => service.createPreset(person, { name: "Fast" })).toThrow(/already/);
  });

  it("follows a rename and clears finished tasks on delete", () => {
    const service = open();
    const { id } = setup(service);
    const task = add(service, id, { title: "One", reviewerPreset: "Reviewer" });
    service.updatePreset(person, "Reviewer", { name: "Critic" });
    expect(service.getProject(id).defaultReviewerPreset).toBe("Critic");
    expect(service.getTask(task).reviewerPreset).toBe("Critic");

    service.createPreset(person, { name: "Other" });
    service.updateProject(person, id, { defaultReviewerPreset: "Other" });
    move(service, id, task, "cancelled");
    service.deletePreset(person, "Critic");
    expect(service.getTask(task).reviewerPreset).toBeNull();
    expect(service.activity(id).map((a) => a.kind)).toContain("preset_deleted");
  });

  it("rejects an unknown override", () => {
    const service = open();
    const { id } = setup(service);
    expect(() => add(service, id, { title: "x", developerPreset: "Ghost" })).toThrow(/No preset/);
    expect(service.listTasks(id)).toEqual([]);
    expect(service.getProject(id).nextNumber).toBe(1);
  });
});

describe("global settings", () => {
  it("defaults to four agents, and keeps what is saved across a restart", () => {
    const service = open();
    expect(service.globalSettings()).toEqual({ maxAgents: 4 });
    service.updateGlobalSettings(person, { maxAgents: 7 });
    expect(open().globalSettings()).toEqual({ maxAgents: 7 });
  });

  it("refuses values that make no sense", () => {
    const service = open();
    for (const maxAgents of [0, 1.5, Number.NaN]) {
      expect(() => service.updateGlobalSettings(person, { maxAgents })).toThrow(/cannot be/);
    }
    expect(() => service.updateGlobalSettings(person, { other: 1 } as never)).toThrow(/Unknown setting/);
    expect(service.globalSettings()).toEqual({ maxAgents: 4 });
  });
});

describe("writes", () => {
  it("rejects a stale version, also from a second connection", () => {
    const first = open();
    const { id } = setup(first);
    const task = add(first, id, { title: "One" });
    const second = open();
    const { version } = second.getTask(task);
    first.execute(id, person, (s, c) => updateTask(s, c, task, { priority: "high" }));
    expect(() =>
      second.execute(id, person, (s, c) => updateTask(s, c, task, { priority: "low" }), { id: task, version }),
    ).toThrow(/changed in the meantime/);
    expect(second.getTask(task).priority).toBe("high");
    // Both connections draw from one key counter.
    add(second, id, { title: "Two" });
    expect(first.getTask("PRJ-2").title).toBe("Two");
  });

  it("tells whether more than tasks changed", () => {
    const service = open();
    const { id } = setup(service);
    service.createPreset(person, { name: "Fast", provider: "claude/m" });
    const task = add(service, id, { title: "One", developerPreset: "Fast" });
    const events: ChangeEvent[] = [];
    service.subscribe((e) => events.push(e));
    service.updatePreset(person, "Fast", { name: "Quick" });
    service.updateProject(person, id, { name: "Renamed" });
    service.notify(id, [task]);
    expect(events).toEqual([
      { projectId: id, taskIds: [task], tasksOnly: false },
      { projectId: id, taskIds: [], tasksOnly: false },
      { projectId: id, taskIds: [task], tasksOnly: true },
    ]);
  });

  it("publishes after commit, and nothing when refused", () => {
    const service = open();
    const { id } = setup(service);
    const events: ChangeEvent[] = [];
    service.subscribe(() => {
      throw new Error("a broken listener does not stop the others");
    });
    service.subscribe((e) => events.push(e));
    const task = add(service, id, { title: "One" });
    expect(events).toEqual([{ projectId: id, taskIds: [task], tasksOnly: true }]);
    expect(() => move(service, id, "nope", "todo")).toThrow(/No task/);
    expect(events).toHaveLength(1);
  });

  it("runs a whole task through review to merge, across restarts", () => {
    let service = open();
    const { id } = setup(service);
    service.setAutomation(person, id, "running");
    const session = { session: "dev-1", workspace: "ws", branch: "prj-1" };
    const task = service.execute(id, person, (s, c) => createAttached(s, c, { title: "One" }, session)).id;
    add(service, id, { title: "Step", parentId: task });
    service.execute(id, engine, (s, c) =>
      apply(s, c, (draft) => {
        draft.edit(task).execution!.prUrl = "https://example.test/pr/1";
      }),
    );
    service.execute(id, dev, (s, c) => requestReview(s, c, { id: task, summary: "done", branchPushed: true }));

    service = open();
    service.execute(id, engine, (s, c) =>
      apply(s, c, (draft) =>
        attach(draft, task, {
          session: "rev-1", workspace: "ws", role: "reviewer", preset: null,
          attachedAt: c.now, adopted: false, nudges: 0,
        }),
      ),
    );
    service.execute(id, reviewer, (s, c) => submitReview(s, c, { id: task, verdict: "approved", findings: [] }));
    expect(service.getTask(task).attention?.reason).toBe("awaiting_merge");
    service.execute(id, engine, (s, c) => pullRequestEvent(s, c, task, "merged"));

    service = open();
    expect(service.listTasks(id).map((t) => t.status)).toEqual(["done", "done"]);
    expect(service.getTask(task).execution!.sessions.map((s) => s.outcome)).toEqual(["handed over", "done"]);
    expect(service.comments(task).map((c) => c.type)).toEqual(["comment", "review"]);
    expect(service.activity(id, task).map((a) => a.kind)).toContain("merged");

    const pending = service.pendingEffects();
    expect(pending.map((p) => p.effect.type)).toEqual(["cancel_run", "archive_workspace"]);
    for (const { id: effectId } of pending) service.completeEffect(effectId);
    expect(service.pendingEffects()).toEqual([]);
  });

  it("refuses a database from a newer version", () => {
    const db = new DatabaseSync(path);
    db.exec("PRAGMA user_version = 99");
    db.close();
    expect(() => open()).toThrow(/newer version/);
  });
});

describe("undoing a move", () => {
  const moveBack = (service: Service, projectId: string, id: string) =>
    service.execute(projectId, person, (s, c) =>
      setStatus(s, c, { id, to: "todo", expectedFrom: "in_progress", untouched: true, surface: "ui" }),
    );
  const started = () => {
    const service = open();
    const project = setup(service);
    const id = add(service, project.id, { title: "A", status: "todo" });
    service.execute(project.id, person, (s, c) => setStatus(s, c, { id, to: "in_progress", surface: "ui" }));
    return { service, project, id };
  };

  it("puts the task back", () => {
    const { service, project, id } = started();
    moveBack(service, project.id, id);
    expect(service.getTask(id).status).toBe("todo");
  });

  it("is refused once the task has moved on", () => {
    const { service, project, id } = started();
    move(service, project.id, id, "done");
    expect(() => moveBack(service, project.id, id)).toThrow("PRJ-1 is done, not in progress");
  });

  it("is refused once an agent is on the task, and leaves the agent alone", () => {
    const { service, project, id } = started();
    service.execute(project.id, engine, (s, c) =>
      apply(s, c, (draft) =>
        attach(draft, id, {
          workspace: "ws",
          session: "dev-1",
          role: "developer",
          preset: null,
          attachedAt: c.now,
          adopted: false,
          nudges: 0,
        }),
      ),
    );
    expect(() => moveBack(service, project.id, id)).toThrow("PRJ-1 has an agent on it now");
    expect(service.getTask(id)).toMatchObject({ status: "in_progress", execution: { attachment: { session: "dev-1" } } });
  });
});
