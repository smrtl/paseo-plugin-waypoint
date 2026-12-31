// Git on the daemon machine, for projects whose work is merged without pull requests.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { NeedsPerson, Unreachable, type Git, type Remote } from "../../shared/core/engine-ports";
import { isUnreachable } from "./github";

const CHECK_TIMEOUT_MS = 30 * 60_000;
/** How much of a failed check's output is kept, from its end. */
const OUTPUT = 4000;
/** How long the remote's default branch is remembered, and how long a failure to ask for it. */
const HEAD_MS = 10 * 60_000;
const HEAD_FAILED_MS = 60_000;
/**
 * While a merge is being pushed: the commit put on the base, and the one the base was at before, by
 * the commit that was approved. A merge that is not pushed is undone, after a crash on the next one.
 */
const UNPUSHED = "refs/waypoint/unpushed/";
const BEFORE = "refs/waypoint/before/";
/** How long the output of a check may stay open after it has ended. */
const DRAIN_MS = 5000;

interface Ran {
  code: number;
  stdout: string;
  stderr: string;
}

function ran(command: string, args: string[], cwd?: string, timeout = 60_000): Promise<Ran> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { cwd, timeout, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" } },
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

/** The host an SSH name stands for, which the configuration git uses may set. */
async function sshHost(repo: string, host: string): Promise<string> {
  const command = process.env.GIT_SSH_COMMAND ?? (await config(repo, "core.sshCommand")) ?? "";
  const file = /(?:^|\s)-F\s*("[^"]+"|'[^']+'|\S+)/.exec(command)?.[1]?.replace(/^["']|["']$/g, "");
  const resolved = await ran("ssh", [...(file ? ["-F", file] : []), "-G", host], repo).catch(() => null);
  return /^hostname (.+)$/m.exec(resolved?.stdout ?? "")?.[1]?.toLowerCase() ?? host;
}

async function isGithub(name: string): Promise<boolean> {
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

/**
 * Replays the commits of `sha` that `onto` lacks, keeping their authors. Merges are left out, so
 * what only they hold would be lost: null unless the result is exactly the tree given.
 */
async function rebased(repo: string, onto: string, sha: string, wanted: string): Promise<string | null> {
  if (await isAncestor(repo, onto, sha)) return sha;
  const commits = await git(repo, "rev-list", "--reverse", "--topo-order", "--no-merges", `${onto}..${sha}`);
  let head = onto;
  for (const commit of commits.split("\n").filter(Boolean)) {
    const tree = await mergeTree(repo, head, commit, `${commit}^`);
    if (!tree) return null;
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
  return (await git(repo, "rev-parse", `${head}^{tree}`)) === wanted ? head : null;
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

/** The working tree in which a rebase or bisect of the branch is under way, if one is. */
async function busyWith(repo: string, branch: string): Promise<string | null> {
  const ref = `refs/heads/${branch}`;
  for (const line of (await git(repo, "worktree", "list", "--porcelain")).split("\n")) {
    if (!line.startsWith("worktree ")) continue;
    const directory = line.slice("worktree ".length);
    // One whose directory is gone has nothing under way.
    const found = await ran("git", ["rev-parse", "--absolute-git-dir"], directory).catch(() => null);
    if (!found || found.code) continue;
    const read = (file: string) => readFile(join(found.stdout, file), "utf8").then((text) => text.trim(), () => "");
    for (const file of ["rebase-merge/head-name", "rebase-apply/head-name"]) {
      if ((await read(file)) === ref) return directory;
    }
    if ((await read("rebase-merge/update-refs")).split("\n").includes(ref)) return directory;
    if ((await read("BISECT_START")) === branch) return directory;
  }
  return null;
}

/**
 * Moves the local base forward from `from` to `to`. Where it is checked out the files follow, which
 * is refused while tracked files have changes. Untracked and ignored files are never overwritten.
 */
async function advance(repo: string, base: string, from: string | null, to: string): Promise<void> {
  const busy = await busyWith(repo, base);
  if (busy) throw new NeedsPerson(`A rebase or bisect of ${base} is under way in ${busy}. Finish it, then try again`);
  const directory = await checkoutOf(repo, base);
  if (!directory) {
    await git(repo, "update-ref", `refs/heads/${base}`, to, from ?? "");
    return;
  }
  if (await git(directory, "status", "--porcelain", "--untracked-files=no")) {
    throw new NeedsPerson(`${base} is checked out in ${directory} with uncommitted changes. Commit or stash them, then try again`);
  }
  // Asked again right before, as a person may have switched branches.
  const current = await ran("git", ["symbolic-ref", "--quiet", "HEAD"], directory);
  if (current.stdout !== `refs/heads/${base}`) {
    throw new NeedsPerson(`${directory} was switched away from ${base} during the merge. Try again`);
  }
  const result = await ran("git", ["merge", "--ff-only", "--no-overwrite-ignore", to], directory);
  if (result.code) {
    throw new NeedsPerson(`${base} could not be updated in ${directory}: ${result.stderr || result.stdout}`);
  }
}

/** Ends the command and everything it started. */
function kill(child: ChildProcess): void {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // It is gone already.
  }
}

/**
 * Moves the local base back from `from` to `to`, to undo a merge. Refused unless it is still at
 * `from` and nothing of a person's would be touched.
 */
async function retreat(repo: string, base: string, from: string, to: string): Promise<void> {
  const busy = await busyWith(repo, base);
  if (busy) throw new NeedsPerson(`a rebase or bisect of ${base} is under way in ${busy}`);
  if ((await commitAt(repo, `refs/heads/${base}`)) !== from) throw new NeedsPerson(`${base} has moved on`);
  const directory = await checkoutOf(repo, base);
  if (!directory) {
    await git(repo, "update-ref", `refs/heads/${base}`, to, from);
    return;
  }
  if (await git(directory, "status", "--porcelain", "--untracked-files=no")) {
    throw new NeedsPerson(`${directory} has uncommitted changes`);
  }
  // What the merge removed comes back, which must not replace a file made there since.
  const removed = await git(repo, "diff", "--name-only", "--no-renames", "--diff-filter=D", "-z", to, from);
  for (const file of removed.split("\0").filter(Boolean)) {
    const there = await lstat(join(directory, file)).then(
      () => true,
      (error: NodeJS.ErrnoException) => error.code !== "ENOENT",
    );
    if (there) throw new NeedsPerson(`${file} in ${directory} is in the way`);
  }
  await git(directory, "reset", "--quiet", "--keep", to);
}

export function localGit({ timeout = CHECK_TIMEOUT_MS } = {}): Git {
  /** Merges of one repository take turns. */
  const queues = new Map<string, Promise<unknown>>();
  const inTurn = <T>(repo: string, work: () => Promise<T>): Promise<T> => {
    const next = (queues.get(repo) ?? Promise.resolve()).then(work, work);
    queues.set(repo, next.catch(() => undefined));
    return next;
  };

  const checks = new Set<ChildProcess>();
  const stopped = new WeakSet<ChildProcess>();
  const heads = new Map<string, { at: number; name?: string | null; error?: unknown }>();

  /** The default branch the remote names, asked now and then: every pass must not wait on it. */
  async function remoteHead(repo: string, remote: string): Promise<string | null> {
    const key = JSON.stringify([repo, remote]);
    const known = heads.get(key);
    if (known && Date.now() - known.at < (known.error ? HEAD_FAILED_MS : HEAD_MS)) {
      if (known.error) throw known.error;
      return known.name!;
    }
    try {
      const asked = await ran("git", ["ls-remote", "--symref", remote, "HEAD"], repo, 15_000);
      if (asked.code) throw failed(asked);
      const name = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(asked.stdout)?.[1] ?? null;
      heads.set(key, { at: Date.now(), name });
      return name;
    } catch (error) {
      heads.set(key, { at: Date.now(), error });
      throw error;
    }
  }

  /**
   * What the work is compared with: the remote's base where there is one, which is what a developer
   * can merge. Commits that are only here are dealt with when merging.
   */
  async function target(repo: string, base: string, remote: string | null): Promise<string> {
    const there = remote ? await commitAt(repo, remoteRef(remote, base)) : null;
    if (there) return there;
    const local = await commitAt(repo, `refs/heads/${base}`);
    if (local) return local;
    throw new Error(`There is no base branch ${base}`);
  }

  /** The approved commits of the merges that are noted as not yet pushed. */
  async function unpushed(repo: string): Promise<string[]> {
    const names = await git(repo, "for-each-ref", "--format=%(refname)", UNPUSHED);
    return names.split("\n").filter(Boolean).map((ref) => ref.slice(UNPUSHED.length));
  }

  const forget = async (repo: string, approved: string) => {
    await git(repo, "update-ref", "-d", `${UNPUSHED}${approved}`);
    await git(repo, "update-ref", "-d", `${BEFORE}${approved}`);
  };

  /**
   * Undoes merges that never reached the remote, as after a crash, and forgets those that did. What
   * cannot be undone stays on the base, for a person.
   */
  async function clearUnpushed(repo: string, base: string, there: string): Promise<void> {
    // Again after each one, as one may have been put on top of another.
    for (let undone = true; undone; ) {
      undone = false;
      const local = await commitAt(repo, `refs/heads/${base}`);
      for (const approved of await unpushed(repo)) {
        const merged = await commitAt(repo, `${UNPUSHED}${approved}`);
        const before = await commitAt(repo, `${BEFORE}${approved}`);
        if (!merged || !before || (await isAncestor(repo, merged, there))) await forget(repo, approved);
        else if (merged === local) {
          await retreat(repo, base, merged, before);
          await forget(repo, approved);
          undone = true;
          break;
        }
      }
    }
  }

  const describe = async (repo: string, name: string): Promise<Remote> => {
    const found = remoteHost(await git(repo, "remote", "get-url", name));
    if (!found) return { name, host: null, github: false };
    const host = found.ssh ? await sshHost(repo, found.host) : found.host;
    return { name, host, github: await isGithub(host) };
  };

  return {
    async remote(repo, base, preferGithub): Promise<Remote | null> {
      const names = (await git(repo, "remote")).split("\n").filter(Boolean);
      const branches = base ? [base] : ["main", "master"];
      const configured: (string | null)[] = [];
      for (const branch of branches) configured.push(await config(repo, `branch.${branch}.pushRemote`));
      configured.push(await config(repo, "remote.pushDefault"));
      // Where a person said to push is where it goes.
      const told = configured.some((n) => n && names.includes(n));
      for (const branch of branches) configured.push(await config(repo, `branch.${branch}.remote`));
      const name = [...configured, "origin", names[0]].find((n) => n && names.includes(n));
      if (!name) return null;
      const chosen = await describe(repo, name);
      // A base that tracks a mirror does not turn a GitHub project into one without pull requests.
      if (preferGithub && !told && !chosen.github && name !== "origin" && names.includes("origin")) {
        const origin = await describe(repo, "origin");
        if (origin.github) return origin;
      }
      return chosen;
    },

    async defaultBranch(repo, remote) {
      const exists = (branch: string) => commitAt(repo, `refs/heads/${branch}`);
      if (remote) {
        const head = await ran("git", ["symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`], repo);
        if (!head.code) return head.stdout.slice(remote.length + 1);
        const named = await remoteHead(repo, remote);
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
        const there = remote ? await fetched(repo, remote, base) : null;
        if (there) await clearUnpushed(repo, base, there);
        let local = await commitAt(repo, `refs/heads/${base}`);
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
        if (remote) {
          if (!there) throw new NeedsPerson(`${remote} has no branch ${base} yet. Push it first, then try again`);
          // Waypoint leaves nothing unpushed, so any such commit is a person's, also one the task has
          // taken into its branch.
          const others = await git(repo, "rev-list", "--count", local, "--not", there);
          if (others !== "0") {
            const commits = others === "1" ? "a commit" : `${others} commits`;
            throw new NeedsPerson(`${base} has ${commits} that ${remote} lacks. Push ${base} first, then try again`);
          }
        }

        let next = local;
        // It may be in already: merged by hand, or before a push that failed.
        if (!(await isAncestor(repo, sha, local))) {
          const tree = await mergeTree(repo, local, sha);
          if (!tree) throw conflict();
          // Nothing left to add, as after a squash that was not recorded.
          if (tree !== (await git(repo, "rev-parse", `${local}^{tree}`))) {
            const squashed = () => git(repo, "commit-tree", tree, "-p", local!, "-m", title);
            // A branch that cannot be replayed without losing something goes in as one commit.
            if (method === "rebase") next = (await rebased(repo, local, sha, tree)) ?? (await squashed());
            else if (method === "squash") next = await squashed();
            else next = await git(repo, "commit-tree", tree, "-p", local, "-p", sha, "-m", `Merge branch '${branch}'\n\n${title}`);
            // Noted first, so that a push that never happens is still known to be Waypoint's.
            if (remote) {
              await git(repo, "update-ref", `${BEFORE}${sha}`, local);
              await git(repo, "update-ref", `${UNPUSHED}${sha}`, next);
            }
            await advance(repo, base, local, next);
          }
        }
        if (remote) {
          const upstream = await config(repo, `branch.${base}.merge`);
          const tracked = upstream && (await config(repo, `branch.${base}.remote`)) === remote;
          const to = tracked ? upstream : `refs/heads/${base}`;
          // The commit, not the branch: what a person commits meanwhile is theirs to push.
          const result = await ran("git", ["push", remote, `${next}:${to}`], repo);
          if (result.code) {
            const why = result.stderr || result.stdout;
            let left = `${base} is as it was`;
            if (next !== local) {
              try {
                await retreat(repo, base, next, local);
                await forget(repo, sha);
              } catch (error) {
                left = `The merge is still on ${base}, as it could not be undone: ${(error as Error).message}`;
              }
            }
            const message = `The push to ${remote} failed. ${left}. ${why}`;
            throw isUnreachable(why) ? new Unreachable(message) : new NeedsPerson(message);
          }
          await forget(repo, sha);
          // An upstream is set only where the branch has none, so that nothing set up is changed.
          if (!upstream) {
            await git(repo, "config", `branch.${base}.remote`, remote);
            await git(repo, "config", `branch.${base}.merge`, to);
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
      return new Promise((resolve, reject) => {
        // In a process group of its own, so that all it starts can be stopped with it.
        const child = spawn(command, { cwd: directory, shell: true, detached: true, stdio: ["ignore", "pipe", "pipe"] });
        checks.add(child);
        let output = "";
        const collect = (chunk: Buffer) => (output = (output + chunk.toString()).slice(-OUTPUT));
        child.stdout!.on("data", collect);
        child.stderr!.on("data", collect);
        let late = false;
        const timer = setTimeout(() => {
          late = true;
          kill(child);
        }, timeout);
        child.on("error", reject);
        let drain: NodeJS.Timeout | undefined;
        let stray = false;
        // What it left running would hold the output open, and run on beside the next check.
        child.on("exit", () => {
          kill(child);
          // One in a group of its own is out of reach, and must not be waited for.
          drain = setTimeout(() => {
            stray = true;
            child.stdout!.destroy();
            child.stderr!.destroy();
          }, DRAIN_MS);
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          clearTimeout(drain);
          checks.delete(child);
          if (stopped.has(child)) return reject(new Error("The check was stopped"));
          const reason = late ? `\nStopped after ${Math.round(timeout / 60_000)} minutes` : "";
          const left = stray ? "\nSomething it started is still running" : "";
          resolve({ passed: code === 0 && !late, output: `${output.trim()}${reason}${left}`.trim() });
        });
      });
    },

    stop() {
      for (const child of checks) {
        stopped.add(child);
        kill(child);
      }
    },
  };
}
