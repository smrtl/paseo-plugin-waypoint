// The only writer. Every surface and the engine go through it (spec 12).
import { DomainError, fail, type Changes, type Context, type Result, type State } from "./change";
import {
  DEFAULT_GLOBAL_SETTINGS,
  DEFAULT_SETTINGS,
  type Actor,
  type GlobalSettings,
  type Settings,
  type Task,
} from "./model";
import type { PendingEffect, Preset, PresetHold, ProjectRecord, Storage } from "./ports";
import { suggestPrefix } from "./prefix";
import { mergeGlobalSettings, mergeSettings } from "./settings";

export interface ChangeEvent {
  projectId: string;
  taskIds: string[];
  /** Nothing else changed, such as the project itself or a preset. */
  tasksOnly: boolean;
}

export type Command<T> = (state: State, ctx: Context) => Result<T>;

export interface ProjectPatch {
  name?: string;
  prefix?: string;
  settings?: Partial<Settings>;
  defaultDeveloperPreset?: string;
  defaultReviewerPreset?: string;
}

export type PresetInput = Partial<Omit<Preset, "id" | "hold">> & { name: string };

const PREFIX = /^[A-Z][A-Z0-9]{0,9}$/;
const KEY = /^([A-Za-z][A-Za-z0-9]*)-(\d+)$/;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A project saved before a setting existed gets its default. */
const complete = (p: ProjectRecord): ProjectRecord => ({ ...p, settings: { ...DEFAULT_SETTINGS, ...p.settings } });

export class Service {
  private readonly listeners = new Set<(event: ChangeEvent) => void>();

  constructor(
    private readonly storage: Storage,
    private readonly now: () => string,
    private readonly newId: () => string,
  ) {}

  /** Called after each commit. */
  subscribe(listener: (event: ChangeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Tells listeners about something that changed without being saved, such as an agent at work. */
  notify(projectId: string, taskIds: string[], tasksOnly = true): void {
    for (const listener of this.listeners) {
      try {
        listener({ projectId, taskIds, tasksOnly });
      } catch (error) {
        console.error("Change listener failed", error);
      }
    }
  }

  // Projects

  listProjects = (): ProjectRecord[] => this.storage.projects().filter((p) => !p.archivedAt).map(complete);

  getProject(id: string): ProjectRecord {
    const project = this.storage.project(id);
    return project && !project.archivedAt ? complete(project) : fail("not_found", `No project ${id}`);
  }

  createProject(
    actor: Actor,
    input: { paseoProjectId: string; name: string; prefix?: string },
  ): ProjectRecord {
    return this.write((touch) => {
      const existing = this.storage.projects().find((p) => p.paseoProjectId === input.paseoProjectId);
      if (existing) {
        if (!existing.archivedAt) fail("not_allowed", `That Paseo project is already tracked as ${existing.name}`);
        return this.restore(actor, existing, input.prefix ?? existing.prefix, touch);
      }
      // The usual presets, or what the latest project uses if they were renamed.
      const latest = this.storage.projects().at(-1);
      const defaultFor = (role: string, used?: string) => {
        const presets = this.storage.presets();
        const found = [role, used].find((name) => presets.some((p) => p.name === name));
        if (!found) this.storage.savePreset(this.newPreset({ name: role }));
        return found ?? role;
      };
      const project: ProjectRecord = {
        id: this.newId(),
        paseoProjectId: input.paseoProjectId,
        name: requireName(input.name),
        prefix: this.freePrefix(input.prefix ?? this.unusedPrefix(input.name), null),
        nextNumber: 1,
        automation: "paused",
        settings: { ...DEFAULT_SETTINGS },
        defaultDeveloperPreset: defaultFor("Developer", latest?.defaultDeveloperPreset),
        defaultReviewerPreset: defaultFor("Reviewer", latest?.defaultReviewerPreset),
        createdAt: this.now(),
      };
      this.storage.saveProject(project);
      this.storage.claimPrefix(project.prefix, project.id);
      this.note(project.id, actor, "project_created", project.name);
      touch(project.id);
      return project;
    });
  }

  updateProject(actor: Actor, id: string, patch: ProjectPatch): ProjectRecord {
    return this.write((touch) => {
      const project = this.getProject(id);
      const before = { ...project };
      if (patch.name !== undefined) project.name = requireName(patch.name);
      if (patch.prefix !== undefined && patch.prefix !== project.prefix) {
        project.prefix = this.freePrefix(patch.prefix, id);
        this.storage.claimPrefix(project.prefix, id);
      }
      if (patch.settings) project.settings = mergeSettings(project.settings, patch.settings);
      for (const field of ["defaultDeveloperPreset", "defaultReviewerPreset"] as const) {
        const name = patch[field];
        if (name === undefined) continue;
        this.requirePreset(name);
        project[field] = name;
      }
      // The app sends the whole form, so only what differs is worth noting.
      const changed = (Object.keys(patch) as (keyof ProjectPatch)[]).filter((field) => !same(before[field], project[field]));
      if (!changed.length) return project;
      this.storage.saveProject(project);
      this.note(id, actor, "project_updated", changed.join(", "));
      touch(id);
      return project;
    });
  }

  /** Hides the project and keeps its data. */
  archiveProject(actor: Actor, id: string): void {
    this.write((touch) => {
      const project = this.getProject(id);
      const busy = this.storage.tasks(id).filter((t) => t.execution?.attachment);
      if (busy.length) {
        fail("not_allowed", `Agents are attached to ${busy.map((t) => t.key).join(", ")}. Detach them first`);
      }
      this.storage.saveProject({ ...project, automation: "paused", archivedAt: this.now() });
      this.note(id, actor, "project_archived", project.name);
      touch(id);
    });
  }

  listArchived = (): ProjectRecord[] => this.storage.projects().filter((p) => p.archivedAt).map(complete);

  unarchiveProject(actor: Actor, id: string): ProjectRecord {
    return this.write((touch) => {
      const project = this.requireArchived(id);
      return this.restore(actor, project, project.prefix, touch);
    });
  }

  /** Permanent. Only an archived project can be deleted, so it always takes two steps. */
  deleteProject(id: string): void {
    this.write((touch) => {
      this.requireArchived(id);
      this.storage.deleteProject(id);
      touch(id);
    });
  }

  setAutomation(actor: Actor, id: string, automation: "running" | "paused"): void {
    this.write((touch) => {
      const project = this.getProject(id);
      if (project.automation === automation) return;
      this.storage.saveProject({ ...project, automation });
      this.note(id, actor, "automation", automation);
      touch(id);
    });
  }

  // Global settings

  globalSettings = (): GlobalSettings => ({ ...DEFAULT_GLOBAL_SETTINGS, ...this.storage.globalSettings() });

  updateGlobalSettings(actor: Actor, patch: Partial<GlobalSettings>): GlobalSettings {
    return this.write((touch) => {
      const settings = mergeGlobalSettings(this.globalSettings(), patch);
      this.storage.saveGlobalSettings(settings);
      this.noteEverywhere(actor, "global_settings_updated", Object.keys(patch).join(", "), touch);
      return settings;
    });
  }

  // Presets

  listPresets = (): Preset[] => this.storage.presets();

  createPreset(actor: Actor, input: PresetInput): Preset {
    return this.write((touch) => {
      this.requireFreeName(input.name, null);
      const preset = this.newPreset(input);
      this.storage.savePreset(preset);
      this.noteEverywhere(actor, "preset_created", preset.name, touch);
      return preset;
    });
  }

  updatePreset(actor: Actor, name: string, patch: Partial<PresetInput>): Preset {
    return this.write((touch) => {
      const current = this.requirePreset(name);
      const preset: Preset = { ...current, ...patch };
      preset.name = requireName(preset.name);
      // Another model has limits of its own.
      if (preset.provider !== current.provider) delete preset.hold;
      if (preset.name !== name) {
        this.requireFreeName(preset.name, current.id);
        this.renamePresetReferences(name, preset.name, touch);
      }
      this.storage.savePreset(preset);
      this.noteEverywhere(actor, "preset_updated", `${name}: ${Object.keys(patch).join(", ")}`, touch);
      return preset;
    });
  }

  deletePreset(actor: Actor, name: string): void {
    this.write((touch) => {
      const preset = this.requirePreset(name);
      const uses = (t: Task) => t.developerPreset === name || t.reviewerPreset === name;
      const projects = this.storage.projects();
      const users = projects.flatMap((project) => [
        ...(project.defaultDeveloperPreset === name ? [`the default developer of ${project.name}`] : []),
        ...(project.defaultReviewerPreset === name ? [`the default reviewer of ${project.name}`] : []),
        ...this.storage
          .tasks(project.id)
          .filter((t) => uses(t) && t.status !== "done" && t.status !== "cancelled")
          .map((t) => t.key),
      ]);
      if (users.length) fail("not_allowed", `${name} is used by ${users.join(", ")}`);
      // Finished tasks fall back to the default if they are ever reopened.
      for (const project of projects) {
        for (const task of this.storage.tasks(project.id).filter(uses)) {
          if (task.developerPreset === name) task.developerPreset = null;
          if (task.reviewerPreset === name) task.reviewerPreset = null;
          this.storage.saveTask(project.id, { ...task, version: task.version + 1 });
          touch(project.id, task.id);
        }
      }
      this.storage.deletePreset(preset.id);
      this.noteEverywhere(actor, "preset_deleted", name, touch);
    });
  }

  /** Puts no agent to work with a preset until its usage limit resets. */
  holdPreset(actor: Actor, name: string, hold: PresetHold): void {
    this.write((touch) => {
      const preset = this.requirePreset(name);
      if (preset.hold?.until === hold.until && preset.hold.reason === hold.reason) return;
      this.storage.savePreset({ ...preset, hold });
      this.noteEverywhere(actor, "preset_held", `${name}: ${hold.reason}, until ${hold.until}`, touch);
    });
  }

  releasePreset(actor: Actor, name: string): Preset {
    return this.write((touch) => {
      const { hold, ...preset } = this.requirePreset(name);
      if (!hold) return preset;
      this.storage.savePreset(preset);
      this.noteEverywhere(actor, "preset_released", name, touch);
      return preset;
    });
  }

  /** For what applies to all projects, such as presets: every one records it. */
  private noteEverywhere(
    actor: Actor,
    kind: "preset_created" | "preset_updated" | "preset_deleted" | "preset_held" | "preset_released" | "global_settings_updated",
    detail: string,
    touch: (projectId: string, taskId?: string) => void,
  ): void {
    for (const project of this.storage.projects()) {
      this.note(project.id, actor, kind, detail);
      touch(project.id);
    }
  }

  // Tasks

  /** Accepts an id or a key, including keys from before a prefix change. */
  resolve(ref: string): { projectId: string; id: string } {
    const key = KEY.exec(ref);
    const projectId = key && this.storage.prefixOwner(key[1].toUpperCase());
    const found = projectId
      ? this.storage.locateNumber(projectId, Number(key![2]))
      : this.storage.locateTask(ref);
    if (!found || this.storage.project(found.projectId)?.archivedAt) fail("not_found", `No task ${ref}`);
    return found;
  }

  listTasks = (projectId: string): Task[] => this.storage.tasks(projectId);

  getTask(ref: string): Task {
    const { projectId, id } = this.resolve(ref);
    return this.storage.tasks(projectId).find((t) => t.id === id)!;
  }

  comments = (taskId: string) => this.storage.comments(taskId);
  activity = (projectId: string, taskId?: string) => this.storage.activity(projectId, taskId);

  /**
   * Runs a core command and saves what it changed, atomically. `expected` rejects the call if the
   * task changed since the caller read it (spec 8.6).
   */
  execute<T extends object>(
    projectId: string,
    actor: Actor,
    command: Command<T>,
    expected?: { id: string; version: number },
  ): T & { changes: Changes } {
    return this.write((touch) => {
      const project = this.getProject(projectId);
      const tasks = new Map(this.storage.tasks(projectId).map((t) => [t.id, t]));
      if (expected && tasks.get(expected.id)?.version !== expected.version) {
        fail("not_allowed", "The task changed in the meantime; read it again");
      }
      const result = command({ project, tasks }, { actor, now: this.now(), newId: this.newId });
      if (!result.ok) throw new DomainError(result.code, result.error);
      const { changes } = result;

      for (const task of changes.tasks) {
        const before = tasks.get(task.id);
        for (const field of ["developerPreset", "reviewerPreset"] as const) {
          const name = task[field];
          if (name && name !== before?.[field]) this.requirePreset(name);
        }
        this.storage.saveTask(projectId, task);
        touch(projectId, task.id);
      }
      for (const comment of changes.comments) {
        this.storage.addComment(comment);
        touch(projectId, comment.taskId);
      }
      for (const entry of changes.activity) this.storage.addActivity(projectId, entry);
      for (const { taskId, type } of changes.withdrawn) {
        for (const { id, effect } of this.storage.pendingEffects()) {
          if (effect.taskId === taskId && effect.type === type) this.storage.removeEffect(id);
        }
      }
      for (const effect of changes.effects) this.storage.addEffect(projectId, effect);
      if (changes.nextNumber !== project.nextNumber) {
        this.storage.saveProject({ ...project, nextNumber: changes.nextNumber });
      }
      return result;
    });
  }

  // Effects survive a restart between the commit and the action.

  pendingEffects = (): PendingEffect[] => this.storage.pendingEffects();
  completeEffect = (id: number): void => this.storage.removeEffect(id);

  // Internals

  private write<T>(fn: (touch: (projectId: string, taskId?: string) => void) => T): T {
    const touched = new Map<string, Set<string>>();
    /** Projects of which more than tasks changed. */
    const wide = new Set<string>();
    const result = this.storage.transaction(() =>
      fn((projectId, taskId) => {
        const tasks = touched.get(projectId) ?? new Set<string>();
        if (taskId) tasks.add(taskId);
        else wide.add(projectId);
        touched.set(projectId, tasks);
      }),
    );
    for (const [projectId, taskIds] of touched) this.notify(projectId, [...taskIds], !wide.has(projectId));
    return result;
  }

  private requireArchived(id: string): ProjectRecord {
    const project = this.storage.project(id);
    return project?.archivedAt ? project : fail("not_found", `No archived project ${id}`);
  }

  private restore(
    actor: Actor,
    archived: ProjectRecord,
    prefix: string,
    touch: (projectId: string) => void,
  ): ProjectRecord {
    const project: ProjectRecord = {
      ...archived,
      prefix: this.freePrefix(prefix, archived.id),
      archivedAt: null,
    };
    this.storage.saveProject(project);
    this.storage.claimPrefix(project.prefix, project.id);
    this.note(project.id, actor, "project_restored", project.name);
    touch(project.id);
    return project;
  }

  private note(projectId: string, actor: Actor, kind: string, detail: string): void {
    this.storage.addActivity(projectId, { taskId: null, at: this.now(), actor, kind, detail });
  }

  private freePrefix(input: string, projectId: string | null): string {
    const prefix = input.trim().toUpperCase();
    if (!PREFIX.test(prefix)) fail("invalid", "A prefix is up to 10 letters and digits, such as PRJ");
    const owner = this.storage.prefixOwner(prefix);
    if (owner && owner !== projectId) fail("not_allowed", `The prefix ${prefix} is taken`);
    return prefix;
  }

  /** The suggestion for a name, numbered from 2 if some project has or had it. */
  private unusedPrefix(name: string): string {
    const suggested = suggestPrefix(name);
    let prefix = suggested;
    for (let n = 2; this.storage.prefixOwner(prefix); n++) prefix = suggested.slice(0, 10 - `${n}`.length) + n;
    return prefix;
  }

  private newPreset(input: PresetInput): Preset {
    return {
      description: "",
      provider: "",
      prompt: "",
      mode: null,
      thinking: null,
      ...input,
      name: requireName(input.name),
      id: this.newId(),
    };
  }

  private requirePreset(name: string): Preset {
    return this.storage.presets().find((p) => p.name === name) ?? fail("not_found", `No preset ${name}`);
  }

  private requireFreeName(name: string, ownId: string | null): void {
    const clash = this.storage.presets().find((p) => p.name === name.trim());
    if (clash && clash.id !== ownId) fail("not_allowed", `There is already a preset ${name}`);
  }

  private renamePresetReferences(
    from: string,
    to: string,
    touch: (projectId: string, taskId?: string) => void,
  ): void {
    for (const project of this.storage.projects()) {
      if (project.defaultDeveloperPreset === from) project.defaultDeveloperPreset = to;
      if (project.defaultReviewerPreset === from) project.defaultReviewerPreset = to;
      this.storage.saveProject(project);
      for (const task of this.storage.tasks(project.id)) {
        if (task.developerPreset !== from && task.reviewerPreset !== from) continue;
        if (task.developerPreset === from) task.developerPreset = to;
        if (task.reviewerPreset === from) task.reviewerPreset = to;
        this.storage.saveTask(project.id, { ...task, version: task.version + 1 });
        touch(project.id, task.id);
      }
    }
  }
}

function requireName(name: string): string {
  return name.trim() || fail("invalid", "A name is required");
}
