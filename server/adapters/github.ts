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
        if (error) reject(new Error(stderr.trim() || error.message));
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

export function githubForge(): Forge {
  const git = (repo: string, ...args: string[]) => run("git", args, repo);
  const onRemote = async (repo: string, branch: string) =>
    (await git(repo, "ls-remote", "origin", `refs/heads/${branch}`)).split(/\s+/)[0] || null;

  return {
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
      const found = JSON.parse(
        await run("gh", ["pr", "view", requireUrl(url), "--json", "url,state,headRefName"], repo),
      ) as { url: string; state: string; headRefName: string };
      const state = found.state === "MERGED" ? "merged" : found.state === "CLOSED" ? "closed" : "open";
      return { url: found.url, state, head: found.headRefName };
    },
    diff: (repo, url) => run("gh", ["pr", "diff", requireUrl(url)], repo),
    async close(repo, url) {
      await run("gh", ["pr", "close", requireUrl(url)], repo).catch(async (error) => {
        if ((await this.pullRequest(repo, url)).state === "open") throw error;
      });
    },
  };
}
