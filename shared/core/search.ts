// Finding tasks by the words in them (spec 11.6). Pure.
import type { Comment, Task } from "./model";

/** Where a task matched, when its key and title do not show it. */
export interface Found {
  /** What the text is, such as "Comment". */
  field: string;
  /** A stretch of it around the first match. */
  text: string;
}

export const wordsOf = (query: string) => query.toLowerCase().split(/\s+/).filter(Boolean);

/** Kept before a match, and in all. */
const BEFORE = 30;
const LENGTH = 140;

function around(text: string, at: number): string {
  const from = Math.max(0, at - BEFORE);
  return `${from ? "…" : ""}${text.slice(from, from + LENGTH).trim()}${from + LENGTH < text.length ? "…" : ""}`;
}

/** What of a task can be searched besides its key and title, in the order a match is shown from. */
function texts(task: Task, comments: Comment[], permission: string): [field: string, text: string][] {
  const { attention, proposal } = task;
  return [
    ["Description", task.description],
    ["Acceptance", task.acceptance],
    ["Label", task.labels.join(", ")],
    ...(attention?.questions ?? []).flatMap((q): [string, string][] => [
      ["Question", [q.header, q.question].join(" ")],
      ...q.options.map((o): [string, string] => ["Option", `${o.label} ${o.description}`]),
    ]),
    ["Permission", permission],
    ["Needs input", attention?.message ?? ""],
    ["Proposal", proposal?.rationale ?? ""],
    // The latest first.
    ...[...comments].reverse().flatMap((c): [string, string][] => [
      [c.type === "review" ? "Review" : "Comment", c.text],
      ...(c.review?.findings ?? []).map((f): [string, string] => ["Finding", `${f.location} ${f.text}`]),
      ...(c.reviewRequest?.responses ?? []).map((r): [string, string] => ["Response", r.reason ?? ""]),
    ]),
  ];
}

/**
 * Null unless every word is somewhere in the task. Else where it matched, which is null when
 * the key and title have all the words. `permission` is what its agent asks to be allowed to do,
 * which is not on the task.
 */
export function match(task: Task, comments: Comment[], words: string[], permission = ""): { found: Found | null } | null {
  const name = `${task.key} ${task.title}`.toLowerCase();
  const rest = words.filter((word) => !name.includes(word));
  if (!rest.length) return { found: null };
  const others = texts(task, comments, permission).map(([field, text]) => {
    const flat = text.replace(/\s+/g, " ").trim();
    return { field, text: flat, lower: flat.toLowerCase() };
  });
  if (!rest.every((word) => others.some((o) => o.lower.includes(word)))) return null;
  for (const { field, text, lower } of others) {
    const at = rest.map((word) => lower.indexOf(word)).filter((i) => i >= 0);
    if (at.length) return { found: { field, text: around(text, Math.min(...at)) } };
  }
  return null;
}

/** Cuts a text into parts, telling which of them are one of the words. */
export function marked(text: string, words: string[]): { text: string; hit: boolean }[] {
  const lower = text.toLowerCase();
  const hits = new Array<boolean>(text.length).fill(false);
  for (const word of words) {
    for (let at = lower.indexOf(word); word && at >= 0; at = lower.indexOf(word, at + 1)) hits.fill(true, at, at + word.length);
  }
  const parts: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const last = parts[parts.length - 1];
    if (last && last.hit === hits[i]) last.text += text[i];
    else parts.push({ text: text[i]!, hit: hits[i]! });
  }
  return parts;
}
