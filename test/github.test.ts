// The GitHub adapter against a stand-in for `gh`, which answers as GitHub does when a query is too much.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { githubForge } from "../server/adapters/github";
import { Unreachable } from "../shared/core/engine-ports";

const WENT_WRONG = "Something went wrong while executing your query. This may be the result of a timeout.";

/** Fails every query that asks about a URL in `GH_SLOW`, in the way `GH_HOW` says. */
const FAKE_GH = `#!/usr/bin/env node
const urls = process.argv.filter((a) => /^u\\d+=/.test(a)).map((a) => a.slice(a.indexOf("=") + 1));
require("fs").appendFileSync(process.env.GH_LOG, urls.length + "\\n");
const slow = process.env.GH_SLOW === "all" || urls.some((url) => url === process.env.GH_SLOW);
if (slow && process.env.GH_HOW === "502") {
  process.stderr.write("gh: HTTP 502");
  process.exit(1);
}
if (slow) {
  const data = process.env.GH_HOW === "partial" ? Object.fromEntries(urls.map((_, i) => ["p" + i, null])) : null;
  console.log(JSON.stringify({ data, errors: [{ message: ${JSON.stringify(WENT_WRONG)} }] }));
  process.exit(1);
}
const pr = (url) => ({ url, state: "MERGED", headRefName: "b", headRefOid: "c", mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" });
console.log(JSON.stringify({ data: Object.fromEntries(urls.map((url, i) => ["p" + i, pr(url)])) }));
`;

const urls = Array.from({ length: 20 }, (_, i) => `https://github.com/o/r/pull/${i + 1}`);
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "waypoint-gh-"));
  writeFileSync(join(dir, "gh"), FAKE_GH);
  chmodSync(join(dir, "gh"), 0o755);
  vi.stubEnv("PATH", `${dir}${delimiter}${process.env.PATH}`);
  vi.stubEnv("GH_LOG", join(dir, "log"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const ask = async (slow: string, how: string) => {
  vi.stubEnv("GH_SLOW", slow);
  vi.stubEnv("GH_HOW", how);
  const answers = [...(await githubForge().pullRequests(dir, urls)).values()];
  const queries = readFileSync(join(dir, "log"), "utf8").trim().split("\n").length;
  return { failed: answers.filter((a) => a instanceof Error), read: answers.filter((a) => !(a instanceof Error)), queries };
};

describe.each(["502", "whole", "partial"])("a query GitHub gives up on (%s)", (how) => {
  it("is split until only the pull request it chokes on is unread", async () => {
    for (const slow of [urls[0], urls[19]]) {
      const { failed, read } = await ask(slow, how);
      expect(read).toHaveLength(19);
      expect(failed).toHaveLength(1);
      expect(failed[0]).toBeInstanceOf(Unreachable);
    }
  });

  it("is not split without end when everything fails", async () => {
    const { failed, queries } = await ask("all", how);
    expect(failed).toHaveLength(20);
    expect(queries).toBeLessThanOrEqual(17);
  });
});
