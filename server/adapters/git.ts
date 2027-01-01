// Git on the daemon machine, for projects whose work is merged without pull requests.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { lstat, readFile, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { NeedsPerson, Unreachable, type Git, type Remote } from "../../shared/core/engine-ports";
import { isUnreachable } from "./github";

const CHECK_TIMEOUT_MS = 30 * 60_000;
/** How much of a failed check's output is kept, from its end. */
const OUTPUT = 4000;
/** How long the remote's default branch is remembered, and how long a failure to ask for it. */
const HEAD_MS = 10 * 60_000;
const HEAD_FAILED_MS = 60_000;
/** A push runs the repository's hooks, which may take their time. */
const PUSH_MS = 3 * 60_000;
/** How often a merge is made and pushed again because someone else pushed first. */
const PUSHES = 3;
/** How long a second push URL may take to say what it has, as a merge waits for it. */
const BACKUP_MS = 10_000;
/** How long the output of a check may stay open after it has ended. */
const DRAIN_MS = 5000;

interface Ran {
  code: number;
  stdout: string;
  stderr: string;
}

function ran(command: string, args: string[], cwd?: string, timeout = 60_000, env: Record<string, string> = {}): Promise<Ran> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { cwd, timeout, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", ...env } },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== "number") {
          // Node's own words hold the whole command, and a URL in that may hold a token.
          const ended = `${command} ${args[0]} ${error.killed ? `did not finish in ${Math.round(timeout / 1000)} seconds` : "was stopped"}`;
          const text = stderr.trim() || (error.message.startsWith("Command failed") ? ended : error.message);
          return reject(error.killed || isUnreachable(text) ? new Unreachable(text) : new Error(text));
        }
        resolve({ code: error ? (error.code as number) : 0, stdout: stdout.trimEnd(), stderr: stderr.trim() });
      },
    );
  });
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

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

/**
 * What the base is called on the remote. An upstream of another name counts only where a plain
 * `git push` would go to it: a branch made from `origin/main` tracks that, and is not `main`.
 */
async function nameThere(repo: string, base: string, remote: string): Promise<string> {
  if (!["upstream", "tracking"].includes((await config(repo, "push.default")) ?? "")) return base;
  const upstream = (await config(repo, `branch.${base}.remote`)) === remote ? await config(repo, `branch.${base}.merge`) : null;
  return upstream?.startsWith("refs/heads/") ? upstream.slice("refs/heads/".length) : base;
}

/** The branch's commit on the remote now, or null if it does not have it. Changes nothing here. */
async function onRemote(repo: string, remote: string, branch: string): Promise<string | null> {
  return tipIn(await git(repo, "ls-remote", remote, `refs/heads/${branch}`), branch);
}

/** The branch's commit in what `ls-remote` said, which also lists refs that only end in its name. */
function tipIn(listed: string, branch: string): string | null {
  const line = listed.split("\n").find((l) => l.split("\t")[1] === `refs/heads/${branch}`);
  return line?.split("\t")[0] ?? null;
}

/** Fetches of one repository take turns: git refuses one whose ref another moves meanwhile. */
const fetches = new Map<string, Promise<unknown>>();
/** Those whose turn has yet to come, which answer everyone who asks until then. */
const waiting = new Map<string, Promise<string | null>>();

/** Fetches the branch, and resolves with its commit there, or null if the remote does not have it. */
function fetched(repo: string, remote: string, branch: string): Promise<string | null> {
  const key = JSON.stringify([repo, remote, branch]);
  const shared = waiting.get(key);
  if (shared) return shared;
  const fetch = async () => {
    waiting.delete(key);
    const there = await onRemote(repo, remote, branch);
    if (!there) return null;
    const ref = remoteRef(remote, branch);
    // Asking is half of what it takes over a network, and there is seldom anything new.
    if ((await commitAt(repo, ref)) === there) return there;
    const result = await ran("git", ["fetch", remote, `+refs/heads/${branch}:${ref}`], repo);
    const now = await commitAt(repo, ref);
    // A person's or an agent's fetch may have been first, which is as good.
    if (result.code && now !== there) throw failed(result);
    return now;
  };
  const next = (fetches.get(repo) ?? Promise.resolve()).then(fetch, fetch);
  waiting.set(key, next);
  fetches.set(repo, next.catch(() => undefined));
  return next;
}

/** The first of the commits that the ref holds. */
async function heldBy(repo: string, commits: string[], ref: string): Promise<string | null> {
  for (const commit of commits) if ((await commitAt(repo, commit)) && (await isAncestor(repo, commit, ref))) return commit;
  return null;
}

/** A URL as it can be shown: without a password or token in it. */
const shown = (url: string) => url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/]*@/i, "$1");

const fetchUrl = (repo: string, remote: string) => git(repo, "remote", "get-url", remote);
const pushUrls = async (repo: string, remote: string) =>
  (await git(repo, "remote", "get-url", "--push", "--all", remote)).split("\n").filter(Boolean);

/**
 * Pushes to one of the remote's push URLs. By the remote's name, so that its settings apply and
 * hooks are told it, where this git lets an empty value clear the list of URLs.
 */
async function pushOnly(repo: string, remote: string, url: string, refspec: string): Promise<Ran> {
  const set = Number(process.env.GIT_CONFIG_COUNT) || 0;
  const key = `remote.${remote}.pushurl`;
  const env = {
    GIT_CONFIG_COUNT: String(set + 2),
    [`GIT_CONFIG_KEY_${set}`]: key,
    [`GIT_CONFIG_VALUE_${set}`]: "",
    [`GIT_CONFIG_KEY_${set + 1}`]: key,
    [`GIT_CONFIG_VALUE_${set + 1}`]: url,
  };
  const left = await ran("git", ["remote", "get-url", "--push", "--all", remote], repo, undefined, env);
  const named = !left.code && left.stdout === url;
  return ran("git", ["push", "--no-follow-tags", named ? remote : url, refspec], repo, PUSH_MS, named ? env : {});
}

/**
 * Why a push would not reach the base that was fetched, where the remote has a push URL of its own.
 * Two URLs of one repository can look quite different, so it is asked what is there. One that does
 * not say is left for the push to find out. So is one that is only behind, where the push goes to
 * the fetched repository too: a backup that missed a push catches up with the next.
 * URLs that could not be reached are added to `silent`.
 */
async function pushedElsewhere(repo: string, remote: string, branch: string, there: string, silent = new Set<string>()): Promise<string | null> {
  const from = await fetchUrl(repo, remote);
  const to = await pushUrls(repo, remote);
  for (const url of to) {
    if (url === from) continue;
    const asked = await ran("git", ["ls-remote", "--", url, `refs/heads/${branch}`], repo, BACKUP_MS).catch(() => null);
    if (!asked || asked.code) {
      if (!asked || isUnreachable(asked.stderr)) silent.add(url);
      continue;
    }
    const tip = tipIn(asked.stdout, branch);
    if (tip === there) continue;
    if (to.includes(from) && (!tip || ((await commitAt(repo, tip)) && (await isAncestor(repo, tip, there))))) continue;
    return `${remote} is fetched from ${shown(from)} but pushed to ${shown(url)}, and ${branch} is not the same on both. Point both at one repository with \`git remote set-url\`, or bring them level, then try again`;
  }
  return null;
}

/** The tree of merging `theirs` into `ours`, or null if they conflict. */
async function mergeTree(repo: string, ours: string, theirs: string, base?: string): Promise<string | null> {
  const args = ["merge-tree", "--write-tree", ...(base ? [`--merge-base=${base}`] : []), ours, theirs];
  const result = await ran("git", args, repo);
  // Before 2.40 git does not take a merge base here, and says how it is used. No replay then.
  if (base && result.code === 129) return null;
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

/** The root of the working tree a directory is in, which may be a project's subfolder. Null if it is gone. */
async function rootOf(directory: string): Promise<string | null> {
  const found = await ran("git", ["rev-parse", "--show-toplevel"], directory).catch(() => null);
  return found && !found.code ? realpath(found.stdout) : null;
}

const isGone = (path: string) => lstat(path).then(() => false, (error: NodeJS.ErrnoException) => error.code === "ENOENT");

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
 * Whether tracked files have changes. A submodule that is not at the commit recorded for it is none,
 * as it is left behind by every merge that moves it on, unless a person has staged that.
 */
async function hasChanges(directory: string): Promise<boolean> {
  if (await git(directory, "status", "--porcelain", "--untracked-files=no", "--ignore-submodules=all")) return true;
  return !!(await git(directory, "diff", "--cached", "--name-only", "--ignore-submodules=none"));
}

/**
 * Why the local base could not be moved to `to`, as far as can be told without trying. Asked
 * before a push, so that what is plainly in the way stops the merge rather than leaving the local
 * base behind.
 */
async function inTheWay(repo: string, base: string, from: string, to: string): Promise<string | null> {
  const busy = await busyWith(repo, base);
  if (busy) return `A rebase or bisect of ${base} is under way in ${busy}. Finish it, then try again`;
  const directory = await checkoutOf(repo, base);
  if (!directory) return null;
  if (await hasChanges(directory)) {
    return `${base} is checked out in ${directory} with uncommitted changes. Commit or stash them, then try again`;
  }
  const added = await git(repo, "diff", "--name-only", "--no-renames", "--diff-filter=A", "-z", from, to);
  // Where case does not count, a file renamed only in case is found under its new name already.
  const renamed = new Set<string>();
  if ((await config(repo, "core.ignorecase")) === "true") {
    const removed = await git(repo, "diff", "--name-only", "--no-renames", "--diff-filter=D", "-z", from, to);
    for (const file of removed.split("\0").filter(Boolean)) renamed.add(file.toLowerCase());
  }
  for (const file of added.split("\0").filter(Boolean)) {
    if (renamed.has(file.toLowerCase())) continue;
    const found = await lstat(join(directory, file)).catch(() => null);
    if (found && !found.isDirectory()) return `${file} in ${directory} is not tracked and would be overwritten. Move it, then try again`;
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
  if (await hasChanges(directory)) {
    throw new NeedsPerson(`${base} is checked out in ${directory} with uncommitted changes. Commit or stash them, then try again`);
  }
  // Asked again right before, as a person may have switched branches.
  const current = await ran("git", ["symbolic-ref", "--quiet", "HEAD"], directory);
  if (current.stdout !== `refs/heads/${base}`) {
    throw new NeedsPerson(`${directory} was switched away from ${base} during the merge. Try again`);
  }
  // It runs the repository's hooks too.
  const why = await ran("git", ["merge", "--ff-only", "--no-overwrite-ignore", to], directory, PUSH_MS).then(
    (result) => (result.code ? result.stderr || result.stdout : null),
    message,
  );
  // A hook that runs after the merge may be what was cut off.
  if (why !== null && (await commitAt(repo, `refs/heads/${base}`)) !== to) {
    throw new NeedsPerson(`${base} could not be updated in ${directory}: ${why}`);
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
  let stopping = false;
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
    const there = remote ? await commitAt(repo, remoteRef(remote, await nameThere(repo, base, remote))) : null;
    if (there) return there;
    const local = await commitAt(repo, `refs/heads/${base}`);
    if (local) return local;
    throw new Error(`There is no base branch ${base}`);
  }

  const describe = async (repo: string, name: string): Promise<Remote> => {
    const at = async (...args: string[]) => {
      const found = remoteHost(await git(repo, "remote", "get-url", ...args, name));
      if (!found) return null;
      return found.ssh ? await sshHost(repo, found.host) : found.host;
    };
    const [fetchHost, pushHost] = [await at(), await at("--push")];
    // Where pull requests are is told by where it is fetched from; where a push goes may differ.
    const github = !!fetchHost && (await isGithub(fetchHost));
    return { name, host: pushHost, github };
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

    async tracked(repo, base, remote) {
      const name = await nameThere(repo, base, remote);
      return (await commitAt(repo, remoteRef(remote, name))) ? `${remote}/${name}` : base;
    },

    async branchExists(repo, branch, remote) {
      if (await commitAt(repo, `refs/heads/${branch}`)) return true;
      return !!remote && !!(await git(repo, "ls-remote", remote, `refs/heads/${branch}`));
    },

    async startPoint(repo, base, remote) {
      if (!remote) return base;
      const name = await nameThere(repo, base, remote);
      return (await fetched(repo, remote, name)) ? remoteRef(remote, name) : base;
    },

    async unpublished(repo, base, remote, commits) {
      const local = await commitAt(repo, `refs/heads/${base}`);
      const name = await nameThere(repo, base, remote);
      const there = await fetched(repo, remote, name);
      // Without the base there, branches are taken from the local one, which misses nothing.
      if (!local || !there) return [];
      const found: string[] = [];
      for (const commit of commits) {
        if (!(await commitAt(repo, commit))) continue;
        if ((await isAncestor(repo, commit, local)) && !(there && (await isAncestor(repo, commit, there)))) found.push(commit);
      }
      // Pushing the base again would not help then.
      const elsewhere = found.length ? await pushedElsewhere(repo, remote, name, there) : null;
      if (elsewhere) throw new NeedsPerson(elsewhere);
      return found;
    },

    async uncommitted(directory, base, branch) {
      const current = await ran("git", ["symbolic-ref", "--short", "HEAD"], directory);
      if (current.stdout !== branch) return `The workspace is not on branch ${branch}`;
      if (await git(directory, "status", "--porcelain")) return "There are uncommitted changes";
      const remotes = (await git(directory, "remote")).split("\n").filter(Boolean);
      const known = [`refs/heads/${base}`];
      for (const r of remotes) known.push(remoteRef(r, await nameThere(directory, base, r)));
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

    async takeBranch(repo, branch, { former, directory, remote }) {
      const here = directory ? await rootOf(directory) : null;
      // Starting an agent there tells that it is gone.
      if (directory && !here) return;
      const busy = await busyWith(repo, branch);
      if (busy) {
        // The next agent goes on with it.
        if (here && (await rootOf(busy)) === here) return;
        throw new NeedsPerson(`A rebase or bisect of ${branch} is under way in ${busy}. Finish or abort it, then try again`);
      }
      const listed = await checkoutOf(repo, branch);
      const holder = listed ? await rootOf(listed) : null;
      if (holder && holder === here) return;
      const own = await Promise.all(former.map(async (f) => ({ ...f, root: await rootOf(f.directory) })));
      if (listed && !holder) {
        // Git keeps a deleted worktree's branch for it. One whose parent is gone too may be on a disk that is not mounted.
        const deleted = (await isGone(listed)) && !(await isGone(dirname(listed)));
        const removed = deleted && (await ran("git", ["worktree", "remove", listed], repo)).code === 0;
        if (!removed) {
          throw new NeedsPerson(`${branch} is checked out in ${listed}, which cannot be read. If it is gone for good, run \`git worktree prune\`, then try again`);
        }
      } else if (holder && !own.some((o) => o.root === holder)) {
        throw new NeedsPerson(`${branch} is checked out in ${holder}. Switch that to another branch, or remove the worktree, then try again`);
      }

      // Paseo names a copy after the branch, with a number.
      const copies: string[] = [];
      for (const { root, developer } of own) {
        if (!root || !developer || copies.includes(root)) continue;
        const { stdout: name } = await ran("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], root);
        if (name.startsWith(`${branch}-`) && /^\d+$/.test(name.slice(branch.length + 1))) copies.push(root);
      }
      const local = await commitAt(repo, `refs/heads/${branch}`);
      const sources = [...copies, ...(here ? [here] : [])];
      let tip = local ?? (remote && sources.length ? await fetched(repo, remote, branch) : null);
      const heads = new Map<string, string>();
      // All looked at before anything is changed.
      for (const root of sources) {
        const head = await git(root, "rev-parse", "HEAD");
        heads.set(root, head);
        if (tip && (await isAncestor(repo, head, tip))) continue;
        if (tip && !(await isAncestor(repo, tip, head))) {
          throw new NeedsPerson(`${root} has commits that ${branch} lacks, and the other way round. Merge them into ${branch}, then try again`);
        }
        tip = head;
      }

      const change = async (where: string, ...how: string[]) => {
        const result = await ran("git", how, where);
        if (result.code) throw new NeedsPerson(`${branch} could not be moved to the task's workspace, in ${where}: ${result.stderr || result.stdout}`);
      };
      // Unlike a switch this works during a merge, and leaves that as it is.
      const letGo = (root: string, head: string) => change(root, "update-ref", "--no-deref", "HEAD", head);
      if (holder) await letGo(holder, local!);
      if (tip && tip !== local) await change(repo, "update-ref", `refs/heads/${branch}`, tip, local ?? "");
      // Once added they are done with: the branch may be rebased later, and would then seem to lack them.
      for (const root of copies) await letGo(root, heads.get(root)!);
      if (here) await change(here, "switch", branch);
    },

    async state(repo, { base, branch, remote, head, made }) {
      const name = remote ? await nameThere(repo, base, remote) : base;
      if (remote) await fetched(repo, remote, name);
      const onto = await target(repo, base, remote);
      const tip = await commitAt(repo, `refs/heads/${branch}`);
      const sha = tip ?? head;
      if (!sha) throw new Error(`There is no branch ${branch}`);
      const published = remote ? await commitAt(repo, remoteRef(remote, name)) : onto;
      const asked = head ?? sha;
      // Commits added since are not in what was made, so that says nothing about them.
      const mergedAs = published && made?.sha === sha ? await heldBy(repo, made.commits, published) : null;
      if (mergedAs) return { sha, merged: true, mergedAs, conflict: false };
      const merged = !!published && !!(await commitAt(repo, asked)) && (await isAncestor(repo, asked, published));
      return { sha, merged, conflict: !merged && !(await mergeTree(repo, onto, sha)) };
    },

    merge: (repo, { base, branch, remote, sha, method, title, made, making }) =>
      inTurn(repo, async () => {
        const name = remote ? await nameThere(repo, base, remote) : base;
        const attempts = [...(made ?? [])];
        let missed: string | undefined;
        const silent = new Set<string>();
        // Again from the start when someone else pushed first.
        for (let pushes = 0; ; ) {
          const there = remote ? await fetched(repo, remote, name) : null;
          const local = await commitAt(repo, `refs/heads/${base}`);
          // What the work goes on top of: the remote's base where there is a remote.
          let onto: string;
          if (remote) {
            if (!there) {
              const upstream = await config(repo, `branch.${base}.merge`);
              const hint =
                upstream && upstream !== `refs/heads/${base}`
                  ? `. To push to its upstream ${upstream.replace("refs/heads/", "")} instead, set git's push.default to upstream`
                  : "";
              throw new NeedsPerson(`${remote} has no branch ${name} yet. Push ${base} first, then try again${hint}`);
            }
            // What is in already needs no push.
            const landed = (await heldBy(repo, attempts, there)) ?? (await isAncestor(repo, sha, there));
            const elsewhere = landed ? null : await pushedElsewhere(repo, remote, name, there, silent);
            if (elsewhere) {
              // Or someone pushed between the two looks.
              if (pushes++ < PUSHES && (await onRemote(repo, remote, name)) !== there) continue;
              throw new NeedsPerson(elsewhere);
            }
            // Waypoint moves the local base only to what the remote has, so any other commit on it is
            // a person's, also one the task has taken into its branch.
            if (local && !(await isAncestor(repo, local, there))) {
              if (!(await isAncestor(repo, there, local))) {
                throw new NeedsPerson(
                  `${base} and ${remote}/${name} have diverged. Bring ${base} up to date, for instance with \`git pull --rebase\`, and push it`,
                );
              }
              const others = await git(repo, "rev-list", "--count", local, "--not", there);
              const commits = others === "1" ? "a commit" : `${others} commits`;
              throw new NeedsPerson(`${base} has ${commits} that ${remote} lacks. Push ${base} first, then try again`);
            }
            onto = there;
          } else {
            if (!local) throw new Error(`There is no base branch ${base}`);
            onto = local;
          }

          // Only commits are made here; no branch moves and no file changes until the work is in.
          let next = onto;
          // It may be in already: merged by hand, or before this was interrupted.
          const earlier = await heldBy(repo, attempts, onto);
          if (!earlier && !(await isAncestor(repo, sha, onto))) {
            const tree = await mergeTree(repo, onto, sha);
            if (!tree) throw conflict();
            // Nothing left to add, as after a squash that was not recorded.
            if (tree !== (await git(repo, "rev-parse", `${onto}^{tree}`))) {
              const squashed = () => git(repo, "commit-tree", tree, "-p", onto, "-m", title);
              // A branch that cannot be replayed without losing something goes in as one commit.
              if (method === "rebase") next = (await rebased(repo, onto, sha, tree)) ?? (await squashed());
              else if (method === "squash") next = await squashed();
              else next = await git(repo, "commit-tree", tree, "-p", onto, "-p", sha, "-m", `Merge branch '${branch}'\n\n${title}`);
            }
          }

          const commit = earlier ?? next;
          const note = async () => {
            attempts.push(next);
            await making?.(next);
          };

          if (!remote) {
            if (next !== local) {
              await note();
              await advance(repo, base, local, next);
            }
            return { commit };
          }

          if (next !== there) {
            const blocked = local ? await inTheWay(repo, base, local, next) : null;
            if (blocked) throw new NeedsPerson(blocked);
            const failure = (why: string) => `The push to ${remote} failed, and nothing was merged. ${why}`;
            // Cut off, it may have arrived all the same; asking again finds that out.
            const unfinished = (why: string) => `The push to ${remote} did not finish, so it may or may not have arrived. ${why}`;
            if (pushes++ >= PUSHES) throw new Error(failure(`Others pushed to ${name} first, ${PUSHES} times in a row`));
            await note();
            // The commit alone: no tags, and nothing a person puts on the base meanwhile.
            const refspec = `${next}:refs/heads/${name}`;
            // Git pushes to each URL whatever the others say, so a backup would keep a commit that
            // the repository itself refused. That one goes first, alone.
            const from = await fetchUrl(repo, remote);
            const to = await pushUrls(repo, remote);
            const backups = to.includes(from) ? to.filter((url) => url !== from) : [];
            const push = backups.length
              ? pushOnly(repo, remote, from, refspec)
              : ran("git", ["push", "--no-follow-tags", remote, refspec], repo, PUSH_MS);
            const result = await push.catch(
              (error: Error) => {
                throw error instanceof Unreachable ? new Unreachable(unfinished(error.message)) : new Error(failure(error.message));
              },
            );
            if (result.code) {
              const why = result.stderr || result.stdout;
              if (isUnreachable(why)) throw new Unreachable(unfinished(why));
              // What git says of it depends on the language and on the server, so it is looked at instead.
              const now = await onRemote(repo, remote, name).catch(() => {
                // Nothing can be told of the push either, and the connection is the likely reason.
                throw new Unreachable(unfinished(why));
              });
              if (now && now !== there) continue;
              throw new NeedsPerson(failure(why));
            }
            const without: string[] = [];
            for (const url of backups) {
              // One that did not answer just now would only be waited for again.
              const copied = silent.has(url) ? null : await pushOnly(repo, remote, url, refspec).catch(() => null);
              if (!copied || copied.code) without.push(shown(url));
            }
            if (without.length) {
              missed = `The work is on ${remote}/${name}, but could not be pushed to ${without.join(" and ")} as well. The next merge tries again.`;
            }
            // A push by URL does not move what is known of the remote here.
            if (backups.length) await fetched(repo, remote, name).catch(() => null);
          }
          // An upstream is set only where the branch has none, so that nothing set up is changed.
          if (!(await config(repo, `branch.${base}.merge`))) {
            await git(repo, "config", `branch.${base}.remote`, remote);
            await git(repo, "config", `branch.${base}.merge`, `refs/heads/${name}`);
          }
          if (next === local) return { commit, behind: missed };
          // The work is in by now, so a local base that cannot follow is only worth a word.
          try {
            await advance(repo, base, local, next);
            return { commit, behind: missed };
          } catch (error) {
            return { commit, behind: `The work is on ${remote}/${name}, but ${base} here is behind it. ${message(error)}${missed ? `\n\n${missed}` : ""}` };
          }
        }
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
        // Asked here, as the shutdown may have come during the look at the workspace.
        if (stopping) return reject(new Error("The check was stopped"));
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
      stopping = true;
      for (const child of checks) {
        stopped.add(child);
        kill(child);
      }
    },
  };
}
