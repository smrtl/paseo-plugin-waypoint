// What operations return. Tasks refer to each other by key.
import type { HandRun, PermissionRequest } from "./core/engine";
import type { Phase } from "./core/phase";
import type { Activity, Attention, Comment, Priority, Role, Status, Task } from "./core/model";

/** Where an approved pull request stands. */
export interface MergeState {
  checks: "passed" | "pending" | "failed";
  conflict: boolean;
  blocked: boolean;
  behind: boolean;
  /** Pushed after the approval. */
  newCommits: boolean;
  /** The merge was sent and the forge does not show it yet. */
  sent: boolean;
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

export interface TaskDetail extends TaskSummary {
  description: string;
  execution: Task["execution"];
  version: number;
  blocks: string[];
  subtasks: TaskSummary[];
  comments: Comment[];
  activity: Activity[];
}

export interface ChangeNotice {
  projectId: string;
  taskIds: string[];
}

export interface EngineStatus {
  automation: "running" | "paused";
  activeAgents: number;
  maxAgents: number;
  openTasks: number;
  maxOpenTasks: number;
  /** Keys of tasks whose agent is in a turn. */
  working: string[];
  /** Keys that would start, best first. */
  queue: string[];
  /** Approved tasks the forge is not ready to merge. */
  waiting: { key: string; message: string }[];
  lastTick: string | null;
  errors: { key: string | null; message: string }[];
}
