import { describe, expect, it } from "vitest";
import { limitLabel, resetTime } from "../client/limits";
import { Failures, hitLimit, usageLimit } from "../server/adapters/usage-limits";

const now = Date.parse("2026-01-05T10:00:00Z");
const soon = "2026-01-05T15:00:00.000Z";
const later = "2026-01-09T09:00:00.000Z";
const report = (...windows: object[]) => [{ report: { status: "available", windows: windows as { id: string; label: string }[] } }];
const session = { id: "five_hour", label: "Session", summary: true, usedPct: 100, resetsAt: soon };
const weekly = { id: "weekly", label: "Weekly", summary: true, usedPct: 60, resetsAt: later };
const opus = { id: "weekly_model_opus", label: "Weekly · Opus", usedPct: 100, resetsAt: later };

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

describe("limits that stop nothing", () => {
  it("leaves out those of products", () => {
    const design = { ...opus, id: "weekly_surface_claude_design", label: "Weekly · Claude Design" };
    expect(usageLimit(report(design), "claude-opus-5-6", now)).toBeNull();
    expect(usageLimit(report({ ...opus, label: "Weekly · Claude Opus" }), "claude-sonnet-5-6", now)).toBeNull();
    expect(usageLimit(report({ ...opus, label: "Weekly · Claude Opus" }), "claude-opus-5-6", now)?.until).toBe(later);
  });

  it("go by while extra usage has budget", () => {
    const paid = (value: string, remaining?: number | null) => [
      {
        report: {
          ...report(session)[0].report,
          details: [{ id: "extra_usage", value }],
          balances: remaining === undefined ? [] : [{ id: "extra_usage_monthly", remaining }],
        },
      },
    ];
    expect(usageLimit(paid("Enabled", 12), "claude-opus", now)).toBeNull();
    // No cap, or a currency Paseo gives no balance in.
    expect(usageLimit(paid("Enabled", null), "claude-opus", now)).toBeNull();
    expect(usageLimit(paid("Enabled"), "claude-opus", now)).toBeNull();
    expect(usageLimit(paid("Enabled", 0), "claude-opus", now)?.until).toBe(soon);
    expect(usageLimit(paid("Disabled", 12), "claude-opus", now)?.until).toBe(soon);
  });
});

describe("knowing why a turn failed", () => {
  const failed = (code?: string) => ({ kind: "failed", error: { message: "x", code } });

  it("waits for a report that comes after the failure is seen, but not for ever", async () => {
    const failures = new Failures(1000);
    const asked = failures.byLimit("a");
    failures.turnEnded("a", failed("rate_limit"));
    expect(await asked).toBe(true);
    expect(await failures.byLimit("a")).toBe(true);
    expect(await new Failures(1).byLimit("a")).toBe(false);
  });

  it("forgets the turn before", async () => {
    const failures = new Failures(1);
    failures.turnEnded("a", failed("rate_limit"));
    failures.turnStarted("a");
    expect(await failures.byLimit("a")).toBe(false);
    failures.turnEnded("a", failed());
    expect(await failures.byLimit("a")).toBe(false);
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
