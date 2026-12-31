import type { Project } from "./change";
import type { Activity, Comment, Effect, GlobalSettings, Task } from "./model";

export interface ProjectRecord extends Project {
  id: string;
  /** The Paseo project this tracker belongs to. */
  paseoProjectId: string;
  name: string;
  defaultDeveloperPreset: string;
  defaultReviewerPreset: string;
  createdAt: string;
  /** Set while the project is archived: hidden, with its data kept. */
  archivedAt?: string | null;
}

/** A preset whose model has reached a usage limit. No agent is put to work with it until then. */
export interface PresetHold {
  until: string;
  /** Such as "Session limit". */
  reason: string;
}

/** Shared by all projects; each project names its defaults. */
export interface Preset {
  id: string;
  name: string;
  description: string;
  /** `provider/model`. Empty until the user fills it in. */
  provider: string;
  prompt: string;
  mode: string | null;
  thinking: string | null;
  /** Absent unless it waits for a usage limit to reset. */
  hold?: PresetHold;
}

/** An effect that was committed with its change and still has to be carried out. */
export interface PendingEffect {
  id: number;
  projectId: string;
  effect: Effect;
}

export interface Storage {
  /** Runs `fn` atomically and holds off other writers. */
  transaction<T>(fn: () => T): T;

  projects(): ProjectRecord[];
  project(id: string): ProjectRecord | null;
  saveProject(project: ProjectRecord): void;
  /** Erases the project and everything that belongs to it, and frees its prefixes. */
  deleteProject(id: string): void;
  /** Current and retired prefixes, so that old keys keep resolving. */
  prefixOwner(prefix: string): string | null;
  claimPrefix(prefix: string, projectId: string): void;

  /** Task keys are composed from the project's current prefix. */
  tasks(projectId: string): Task[];
  locateTask(id: string): { projectId: string; id: string } | null;
  locateNumber(projectId: string, number: number): { projectId: string; id: string } | null;
  saveTask(projectId: string, task: Task): void;

  addComment(comment: Comment): void;
  comments(taskId: string): Comment[];
  addActivity(projectId: string, activity: Activity): void;
  activity(projectId: string, taskId?: string): Activity[];

  presets(): Preset[];
  savePreset(preset: Preset): void;
  deletePreset(id: string): void;

  /** Only what was saved; the rest has its default. */
  globalSettings(): Partial<GlobalSettings>;
  saveGlobalSettings(settings: GlobalSettings): void;

  addEffect(projectId: string, effect: Effect): void;
  pendingEffects(): PendingEffect[];
  removeEffect(id: number): void;

  close(): void;
}
