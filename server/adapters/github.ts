// Git and GitHub through the `git` and `gh` already set up on the daemon machine.
import { execFile } from "node:child_process";
import type { Forge, PullRequest } from "../../shared/core/engine-ports";

/** Resolves with the trimmed output; rejects with what the command said. */
function run(command: string, args: string[], cwd?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { cwd, timeout: 60_000, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" } },
      (error, stdout, stderr) => {
        // Node's own reason for cutting the output off must not give way to a warning on stderr.
        // The output is kept: GitHub answers in part, and `gh` counts that as a failure.
        if (error) reject(Object.assign(new Error((!error.message.includes("maxBuffer") && stderr.trim()) || error.message), { stdout }));
        else resolve(stdout.trim());
      },
    );
  });
}

const succeeds = (promise: Promise<unknown>) =>
  promise.then(
    () => true,
    () => false,
  );

function requireUrl(url: string): string {
  if (!/^https:\/\/\S+$/.test(url)) throw new Error("A pull request is given as its https URL");
  return url;
}

interface PrView {
  url: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  headRefName: string;
  headRefOid: string;
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  mergeStateStatus: string;
}

/** A check run has a status and conclusion; a commit status only a state. */
interface Check {
  name?: string;
  context?: string;
  status?: string;
  conclusion?: string;
  state?: string;
}

const FAILED = ["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"];

export function readiness(
  pr: Pick<PrView, "mergeable" | "mergeStateStatus">,
  checks: Check[] | null,
): Pick<PullRequest, "conflict" | "checks" | "failing" | "blocked" | "behind"> {
  const conflict = pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY";
  const failing = (checks ?? [])
    .filter((c) => FAILED.includes(c.conclusion || c.state || ""))
    .map((c) => c.name ?? c.context ?? "unnamed");
  const running = checks
    ? checks.some((c) => (c.status && c.status !== "COMPLETED") || c.state === "PENDING" || c.state === "EXPECTED")
    : pr.mergeStateStatus === "UNSTABLE";
  return {
    conflict,
    failing,
    checks: failing.length ? "failed" : running ? "pending" : "passed",
    behind: !conflict && pr.mergeStateStatus === "BEHIND",
    // UNKNOWN is GitHub still working it out.
    blocked: !conflict && (pr.mergeable === "UNKNOWN" || ["BLOCKED", "BEHIND", "DRAFT", "UNKNOWN"].includes(pr.mergeStateStatus)),
  };
}

function toPullRequest(found: PrView, checks: Check[] | null): PullRequest {
  return {
    url: found.url,
    state: found.state === "MERGED" ? "merged" : found.state === "OPEN" ? "open" : "closed",
    head: found.headRefName,
    sha: found.headRefOid,
    ...readiness(found, checks),
  };
}

/** How many pull requests one query asks about. */
const BATCH = 50;

const BATCH_FIELDS = `... on PullRequest {
  url state headRefName headRefOid mergeable mergeStateStatus
  commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) {
    nodes { ... on CheckRun { name status conclusion } ... on StatusContext { context state } }
    pageInfo { hasNextPage }
  } } } } }
}`;

export function batchQuery(count: number): string {
  const each = Array.from({ length: count }, (_, i) => i);
  return `query(${each.map((i) => `$u${i}: URI!`).join(", ")}) {
${each.map((i) => `p${i}: resource(url: $u${i}) { ...pr }`).join("\n")}
}
fragment pr on UniformResourceLocatable { ${BATCH_FIELDS} }`;
}

type BatchPr = PrView & {
  commits: { nodes: { commit: { statusCheckRollup: { contexts: { nodes: Check[]; pageInfo: { hasNextPage: boolean } } } | null } }[] };
};

interface BatchBody {
  data?: Record<string, BatchPr | null> | null;
  errors?: { message: string; path?: (string | number)[] }[];
}

/**
 * Reads the answer to `batchQuery`, in the order asked. "alone" is for a pull request with more
 * checks than one page, which has to be asked about by itself. Throws when there is no answer.
 */
export function readBatch(body: BatchBody, count: number): (PullRequest | Error | "alone")[] {
  const data = body.data;
  if (!data) throw new Error(body.errors?.map((e) => e.message).join("; ") || "GitHub gave no answer");
  return Array.from({ length: count }, (_, i) => {
    const found = data[`p${i}`];
    const errors = (body.errors ?? []).filter((e) => e.path?.[0] === `p${i}`);
    // A token may not be allowed to read checks; the merge state then has to do.
    const unreadable = errors.some((e) => e.path!.includes("statusCheckRollup"));
    const other = errors.find((e) => !e.path!.includes("statusCheckRollup"));
    if (other || !found?.url) return new Error(other?.message ?? "GitHub has no pull request at this URL");
    if (found.state !== "OPEN") return toPullRequest(found, []);
    if (unreadable) return toPullRequest(found, null);
    const contexts = found.commits.nodes[0]?.commit.statusCheckRollup?.contexts;
    if (contexts?.pageInfo.hasNextPage) return "alone";
    return toPullRequest(found, contexts?.nodes ?? []);
  });
}

/** Whether getting a diff failed for its size, which trying again cannot change. */
export function diffTooLarge(message: string): boolean {
  return /HTTP 406|too_large|diff exceeded the maximum|maxBuffer length exceeded/.test(message);
}

export function githubForge(): Forge {
  const git = (repo: string, ...args: string[]) => run("git", args, repo);
  const onRemote = async (repo: string, branch: string) =>
    (await git(repo, "ls-remote", "origin", `refs/heads/${branch}`)).split(/\s+/)[0] || null;

  const forge: Forge = {
    async problem(repo) {
      try {
        await run("gh", ["auth", "status"]);
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        return text.includes("ENOENT")
          ? "The GitHub CLI `gh` is not installed on this machine"
          : "`gh` is not logged in. Run `gh auth login` on this machine";
      }
      // Pushing can work, over SSH, while the login has no access to the repository's pull requests.
      return run("gh", ["pr", "list", "--limit", "1", "--json", "number"], repo).then(
        () => null,
        (error: Error) => `\`gh\` cannot read this repository's pull requests: ${error.message}`,
      );
    },
    async defaultBranch(repo) {
      const head = await git(repo, "symbolic-ref", "--short", "refs/remotes/origin/HEAD").catch(() => "");
      if (head) return head.replace(/^origin\//, "");
      const named = await run("gh", ["repo", "view", "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"], repo);
      if (!named) throw new Error("Cannot tell the default branch. Set the base branch in the project settings");
      return named;
    },
    async branchExists(repo, branch) {
      if (await succeeds(git(repo, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`))) return true;
      return (await onRemote(repo, branch)) !== null;
    },
    async startPoint(repo, base) {
      if ((await onRemote(repo, base)) === null) return base;
      await git(repo, "fetch", "origin", base);
      return `refs/remotes/origin/${base}`;
    },
    async unpushed(directory, branch) {
      if (await git(directory, "status", "--porcelain")) return "There are uncommitted changes";
      const [head, remote] = [await git(directory, "rev-parse", "HEAD"), await onRemote(directory, branch)];
      return head === remote ? null : `The commits are not all on origin/${branch}`;
    },
    async pullRequest(repo, url): Promise<PullRequest> {
      const view = async (fields: string) =>
        JSON.parse(await run("gh", ["pr", "view", requireUrl(url), "--json", fields], repo));
      const found = (await view("url,state,headRefName,headRefOid,mergeable,mergeStateStatus")) as PrView;
      const open = found.state === "OPEN";
      // A token may not be allowed to read checks; the merge state then has to do.
      const rollup = open
        ? await view("statusCheckRollup").then(
            (r) => r.statusCheckRollup as Check[],
            () => null,
          )
        : [];
      return toPullRequest(found, rollup);
    },
    async pullRequests(repo, urls) {
      const results = new Map<string, PullRequest | Error>();
      const hosts = new Map<string, string[]>();
      for (const url of urls) {
        try {
          const { host } = new URL(requireUrl(url));
          hosts.set(host, [...(hosts.get(host) ?? []), url]);
        } catch (error) {
          results.set(url, error as Error);
        }
      }
      for (const [host, all] of hosts) {
        for (let from = 0; from < all.length; from += BATCH) {
          const asked = all.slice(from, from + BATCH);
          const args = ["api", "graphql", "--hostname", host, "-f", `query=${batchQuery(asked.length)}`];
          const output = await run("gh", [...args, ...asked.flatMap((url, i) => ["-f", `u${i}=${url}`])], repo).catch(
            (error: Error & { stdout?: string }) => {
              // Without a body there is only what `gh` said.
              if (!error.stdout?.trim().startsWith("{")) throw error;
              return error.stdout;
            },
          );
          for (const [i, pr] of readBatch(JSON.parse(output) as BatchBody, asked.length).entries()) {
            results.set(asked[i], pr === "alone" ? await forge.pullRequest(repo, asked[i]).catch((error: Error) => error) : pr);
          }
        }
      }
      return results;
    },
    async headOf(directory) {
      return git(directory, "rev-parse", "HEAD");
    },
    async merge(repo, url, method, sha) {
      await run("gh", ["pr", "merge", requireUrl(url), `--${method}`, "--match-head-commit", sha], repo).catch(
        async (error) => {
          if ((await forge.pullRequest(repo, url)).state !== "merged") throw error;
        },
      );
    },
    async deleteBranch(repo, branch, sha) {
      const ref = `refs/heads/${branch}`;
      if ((await onRemote(repo, branch)) === sha) {
        await git(repo, "push", `--force-with-lease=${ref}:${sha}`, "origin", `:${ref}`);
      }
      const local = await git(repo, "rev-parse", "--verify", "--quiet", ref).catch(() => null);
      // Still checked out if its workspace was kept, which is fine.
      if (local === sha) await succeeds(git(repo, "branch", "-D", branch));
    },
    diff: (repo, url) =>
      run("gh", ["pr", "diff", requireUrl(url)], repo).catch((error: Error) => {
        if (diffTooLarge(error.message)) return null;
        throw error;
      }),
    async close(repo, url) {
      await run("gh", ["pr", "close", requireUrl(url)], repo).catch(async (error) => {
        if ((await forge.pullRequest(repo, url)).state === "open") throw error;
      });
    },
  };
  return forge;
}
