// A host, forge and agents that live in memory, with a switch to fail any step.
import type { Observation } from "../shared/core/engine";
import type { AgentRuntime, Forge, PullRequest, Workspaces } from "../shared/core/engine-ports";

type Seen = Omit<Observation, "idleSince">;

export class FakeWorld {
  agents = new Map<string, Seen & { workspace: string; inbox: string[] }>();
  spaces = new Map<string, { branch: string; base: string; existing: boolean; archived: boolean }>();
  branches = new Set<string>();
  prs = new Map<string, PullRequest>();
  cancelled: string[] = [];
  answered: { session: string; requestId: string; allow: boolean }[] = [];
  forgeProblem: string | null = null;
  notPushed: string | null = null;
  /** Steps that throw: before doing anything, or after the effect happened. */
  failures = new Map<string, "before" | "after">();
  archiveRefusal: string | null = null;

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
    send: async (session, text) =>
      this.step("send", () => {
        const agent = this.agents.get(session)!;
        agent.inbox.push(text);
        agent.state = "working";
      }),
    lastActivity: async (session) => (this.agents.has(session) ? "Working on it" : null),
    answerPermission: async (session, requestId, allow) => {
      this.answered.push({ session, requestId, allow });
      this.agents.get(session)!.permission = null;
    },
    cancel: async (session) => {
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
        this.spaces.set(id, { branch, base, existing, archived: false });
      }),
    archive: async (id) => {
      if (this.archiveRefusal) return this.archiveRefusal;
      this.spaces.get(id)!.archived = true;
      return null;
    },
  };

  private forge: Forge = {
    problem: async () => this.forgeProblem,
    defaultBranch: async () => "main",
    branchExists: async (_, branch) => this.branches.has(branch),
    startPoint: async (_, base) => `origin/${base}`,
    unpushed: async () => this.notPushed,
    pullRequest: async (_, url) => {
      const pr = this.prs.get(url);
      if (!pr) throw new Error(`No pull request ${url}`);
      return pr;
    },
    diff: async (_, url) => `diff of ${url}`,
    close: async (_, url) => void (this.prs.get(url)!.state = "closed"),
  };

  ports = {
    runtime: this.runtime,
    workspaces: this.workspaces,
    forge: this.forge,
    repository: async (): Promise<string | null> => "/repo",
  };
}
