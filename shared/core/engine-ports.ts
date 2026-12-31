// What the engine needs from the outside world (spec 1b).
import type { Observation } from "./engine";
import type { PresetSnapshot } from "./model";

/** A usage limit of an agent's account, and when it resets. */
export interface UsageLimit {
  until: string;
  /** Such as "Session limit". */
  reason: string;
}

export interface AgentRuntime {
  observe(session: string): Promise<Omit<Observation, "idleSince">>;
  /** Repeating a start with the same session id returns the existing agent. */
  start(input: {
    session: string;
    workspace: string;
    title: string;
    preset: PresetSnapshot;
    prompt: string;
    labels: Record<string, string>;
  }): Promise<void>;
  send(session: string, text: string): Promise<void>;
  answerPermission(session: string, requestId: string, allow: boolean): Promise<void>;
  cancel(session: string): Promise<void>;
  /** The usage limit that made the session's last turn fail, or null if it failed for another reason. */
  limit(session: string): Promise<UsageLimit | null>;
}

export interface Workspaces {
  /** Null when it does not exist or is archived. */
  get(id: string): Promise<{ directory: string | null } | null>;
  /** Repeating a create with the same id returns the existing workspace. */
  create(input: {
    id: string;
    projectId: string;
    branch: string;
    base: string;
    /** The branch exists already and is checked out rather than created. */
    existing: boolean;
    title: string;
  }): Promise<void>;
  /** Returns why it was refused, or null. Never forces. */
  archive(id: string): Promise<string | null>;
}

export interface PullRequest {
  url: string;
  state: "open" | "merged" | "closed";
  head: string;
  /** The commit at the head of the branch. */
  sha: string;
  conflict: boolean;
  checks: "passed" | "pending" | "failed";
  failing: string[];
  /** The forge does not allow the merge yet, for instance because of branch protection. */
  blocked: boolean;
  /** The base branch has moved on, and the repository requires the branch to be up to date. */
  behind: boolean;
}

/** The forge could not be reached or did not answer in time, which is likely to pass soon. */
export class Unreachable extends Error {}

export interface Forge {
  /** Why pull requests of this repository cannot be used right now, or null. */
  problem(repo: string): Promise<string | null>;
  defaultBranch(repo: string): Promise<string>;
  branchExists(repo: string, branch: string): Promise<boolean>;
  /** Whether the remote has the branch, whatever there is here. */
  onRemote(repo: string, branch: string): Promise<boolean>;
  /** The ref to branch from: the base as it is on the remote now, if it is there. */
  startPoint(repo: string, base: string): Promise<string>;
  /** Why the work in a directory is not all pushed to the branch, or null. */
  unpushed(directory: string, branch: string): Promise<string | null>;
  /** The commit checked out in a directory. */
  headOf(directory: string): Promise<string>;
  /** Merges only if the head is still that commit. */
  merge(repo: string, url: string, method: "squash" | "merge" | "rebase", sha: string): Promise<void>;
  /** Deletes the branch here and on the remote, unless it has moved past that commit. */
  deleteBranch(repo: string, branch: string, sha: string): Promise<void>;
  pullRequest(repo: string, url: string): Promise<PullRequest>;
  /**
   * The same for many at once, which costs the forge far less. Each URL maps to its pull request,
   * or to why it could not be read, so that a failure for some does not lose the rest.
   */
  pullRequests(repo: string, urls: string[]): Promise<Map<string, PullRequest | Error>>;
  close(repo: string, url: string): Promise<void>;
}
