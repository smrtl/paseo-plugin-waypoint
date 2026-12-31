// Tells a turn cut off by a usage limit from other failures, and when that limit resets. How a
// provider reports the failure is known only here; the usage itself Paseo gives in one format.
import type { UsageLimit } from "../../shared/core/engine-ports";

/**
 * How sure a failure is about a usage limit. `certain` names one. `possible` can also be a short
 * throttle, so it counts only together with a window that is used up.
 */
export type LimitSign = "certain" | "possible";

/** What failed turns are coded as: Claude sends the first, Codex the others. */
const LIMIT_CODES = new Map<string, LimitSign>([
  ["rate_limit", "possible"],
  ["rateLimitExceeded", "possible"],
  ["usageLimitExceeded", "certain"],
]);

export type TurnOutcome = { kind: string; error?: { message: string; code?: string } };

/**
 * How the last turn of each session failed. The status of an agent can be seen before the event that
 * says why, so asking about a failure that was not reported yet waits a moment for it.
 */
export class Failures {
  private readonly signs = new Map<string, LimitSign | null>();
  private readonly waiting = new Map<string, () => void>();

  constructor(private readonly patience = 2000) {}

  turnStarted(session: string): void {
    this.signs.delete(session);
  }

  turnEnded(session: string, outcome: TurnOutcome): void {
    if (outcome.kind === "failed") this.signs.set(session, limitSign(outcome));
    else this.signs.delete(session);
    this.waiting.get(session)?.();
  }

  /** Null too when nothing is reported, as after a restart: the next try finds out again. */
  async sign(session: string): Promise<LimitSign | null> {
    if (!this.signs.has(session)) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.patience);
        this.waiting.set(session, () => {
          clearTimeout(timer);
          resolve();
        });
      });
      this.waiting.delete(session);
    }
    return this.signs.get(session) ?? null;
  }
}

export function limitSign({ kind, error }: TurnOutcome): LimitSign | null {
  if (kind !== "failed") return null;
  // Codex loses the code of a limit reached in the middle of an answer (openai/codex#62416).
  if (error?.code === "other" && /\busage limit\b/i.test(error.message)) return "certain";
  return LIMIT_CODES.get(error?.code ?? "") ?? null;
}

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
const CLAUDE_MODEL = "weekly_model_";
/** A quota that some Codex models have instead of the account's. */
const CODEX_MODEL = "limit:";
/**
 * What a member of a Codex workspace may spend, listed like a window of the account. It is taken to
 * cover only paid use past the windows, so it can reset weeks after work could go on.
 */
const SPEND_CAP = "individual_limit";
/** Codex refuses turns while its report still says 97 to 99 percent. */
const NEARLY_FULL = 95;

const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "");

/** Whether a window is about one model, by the name in its label. */
function isOf(model: string | null, { id, label }: Window): boolean {
  if (!model) return false;
  // "GPT-5.3-Codex-Spark · Weekly". The whole name counts, as other models share its beginning.
  if (id.startsWith(CODEX_MODEL)) return plain(model).includes(plain(label.split(" · ")[0]));
  if (!id.startsWith(CLAUDE_MODEL)) return false;
  // "Weekly · Opus" is about models with "opus" in their name. "Claude" is in all of them.
  const words = label.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2 && word !== "claude");
  return words.some((word) => model.toLowerCase().includes(word));
}

/**
 * Whether the account goes on past its windows on paid usage, so that a full one stops nothing.
 * Without a balance it is not known to be spent, and trying again costs less than waiting days.
 */
function paysExtra({ balances, details }: UsageEntry["report"]): boolean {
  const remaining = (id: string) => balances?.find((b) => b.id === id)?.remaining;
  // Codex
  if ((remaining("credits") ?? 0) > 0) return true;
  // Claude
  if (details?.find((d) => d.id === "extra_usage")?.value !== "Enabled") return false;
  const extra = remaining("extra_usage_monthly");
  return extra == null || extra > 0;
}

/**
 * The limit that stopped a model, or null if no window explains it, such as when an account is out
 * of credits: that does not end by waiting.
 */
export function usageLimit(entries: UsageEntry[], model: string | null, now: number, sign: LimitSign): UsageLimit | null {
  const certain = sign === "certain";
  const used = (w: Window) => w.usedPct ?? 0;
  const windows = entries
    .flatMap(({ report }) =>
      report.status === "available" && (certain || !paysExtra(report)) ? (report.windows ?? []) : [],
    )
    .filter((w) => used(w) >= (certain ? NEARLY_FULL : 100) && w.resetsAt && Date.parse(w.resetsAt) > now);
  const own = windows.filter((w) => isOf(model, w));
  const account = windows.filter((w) => w.summary && w.id !== SPEND_CAP);
  // Only where nothing else explains a limit that was named. A short throttle says nothing about it.
  const cap = certain ? windows.filter((w) => w.id === SPEND_CAP) : [];
  const separate = own.filter((w) => w.id.startsWith(CODEX_MODEL));
  const found = [separate, account, own, cap].find((list) => list.length) ?? [];
  // With several full, nothing runs before the last of them resets. Of those nearly full it is the fullest.
  const full = found.filter((w) => used(w) >= 100);
  const [limit] = full.length
    ? full.sort((a, b) => Date.parse(b.resetsAt!) - Date.parse(a.resetsAt!))
    : found.sort((a, b) => used(b) - used(a));
  if (!limit) return null;
  return {
    until: new Date(limit.resetsAt!).toISOString(),
    reason: /limit$/i.test(limit.label) ? limit.label : `${limit.label} limit`,
  };
}
