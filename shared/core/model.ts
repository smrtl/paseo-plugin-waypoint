import type { Question } from "./questions";

export type Status =
  | "proposed"
  | "backlog"
  | "todo"
  | "in_progress"
  | "in_review"
  | "done"
  | "cancelled";

export const STATUSES: readonly Status[] = [
  "proposed",
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "done",
  "cancelled",
];
/** A status as written in a message to a person. */
export const statusName = (status: string) => status.replace("_", " ");

export const SUBTASK_STATUSES: readonly Status[] = ["todo", "in_progress", "done", "cancelled"];

export const PRIORITIES = ["highest", "high", "medium", "low", "lowest"] as const;
export type Priority = (typeof PRIORITIES)[number];

export type AttentionReason =
  | "question"
  | "permission"
  | "retries_exhausted"
  | "no_report"
  | "stalled"
  | "max_rounds"
  | "pr_closed"
  | "merge_failed"
  | "awaiting_merge"
  | "workspace_lost"
  | "other";

export type Actor =
  | { kind: "person"; name: string }
  | { kind: "agent"; session: string }
  | { kind: "engine" };

/** Where a call came from. The engine calls the service directly. */
export type Surface = "ui" | "cli" | "mcp";

export type Role = "developer" | "reviewer";

export interface Attention {
  reason: AttentionReason;
  message: string;
  raisedBy: Actor;
  since: string;
  /** Choices an agent offers with a question. */
  questions?: Question[];
}

export interface PresetSnapshot {
  /** Finds the preset after a rename. Snapshots taken before this was kept have none. */
  id?: string;
  name: string;
  provider: string;
  prompt: string;
  mode?: string;
  thinking?: string;
}

export interface Attachment {
  workspace: string;
  session: string;
  role: Role;
  preset: PresetSnapshot | null;
  attachedAt: string;
  adopted: boolean;
  nudges: number;
  /** False until the workspace and session are known to exist. */
  provisioned?: boolean;
  /** The agent was given work and still owes a report. */
  awaiting?: boolean;
  /** When it handed the task on. The next agent waits for its turn to end. */
  reportedAt?: string;
  /** When its turn was last cancelled for going on too long after that. */
  cutOffAt?: string;
  /** A person started this run while automation was paused, so it is looked after regardless. */
  byHand?: boolean;
  /** Its usage limit, when its preset is on another model by now and so is not held for it. */
  hold?: { until: string; reason: string };
  /** Not created yet, and out of its slot while its preset is on hold. */
  parked?: boolean;
}

export interface SessionRecord {
  session: string;
  /** Where the session lives. Records written before this was kept have none. */
  workspace?: string;
  role: Role;
  preset: PresetSnapshot | null;
  startedAt: string;
  endedAt: string | null;
  outcome: string | null;
  adopted?: boolean;
}

export type Verdict = "approved" | "changes_requested";

export interface Finding {
  id: string;
  severity: "blocking" | "non_blocking";
  location: string;
  text: string;
}

export interface FindingResponse {
  findingId: string;
  outcome: "addressed" | "disputed";
  reason?: string;
}

export interface CurrentReview {
  round: number;
  requestedAt: string;
  verdict: Verdict | null;
  /** The commit under review. */
  head?: string;
  /** Waypoint is merging it, so the branch is deleted once merged. */
  merging?: boolean;
  /** The commit that merge was for. */
  mergeSha?: string;
  /**
   * The commits made to merge that one without a pull request, and the server each was to go to.
   * Recorded before they leave, to tell later whether one arrived. Absent until the first.
   */
  mergeTries?: { commit: string; host?: string }[];
}

export interface Execution {
  attachment: Attachment | null;
  branch: string | null;
  prUrl: string | null;
  /** The pull request a person was told is closed, so that it is said once. Absent until then. */
  closedPr?: string;
  reviewRounds: number;
  /** An approval that stood has already given the task its fresh rounds. Absent until then. */
  approvedOnce?: true;
  /** Reviews on the pull request already passed to the developer, by their id there. Absent until the first. */
  handledReviews?: string[];
  currentReview: CurrentReview | null;
  previousPrs: string[];
  /** The commit on the base branch that holds the work, when Waypoint merged it without a pull request. */
  mergedSha?: string;
  /** The server that merge was pushed to. */
  pushedTo?: string;
  sessions: SessionRecord[];
  engine: {
    retries: Record<string, number>;
    nextRetryAt: string | null;
    lastFailure: { kind: string; message: string; time: string } | null;
  };
}

export interface Proposal {
  rationale: string;
  sourceTask: string | null;
  sourceSession: string | null;
  suggestedPriority: Priority | null;
}

export interface Task {
  id: string;
  key: string;
  title: string;
  description: string;
  acceptance: string;
  status: Status;
  priority: Priority;
  rank: number;
  labels: string[];
  /** Task ids. Surfaces translate to and from keys. */
  dependsOn: string[];
  parentId: string | null;
  developerPreset: string | null;
  reviewerPreset: string | null;
  /** Top-level tasks only. */
  execution: Execution | null;
  attention: Attention | null;
  proposal: Proposal | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface Comment {
  id: string;
  taskId: string;
  createdAt: string;
  author: Actor;
  type: "comment" | "review" | "system";
  text: string;
  /** `sentBack` marks an approval whose findings the developer was still asked to fix. */
  review?: { round: number; verdict: Verdict; findings: Finding[]; sentBack?: boolean };
  reviewRequest?: { round: number; responses: FindingResponse[] };
}

export interface Activity {
  /** Null for project-level entries, such as preset edits. */
  taskId: string | null;
  at: string;
  actor: Actor;
  kind: string;
  detail: string;
}

/**
 * How finished work reaches the base branch. `github`: a pull request. `remote`: Waypoint merges and
 * pushes the base branch. `local`: Waypoint merges, and nothing leaves the machine.
 */
export type Route = "github" | "remote" | "local";

export interface Settings {
  maxAgents: number;
  maxOpenTasks: number;
  stalledAfterMs: number;
  idleNudgeAfterMs: number;
  maxNudges: number;
  maxProposalsPerSession: number;
  maxRounds: number;
  /** When an approval with findings still goes back to the developer. */
  fixFindings: "never" | "first_review" | "while_rounds_left";
  mergeMode: "manual" | "auto";
  mergeMethod: "squash" | "merge" | "rebase";
  archiveWorkspaceOnDone: boolean;
  branchPattern: string;
  /** Empty means the repository's default branch. */
  baseBranch: string;
  /** How long a done task stays on the board and in the list. */
  doneDays: number;
  /** Tell agents that the worktree's setup script may not have finished. */
  setupNotice: boolean;
  /** `auto` goes by the configured remote of the repository. */
  forge: "auto" | Route;
  /** A shell command that must pass on an approved commit before it is merged. Empty for none. */
  checkCommand: string;
}

export const DEFAULT_SETTINGS: Settings = {
  maxAgents: 1,
  maxOpenTasks: 5,
  stalledAfterMs: 30 * 60_000,
  idleNudgeAfterMs: 10_000,
  maxNudges: 2,
  maxProposalsPerSession: 5,
  maxRounds: 3,
  fixFindings: "first_review",
  mergeMode: "manual",
  mergeMethod: "merge",
  archiveWorkspaceOnDone: true,
  branchPattern: "{key}-{slug}",
  baseBranch: "",
  doneDays: 7,
  setupNotice: false,
  forge: "auto",
  checkCommand: "",
};

/** Settings for the whole host, across projects. */
export interface GlobalSettings {
  /** Agents working at once, over all projects. */
  maxAgents: number;
}

export const DEFAULT_GLOBAL_SETTINGS: GlobalSettings = { maxAgents: 4 };

/** Work outside the data that a change calls for. Carried out by the engine. */
export type Effect =
  | { type: "cancel_run"; taskId: string; session: string }
  | { type: "archive_workspace"; taskId: string; workspace: string }
  | { type: "close_pr"; taskId: string; prUrl: string }
  | { type: "delete_branch"; taskId: string; branch: string; head: string };
