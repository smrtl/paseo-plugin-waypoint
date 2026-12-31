// Git on the daemon machine, for projects whose work is merged without pull requests.
import { exec, execFile } from "node:child_process";
import { NeedsPerson, Unreachable, type Git, type Remote } from "../../shared/core/engine-ports";
import { isUnreachable } from "./github";

const CHECK_TIMEOUT_MS = 30 * 60_000;
/** How much of a failed check's output is kept, from its end. */
const OUTPUT = 4000;

interface Ran {
  code: number;
  stdout: string;
  stderr: string;
}

function ran(command: string, args: string[], cwd?: string): Promise<Ran> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { cwd, timeout: 60_000, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" } },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== "number") {
          const text = stderr.trim() || error.message;
          return reject(error.killed || isUnreachable(text) ? new Unreachable(text) : new Error(text));
        }
        resolve({ code: error ? (error.code as number) : 0, stdout: stdout.trim(), stderr: stderr.trim() });
      },
    );
  });
}

function failed({ stderr, stdout, code }: Ran): Error {
  const text = stderr || stdout || `git exited with ${code}`;
  return isUnreachable(text) ? new Unreachable(text) : new Error(text);
}

/** Resolves with the trimmed output; rejects with what git said. */
async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await ran("git", args, cwd);
  if (result.code) throw failed(result);
  return result.stdout;
}

/** Whether git answered yes. Its exit code 1 means no; anything else is a failure. */
async function says(cwd: string, ...args: string[]): Promise<boolean> {
  const result = await ran("git", args, cwd);
  if (result.code > 1) throw failed(result);
  return result.code === 0;
}

/** The commit a ref names, or null if there is no such ref. */
async function commitAt(cwd: string, ref: string): Promise<string | null> {
  const result = await ran("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], cwd);
  return result.code ? null : result.stdout;
}

const isAncestor = (cwd: string, ancestor: string, of: string) => says(cwd, "merge-base", "--is-ancestor", ancestor, of);

const config = async (cwd: string, key: string): Promise<string | null> => {
  const result = await ran("git", ["config", "--get", key], cwd);
  return result.code ? null : result.stdout;
};

/** The host of a remote's URL, and whether it was reached over SSH. Null for a path on this machine. */
export function remoteHost(url: string): { host: string; ssh: boolean } | null {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    const parsed = new URL(url);
    if (parsed.protocol === "file:" || !parsed.hostname) return null;
    return { host: parsed.hostname.toLowerCase(), ssh: parsed.protocol.includes("ssh") };
  }
  // `user@host:path`, the short form of SSH. A single letter before the colon is a drive.
  const short = /^(?:[^@/]+@)?([^/:]{2,}):/.exec(url);
  return short ? { host: short[1].toLowerCase(), ssh: true } : null;
}

async function isGithub(host: string, ssh: boolean): Promise<boolean> {
  let name = host;
  if (ssh) {
    // A name from the SSH configuration may stand for another host.
    const resolved = await ran("ssh", ["-G", host]).catch(() => null);
    name = /^hostname (.+)$/m.exec(resolved?.stdout ?? "")?.[1]?.toLowerCase() ?? host;
  }
  if (name === "github.com" || name === "ssh.github.com" || name.endsWith(".ghe.com")) return true;
  // An Enterprise server is one `gh` has a login for. Asked of its configuration, not of the host.
  return ran("gh", ["auth", "token", "--hostname", name]).then(
    (r) => r.code === 0,
    () => false,
  );
}

const remoteRef = (remote: string, branch: string) => `refs/remotes/${remote}/${branch}`;

/** Fetches the branch, and resolves with its commit there, or null if the remote does not have it. */
async function fetched(repo: string, remote: string, branch: string): Promise<string | null> {
  if (!(await git(repo, "ls-remote", remote, `refs/heads/${branch}`))) return null;
  await git(repo, "fetch", remote, `+refs/heads/${branch}:${remoteRef(remote, branch)}`);
  return commitAt(repo, remoteRef(remote, branch));
}

/** The tree of merging `theirs` into `ours`, or null if they conflict. */
async function mergeTree(repo: string, ours: string, theirs: string, base?: string): Promise<string | null> {
  const args = ["merge-tree", "--write-tree", ...(base ? [`--merge-base=${base}`] : []), ours, theirs];
  const result = await ran("git", args, repo);
  if (result.code > 1) throw failed(result);
  return result.code ? null : result.stdout.split("\n")[0];
}

const conflict = () => new Error("The branch has a merge conflict with the base branch");

/** Replays the commits of `sha` that `onto` lacks, keeping their authors. Merges are left out. */
async function rebased(repo: string, onto: string, sha: string): Promise<string> {
  if (await isAncestor(repo, onto, sha)) return sha;
  const commits = await git(repo, "rev-list", "--reverse", "--topo-order", "--no-merges", `${onto}..${sha}`);
  let head = onto;
  for (const commit of commits.split("\n").filter(Boolean)) {
    const tree = await mergeTree(repo, head, commit, `${commit}^`);
    if (!tree) throw conflict();
    // Nothing left of it.
    if (tree === (await git(repo, "rev-parse", `${head}^{tree}`))) continue;
    const [name, email, date, ...message] = (await git(repo, "log", "-1", "--format=%an%n%ae%n%aI%n%B", commit)).split("\n");
    const result = await new Promise<string>((resolve, reject) => {
      execFile(
        "git",
        ["commit-tree", tree, "-p", head, "-m", message.join("\n")],
        { cwd: repo, env: { ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date } },
        (error, stdout, stderr) => (error ? reject(new Error(stderr.trim() || error.message)) : resolve(stdout.trim())),
      );
    });
    head = result;
  }
  return head;
}

/** The working tree that has the branch checked out, if one does. */
async function checkoutOf(repo: string, branch: string): Promise<string | null> {
  let directory: string | null = null;
  for (const line of (await git(repo, "worktree", "list", "--porcelain")).split("\n")) {
    if (line.startsWith("worktree ")) directory = line.slice("worktree ".length);
    else if (line === `branch refs/heads/${branch}`) return directory;
  }
  return null;
}

/**
 * Moves the local base forward from `from` to `to`. Where it is checked out the files follow, which
 * is refused while tracked files have changes. Untracked and ignored files are never overwritten.
 */
async function advance(repo: string, base: string, from: string | null, to: string): Promise<void> {
  const directory = await checkoutOf(repo, base);
  if (!directory) {
    await git(repo, "update-ref", `refs/heads/${base}`, to, from ?? "");
    return;
  }
  if (await git(directory, "status", "--porcelain", "--untracked-files=no")) {
    throw new NeedsPerson(`${base} is checked out in ${directory} with uncommitted changes. Commit or stash them, then try again`);
  }
  const result = await ran("git", ["merge", "--ff-only", "--no-overwrite-ignore", to], directory);
  if (result.code) {
    throw new NeedsPerson(`${base} could not be updated in ${directory}: ${result.stderr || result.stdout}`);
  }
}

export function localGit(): Git {
  /** Merges of one repository take turns. */
  const queues = new Map<string, Promise<unknown>>();
  const inTurn = <T>(repo: string, work: () => Promise<T>): Promise<T> => {
    const next = (queues.get(repo) ?? Promise.resolve()).then(work, work);
    queues.set(repo, next.catch(() => undefined));
    return next;
  };

  /** What the work is compared with: the base, or the remote's where that is further on. */
  async function target(repo: string, base: string, remote: string | null): Promise<string> {
    const local = await commitAt(repo, `refs/heads/${base}`);
    const there = remote ? await commitAt(repo, remoteRef(remote, base)) : null;
    if (there && (!local || (await isAncestor(repo, local, there)))) return there;
    if (local) return local;
    throw new Error(`There is no base branch ${base}`);
  }

  return {
    async remote(repo, base): Promise<Remote | null> {
      const names = (await git(repo, "remote")).split("\n").filter(Boolean);
      const upstream = base
        ? await config(repo, `branch.${base}.remote`)
        : ((await config(repo, "branch.main.remote")) ?? (await config(repo, "branch.master.remote")));
      const name = [upstream, "origin", names[0]].find((n) => n && names.includes(n));
      if (!name) return null;
      const found = remoteHost(await git(repo, "remote", "get-url", name));
      return { name, host: found?.host ?? null, github: !!found && (await isGithub(found.host, found.ssh)) };
    },

    async defaultBranch(repo, remote) {
      const exists = (branch: string) => commitAt(repo, `refs/heads/${branch}`);
      if (remote) {
        const head = await ran("git", ["symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`], repo);
        if (!head.code) return head.stdout.slice(remote.length + 1);
        const asked = await git(repo, "ls-remote", "--symref", remote, "HEAD");
        const named = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(asked)?.[1];
        if (named) return named;
      }
      // Not the branch that is checked out, if it can be helped: that one changes as a person works.
      for (const name of [await config(repo, "init.defaultBranch"), "main", "master"]) {
        if (name && (await exists(name))) return name;
      }
      const current = await ran("git", ["symbolic-ref", "--short", "HEAD"], repo);
      if (!current.code && (await exists(current.stdout))) return current.stdout;
      throw new Error("Cannot tell the default branch. Set the base branch in the project settings");
    },

    async branchExists(repo, branch, remote) {
      if (await commitAt(repo, `refs/heads/${branch}`)) return true;
      return !!remote && !!(await git(repo, "ls-remote", remote, `refs/heads/${branch}`));
    },

    async startPoint(repo, base, remote) {
      if (remote && (await fetched(repo, remote, base))) return remoteRef(remote, base);
      return base;
    },

    async unpublished(repo, base, remote, commits) {
      const local = await commitAt(repo, `refs/heads/${base}`);
      const there = await fetched(repo, remote, base);
      if (!local) return [];
      const found: string[] = [];
      for (const commit of commits) {
        if (!(await commitAt(repo, commit))) continue;
        if ((await isAncestor(repo, commit, local)) && !(there && (await isAncestor(repo, commit, there)))) found.push(commit);
      }
      return found;
    },

    async uncommitted(directory, base, branch) {
      const current = await ran("git", ["symbolic-ref", "--short", "HEAD"], directory);
      if (current.stdout !== branch) return `The workspace is not on branch ${branch}`;
      if (await git(directory, "status", "--porcelain")) return "There are uncommitted changes";
      const remotes = (await git(directory, "remote")).split("\n").filter(Boolean);
      const known = [`refs/heads/${base}`, ...remotes.map((r) => remoteRef(r, base))];
      const refs: string[] = [];
      for (const ref of known) if (await commitAt(directory, ref)) refs.push(ref);
      const ahead = await git(directory, "rev-list", "--count", "HEAD", "--not", ...refs);
      return ahead === "0" ? `There is nothing to review: ${branch} has no commits beyond ${base}` : null;
    },

    headOf: (directory) => git(directory, "rev-parse", "HEAD"),

    async tip(repo, branch) {
      const found = await commitAt(repo, `refs/heads/${branch}`);
      if (!found) throw new Error(`There is no branch ${branch}`);
      return found;
    },

    async state(repo, { base, branch, remote, head }) {
      if (remote) await fetched(repo, remote, base);
      const onto = await target(repo, base, remote);
      const tip = await commitAt(repo, `refs/heads/${branch}`);
      const sha = tip ?? head;
      if (!sha) throw new Error(`There is no branch ${branch}`);
      const published = remote ? await commitAt(repo, remoteRef(remote, base)) : onto;
      const asked = head ?? sha;
      const merged = !!published && !!(await commitAt(repo, asked)) && (await isAncestor(repo, asked, published));
      return { sha, merged, conflict: !merged && !(await mergeTree(repo, onto, sha)) };
    },

    merge: (repo, { base, branch, remote, sha, method, title }) =>
      inTurn(repo, async () => {
        let local = await commitAt(repo, `refs/heads/${base}`);
        const there = remote ? await fetched(repo, remote, base) : null;
        if (there && local !== there) {
          if (!local || (await isAncestor(repo, local, there))) {
            await advance(repo, base, local, there);
            local = there;
          } else if (!(await isAncestor(repo, there, local))) {
            throw new NeedsPerson(
              `${base} and ${remote}/${base} have diverged. Bring ${base} up to date, for instance with \`git pull --rebase\`, then try again`,
            );
          }
        }
        if (!local) throw new Error(`There is no base branch ${base}`);

        let next = local;
        // It may be in already: merged by hand, or before a push that failed.
        if (!(await isAncestor(repo, sha, local))) {
          const tree = await mergeTree(repo, local, sha);
          if (!tree) throw conflict();
          // Nothing left to add, as after a squash that was not recorded.
          if (tree !== (await git(repo, "rev-parse", `${local}^{tree}`))) {
            if (method === "rebase") next = await rebased(repo, local, sha);
            else if (method === "squash") next = await git(repo, "commit-tree", tree, "-p", local, "-m", title);
            else next = await git(repo, "commit-tree", tree, "-p", local, "-p", sha, "-m", `Merge branch '${branch}'\n\n${title}`);
            await advance(repo, base, local, next);
          }
        }
        if (remote) {
          const upstream = await config(repo, `branch.${base}.merge`);
          const tracked = upstream && (await config(repo, `branch.${base}.remote`)) === remote;
          const to = tracked ? upstream : `refs/heads/${base}`;
          // An upstream is set only where the branch has none, so that nothing set up is changed.
          const set = upstream ? [] : ["--set-upstream"];
          const result = await ran("git", ["push", ...set, remote, `refs/heads/${base}:${to}`], repo);
          if (result.code) {
            const why = result.stderr || result.stdout;
            const message = `Merged into ${base} here, but the push to ${remote} failed: ${why}`;
            throw isUnreachable(why) ? new Unreachable(message) : new NeedsPerson(message);
          }
        }
        return next;
      }),

    async deleteBranch(repo, branch, sha) {
      // Still checked out if its workspace was kept, which is fine.
      if ((await commitAt(repo, `refs/heads/${branch}`)) === sha) await ran("git", ["branch", "-D", branch], repo);
    },

    async check(directory, command, sha) {
      const head = await git(directory, "rev-parse", "HEAD");
      if (head !== sha) throw new Error("The workspace does not have the approved commit checked out");
      if (await git(directory, "status", "--porcelain", "--untracked-files=no")) {
        throw new Error("The workspace has uncommitted changes");
      }
      return new Promise((resolve) => {
        exec(command, { cwd: directory, timeout: CHECK_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
          const reason = error?.killed ? `Stopped after ${CHECK_TIMEOUT_MS / 60_000} minutes` : "";
          const output = [stdout.trim(), stderr.trim(), reason].filter(Boolean).join("\n").slice(-OUTPUT);
          resolve({ passed: !error, output });
        });
      });
    },
  };
}
