// The git adapter against real repositories.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localGit, remoteHost } from "../server/adapters/git";
import { NeedsPerson } from "../shared/core/engine-ports";

let dir: string;
let repo: string;
let tree: string;
const git = localGit();

const run = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (cwd: string, file: string, text: string) => writeFileSync(join(cwd, file), text);
const read = (cwd: string, file: string) => readFileSync(join(cwd, file), "utf8");
const commit = (cwd: string, file: string, text: string, message = `Change ${file}`) => {
  write(cwd, file, text);
  run(cwd, "add", "-f", file);
  run(cwd, "commit", "-qm", message);
  return run(cwd, "rev-parse", "HEAD");
};

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "waypoint-git-")));
  // Nothing of the machine's own configuration.
  write(dir, "config", "[user]\n name = T\n email = t@example.com\n[init]\n defaultBranch = main\n");
  vi.stubEnv("GIT_CONFIG_GLOBAL", join(dir, "config"));
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  repo = join(dir, "repo");
  run(dir, "init", "-q", repo);
  commit(repo, ".gitignore", "secret\n");
  commit(repo, "a", "one\n");
  tree = join(dir, "task");
  run(repo, "worktree", "add", "-q", "-b", "task", tree);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const merge = (sha: string, patch: Partial<Parameters<typeof git.merge>[1]> = {}) =>
  git.merge(repo, { base: "main", branch: "task", remote: null, sha, method: "merge", title: "PRJ-1 Task", ...patch });

/** A bare remote with what is on main. */
const addRemote = () => {
  const bare = join(dir, "remote.git");
  run(dir, "init", "-q", "--bare", bare);
  run(repo, "remote", "add", "origin", bare);
  run(repo, "push", "-q", "origin", "main");
  return bare;
};

describe("remoteHost", () => {
  it("reads the host of each form of URL", () => {
    expect(remoteHost("https://github.com/o/r.git")).toEqual({ host: "github.com", ssh: false });
    expect(remoteHost("git@github.com:o/r.git")).toEqual({ host: "github.com", ssh: true });
    expect(remoteHost("ssh://git@Example.org:22/o/r")).toEqual({ host: "example.org", ssh: true });
    expect(remoteHost("/srv/git/r.git")).toBeNull();
    expect(remoteHost("file:///srv/git/r.git")).toBeNull();
    expect(remoteHost("../r.git")).toBeNull();
  });
});

describe("looking at a repository", () => {
  it("finds no remote, then the one added", async () => {
    expect(await git.remote(repo, "")).toBeNull();
    addRemote();
    expect(await git.remote(repo, "")).toEqual({ name: "origin", host: null, github: false });
    run(repo, "remote", "set-url", "origin", "git@github.com:o/r.git");
    expect(await git.remote(repo, "")).toMatchObject({ github: true });
  });

  it("goes by the upstream of the base branch", async () => {
    addRemote();
    run(repo, "remote", "add", "other", join(dir, "other.git"));
    run(repo, "config", "branch.main.remote", "other");
    expect(await git.remote(repo, "main")).toMatchObject({ name: "other" });
  });

  it("takes main as the default branch whatever is checked out", async () => {
    run(repo, "checkout", "-qb", "elsewhere");
    expect(await git.defaultBranch(repo, null)).toBe("main");
  });
});

describe("handing over", () => {
  it("wants work committed to the branch", async () => {
    expect(await git.uncommitted(tree, "main", "task")).toMatch(/nothing to review/);
    write(tree, "b", "new\n");
    expect(await git.uncommitted(tree, "main", "task")).toMatch(/uncommitted/);
    commit(tree, "b", "new\n");
    expect(await git.uncommitted(tree, "main", "task")).toBeNull();
  });
});

describe("merging into a checked out base", () => {
  it("updates the files, and leaves untracked ones alone", async () => {
    const sha = commit(tree, "b", "theirs\n");
    write(repo, "mine", "untracked\n");
    await merge(sha);
    expect(read(repo, "b")).toBe("theirs\n");
    expect(read(repo, "mine")).toBe("untracked\n");
    expect(run(repo, "log", "-1", "--format=%s")).toBe("Merge branch 'task'");
    expect(run(repo, "status", "--porcelain")).toBe("?? mine");
  });

  it.each([
    ["changed", () => write(repo, "a", "mine\n")],
    ["staged", () => (write(repo, "c", "mine\n"), run(repo, "add", "c"))],
  ])("refuses while a tracked file is %s", async (_, change) => {
    const sha = commit(tree, "b", "theirs\n");
    change();
    const before = run(repo, "rev-parse", "main");
    await expect(merge(sha)).rejects.toThrow(NeedsPerson);
    expect(run(repo, "rev-parse", "main")).toBe(before);
    expect(existsSync(join(repo, "b"))).toBe(false);
  });

  it.each(["b", "secret"])("never overwrites a file git does not track (%s)", async (file) => {
    const sha = commit(tree, file, "theirs\n");
    write(repo, file, "mine\n");
    await expect(merge(sha)).rejects.toThrow(NeedsPerson);
    expect(read(repo, file)).toBe("mine\n");
  });
});

describe("merging into a base that is not checked out", () => {
  it("moves the branch and touches no files", async () => {
    const sha = commit(tree, "b", "theirs\n");
    run(repo, "checkout", "-qb", "elsewhere");
    write(repo, "a", "mine\n");
    const merged = await merge(sha);
    expect(run(repo, "rev-parse", "main")).toBe(merged);
    expect(read(repo, "a")).toBe("mine\n");
    expect(existsSync(join(repo, "b"))).toBe(false);
  });
});

describe.each(["merge", "squash", "rebase"] as const)("the %s method", (method) => {
  it("brings the work in once, however often it is asked", async () => {
    commit(tree, "b", "one\n", "First");
    const sha = commit(tree, "b", "two\n", "Second");
    commit(repo, "c", "main moved on\n");
    const merged = await merge(sha, { method });
    expect(await merge(sha, { method })).toBe(merged);
    expect(read(repo, "b")).toBe("two\n");
    expect(read(repo, "c")).toBe("main moved on\n");
    const subjects = run(repo, "log", "--format=%s", "-3").split("\n");
    expect(subjects[0]).toBe({ merge: "Merge branch 'task'", squash: "PRJ-1 Task", rebase: "Second" }[method]);
    expect(run(repo, "rev-list", "--count", "--merges", "main")).toBe(method === "merge" ? "1" : "0");
  });
});

describe("conflicts and branches", () => {
  it("reports a conflict and merges nothing", async () => {
    const sha = commit(tree, "a", "theirs\n");
    commit(repo, "a", "mine\n");
    expect(await git.state(repo, { base: "main", branch: "task", remote: null })).toMatchObject({ conflict: true, merged: false });
    await expect(merge(sha)).rejects.toThrow(/conflict/);
    expect(read(repo, "a")).toBe("mine\n");
  });

  it("notices a merge made by hand", async () => {
    const sha = commit(tree, "b", "theirs\n");
    const state = () => git.state(repo, { base: "main", branch: "task", remote: null, head: sha });
    expect(await state()).toEqual({ sha, merged: false, conflict: false });
    run(repo, "merge", "-q", "task");
    expect(await state()).toMatchObject({ merged: true });
  });

  it("deletes a branch only at the commit given", async () => {
    const sha = commit(tree, "b", "theirs\n");
    run(repo, "worktree", "remove", tree);
    await git.deleteBranch(repo, "task", "0".repeat(40));
    expect(run(repo, "branch", "--list", "task")).not.toBe("");
    await git.deleteBranch(repo, "task", sha);
    expect(run(repo, "branch", "--list", "task")).toBe("");
  });
});

describe("with a remote", () => {
  /** Someone else pushes to it. */
  const elsewhere = (bare: string, file: string, text: string) => {
    const clone = join(dir, `clone-${file}`);
    run(dir, "clone", "-q", bare, clone);
    commit(clone, file, text);
    run(clone, "push", "-q", "origin", "main");
  };

  it("pushes the base and sets the upstream it lacks", async () => {
    const bare = addRemote();
    const sha = commit(tree, "b", "theirs\n");
    const merged = await merge(sha, { remote: "origin" });
    expect(run(bare, "rev-parse", "main")).toBe(merged);
    expect(run(repo, "rev-parse", "--abbrev-ref", "main@{upstream}")).toBe("origin/main");
    expect(await git.state(repo, { base: "main", branch: "task", remote: "origin", head: sha })).toMatchObject({ merged: true });
  });

  it("takes in what the remote has first", async () => {
    const bare = addRemote();
    elsewhere(bare, "c", "from elsewhere\n");
    const sha = commit(tree, "b", "theirs\n");
    await merge(sha, { remote: "origin" });
    expect(read(repo, "c")).toBe("from elsewhere\n");
    expect(run(bare, "rev-parse", "main")).toBe(run(repo, "rev-parse", "main"));
  });

  it("asks for a person when the two have diverged", async () => {
    const bare = addRemote();
    elsewhere(bare, "c", "from elsewhere\n");
    commit(repo, "d", "only here\n");
    const sha = commit(tree, "b", "theirs\n");
    await expect(merge(sha, { remote: "origin" })).rejects.toThrow(/diverged/);
    expect(existsSync(join(repo, "b"))).toBe(false);
  });

  it("keeps a merge whose push is refused, and only pushes when asked again", async () => {
    const bare = addRemote();
    const hook = join(bare, "hooks", "pre-receive");
    writeFileSync(hook, "#!/bin/sh\necho protected >&2\nexit 1\n", { mode: 0o755 });
    const sha = commit(tree, "b", "theirs\n");
    await expect(merge(sha, { remote: "origin", method: "squash" })).rejects.toThrow(/push to origin failed/);
    const local = run(repo, "rev-parse", "main");
    expect(read(repo, "b")).toBe("theirs\n");
    expect(await git.state(repo, { base: "main", branch: "task", remote: "origin", head: sha })).toMatchObject({ merged: false });
    expect(await git.unpublished(repo, "main", "origin", [local])).toEqual([local]);
    rmSync(hook);
    expect(await merge(sha, { remote: "origin", method: "squash" })).toBe(local);
    expect(run(bare, "rev-parse", "main")).toBe(local);
    expect(await git.unpublished(repo, "main", "origin", [local])).toEqual([]);
  });

  it("branches from the remote's base", async () => {
    const bare = addRemote();
    elsewhere(bare, "c", "from elsewhere\n");
    const ref = await git.startPoint(repo, "main", "origin");
    expect(ref).toBe("refs/remotes/origin/main");
    expect(run(repo, "show", `${ref}:c`)).toBe("from elsewhere");
    expect(await git.startPoint(repo, "main", null)).toBe("main");
  });
});

describe("the check command", () => {
  it("runs on the approved commit and keeps what it said", async () => {
    const sha = commit(tree, "b", "theirs\n");
    expect(await git.check(tree, "cat b", sha)).toEqual({ passed: true, output: "theirs" });
    expect(await git.check(tree, "echo broken >&2; exit 1", sha)).toEqual({ passed: false, output: "broken" });
    await expect(git.check(tree, "true", "0".repeat(40))).rejects.toThrow(/approved commit/);
  });
});
