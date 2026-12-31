import { describe, expect, it } from "vitest";
import { limitLabel, resetTime } from "../client/limits";
import { Failures, limitSign, usageLimit as find, type LimitSign, type UsageEntry } from "../server/adapters/usage-limits";

const now = Date.parse("2026-01-05T10:00:00Z");
const soon = "2026-01-05T15:00:00.000Z";
const later = "2026-01-09T09:00:00.000Z";
const report = (...windows: object[]) => [{ report: { status: "available", windows: windows as { id: string; label: string }[] } }];
const session = { id: "five_hour", label: "Session", summary: true, usedPct: 100, resetsAt: soon };
const weekly = { id: "weekly", label: "Weekly", summary: true, usedPct: 60, resetsAt: later };
const opus = { id: "weekly_model_opus", label: "Weekly · Opus", usedPct: 100, resetsAt: later };
const usageLimit = (entries: UsageEntry[], model: string | null, at: number, sign: LimitSign = "possible") =>
  find(entries, model, at, sign);

describe("finding the usage limit", () => {
  it("takes only failures coded as a limit", () => {
    expect(limitSign({ kind: "failed", error: { message: "x", code: "rate_limit" } })).toBe("possible");
    expect(limitSign({ kind: "failed", error: { message: "rate_limit" } })).toBeNull();
    expect(limitSign({ kind: "completed" })).toBeNull();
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

describe("Codex", () => {
  const five = { id: "five_hour", label: "5-hour", summary: true, usedPct: 98, resetsAt: soon };
  const week = { id: "weekly", label: "Weekly", summary: true, usedPct: 60, resetsAt: later };
  const spark = { id: "limit:codex_x:weekly", label: "GPT-5.3-Codex-Spark · Weekly", usedPct: 100, resetsAt: later };
  const failed = (code: string, message = "x") => limitSign({ kind: "failed", error: { message, code } });

  it("names its limits, except in the middle of an answer", () => {
    expect(failed("usageLimitExceeded")).toBe("certain");
    expect(failed("rateLimitExceeded")).toBe("possible");
    expect(failed("other", "stream disconnected before completion: You've hit your usage limit. Try again at 9:00 PM.")).toBe("certain");
    expect(failed("other", "stream disconnected before completion")).toBeNull();
    expect(failed("serverOverloaded")).toBeNull();
  });

  it("may report a window just short of full when it names a limit", () => {
    expect(usageLimit(report(five, week), "gpt-5.3-codex", now, "certain")).toEqual({ until: soon, reason: "5-hour limit" });
    expect(usageLimit(report(five, week), "gpt-5.3-codex", now, "possible")).toBeNull();
    expect(usageLimit(report(five, { ...week, usedPct: 96 }), null, now, "certain")?.until).toBe(soon);
    expect(usageLimit(report(five, { ...week, usedPct: 100 }), null, now, "certain")?.until).toBe(later);
    expect(usageLimit(report({ ...five, label: "Primary limit" }), null, now, "certain")?.reason).toBe("Primary limit");
  });

  it("finds nothing to wait for when the credits are out", () => {
    expect(usageLimit(report({ ...five, usedPct: 40 }, week), "gpt-5.3-codex", now, "certain")).toBeNull();
  });

  it("gives some models a quota of their own", () => {
    expect(usageLimit(report(five, spark), "gpt-5.3-codex-spark", now, "certain")?.until).toBe(later);
    expect(usageLimit(report(spark), "gpt-5.3-codex", now, "certain")).toBeNull();
    expect(usageLimit(report({ ...spark, id: "code_review:weekly", label: "Code review · Weekly" }), "gpt-5.3-codex", now, "certain")).toBeNull();
  });

  it("waits for a spend cap only when nothing else explains the limit", () => {
    const month = "2026-02-01T00:00:00.000Z";
    const capped = (window: number, cap: number) =>
      report(
        { ...five, usedPct: window },
        { id: "individual_limit", label: "Individual spend limit", summary: true, usedPct: cap, resetsAt: month },
      );
    expect(usageLimit(capped(100, 100), null, now, "certain")?.until).toBe(soon);
    expect(usageLimit(capped(98, 99), null, now, "certain")?.until).toBe(soon);
    expect(usageLimit(capped(20, 100), null, now, "possible")).toBeNull();
    expect(usageLimit(capped(100, 100), null, now, "possible")?.until).toBe(soon);
    expect(usageLimit(capped(20, 100), null, now, "certain")).toEqual({ until: month, reason: "Individual spend limit" });
  });

  it("goes past a full window on credits", () => {
    const entry = report({ ...five, usedPct: 100 })[0].report;
    const credits = (remaining: number) => [{ report: { ...entry, balances: [{ id: "credits", remaining }] } }];
    expect(usageLimit(credits(5), null, now, "possible")).toBeNull();
    expect(usageLimit(credits(0), null, now, "possible")?.until).toBe(soon);
    // Refused all the same, whatever the balance says.
    expect(usageLimit(credits(5), null, now, "certain")?.until).toBe(soon);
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
    const asked = failures.sign("a");
    failures.turnEnded("a", failed("rate_limit"));
    expect(await asked).toBe("possible");
    expect(await failures.sign("a")).toBe("possible");
    expect(await new Failures(1).sign("a")).toBeNull();
  });

  it("forgets the turn before", async () => {
    const failures = new Failures(1);
    failures.turnEnded("a", failed("rate_limit"));
    failures.turnStarted("a");
    expect(await failures.sign("a")).toBeNull();
    failures.turnEnded("a", failed());
    expect(await failures.sign("a")).toBeNull();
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
