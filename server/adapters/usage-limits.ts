// Tells a turn cut off by a usage limit from other failures, and when that limit resets. How a
// provider reports the failure is known only here; the usage itself Paseo gives in one format.
import type { UsageLimit } from "../../shared/core/engine-ports";

/**
 * What a failed turn is coded as when the provider refused it for a limit. It can also mean a short
 * throttle, so it counts only together with a window that is used up. Claude sends `rate_limit`.
 */
const LIMIT_CODES = new Set(["rate_limit"]);

export type TurnOutcome = { kind: string; error?: { message: string; code?: string } };

/**
 * How the last turn of each session failed. The status of an agent can be seen before the event that
 * says why, so asking about a failure that was not reported yet waits a moment for it.
 */
export class Failures {
  private readonly limited = new Map<string, boolean>();
  private readonly waiting = new Map<string, () => void>();

  constructor(private readonly patience = 2000) {}

  turnStarted(session: string): void {
    this.limited.delete(session);
  }

  turnEnded(session: string, outcome: TurnOutcome): void {
    if (outcome.kind === "failed") this.limited.set(session, hitLimit(outcome));
    else this.limited.delete(session);
    this.waiting.get(session)?.();
  }

  /** False too when nothing is reported, as after a restart: the next try finds out again. */
  async byLimit(session: string): Promise<boolean> {
    if (!this.limited.has(session)) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.patience);
        this.waiting.set(session, () => {
          clearTimeout(timer);
          resolve();
        });
      });
      this.waiting.delete(session);
    }
    return this.limited.get(session) ?? false;
  }
}

export const hitLimit = (outcome: TurnOutcome): boolean =>
  outcome.kind === "failed" && LIMIT_CODES.has(outcome.error?.code ?? "");

interface Window {
  id: string;
  label: string;
  /** Set on the windows that count for the whole account. */
  summary?: boolean;
  usedPct?: number | null;
  resetsAt?: string | null;
}

export interface UsageEntry {
  report: {
    status: string;
    windows?: Window[];
    balances?: { id: string; remaining?: number | null }[];
    details?: { id: string; value: string }[];
  };
}

/** Limits of products, such as Claude Design, are listed and labelled like those of models. */
const MODEL_WINDOW = "weekly_model_";

/**
 * Whether the account goes on past its windows on paid usage, so that a full one stops nothing.
 * Without a balance it is not known to be spent, and trying again costs less than waiting days.
 */
function paysExtra({ balances, details }: UsageEntry["report"]): boolean {
  if (details?.find((d) => d.id === "extra_usage")?.value !== "Enabled") return false;
  const remaining = balances?.find((b) => b.id === "extra_usage_monthly")?.remaining;
  return remaining == null || remaining > 0;
}

/** The limit that stops a model: a full window of the account, or else a full one of the model's own. */
export function usageLimit(entries: UsageEntry[], model: string | null, now: number): UsageLimit | null {
  const full = entries
    .flatMap(({ report }) => (report.status === "available" && !paysExtra(report) ? (report.windows ?? []) : []))
    .filter((w) => (w.usedPct ?? 0) >= 100 && w.resetsAt && Date.parse(w.resetsAt) > now);
  // "Weekly · Opus" is about models with "opus" in their name. "Claude" is in all of them.
  const words = (w: Window) =>
    w.label.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2 && word !== "claude");
  const own = (w: Window) =>
    !!model && w.id.startsWith(MODEL_WINDOW) && words(w).some((word) => model.toLowerCase().includes(word));
  const account = full.filter((w) => w.summary);
  // With several full, nothing runs before the last of them resets.
  const [last] = (account.length ? account : full.filter(own)).sort(
    (a, b) => Date.parse(b.resetsAt!) - Date.parse(a.resetsAt!),
  );
  return last ? { until: new Date(last.resetsAt!).toISOString(), reason: `${last.label} limit` } : null;
}
