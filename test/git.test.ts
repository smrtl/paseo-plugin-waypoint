// The git adapter against real repositories.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localGit, remoteHost } from "../server/adapters/git";
import { NeedsPerson, Unreachable } from "../shared/core/engine-ports";

let dir: string;
let repo: string;
let tree: string;
const git = localGit();

/** Whether this git is at least 2.x. Older ones do some things in a plainer way. */
const since = (minor: number) => {
  const [major, own] = execFileSync("git", ["--version"], { encoding: "utf8" }).match(/\d+/g)!.map(Number);
  return major > 2 || own >= minor;
};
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

const merge = async (sha: string, patch: Partial<Parameters<typeof git.merge>[1]> = {}) => {
  const { commit: merged, behind } = await mergeFully(sha, patch);
  expect(behind).toBeUndefined();
  return merged;
};
const mergeFully = (sha: string, patch: Partial<Parameters<typeof git.merge>[1]> = {}) =>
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
    expect(await git.remote(repo, "", true)).toBeNull();
    addRemote();
    expect(await git.remote(repo, "", true)).toEqual({ name: "origin", host: null, github: false });
    run(repo, "remote", "set-url", "origin", "git@github.com:o/r.git");
    expect(await git.remote(repo, "", true)).toMatchObject({ github: true });
  });

  it("goes by the upstream of the base branch", async () => {
    addRemote();
    run(repo, "remote", "add", "other", join(dir, "other.git"));
    run(repo, "config", "branch.main.remote", "other");
    expect(await git.remote(repo, "main", true)).toMatchObject({ name: "other" });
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

  it("takes a file renamed only in case", async () => {
    const bare = addRemote();
    commit(repo, "Name", "text\n");
    run(repo, "push", "-q", "origin", "main");
    run(tree, "merge", "-q", "--ff-only", "main");
    run(tree, "mv", "-f", "Name", "name");
    run(tree, "commit", "-qm", "Rename");
    await merge(run(tree, "rev-parse", "HEAD"), { remote: "origin" });
    expect(run(repo, "ls-files")).toContain("name");
    expect(run(bare, "ls-tree", "--name-only", "main")).toContain("name");
    expect(run(repo, "status", "--porcelain")).toBe("");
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
    expect(subjects[0]).toBe({ merge: "Merge branch 'task'", squash: "PRJ-1 Task", rebase: since(40) ? "Second" : "PRJ-1 Task" }[method]);
    expect(run(repo, "rev-list", "--count", "--merges", "main")).toBe(method === "merge" ? "1" : "0");
  });
});

describe("a rebase that would lose what a merge commit holds", () => {
  it("goes in as one commit instead", async () => {
    commit(tree, "b", "work\n");
    commit(repo, "c", "main moved on\n");
    run(tree, "merge", "-q", "--no-commit", "main");
    write(tree, "fix", "needed\n");
    run(tree, "add", "fix");
    run(tree, "commit", "-qm", "Merge main, with a fix");
    const sha = run(tree, "rev-parse", "HEAD");
    commit(repo, "d", "and again\n");
    await merge(sha, { method: "rebase" });
    expect(read(repo, "fix")).toBe("needed\n");
    expect(run(repo, "log", "-1", "--format=%s")).toBe("PRJ-1 Task");
    expect(run(repo, "rev-list", "--count", "--merges", "main")).toBe("0");
  });
});

describe("while the base is being rebased", () => {
  it("leaves it alone", async () => {
    commit(repo, "c", "one\n");
    const sha = commit(tree, "b", "theirs\n");
    // Stops for an edit, with main detached under it.
    execFileSync("git", ["rebase", "-i", "HEAD~1"], { cwd: repo, env: { ...process.env, GIT_SEQUENCE_EDITOR: "sed -i.bak s/^pick/edit/" }, stdio: "ignore" });
    const before = run(repo, "rev-parse", "refs/heads/main");
    await expect(merge(sha)).rejects.toThrow(/rebase or bisect/);
    expect(run(repo, "rev-parse", "refs/heads/main")).toBe(before);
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

  /** Makes the remote refuse pushes, until the returned function is called. */
  const refuse = (bare: string) => {
    const hook = join(bare, "hooks", "pre-receive");
    writeFileSync(hook, "#!/bin/sh\necho protected >&2\nexit 1\n", { mode: 0o755 });
    return () => rmSync(hook);
  };
  it.each(["merge", "squash", "rebase"] as const)("changes nothing here when the push is refused (%s)", async (method) => {
    const bare = addRemote();
    const allow = refuse(bare);
    const before = run(repo, "rev-parse", "main");
    const sha = commit(tree, "b", "theirs\n");
    write(repo, "mine", "untracked\n");
    await expect(merge(sha, { remote: "origin", method })).rejects.toThrow(/push to origin failed, and nothing was merged/);
    expect(run(repo, "rev-parse", "main")).toBe(before);
    expect(run(repo, "status", "--porcelain")).toBe("?? mine");
    allow();
    const merged = await merge(sha, { remote: "origin", method });
    expect(run(bare, "rev-parse", "main")).toBe(merged);
    expect(run(repo, "rev-parse", "main")).toBe(merged);
    expect(read(repo, "b")).toBe("theirs\n");
  });

  it.each(["squash", "rebase"] as const)("does not bring back what rework removed (%s)", async (method) => {
    const bare = addRemote();
    commit(tree, "debug.key", "secret\n");
    const first = commit(tree, "b", "theirs\n");
    // So that neither method can simply fast-forward.
    commit(repo, "c", "moved\n");
    run(repo, "push", "-q", "origin", "main");
    const allow = refuse(bare);
    await expect(merge(first, { remote: "origin", method })).rejects.toThrow(/push/);
    allow();
    run(tree, "rm", "-q", "debug.key");
    run(tree, "commit", "-qm", "Remove the key");
    await merge(run(tree, "rev-parse", "HEAD"), { remote: "origin", method });
    expect(run(bare, "ls-tree", "--name-only", "main")).not.toContain("debug.key");
  });

  it("says so when the push went through and the checkout could not follow", async () => {
    const bare = addRemote();
    // A file is changed while the push runs.
    writeFileSync(join(bare, "hooks", "pre-receive"), `#!/bin/sh\necho mine > '${join(repo, "a")}'\n`, { mode: 0o755 });
    const before = run(repo, "rev-parse", "main");
    const sha = commit(tree, "b", "theirs\n");
    const result = await mergeFully(sha, { remote: "origin" });
    expect(result.behind).toMatch(/main here is behind/);
    expect(run(bare, "rev-parse", "main")).toBe(result.commit);
    expect(run(repo, "rev-parse", "main")).toBe(before);
    expect(read(repo, "a")).toBe("mine\n");
    // Once it is out of the way, the next merge catches up.
    run(repo, "checkout", "-q", "a");
    rmSync(join(bare, "hooks", "pre-receive"));
    expect(await merge(sha, { remote: "origin" })).toBe(result.commit);
    expect(run(repo, "rev-parse", "main")).toBe(result.commit);
  });

  const METHODS = ["merge", "squash", "rebase"] as const;
  /** Someone else pushes each time a push is about to leave here, at most that many times. */
  const racing = (bare: string, times: number, file: string) => {
    const clone = join(dir, "rival");
    run(dir, "clone", "-q", bare, clone);
    const count = join(dir, "count");
    writeFileSync(
      join(repo, ".git", "hooks", "pre-push"),
      `#!/bin/sh
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX
n=$(cat '${count}' 2>/dev/null || echo 0)
echo $((n + 1)) > '${count}'
[ "$n" -ge ${times} ] && exit 0
cd '${clone}' && git pull -q && echo "rival $n" > '${file}' && git add . && git commit -qm "Rival $n" && git push -q origin main
`,
      { mode: 0o755 },
    );
    return () => Number(readFileSync(count, "utf8"));
  };

  it.each(METHODS)("merges again when someone else pushed first (%s)", async (method) => {
    const bare = addRemote();
    const pushes = racing(bare, 2, "rival");
    const sha = commit(tree, "b", "theirs\n");
    const made: string[] = [];
    const merged = await merge(sha, { remote: "origin", method, making: (c) => void made.push(c) });
    expect(pushes()).toBe(3);
    expect(made).toHaveLength(3);
    expect(made[2]).toBe(merged);
    expect(run(bare, "rev-parse", "main")).toBe(merged);
    expect(run(repo, "rev-parse", "main")).toBe(merged);
    expect(read(repo, "rival")).toBe("rival 1\n");
    expect(run(bare, "log", "--format=%s", "main").match(/Rival/g)).toHaveLength(2);
  });

  it("is not confused by looks at other branches meanwhile", async () => {
    const bare = addRemote();
    const clone = join(dir, "busy");
    run(dir, "clone", "-q", bare, clone);
    for (let round = 0; round < 8; round++) {
      commit(clone, "busy", `${round}\n`);
      run(clone, "push", "-q", "origin", "main");
      const look = () => git.state(repo, { base: "main", branch: "task", remote: "origin" });
      await Promise.all([look(), look(), look(), git.startPoint(repo, "main", "origin")]);
      // What is asked now is not answered from before.
      expect(run(repo, "rev-parse", "origin/main")).toBe(run(bare, "rev-parse", "main"));
    }
  });

  it("gives up for now, without a person, when others keep pushing first", async () => {
    const bare = addRemote();
    const before = run(repo, "rev-parse", "main");
    const pushes = racing(bare, 9, "rival");
    const error = await merge(commit(tree, "b", "theirs\n"), { remote: "origin" }).catch((e) => e);
    expect(error.message).toMatch(/pushed to main first, 3 times/);
    expect(error).not.toBeInstanceOf(NeedsPerson);
    expect(pushes()).toBe(3);
    expect(run(repo, "rev-parse", "main")).toBe(before);
  });

  it("reports a conflict with what someone else pushed first", async () => {
    const bare = addRemote();
    racing(bare, 1, "b");
    await expect(merge(commit(tree, "b", "theirs\n"), { remote: "origin" })).rejects.toThrow(/merge conflict/);
    expect(run(bare, "show", "main:b")).toBe("rival 0");
  });

  it.each(METHODS)("knows its merge again though the same lines changed since (%s)", async (method) => {
    const bare = addRemote();
    // So that neither method can simply fast-forward.
    elsewhere(bare, "c", "moved\n");
    const before = run(repo, "rev-parse", "main");
    const sha = commit(tree, "b", "theirs\n");
    const made: string[] = [];
    const merged = await merge(sha, { remote: "origin", method, making: (c) => void made.push(c) });
    expect(made).toEqual([merged]);
    // As if it had been cut off before the local base moved.
    run(repo, "reset", "-q", "--hard", before);
    elsewhere(bare, "b", "changed since\n");
    const input = { base: "main", branch: "task", remote: "origin", head: sha };
    if (method !== "merge") expect(await git.state(repo, input)).toMatchObject({ merged: false, conflict: true });
    expect(await git.state(repo, { ...input, made: { sha, commits: made } })).toEqual({ sha, merged: true, mergedAs: merged, conflict: false });
    const tip = run(bare, "rev-parse", "main");
    expect(await merge(sha, { remote: "origin", method, made })).toBe(merged);
    expect(run(bare, "rev-parse", "main")).toBe(tip);
    expect(run(repo, "rev-parse", "main")).toBe(tip);
  });

  it("is not misled by another ref that ends in the base's name", async () => {
    const bare = addRemote();
    elsewhere(bare, "c", "moved\n");
    run(bare, "update-ref", "refs/backup/refs/heads/main", run(repo, "rev-parse", "main"));
    refuse(bare);
    const error = await merge(commit(tree, "b", "theirs\n"), { remote: "origin" }).catch((e) => e);
    expect(error).toBeInstanceOf(NeedsPerson);
    expect(error.message).toMatch(/protected/);
  });

  it("does not take commits added since for merged", async () => {
    addRemote();
    const sha = commit(tree, "b", "theirs\n");
    run(repo, "commit", "-q", "--allow-empty", "-m", "moved");
    run(repo, "push", "-q", "origin", "main");
    const merged = await merge(sha, { remote: "origin", method: "squash" });
    const more = commit(tree, "d", "more\n");
    const state = await git.state(repo, { base: "main", branch: "task", remote: "origin", head: more, made: { sha, commits: [merged] } });
    expect(state).toMatchObject({ sha: more, merged: false });
  });

  it("does not take a merge that never arrived for merged", async () => {
    const bare = addRemote();
    refuse(bare);
    const sha = commit(tree, "b", "theirs\n");
    const commits: string[] = [];
    const error = await merge(sha, { remote: "origin", making: (c) => void commits.push(c) }).catch((e) => e);
    expect(error).toBeInstanceOf(NeedsPerson);
    expect(commits).toHaveLength(1);
    expect(await git.state(repo, { base: "main", branch: "task", remote: "origin", head: sha, made: { sha, commits } })).toMatchObject({ merged: false });
  });

  describe("pushed to by another URL", () => {
    it("merges nothing where that is another repository", async () => {
      const bare = addRemote();
      const other = join(dir, "other.git");
      run(dir, "clone", "-q", "--bare", bare, other);
      elsewhere(other, "x", "only there\n");
      run(repo, "remote", "set-url", "--push", "origin", other);
      const tips = () => [repo, bare, other].map((r) => run(r, "rev-parse", "main"));
      const before = tips();
      const error = await merge(commit(tree, "b", "theirs\n"), { remote: "origin" }).catch((e) => e);
      expect(error).toBeInstanceOf(NeedsPerson);
      expect(error.message).toContain(`fetched from ${bare} but pushed to ${other}`);
      expect(tips()).toEqual(before);
    });

    it("says that, not to push, once a merge went to the other one", async () => {
      const bare = addRemote();
      const other = join(dir, "other.git");
      run(dir, "clone", "-q", "--bare", bare, other);
      run(repo, "remote", "set-url", "--push", "origin", other);
      const merged = await merge(commit(tree, "b", "theirs\n"), { remote: "origin" });
      await expect(git.unpublished(repo, "main", "origin", [merged])).rejects.toThrow(/but pushed to/);
      await expect(merge(commit(tree, "d", "more\n"), { remote: "origin" })).rejects.toThrow(/but pushed to/);
    });

    it("goes ahead where it is the same one", async () => {
      const bare = addRemote();
      run(repo, "remote", "set-url", "--push", "origin", `file://${bare}`);
      const merged = await merge(commit(tree, "b", "theirs\n"), { remote: "origin" });
      expect(run(bare, "rev-parse", "main")).toBe(merged);
    });

    const withBackup = (bare: string) => {
      const backup = join(dir, "backup.git");
      run(dir, "clone", "-q", "--bare", bare, backup);
      run(repo, "remote", "set-url", "--push", "origin", bare);
      run(repo, "remote", "set-url", "--push", "--add", "origin", backup);
      return backup;
    };

    it.each(["behind", "empty"])("levels a backup that is %s", async (how) => {
      const bare = addRemote();
      const backup = withBackup(bare);
      if (how === "behind") elsewhere(bare, "c", "missed\n");
      else run(backup, "update-ref", "-d", "refs/heads/main");
      const merged = await merge(commit(tree, "b", "theirs\n"), { remote: "origin" });
      expect([bare, backup].map((r) => run(r, "rev-parse", "main"))).toEqual([merged, merged]);
    });

    it("merges nothing where a backup has gone its own way", async () => {
      const bare = addRemote();
      elsewhere(withBackup(bare), "x", "only there\n");
      await expect(merge(commit(tree, "b", "theirs\n"), { remote: "origin" })).rejects.toThrow(/but pushed to/);
    });

    it("is done once the repository has it, though the backup refused", async () => {
      const bare = addRemote();
      refuse(withBackup(bare));
      const { commit: merged, behind } = await mergeFully(commit(tree, "b", "theirs\n"), { remote: "origin", method: "squash" });
      expect(behind).toMatch(/could not be pushed to .*backup\.git as well/);
      expect(run(bare, "rev-parse", "main")).toBe(merged);
      expect(run(repo, "rev-parse", "main")).toBe(merged);
    });

    it("names every backup that refused or could not be reached", async () => {
      const bare = addRemote();
      refuse(withBackup(bare));
      const ssh = join(dir, "ssh");
      // Counts what is asked of the server that is down.
      writeFileSync(ssh, `#!/bin/sh\necho x >> '${join(dir, "asked")}'\necho 'ssh: connect to host down.test port 22: Connection refused' >&2\nexit 255\n`, { mode: 0o755 });
      run(repo, "config", "core.sshCommand", ssh);
      run(repo, "config", "ssh.variant", "simple");
      run(repo, "remote", "set-url", "--push", "--add", "origin", "ssh://down.test/r.git");
      const { behind } = await mergeFully(commit(tree, "b", "theirs\n"), { remote: "origin" });
      expect(behind).toMatch(/backup\.git and ssh:\/\/down\.test\/r\.git as well/);
      expect(read(dir, "asked")).toBe("x\n");
    });

    it.skipIf(!since(46))("keeps to the remote's settings, and tells hooks its name", async () => {
      const bare = addRemote();
      const backup = withBackup(bare);
      const pack = join(dir, "pack");
      writeFileSync(pack, `#!/bin/sh\necho x >> '${join(dir, "packs")}'\nexec git-receive-pack "$@"\n`, { mode: 0o755 });
      run(repo, "config", "remote.origin.receivepack", pack);
      writeFileSync(join(repo, ".git", "hooks", "pre-push"), `#!/bin/sh\necho "$1 $2" >> '${join(dir, "told")}'\n`, { mode: 0o755 });
      await merge(commit(tree, "b", "theirs\n"), { remote: "origin" });
      expect(read(dir, "told")).toBe(`origin ${bare}\norigin ${backup}\n`);
      expect(read(dir, "packs")).toBe("x\nx\n");
      expect(run(repo, "remote", "get-url", "--push", "--all", "origin")).toBe(`${bare}\n${backup}`);
    });

    it("needs nothing of it for work that is in already", async () => {
      const bare = addRemote();
      const other = join(dir, "other.git");
      run(dir, "clone", "-q", "--bare", bare, other);
      const sha = commit(tree, "b", "theirs\n");
      run(tree, "push", "-q", "origin", "task:main");
      run(repo, "remote", "set-url", "--push", "origin", other);
      expect(await merge(sha, { remote: "origin" })).toBe(sha);
      expect(run(repo, "rev-parse", "main")).toBe(sha);
    });

    it("leaves nothing on the backup of a push that lost a race", async () => {
      const bare = addRemote();
      const backup = withBackup(bare);
      racing(bare, 2, "rival");
      const merged = await merge(commit(tree, "b", "theirs\n"), { remote: "origin", method: "squash" });
      expect([bare, backup].map((r) => run(r, "rev-parse", "main"))).toEqual([merged, merged]);
      expect(run(repo, "rev-parse", "origin/main")).toBe(merged);
    });

    it("shows no token", async () => {
      const bare = addRemote();
      const other = join(dir, "other.git");
      run(dir, "clone", "-q", "--bare", bare, other);
      elsewhere(other, "x", "only there\n");
      run(repo, "remote", "set-url", "--push", "origin", "https://me:s3cret@push.test/o/r.git");
      // Stands in for the server, and only for what is asked of that URL.
      run(repo, "config", `url.${other}.insteadOf`, "https://me:s3cret@push.test/o/r.git");
      const error = await merge(commit(tree, "b", "theirs\n"), { remote: "origin" }).catch((e) => e);
      expect(error.message).toMatch(/but pushed to/);
      expect(error.message).not.toContain("s3cret");
    });
  });

  it("finds nothing to review on a branch of an upstream with another name", async () => {
    const bare = addRemote();
    run(repo, "config", "push.default", "upstream");
    run(repo, "push", "-q", "-u", "origin", "main:trunk");
    const clone = join(dir, "clone");
    run(dir, "clone", "-q", "-b", "trunk", bare, clone);
    commit(clone, "c", "from elsewhere\n");
    run(clone, "push", "-q", "origin", "trunk");
    run(tree, "reset", "-q", "--hard", await git.startPoint(repo, "main", "origin"));
    expect(await git.uncommitted(tree, "main", "task")).toMatch(/nothing to review/);
    commit(tree, "b", "theirs\n");
    expect(await git.uncommitted(tree, "main", "task")).toBeNull();
  });

  it("pushes no tags along", async () => {
    const bare = addRemote();
    run(repo, "config", "push.followTags", "true");
    run(repo, "tag", "-a", "-m", "mine", "private");
    await merge(commit(tree, "b", "theirs\n"), { remote: "origin" });
    expect(run(bare, "tag", "--list")).toBe("");
  });

  it("never pushes a branch to the one it was made from", async () => {
    const bare = addRemote();
    run(repo, "branch", "-q", "--track", "integration", "origin/main");
    const before = run(bare, "rev-parse", "main");
    const sha = commit(tree, "b", "theirs\n");
    expect(await git.tracked(repo, "integration", "origin")).toBe("integration");
    await expect(merge(sha, { base: "integration", remote: "origin" })).rejects.toThrow(/no branch integration yet.*push.default/);
    expect(run(bare, "rev-parse", "main")).toBe(before);
    run(repo, "push", "-q", "origin", "integration");
    const merged = await merge(sha, { base: "integration", remote: "origin" });
    expect(run(bare, "rev-parse", "integration")).toBe(merged);
    expect(run(bare, "rev-parse", "main")).toBe(before);
  });

  it("goes by the upstream's name where a plain push would", async () => {
    const bare = addRemote();
    run(repo, "config", "push.default", "upstream");
    run(repo, "push", "-q", "-u", "origin", "main:trunk");
    await merge(commit(tree, "b", "one\n"), { remote: "origin" });
    const merged = await merge(commit(tree, "b", "two\n"), { remote: "origin" });
    expect(run(bare, "rev-parse", "trunk")).toBe(merged);
    expect(await git.tracked(repo, "main", "origin")).toBe("origin/trunk");
  });

  it("tells the host a push goes to", async () => {
    run(repo, "remote", "add", "origin", "https://fetch.test/o/r.git");
    run(repo, "remote", "set-url", "--push", "origin", "https://push.test/o/r.git");
    expect(await git.remote(repo, "main", true)).toMatchObject({ host: "push.test" });
  });

  it("does not push a commit of a person that the task took into its branch", async () => {
    const bare = addRemote();
    commit(repo, "private", "not yet\n");
    const before = run(bare, "rev-parse", "main");
    commit(tree, "b", "theirs\n");
    run(tree, "merge", "-q", "--no-edit", "main");
    await expect(merge(run(tree, "rev-parse", "HEAD"), { remote: "origin" })).rejects.toThrow(/Push main first/);
    expect(run(bare, "rev-parse", "main")).toBe(before);
  });

  it("goes where a person said to push, though origin is GitHub", async () => {
    run(repo, "remote", "add", "origin", "https://github.com/o/r.git");
    run(repo, "remote", "add", "work", join(dir, "work.git"));
    run(repo, "config", "branch.main.pushRemote", "work");
    expect(await git.remote(repo, "main", true)).toMatchObject({ name: "work", github: false });
  });

  it("goes to the remote the base is pushed to", async () => {
    addRemote();
    run(repo, "remote", "add", "fork", join(dir, "fork.git"));
    run(repo, "config", "remote.pushDefault", "fork");
    expect(await git.remote(repo, "main", true)).toMatchObject({ name: "fork" });
  });

  it("stays with pull requests when the base tracks a mirror and origin is GitHub", async () => {
    run(repo, "remote", "add", "origin", "https://github.com/o/r.git");
    run(repo, "remote", "add", "mirror", join(dir, "mirror.git"));
    run(repo, "config", "branch.main.remote", "mirror");
    expect(await git.remote(repo, "main", true)).toMatchObject({ name: "origin", github: true });
    expect(await git.remote(repo, "main", false)).toMatchObject({ name: "mirror" });
  });

  it("counts nothing as unpushed on a base the remote does not have", async () => {
    addRemote();
    run(repo, "branch", "-q", "integration");
    const tip = run(repo, "rev-parse", "integration");
    expect(await git.unpublished(repo, "integration", "origin", [tip])).toEqual([]);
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

/** Puts a script in front of git. It gets the arguments, and goes on to the real one with `real "$@"`. */
const wrapGit = (script: string) => {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  writeFileSync(join(bin, "git"), `#!/bin/sh\nreal() { '${real}' "$@"; }\n${script}\nexec '${real}' "$@"\n`, { mode: 0o755 });
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
};

describe("an older git", () => {
  it("pushes to a backup that is a second URL, where the list cannot be cleared", async () => {
    const bare = addRemote();
    const backup = join(dir, "backup.git");
    run(dir, "clone", "-q", "--bare", bare, backup);
    run(repo, "remote", "set-url", "--add", "origin", backup);
    const sha = commit(tree, "b", "theirs\n");
    // Takes an empty URL for one more, as before 2.46.
    wrapGit(`if [ -n "$GIT_CONFIG_COUNT" ]; then
  [ "$1 $2" = "remote get-url" ] && { echo; echo "$GIT_CONFIG_VALUE_1"; exit 0; }
  [ "$1" = push ] && { echo "fatal: no path specified" >&2; exit 128; }
fi`);
    const merged = await merge(sha, { remote: "origin" });
    expect([bare, backup].map((r) => run(r, "rev-parse", "main"))).toEqual([merged, merged]);
  });

  it("rebases as one commit where it cannot replay", async () => {
    commit(tree, "b", "one\n", "First");
    const sha = commit(tree, "b", "two\n", "Second");
    commit(repo, "c", "moved\n");
    wrapGit(`case "$*" in *--merge-base=*) echo "usage: git merge-tree" >&2; exit 129;; esac`);
    await merge(sha, { method: "rebase" });
    expect(run(repo, "log", "--format=%s", "-2").split("\n")).toEqual(["PRJ-1 Task", "Change c"]);
    expect(read(repo, "b")).toBe("two\n");
  });
});

describe("a connection that drops during the push", () => {
  it.each([true, false])("is not taken for a refusal (arrived: %s)", async (arrived) => {
    const bare = addRemote();
    const sha = commit(tree, "b", "theirs\n");
    wrapGit(`if [ -f '${join(dir, "down")}' ] && [ "$1" = ls-remote ]; then echo "fatal: the remote end hung up unexpectedly" >&2; exit 128; fi
if [ "$1" = push ]; then
  ${arrived ? 'real "$@" 2>/dev/null' : ":"}
  touch '${join(dir, "down")}'; echo "send-pack: unexpected disconnect" >&2; exit 128
fi`);
    const made: string[] = [];
    const error = await merge(sha, { remote: "origin", method: "squash", making: (c) => void made.push(c) }).catch((e) => e);
    expect(error).toBeInstanceOf(Unreachable);
    expect(error.message).toMatch(/may or may not have arrived/);
    rmSync(join(dir, "down"));
    const state = await git.state(repo, { base: "main", branch: "task", remote: "origin", head: sha, made: { sha, commits: made } });
    expect(state.merged).toBe(arrived);
    expect(run(bare, "rev-parse", "main") === made[0]).toBe(arrived);
  });
});

describe("a base with a submodule", () => {
  /** The submodule's next commit, recorded on the task's branch. */
  const moveOn = (library: string, text: string) => {
    const next = commit(library, "lib", text);
    run(tree, "update-index", "--cacheinfo", `160000,${next},sub`);
    run(tree, "commit", "-qm", `Library ${text.trim()}`);
    return run(tree, "rev-parse", "HEAD");
  };
  let library: string;
  beforeEach(() => {
    library = join(dir, "library");
    run(dir, "init", "-q", library);
    commit(library, "lib", "one\n");
    run(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", library, "sub");
    run(repo, "commit", "-qm", "Add the library");
    run(tree, "merge", "-q", "--ff-only", "main");
  });

  it("takes one merge after another that moves it on", async () => {
    await merge(moveOn(library, "two\n"));
    expect(run(repo, "status", "--porcelain")).toBe("M sub");
    const sha = moveOn(library, "three\n");
    await merge(sha);
    expect(run(repo, "rev-parse", "main:sub")).toBe(run(library, "rev-parse", "HEAD"));
  });

  it("leaves what a person staged of it alone", async () => {
    const before = run(repo, "rev-parse", "main");
    commit(join(repo, "sub"), "lib", "mine\n");
    run(repo, "add", "sub");
    await expect(merge(moveOn(library, "two\n"))).rejects.toThrow(/uncommitted changes/);
    expect(run(repo, "rev-parse", "main")).toBe(before);
  });
});

it("does not say the base is behind when only a hook after the merge was cut off", async () => {
  addRemote();
  const sha = commit(tree, "b", "theirs\n");
  // Moves the base, then is ended as it would be for taking too long.
  wrapGit(`[ "$1" = merge ] && { real "$@"; kill -9 $$; }`);
  await merge(sha, { remote: "origin" });
  expect(read(repo, "b")).toBe("theirs\n");
});

describe("a git command that is cut off", () => {
  it("is told of without the command, which may hold a token", async () => {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    const bare = addRemote();
    const url = "https://me:s3cret@push.test/o/r.git";
    run(repo, "remote", "set-url", "origin", url);
    run(repo, "remote", "set-url", "--push", "origin", url);
    run(repo, "remote", "set-url", "--push", "--add", "origin", join(dir, "backup.git"));
    // Answers for the server, dies without a word when it pushes, and cannot narrow the URLs, as an older git.
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh
case "$1" in
  push) echo "$*" > '${join(dir, "ran")}'; kill -9 $$;;
  ls-remote) [ "$2" = origin ] && { shift 2; exec '${real}' ls-remote '${bare}' "$@"; };;
esac
unset GIT_CONFIG_COUNT
exec '${real}' "$@"
`,
      { mode: 0o755 },
    );
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    const error = await merge(commit(tree, "b", "theirs\n"), { remote: "origin" }).catch((e) => e);
    expect(read(dir, "ran")).toContain("s3cret");
    expect(error.message).toMatch(/git push was stopped/);
    expect(error.message).not.toContain("s3cret");
  });
});

describe("the check command", () => {
  it("runs on the approved commit and keeps what it said", async () => {
    const sha = commit(tree, "b", "theirs\n");
    expect(await git.check(tree, "cat b", sha)).toEqual({ passed: true, output: "theirs" });
    expect(await git.check(tree, "echo broken >&2; exit 1", sha)).toEqual({ passed: false, output: "broken" });
    await expect(git.check(tree, "true", "0".repeat(40))).rejects.toThrow(/approved commit/);
  });

  it("does not wait for what is out of its reach", { timeout: 20_000 }, async () => {
    const sha = commit(tree, "b", "theirs\n");
    // In a group of its own, holding the output open.
    const command = `node -e 'require("child_process").spawn("sleep", ["20"], { detached: true, stdio: "inherit" }).unref()'`;
    const started = Date.now();
    const found = await git.check(tree, command, sha);
    expect(found.output).toContain("still running");
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it("starts none once stopped", async () => {
    const sha = commit(tree, "b", "theirs\n");
    const own = localGit();
    own.stop();
    await expect(own.check(tree, "touch ran", sha)).rejects.toThrow(/stopped/);
    expect(existsSync(join(tree, "ran"))).toBe(false);
  });

  it("says nothing about one that was stopped", async () => {
    const sha = commit(tree, "b", "theirs\n");
    const own = localGit();
    const running = own.check(tree, "sleep 20", sha);
    await new Promise((resolve) => setTimeout(resolve, 500));
    own.stop();
    await expect(running).rejects.toThrow(/stopped/);
  });

  it("fails one that takes too long, and leaves nothing running", async () => {
    const sha = commit(tree, "b", "theirs\n");
    const short = localGit({ timeout: 500 });
    expect(await short.check(tree, "(sleep 1; touch late) & sleep 5", sha)).toMatchObject({ passed: false });
    // Also what a command leaves behind when it ends by itself.
    const second = await git.check(tree, "(sleep 1; touch late) & true", sha);
    expect(second).toEqual({ passed: true, output: "" });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(existsSync(join(tree, "late"))).toBe(false);
  });
});

describe("taking a task's branch", () => {
  const on = (cwd: string) => run(cwd, "branch", "--show-current");
  const head = (cwd: string, ref = "HEAD") => run(cwd, "rev-parse", ref);
  const other = () => {
    const path = join(dir, "other");
    run(repo, "worktree", "add", "-q", "-b", "task-1", path, "task");
    return path;
  };
  const take = (former: string[], directory?: string, { developer = true, remote = null as string | null } = {}) =>
    git.takeBranch(repo, "task", { former: former.map((d) => ({ directory: d, developer })), directory, remote });
  /** Main and the task change the same line, so that putting them together stops half way. */
  const clash = () => {
    commit(repo, "a", "main\n");
    commit(tree, "a", "task\n");
  };
  const stops = (...args: string[]) => expect(() => run(tree, ...args)).toThrow();

  it("lets it go in a former workspace, whose changes stay", async () => {
    commit(tree, "b", "two\n");
    write(tree, "a", "unfinished\n");
    await take([tree]);
    expect(on(tree)).toBe("");
    expect(read(tree, "a")).toBe("unfinished\n");
    run(repo, "worktree", "add", "-q", join(dir, "next"), "task");
  });

  it("does nothing where the branch is free or in place", async () => {
    await take([], tree);
    expect(on(tree)).toBe("task");
    run(tree, "switch", "-q", "--detach");
    await take([]);
  });

  it("leaves a person's checkout alone", async () => {
    await expect(take([join(dir, "gone")])).rejects.toThrow(NeedsPerson);
    expect(on(tree)).toBe("task");
  });

  it("knows the workspaces of a project in a subfolder", async () => {
    const path = other();
    for (const root of [tree, path]) mkdirSync(join(root, "sub"));
    await take([], join(tree, "sub"));
    expect(on(tree)).toBe("task");
    await take([join(tree, "sub")], join(path, "sub"));
    expect([on(tree), on(path)]).toEqual(["", "task"]);
  });

  it("moves it to a workspace that is on another", async () => {
    const path = other();
    const tip = commit(tree, "b", "two\n");
    await take([tree], path);
    expect([on(path), head(path)]).toEqual(["task", tip]);
  });

  it("takes along commits made there under another name", async () => {
    const path = other();
    const tip = commit(path, "b", "two\n");
    await take([tree], path);
    expect([on(path), head(repo, "task")]).toEqual(["task", tip]);
  });

  it("changes nothing where the two have diverged", async () => {
    const path = other();
    commit(path, "b", "two\n");
    commit(tree, "c", "three\n");
    await expect(take([tree], path)).rejects.toThrow(NeedsPerson);
    await expect(take([tree, path])).rejects.toThrow(NeedsPerson);
    expect([on(tree), on(path)]).toEqual(["task", "task-1"]);
  });

  it("adds what a former developer did on a copy, once", async () => {
    const path = other();
    const tip = commit(path, "b", "two\n");
    await take([tree, path]);
    expect(head(repo, "task")).toBe(tip);
    expect([on(tree), on(path)]).toEqual(["", ""]);
    // Rewritten since, which is not work the branch lacks.
    run(repo, "branch", "-f", "task", "main");
    commit(repo, "c", "three\n");
    run(repo, "branch", "-f", "task", "main");
    await take([tree, path]);
    expect(head(repo, "task")).toBe(head(repo, "main"));
  });

  it("does not take a reviewer's copy for work", async () => {
    const path = other();
    const tip = head(tree);
    commit(path, "b", "two\n");
    run(tree, "switch", "-q", "--detach");
    await take([path], undefined, { developer: false });
    expect([head(repo, "task"), on(path)]).toEqual([tip, "task-1"]);
  });

  it("frees it from a worktree whose folder was deleted", async () => {
    rmSync(tree, { recursive: true });
    await take([tree]);
    run(repo, "worktree", "add", "-q", join(dir, "next"), "task");
  });

  it("asks about a deleted worktree that is locked, or may be on another disk", async () => {
    run(repo, "worktree", "lock", tree);
    rmSync(tree, { recursive: true });
    await expect(take([])).rejects.toThrow(/worktree prune/);
    run(repo, "worktree", "unlock", tree);
    run(repo, "worktree", "prune");
    const disk = join(dir, "disk");
    run(repo, "worktree", "add", "-q", join(disk, "task"), "task");
    rmSync(disk, { recursive: true });
    await expect(take([])).rejects.toThrow(/worktree prune/);
    expect(run(repo, "worktree", "list")).toContain(join(disk, "task"));
  });

  it("lets it go during a merge, which stays as it is", async () => {
    clash();
    stops("merge", "main");
    const before = run(tree, "status", "--porcelain");
    await take([tree]);
    expect([on(tree), run(tree, "status", "--porcelain")]).toEqual(["", before]);
    expect(head(tree, "MERGE_HEAD")).toBe(head(repo, "main"));
  });

  it("leaves a rebase to the next agent in its workspace, and to a person elsewhere", async () => {
    clash();
    const tip = head(tree);
    stops("rebase", "main");
    await take([], tree);
    await expect(take([tree])).rejects.toThrow(/rebase or bisect of task is under way/);
    run(tree, "rebase", "--abort");
    expect([on(tree), head(tree)]).toEqual(["task", tip]);
  });

  it("starts from the remote's branch where there is none here", async () => {
    addRemote();
    const path = other();
    const tip = commit(tree, "b", "two\n");
    run(tree, "push", "-q", "origin", "task");
    run(repo, "worktree", "remove", tree);
    run(repo, "branch", "-D", "task");
    await take([], path, { remote: "origin" });
    expect([on(path), head(path)]).toEqual(["task", tip]);
  });
});
