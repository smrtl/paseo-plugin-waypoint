// What the engine needs from the outside world (spec 1b).
import type { Observation } from "./engine";
import type { PresetSnapshot, Settings } from "./model";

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
  answerPermission(session: string, requestId: string, allow: boolean, answers?: Record<string, string>): Promise<void>;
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
  /** The checks could not be read, so `checks` only goes by what the forge says of the merge. */
  checksUnread: boolean;
  /** A person has yet to approve: the repository requires it, or someone wants changes. */
  needsReview: boolean;
  /** Reviews that ask for changes and still stand, of people with access to the repository and bots. */
  changesRequested: RequestedChanges[];
  /** People the forge shows as asked for a review now. */
  reviewRequests: string[];
  /** How many checks ended which way. Null when they could not be read. */
  checkCounts: CheckCounts | null;
  /** Where its reviews on the forge stand. */
  review: "approved" | "changes_requested" | "required" | null;
  /** Without a pull request: the commit Waypoint made that got the work in, if it was one. */
  mergedAs?: string;
}

export interface CheckCounts {
  passed: number;
  failed: number;
  running: number;
  skipped: number;
}

/** What GitHub says about an open pull request. The project's own check command is not part of it. */
export interface PrStatus {
  /** Null when there are no checks, or they could not be read. */
  checks: "passed" | "pending" | "failed" | null;
  /** Null when they could not be read. */
  counts: CheckCounts | null;
  /** The names of the failing checks. */
  failing: string[];
  review: PullRequest["review"];
}

export interface RequestedChanges {
  id: string;
  author: string;
  bot: boolean;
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
  /**
   * What reviews of a pull request say, with their authors' open comments on lines, by review id.
   * `handled` are those that were read before.
   */
  reviewTexts(repo: string, url: string, ids: string[], handled: string[]): Promise<Map<string, string>>;
  /** Asks someone who reviewed the pull request to look at it again. */
  requestReview(repo: string, url: string, login: string): Promise<void>;
  close(repo: string, url: string): Promise<void>;
}

/** The remote that the base branch goes to. */
export interface Remote {
  name: string;
  /** Whether it is one `gh` can open pull requests on. */
  github: boolean;
  /** Host of its URL, or null for a path. */
  host: string | null;
}

/** A merge that will not go through until a person has done something. */
export class NeedsPerson extends Error {}

/** Where a branch stands against the base it is to be merged into. */
export interface BranchState {
  /** The commit at the tip of the branch. */
  sha: string;
  /** Whether the base, on the remote if there is one, holds the commit asked about. */
  merged: boolean;
  /** Which of the commits made for it the base holds, if that is how it is known to be merged. */
  mergedAs?: string;
  conflict: boolean;
}

/** Git on this machine, for work that is merged without pull requests. */
export interface FormerWorkspace {
  directory: string;
  /** Whether a developer worked there. What a reviewer leaves behind is not the task's work. */
  developer: boolean;
}

export interface Git {
  /**
   * The remote the base branch is pushed to, or else `origin`, or else the first. Null without any.
   * With `preferGithub`, `origin` also where only it is one for pull requests and nothing says
   * where to push.
   */
  remote(repo: string, base: string, preferGithub: boolean): Promise<Remote | null>;
  defaultBranch(repo: string, remote: string | null): Promise<string>;
  /** The base as it is on the remote, as `remote/branch`, or the base itself where the remote has none. */
  tracked(repo: string, base: string, remote: string): Promise<string>;
  /** Here, or on the remote if one is given. */
  branchExists(repo: string, branch: string, remote: string | null): Promise<boolean>;
  /** The ref to branch from: the base as it is on the remote now, if one is given and has it. */
  startPoint(repo: string, base: string, remote: string | null): Promise<string>;
  /** Which of the commits are on the local base but not on the remote's. */
  unpublished(repo: string, base: string, remote: string, commits: string[]): Promise<string[]>;
  /** Why the work in a directory is not all committed to the branch, with something to review, or null. */
  uncommitted(directory: string, base: string, branch: string): Promise<string | null>;
  headOf(directory: string): Promise<string>;
  tip(repo: string, branch: string): Promise<string>;
  /**
   * Frees the branch for a developer, as git has it checked out in one worktree at most. In the
   * task's `former` workspaces it is let go, with their files as they are; any other worktree is a
   * person's to deal with. Commits a former developer made on a copy of the branch are added to it.
   * With `directory`, the branch is then checked out there, with the commits made there.
   */
  takeBranch(
    repo: string,
    branch: string,
    input: { former: FormerWorkspace[]; directory?: string; remote: string | null },
  ): Promise<void>;
  /**
   * `head` is the commit that counts as merged, by default the tip. So does any of `made`, the
   * commits earlier merges of `sha` made, for as long as that is the tip: a squash or rebase leaves
   * nothing else to tell by.
   */
  state(
    repo: string,
    input: { base: string; branch: string; remote: string | null; head?: string; made?: { sha: string; commits: string[] } },
  ): Promise<BranchState>;
  /**
   * Merges the commit into the base. With a remote, the merge is pushed before the local base moves,
   * so that a push that fails leaves nothing behind. Safe to repeat. Resolves with the commit that
   * holds the work, and says in `behind` why the local base, or a second push URL, could not follow it. Made again when
   * someone else pushed first. `making` is waited for with each commit before the base can get it,
   * and `made` are those of earlier tries.
   */
  merge(
    repo: string,
    input: {
      base: string;
      branch: string;
      remote: string | null;
      sha: string;
      method: Settings["mergeMethod"];
      title: string;
      made?: string[];
      making?: (commit: string) => void | Promise<void>;
    },
  ): Promise<{ commit: string; behind?: string }>;
  /** Deletes the local branch, unless it has moved past that commit. */
  deleteBranch(repo: string, branch: string, sha: string): Promise<void>;
  /** Stops the checks that are running, for shutdown. */
  stop(): void;
  /** Runs the project's check in a directory that has the commit checked out. */
  check(directory: string, command: string, sha: string): Promise<{ passed: boolean; output: string }>;
}
