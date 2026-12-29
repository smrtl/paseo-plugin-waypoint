// What operations return. Tasks refer to each other by key.
import type { Phase } from "./core/phase";
import type { Attention, Comment, Priority, Status, Task } from "./core/model";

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
}

export interface TaskDetail extends TaskSummary {
  description: string;
  acceptance: string;
  developerPreset: string | null;
  reviewerPreset: string | null;
  execution: Task["execution"];
  proposal: Task["proposal"];
  version: number;
  createdAt: string;
  updatedAt: string;
  subtasks: TaskSummary[];
  comments: Comment[];
}

export interface ChangeNotice {
  projectId: string;
  taskIds: string[];
}
