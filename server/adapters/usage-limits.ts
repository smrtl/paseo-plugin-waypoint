// Tells a turn cut off by a usage limit from other failures, and when that limit resets. How a
// provider reports the failure is known only here; the usage itself Paseo gives in one format.
import type { UsageLimit } from "../../shared/core/engine-ports";

/**
 * What a failed turn is coded as when the provider refused it for a limit. It can also mean a short
 * throttle, so it counts only together with a window that is used up. Claude sends `rate_limit`.
 */
const LIMIT_CODES = new Set(["rate_limit"]);

export type TurnOutcome = { kind: string; error?: { message: string; code?: string } };

export const hitLimit = (outcome: TurnOutcome): boolean =>
  outcome.kind === "failed" && LIMIT_CODES.has(outcome.error?.code ?? "");

interface Window {
  label: string;
  /** Set on the windows that count for the whole account. */
  summary?: boolean;
  usedPct?: number | null;
  resetsAt?: string | null;
}

export interface UsageEntry {
  report: { status: string; windows?: Window[] };
}

/** The limit that stops a model: a full window of the account, or else a full one of the model's own. */
export function usageLimit(entries: UsageEntry[], model: string | null, now: number): UsageLimit | null {
  const full = entries
    .flatMap(({ report }) => (report.status === "available" ? (report.windows ?? []) : []))
    .filter((w) => (w.usedPct ?? 0) >= 100 && w.resetsAt && Date.parse(w.resetsAt) > now);
  // "Weekly · Opus" is about models with "opus" in their name.
  const words = (w: Window) => w.label.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2);
  const named = (w: Window) => !!model && words(w).some((word) => model.toLowerCase().includes(word));
  const account = full.filter((w) => w.summary);
  // With several full, nothing runs before the last of them resets.
  const [last] = (account.length ? account : full.filter(named)).sort(
    (a, b) => Date.parse(b.resetsAt!) - Date.parse(a.resetsAt!),
  );
  return last ? { until: new Date(last.resetsAt!).toISOString(), reason: `${last.label} limit` } : null;
}
