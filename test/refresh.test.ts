import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRefresh, isWithin, type Scope } from "../client/refresh";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("reading again", () => {
  /** Reads that end when told to. */
  const setup = () => {
    const reads: { scope: Scope; end(): void; fail(): void }[] = [];
    const refresh = createRefresh(
      (scope) => new Promise<void>((resolve, reject) => reads.push({ scope, end: resolve, fail: () => reject(new Error("offline")) })),
    );
    const ended: string[] = [];
    const ask = (name: string, scope: Scope) => void refresh(scope).then(() => ended.push(name));
    return { reads, ended, ask, scopes: () => reads.map((r) => r.scope) };
  };
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it("reads once for what comes together", async () => {
    const { reads, ended, ask, scopes } = setup();
    ask("change", ["a"]);
    await pass(5);
    ask("action", ["a"]);
    ask("other", ["b"]);
    await pass(30);
    expect(scopes()).toEqual([["a", "b"]]);
    expect(ended).toEqual([]);
    reads[0].end();
    await pass(0);
    expect(ended).toEqual(["change", "action", "other"]);
    await pass(60_000);
    expect(reads).toHaveLength(1);
  });

  it("reads once more for what came during a read, and only then answers it", async () => {
    const { reads, ended, ask, scopes } = setup();
    ask("first", ["a"]);
    await pass(30);
    ask("second", ["a"]);
    ask("third", "all");
    await pass(1000);
    expect(reads).toHaveLength(1);
    reads[0].end();
    await pass(30);
    expect(ended).toEqual(["first"]);
    expect(scopes()).toEqual([["a"], "all"]);
    reads[1].end();
    await pass(0);
    expect(ended).toEqual(["first", "second", "third"]);
  });

  it("goes on after a read that fails or hangs", async () => {
    const { reads, ended, ask } = setup();
    ask("first", ["a"]);
    await pass(30);
    reads[0].fail();
    await pass(0);
    expect(ended).toEqual(["first"]);
    ask("second", ["a"]);
    await pass(30);
    ask("third", ["a"]);
    await pass(5000);
    expect(ended).toEqual(["first", "second"]);
    await pass(30);
    expect(reads).toHaveLength(3);
  });
});

it("asks only for what a change can have changed", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const asked: string[] = [];
  const keys = [
    ["projects"],
    ["presets"],
    ["paseo"],
    ["tasks", "a"],
    ["tasks", "b"],
    ["engine", "a"],
    ["engine", "b"],
    ["search", "b", "word"],
    ["status", "a", "settings"],
    ["task", "id1"],
  ];
  const open = keys.map((key) =>
    new QueryObserver(client, { queryKey: ["waypoint", ...key], queryFn: () => (asked.push(key.join(" ")), key) }).subscribe(() => {}),
  );
  open.push(new QueryObserver(client, { queryKey: ["host"], queryFn: () => (asked.push("host"), 1) }).subscribe(() => {}));
  await vi.advanceTimersByTimeAsync(0);
  const refresh = createRefresh((scope) => client.invalidateQueries({ predicate: (query) => isWithin(query.queryKey, scope) }));
  const after = async (...scopes: Scope[]) => {
    asked.length = 0;
    const done = Promise.all(scopes.map(refresh));
    await vi.advanceTimersByTimeAsync(30);
    await done;
    return [...asked].sort();
  };
  await expect(after(["a"])).resolves.toEqual(["engine a", "status a settings", "task id1", "tasks a"]);
  // The change as it is announced, and the action that made it.
  await expect(after(["b"], ["b"])).resolves.toEqual(["engine b", "search b word", "task id1", "tasks b"]);
  await expect(after(["a"], "all")).resolves.toEqual(keys.map((k) => k.join(" ")).sort());
  for (const close of open) close();
  client.clear();
});
