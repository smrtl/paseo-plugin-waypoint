import { describe, expect, it } from "vitest";
import { limitLabel, resetTime } from "../client/limits";
import { hitLimit, usageLimit } from "../server/adapters/usage-limits";

const now = Date.parse("2026-01-05T10:00:00Z");
const soon = "2026-01-05T15:00:00.000Z";
const later = "2026-01-09T09:00:00.000Z";
const report = (...windows: object[]) => [{ report: { status: "available", windows: windows as { label: string }[] } }];
const session = { label: "Session", summary: true, usedPct: 100, resetsAt: soon };
const weekly = { label: "Weekly", summary: true, usedPct: 60, resetsAt: later };
const opus = { label: "Weekly · Opus", usedPct: 100, resetsAt: later };

describe("finding the usage limit", () => {
  it("takes only failures coded as a limit", () => {
    expect(hitLimit({ kind: "failed", error: { message: "x", code: "rate_limit" } })).toBe(true);
    expect(hitLimit({ kind: "failed", error: { message: "rate_limit" } })).toBe(false);
    expect(hitLimit({ kind: "completed" })).toBe(false);
  });

  it("needs a full window that still has to reset", () => {
    expect(usageLimit(report(session, weekly), "claude-opus", now)).toEqual({ until: soon, reason: "Session limit" });
    expect(usageLimit(report(weekly), "claude-opus", now)).toBeNull();
    expect(usageLimit(report({ ...session, resetsAt: null }), "claude-opus", now)).toBeNull();
    expect(usageLimit(report(session), "claude-opus", Date.parse(soon))).toBeNull();
    expect(usageLimit([{ report: { status: "error" } }], "claude-opus", now)).toBeNull();
  });

  it("waits for the last of several, and minds a model's own window only for that model", () => {
    expect(usageLimit(report(session, { ...weekly, usedPct: 100 }), null, now)?.until).toBe(later);
    expect(usageLimit(report(opus), "claude-opus-5-6", now)).toEqual({ until: later, reason: "Weekly · Opus limit" });
    expect(usageLimit(report(opus), "claude-sonnet-5-6", now)).toBeNull();
    expect(usageLimit(report(opus, session), "claude-opus-5-6", now)?.until).toBe(soon);
  });
});

describe("saying it", () => {
  const at = (day: number, hour: number) => new Date(2026, 0, day, hour);
  const held = (date: Date) => ({ preset: "a", working: [], hold: { until: date.toISOString(), reason: "Session limit" } });
  const free = { preset: "b", working: [], hold: null };

  it("names the day unless it is today", () => {
    const time = resetTime(at(5, 15).toISOString(), at(5, 10));
    expect(resetTime(at(8, 15).toISOString(), at(5, 10))).toMatch(new RegExp(`^\\S+ ${time}$`));
    expect(resetTime(at(12, 9).toISOString(), at(5, 10))).toContain("12");
  });

  it("tells some agents on hold from all of them", () => {
    expect(limitLabel([free, free], at(5, 10))).toBeNull();
    expect(limitLabel([held(at(5, 15)), free], at(5, 10))).toBe("Limited");
    expect(limitLabel([held(at(8, 15)), held(at(5, 15))], at(5, 10))).toBe(`Until ${resetTime(at(5, 15).toISOString(), at(5, 10))}`);
  });
});
