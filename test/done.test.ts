import { describe, expect, it } from "vitest";
import type { Item } from "../client/data";
import { recentlyDone } from "../client/done";

const now = Date.parse("2026-01-31T00:00:00Z");
const task = (updatedAt: string, doneDays: number) => ({ updatedAt, project: { settings: { doneDays } } }) as Item;

describe("done tasks", () => {
  it("are shown for the days their project sets", () => {
    expect(recentlyDone(task("2026-01-25T00:00:00Z", 7), now)).toBe(true);
    expect(recentlyDone(task("2026-01-23T00:00:00Z", 7), now)).toBe(false);
    expect(recentlyDone(task("2026-01-23T00:00:00Z", 30), now)).toBe(true);
  });
});
