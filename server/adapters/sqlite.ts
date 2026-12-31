import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { Activity, Comment, Effect, GlobalSettings, Task } from "../../shared/core/model";
import type { PendingEffect, Preset, ProjectRecord, Storage } from "../../shared/core/ports";

// Databases in use must keep opening (spec 12). Append only: released migrations are never edited.
const MIGRATIONS: (string | ((db: DatabaseSync) => void))[] = [
  `CREATE TABLE projects (id TEXT PRIMARY KEY, data TEXT NOT NULL);
   CREATE TABLE prefixes (prefix TEXT PRIMARY KEY, project_id TEXT NOT NULL);
   CREATE TABLE tasks (
     id TEXT PRIMARY KEY, project_id TEXT NOT NULL, number INTEGER NOT NULL, data TEXT NOT NULL,
     UNIQUE (project_id, number));
   CREATE TABLE comments (seq INTEGER PRIMARY KEY, task_id TEXT NOT NULL, data TEXT NOT NULL);
   CREATE INDEX comments_by_task ON comments (task_id);
   CREATE TABLE activity (
     seq INTEGER PRIMARY KEY, project_id TEXT NOT NULL, task_id TEXT, data TEXT NOT NULL);
   CREATE INDEX activity_by_task ON activity (project_id, task_id);
   CREATE TABLE presets (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, data TEXT NOT NULL);
   CREATE TABLE effects (id INTEGER PRIMARY KEY, project_id TEXT NOT NULL, data TEXT NOT NULL);`,
  sharePresets,
  `CREATE TABLE settings (id TEXT PRIMARY KEY, data TEXT NOT NULL);`,
];

/**
 * Presets belonged to a project; now one list serves all of them. Presets of the same name are
 * merged, a configured one winning over an untouched one. Where two were configured differently,
 * the later project keeps its own under a new name, so nothing changes for any task.
 */
function sharePresets(db: DatabaseSync): void {
  const read = (table: string) =>
    (db.prepare(`SELECT data FROM ${table} ORDER BY rowid`).all() as { data: string }[]).map((r) => JSON.parse(r.data));
  const fields = ["description", "provider", "prompt", "mode", "thinking"];
  const untouched = (p: any) => fields.every((f) => !p[f]);
  const same = (a: any, b: any) => fields.every((f) => a[f] === b[f]);
  const old = read("presets");
  const shared = new Map<string, any>();

  for (const project of read("projects")) {
    const renamed = new Map<string, string>();
    for (const { projectId, ...preset } of old.filter((p) => p.projectId === project.id)) {
      const kept = shared.get(preset.name);
      if (!kept || untouched(kept)) shared.set(preset.name, preset);
      else if (!untouched(preset) && !same(kept, preset)) {
        let name = `${preset.name} (${project.prefix})`;
        while (shared.has(name)) name += "*";
        shared.set(name, { ...preset, name });
        renamed.set(preset.name, name);
      }
    }
    if (!renamed.size) continue;
    const now = (name: string | null) => (name && renamed.get(name)) ?? name;
    project.defaultDeveloperPreset = now(project.defaultDeveloperPreset);
    project.defaultReviewerPreset = now(project.defaultReviewerPreset);
    db.prepare("UPDATE projects SET data = ? WHERE id = ?").run(JSON.stringify(project), project.id);
    const tasks = db.prepare("SELECT id, data FROM tasks WHERE project_id = ?").all(project.id) as {
      id: string;
      data: string;
    }[];
    for (const row of tasks) {
      const task = JSON.parse(row.data);
      task.developerPreset = now(task.developerPreset);
      task.reviewerPreset = now(task.reviewerPreset);
      db.prepare("UPDATE tasks SET data = ? WHERE id = ?").run(JSON.stringify(task), row.id);
    }
  }

  db.exec("DROP TABLE presets; CREATE TABLE presets (id TEXT PRIMARY KEY, data TEXT NOT NULL);");
  for (const preset of shared.values()) {
    db.prepare("INSERT INTO presets VALUES (?, ?)").run(preset.id, JSON.stringify(preset));
  }
}

/** Records are stored as JSON documents; columns exist only where they are queried. */
export function openSqlite(path: string): Storage {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  migrate(db, path);

  const run = (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).run(...args);
  const rows = (sql: string, ...args: SQLInputValue[]) =>
    db.prepare(sql).all(...args) as Record<string, any>[];
  const row = (sql: string, ...args: SQLInputValue[]) => rows(sql, ...args)[0];
  const documents = <T>(sql: string, ...args: SQLInputValue[]) =>
    rows(sql, ...args).map((r) => JSON.parse(r.data) as T);

  return {
    transaction<T>(fn: () => T): T {
      // IMMEDIATE takes the write lock before reading, so a read-modify-write cannot be raced.
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = fn();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },

    projects: () => documents<ProjectRecord>("SELECT data FROM projects ORDER BY rowid"),
    project: (id) => documents<ProjectRecord>("SELECT data FROM projects WHERE id = ?", id)[0] ?? null,
    saveProject(project) {
      run(
        "INSERT INTO projects VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data",
        project.id,
        JSON.stringify(project),
      );
    },
    deleteProject(id) {
      run("DELETE FROM comments WHERE task_id IN (SELECT id FROM tasks WHERE project_id = ?)", id);
      for (const table of ["tasks", "activity", "effects", "prefixes"]) {
        run(`DELETE FROM ${table} WHERE project_id = ?`, id);
      }
      run("DELETE FROM projects WHERE id = ?", id);
    },
    prefixOwner: (prefix) =>
      row("SELECT project_id FROM prefixes WHERE prefix = ?", prefix)?.project_id ?? null,
    claimPrefix(prefix, projectId) {
      run("INSERT OR IGNORE INTO prefixes VALUES (?, ?)", prefix, projectId);
    },

    tasks(projectId) {
      const project = this.project(projectId);
      if (!project) return [];
      return rows("SELECT number, data FROM tasks WHERE project_id = ? ORDER BY number", projectId).map(
        (r) => ({ ...(JSON.parse(r.data) as Task), key: `${project.prefix}-${r.number}` }),
      );
    },
    locateTask(id) {
      const found = row("SELECT project_id FROM tasks WHERE id = ?", id);
      return found ? { projectId: found.project_id, id } : null;
    },
    locateNumber(projectId, number) {
      const found = row("SELECT id FROM tasks WHERE project_id = ? AND number = ?", projectId, number);
      return found ? { projectId, id: found.id } : null;
    },
    saveTask(projectId, task) {
      const number = Number(task.key.slice(task.key.lastIndexOf("-") + 1));
      run(
        "INSERT INTO tasks VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data",
        task.id,
        projectId,
        number,
        JSON.stringify(task),
      );
    },

    addComment(comment) {
      run("INSERT INTO comments (task_id, data) VALUES (?, ?)", comment.taskId, JSON.stringify(comment));
    },
    comments: (taskId) =>
      documents<Comment>("SELECT data FROM comments WHERE task_id = ? ORDER BY seq", taskId),
    addActivity(projectId, activity) {
      run(
        "INSERT INTO activity (project_id, task_id, data) VALUES (?, ?, ?)",
        projectId,
        activity.taskId,
        JSON.stringify(activity),
      );
    },
    activity: (projectId, taskId) =>
      taskId
        ? documents<Activity>(
            "SELECT data FROM activity WHERE project_id = ? AND task_id = ? ORDER BY seq",
            projectId,
            taskId,
          )
        : documents<Activity>("SELECT data FROM activity WHERE project_id = ? ORDER BY seq", projectId),

    presets: () => documents<Preset>("SELECT data FROM presets ORDER BY rowid"),
    savePreset(preset) {
      run(
        "INSERT INTO presets VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data",
        preset.id,
        JSON.stringify(preset),
      );
    },
    deletePreset(id) {
      run("DELETE FROM presets WHERE id = ?", id);
    },

    globalSettings: () =>
      documents<Partial<GlobalSettings>>("SELECT data FROM settings WHERE id = 'global'")[0] ?? {},
    saveGlobalSettings(settings) {
      run(
        "INSERT INTO settings VALUES ('global', ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data",
        JSON.stringify(settings),
      );
    },

    addEffect(projectId, effect) {
      run("INSERT INTO effects (project_id, data) VALUES (?, ?)", projectId, JSON.stringify(effect));
    },
    pendingEffects: (): PendingEffect[] =>
      rows("SELECT id, project_id, data FROM effects ORDER BY id").map((r) => ({
        id: r.id,
        projectId: r.project_id,
        effect: JSON.parse(r.data) as Effect,
      })),
    removeEffect(id) {
      run("DELETE FROM effects WHERE id = ?", id);
    },

    close: () => db.close(),
  };
}

function migrate(db: DatabaseSync, path: string): void {
  const { user_version: version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
  if (version > MIGRATIONS.length) {
    throw new Error(
      `${path} was written by a newer version of Waypoint (schema ${version}, this one reads up to ${MIGRATIONS.length}). ` +
        "Update the plugin, or restore a copy made before the upgrade",
    );
  }
  if (version === MIGRATIONS.length) return;
  // A new database has nothing to lose.
  let backup: string | null = null;
  if (version > 0 && path !== ":memory:") {
    backup = `${path}.v${version}.backup`;
    rmSync(backup, { force: true });
    db.prepare("VACUUM INTO ?").run(backup);
  }
  for (let next = version; next < MIGRATIONS.length; next++) {
    const step = MIGRATIONS[next];
    db.exec("BEGIN");
    try {
      if (typeof step === "string") db.exec(step);
      else step(db);
      db.exec(`PRAGMA user_version = ${next + 1}; COMMIT;`);
    } catch (error) {
      db.exec("ROLLBACK");
      const reason = error instanceof Error ? error.message : String(error);
      const kept = backup ? `. A copy from before the upgrade is at ${backup}` : "";
      throw new Error(`Upgrading ${path} to schema ${next + 1} failed: ${reason}${kept}`);
    }
  }
}
