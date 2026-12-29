import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { Activity, Comment, Effect, Task } from "../../shared/core/model";
import type { PendingEffect, Preset, ProjectRecord, Storage } from "../../shared/core/ports";

// Append only: released migrations are never edited.
const MIGRATIONS = [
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
];

/** Records are stored as JSON documents; columns exist only where they are queried. */
export function openSqlite(path: string): Storage {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  migrate(db);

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
      for (const table of ["tasks", "activity", "presets", "effects", "prefixes"]) {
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

    presets: (projectId) =>
      documents<Preset>("SELECT data FROM presets WHERE project_id = ? ORDER BY rowid", projectId),
    savePreset(preset) {
      run(
        "INSERT INTO presets VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data",
        preset.id,
        preset.projectId,
        JSON.stringify(preset),
      );
    },
    deletePreset(id) {
      run("DELETE FROM presets WHERE id = ?", id);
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

function migrate(db: DatabaseSync): void {
  const { user_version: version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
  if (version > MIGRATIONS.length) {
    throw new Error("This database was written by a newer version of Waypoint");
  }
  for (let next = version; next < MIGRATIONS.length; next++) {
    db.exec(`BEGIN; ${MIGRATIONS[next]}; PRAGMA user_version = ${next + 1}; COMMIT;`);
  }
}
