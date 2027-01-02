import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startLoop } from "../server/engine/loop";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("looks again soon after a change made during a pass, however short the pass", async () => {
  let passes = 0;
  const loop = startLoop(async () => {
    if (++passes === 1) loop.wake();
  });
  await vi.advanceTimersByTimeAsync(1000);
  expect(passes).toBe(1);
  await vi.advanceTimersByTimeAsync(250);
  expect(passes).toBe(2);
  // Nothing changed in that one.
  await vi.advanceTimersByTimeAsync(4999);
  expect(passes).toBe(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(passes).toBe(3);
  loop.stop();
});

it("never runs two passes at once, and goes on after one that failed", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const ends: (() => void)[] = [];
  const loop = startLoop(() => new Promise((_, reject) => ends.push(() => reject(new Error("no")))));
  await vi.advanceTimersByTimeAsync(1000);
  loop.wake();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(ends).toHaveLength(1);
  ends[0]();
  await vi.advanceTimersByTimeAsync(250);
  expect(ends).toHaveLength(2);
  loop.stop();
  ends[1]();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(ends).toHaveLength(2);
});

it("keeps going while changes come in all the time", async () => {
  let passes = 0;
  const loop = startLoop(async () => void passes++);
  for (let i = 0; i < 40; i++) {
    loop.wake();
    await vi.advanceTimersByTimeAsync(100);
  }
  expect(passes).toBeGreaterThanOrEqual(13);
  loop.stop();
});
