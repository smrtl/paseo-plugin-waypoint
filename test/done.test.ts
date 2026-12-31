import { describe, expect, it } from "vitest";
import type { Item } from "../client/data";
import { doneOptions, recentlyDone } from "../client/done";

const now = Date.parse("2026-01-31T00:00:00Z");
const task = (updatedAt: string, doneDays: number) => ({ updatedAt, project: { settings: { doneDays } } }) as Item;

describe("done tasks", () => {
  it("are shown for the days their project sets", () => {
    expect(recentlyDone(task("2026-01-25T00:00:00Z", 7), now)).toBe(true);
    expect(recentlyDone(task("2026-01-23T00:00:00Z", 7), now)).toBe(false);
    expect(recentlyDone(task("2026-01-23T00:00:00Z", 30), now)).toBe(true);
  });

  it("can be shown for some hours", () => {
    expect(recentlyDone(task("2026-01-30T21:00:00Z", 4 / 24), now)).toBe(true);
    expect(recentlyDone(task("2026-01-30T19:00:00Z", 4 / 24), now)).toBe(false);
  });

  it("offers up to 30 days, and keeps what else is set", () => {
    expect(doneOptions(7).map((o) => o.label)).toEqual(["1 hour", "4 hours", "12 hours", "1 day", "3 days", "7 days", "14 days", "30 days"]);
    expect(doneOptions(60).at(-1)).toEqual({ value: "60", label: "60 days" });
  });
});
