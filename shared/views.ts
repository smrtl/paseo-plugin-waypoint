// What operations return. Tasks refer to each other by key.
import type { PrStatus } from "./core/engine-ports";
import type { HandRun, PermissionRequest } from "./core/engine";
import type { PresetHold } from "./core/ports";
import type { Found } from "./core/search";
import type { Phase } from "./core/phase";
import type { Activity, Attention, Comment, Priority, Role, Route, Status, Task } from "./core/model";

/** Where an approved pull request stands. */
export interface MergeState {
  checks: "passed" | "pending" | "failed";
  conflict: boolean;
  blocked: boolean;
  behind: boolean;
  /** A person has yet to approve the pull request on the forge. */
  needsReview: boolean;
  /** Pushed after the approval. */
  newCommits: boolean;
  /** The merge was sent and the forge does not show it yet. */
  sent: boolean;
  /** The base branch Waypoint merges into itself, or null for a pull request. */
  into: string | null;
  /** The check command could not be run, so merging by hand goes without it. */
  unchecked: boolean;
  /** The remote is gone, so merging leaves the pull request as it is. */
  leavesPr: boolean;
}

/** What a task waits for when its agent has reached a usage limit. */
export interface TaskHold extends PresetHold {
  preset: string;
  /** Only this agent waits: its preset is on another model by now. */
  own: boolean;
}

/** An agent preset a project uses now. */
export interface AgentStatus {
  /** Null for an adopted agent, which has no preset. */
  preset: string | null;
  hold: PresetHold | null;
  /** Keys of the project's tasks it is working on. */
  working: string[];
}

export interface TaskSummary {
  id: string;
  key: string;
  title: string;
  status: Status;
  priority: Priority;
  labels: string[];
  parent: string | null;
  dependsOn: string[];
  /** Unmet dependencies. */
  waitingOn: string[];
  attention: Attention | null;
  phase: Phase | null;
  /** Set while the task would go on but for a usage limit. */
  hold: TaskHold | null;
  rank: number;
  createdAt: string;
  updatedAt: string;
  acceptance: string;
  developerPreset: string | null;
  reviewerPreset: string | null;
  subtaskCount: { done: number; total: number };
  /** The attached agent's role, if any. */
  agent: Role | null;
  prUrl: string | null;
  /** Set while the task is in progress or in review and its pull request was read and is open. */
  pr: PrStatus | null;
  /** Where its work is, once an agent was given the task. */
  branch: string | null;
  /** The attached agent's session, once it exists. */
  session: string | null;
  /** What its agent asks to be allowed to do. */
  permission: PermissionRequest | null;
  /** The approving review, while the merge is waiting. */
  approval: string | null;
  merge: MergeState | null;
  /** What can be started by hand, while automation is paused. */
  run: HandRun | null;
  /** The task the engine would pick next. */
  next: boolean;
  /** Why a person in the app cannot move the task to a status. Absent means they can. */
  blocked: Partial<Record<Status, string>>;
  /** Set on proposals. */
  proposal: { rationale: string; sourceTask: string | null; similar: string[] } | null;
}

/** A task that a search matched. */
export interface SearchHit {
  id: string;
  /** Null when its key and title show the match. */
  found: Found | null;
}

export interface TaskDetail extends TaskSummary {
  description: string;
  execution: Task["execution"];
  version: number;
  blocks: string[];
  subtasks: TaskSummary[];
  comments: Comment[];
  activity: Activity[];
}

/** The task an agent session is linked to. */
export interface SessionTask {
  id: string;
  key: string;
  title: string;
}

export interface ChangeNotice {
  projectId: string;
  taskIds: string[];
  /** Nothing else changed. Absent from older versions, which did not tell. */
  tasksOnly?: boolean;
}

export interface EngineStatus {
  /** How work reaches the base branch, and what the repository suggests, if it could be looked at. */
  forge: { route: Route; detected: Route | null };
  automation: "running" | "paused";
  activeAgents: number;
  maxAgents: number;
  openTasks: number;
  maxOpenTasks: number;
  /** Keys of tasks whose agent is in a turn. */
  working: string[];
  /** The project's default presets first, then others that open tasks ask for. */
  agents: AgentStatus[];
  /** Keys that would start, best first. */
  queue: string[];
  /** Approved tasks the forge is not ready to merge. */
  waiting: { key: string; message: string }[];
  lastTick: string | null;
  errors: { key: string | null; message: string }[];
}
