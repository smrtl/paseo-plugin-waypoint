// A host, forge and agents that live in memory, with a switch to fail any step.
import type { Observation } from "../shared/core/engine";
import { NeedsPerson } from "../shared/core/engine-ports";
import type { AgentRuntime, BranchState, Forge, Git, PullRequest, Remote, UsageLimit, Workspaces } from "../shared/core/engine-ports";

type Seen = Omit<Observation, "idleSince">;

export class FakeWorld {
  agents = new Map<string, Seen & { workspace: string; inbox: string[] }>();
  /** `on` is the branch checked out, null for none. */
  spaces = new Map<string, { branch: string; base: string; existing: boolean; archived: boolean; on: string | null }>();
  private holder = (branch: string) => [...this.spaces].find(([, s]) => !s.archived && s.on === branch);
  branches = new Set<string>();
  prs = new Map<string, PullRequest>();
  cancelled: string[] = [];
  /** The commit checked out in every workspace. */
  head = "c1";
  merged: { url: string; method: string; sha: string }[] = [];
  deleted: string[] = [];
  /** Who was asked to review again, by call. */
  requested: string[] = [];
  /** Someone who cannot be asked. */
  refuses: string | null = null;
  answered: { session: string; requestId: string; allow: boolean; answers?: Record<string, string> }[] = [];
  forgeProblem: string | null = null;
  /** The repository's remote. Null for none. */
  remote: Remote | null = { name: "origin", github: true, host: "forge.test" };
  /** Of branches merged without a pull request. */
  branchState: BranchState = { sha: "c1", merged: false, conflict: false };
  /** Thrown by the next merges without a pull request. */
  mergeError: Error | null = null;
  mergedHere: Parameters<Git["merge"]>[1][] = [];
  /** Merged commits the remote lacks. */
  unpublished: string[] = [];
  /** Why the local base could not follow a merge. */
  behind: string | undefined;
  notCommitted: string | null = null;
  /** What the check command says, and on which commits it ran. */
  checkResult = { passed: true, output: "" };
  checked: string[] = [];
  /** The URLs of every batched look at pull requests. */
  asked: string[][] = [];
  /** Run while a batched look is under way, after its answer is fixed. */
  meanwhile: (() => Promise<void> | void) | null = null;
  /** Thrown by the next batched looks. */
  down: Error | null = null;
  /** Batched looks for which this is true hang until released, with their answer fixed. */
  holds: ((urls: string[]) => boolean) | null = null;
  held: (() => void)[] = [];
  /** Run when a merge is called, before the forge does it. */
  duringMerge: (() => Promise<void>) | null = null;
  /** Run once by the next single look, which it may make fail. */
  duringLookup: (() => Promise<void>) | null = null;
  /** Run by the next prompt sent to an agent, which it may make fail. */
  duringSend: (() => Promise<void>) | null = null;
  /** Run by the next cancel of an agent. */
  duringCancel: (() => Promise<void>) | null = null;
  /** The forge accepts merges but does not show them yet. */
  mergeStaysOpen = false;
  release(): void {
    this.holds = null;
    for (const go of this.held.splice(0)) go();
  }
  notPushed: string | null = null;
  /** Steps that throw: before doing anything, or after the effect happened. */
  failures = new Map<string, "before" | "after">();
  archiveRefusal: string | null = null;
  /** Sessions whose turn failed on a usage limit. */
  limits = new Map<string, UsageLimit>();

  private step(name: string, effect: () => void): void {
    const when = this.failures.get(name);
    if (when === "before") throw new Error(`${name} failed`);
    effect();
    if (when === "after") throw new Error(`${name} failed`);
  }

  private runtime: AgentRuntime = {
    observe: async (session) => {
      const agent = this.agents.get(session);
      return agent ?? { state: "missing", permission: null, error: null, lastActivityAt: null };
    },
    start: async ({ session, workspace, prompt }) =>
      this.step("start", () => {
        if (this.agents.has(session)) return;
        this.agents.set(session, {
          workspace,
          inbox: [prompt],
          state: "working",
          permission: null,
          error: null,
          lastActivityAt: null,
        });
      }),
    send: async (session, text) => {
      const { duringSend } = this;
      this.duringSend = null;
      await duringSend?.();
      this.step("send", () => {
        const agent = this.agents.get(session)!;
        agent.inbox.push(text);
        agent.state = "working";
        agent.lastActivityAt = null;
      });
    },
    answerPermission: async (session, requestId, allow, answers) => {
      this.answered.push({ session, requestId, allow, ...(answers ? { answers } : {}) });
      this.agents.get(session)!.permission = null;
    },
    limit: async (session) => this.limits.get(session) ?? null,
    cancel: async (session) => {
      const { duringCancel } = this;
      this.duringCancel = null;
      await duringCancel?.();
      this.cancelled.push(session);
      const agent = this.agents.get(session);
      if (agent) agent.state = "idle";
    },
  };

  private workspaces: Workspaces = {
    get: async (id) => {
      const space = this.spaces.get(id);
      return space && !space.archived ? { directory: `/work/${id}` } : null;
    },
    create: async ({ id, branch, base, existing }) =>
      this.step("workspace", () => {
        this.branches.add(branch);
        // As Paseo does for a branch that is checked out elsewhere.
        const on = this.holder(branch) ? `${branch}-1` : branch;
        this.spaces.set(id, { branch, base, existing, archived: false, on });
      }),
    archive: async (id) => {
      if (this.archiveRefusal) return this.archiveRefusal;
      const space = this.spaces.get(id);
      if (space) space.archived = true;
      return null;
    },
  };

  private forge: Forge = {
    problem: async () => this.forgeProblem,
    defaultBranch: async () => "main",
    branchExists: async (_, branch) => this.branches.has(branch),
    onRemote: async (_, branch) => this.branches.has(branch),
    startPoint: async (_, base) => `origin/${base}`,
    unpushed: async () => this.notPushed,
    headOf: async () => this.head,
    merge: async (_, url, method, sha) => {
      await this.duringMerge?.();
      this.step("merge", () => {
        const pr = this.prs.get(url)!;
        if (pr.sha !== sha) throw new Error("Head branch was modified");
        if (!this.mergeStaysOpen) pr.state = "merged";
        this.merged.push({ url, method, sha });
      });
    },
    // Like git's lease: only at the commit given.
    deleteBranch: async (_, branch, sha) => {
      if ([...this.prs.values()].find((pr) => pr.head === branch)?.sha !== sha) return;
      this.branches.delete(branch);
      this.deleted.push(branch);
    },
    pullRequest: async (_, url) => {
      const { duringLookup } = this;
      this.duringLookup = null;
      await duringLookup?.();
      const pr = this.prs.get(url);
      if (!pr) throw new Error(`No pull request ${url}`);
      return pr;
    },
    pullRequests: async (repo, urls) => {
      this.asked.push(urls);
      this.step("pullRequests", () => {});
      if (this.down) throw this.down;
      const each = urls.map(async (url) => [url, await this.forge.pullRequest(repo, url).catch((e: Error) => e)] as const);
      const answer = new Map((await Promise.all(each)).map(([url, pr]) => [url, pr instanceof Error ? pr : { ...pr }]));
      const { meanwhile } = this;
      this.meanwhile = null;
      await meanwhile?.();
      if (this.holds?.(urls)) await new Promise<void>((resolve) => this.held.push(resolve));
      return answer;
    },
    reviewTexts: async (_, __, ids) => {
      this.step("reviewTexts", () => {});
      return new Map(ids.map((id) => [id, `Text of ${id}`]));
    },
    requestReview: async (_, url, login) =>
      this.step("requestReview", () => {
        if (this.refuses === login) throw new Error(`${login} is not a collaborator`);
        this.requested.push(login);
        const pr = this.prs.get(url)!;
        pr.reviewRequests = [...pr.reviewRequests, login];
      }),
    close: async (_, url) => void (this.prs.get(url)!.state = "closed"),
  };

  private git: Git = {
    remote: async () => this.remote,
    defaultBranch: async () => "main",
    tracked: async (_, base, remote) => `${remote}/${base}`,
    branchExists: async (_, branch) => this.branches.has(branch),
    startPoint: async (_, base, remote) => (remote ? `${remote}/${base}` : base),
    unpublished: async () => this.unpublished,
    uncommitted: async () => this.notCommitted,
    headOf: async () => this.head,
    tip: async () => this.head,
    takeBranch: async (_, branch, { former, directory }) => {
      const [id, space] = this.holder(branch) ?? [];
      if (space && `/work/${id}` !== directory) {
        if (!former.some((f) => f.directory === `/work/${id}`)) throw new NeedsPerson(`${branch} is checked out in /work/${id}`);
        space.on = null;
      }
      if (directory) this.spaces.get(directory.slice("/work/".length))!.on = branch;
    },
    state: async () => ({ ...this.branchState }),
    merge: async (_, input) => {
      await this.duringMerge?.();
      await input.making?.("m1");
      if (this.mergeError) throw this.mergeError;
      this.mergedHere.push(input);
      return { commit: "m1", behind: this.behind };
    },
    deleteBranch: async (_, branch) => {
      this.branches.delete(branch);
      this.deleted.push(branch);
    },
    stop: () => {},
    check: async (_, __, sha) => {
      this.checked.push(sha);
      return this.checkResult;
    },
  };

  ports = {
    git: this.git,
    runtime: this.runtime,
    workspaces: this.workspaces,
    forge: this.forge,
    repository: async (): Promise<string | null> => "/repo",
  };
}

export const openPullRequest = (url: string, head: string): PullRequest => ({
  url,
  head,
  state: "open",
  sha: "c1",
  conflict: false,
  checks: "passed",
  failing: [],
  blocked: false,
  behind: false,
  checksUnread: false,
  checkCounts: { passed: 1, failed: 0, running: 0, skipped: 0 },
  review: null,
  needsReview: false,
  changesRequested: [],
  reviewRequests: [],
});
