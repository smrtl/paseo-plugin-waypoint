// The questions an agent asks a person, as Paseo's providers send them, and the answers they take back. Pure.

export interface Question {
  /** What the answer is filed under, spaces and all: providers look it up as they sent it. */
  key: string;
  header: string;
  question: string;
  options: { label: string; description: string }[];
  multiSelect: boolean;
  /** Takes an answer that is typed. */
  freeText: boolean;
  /** May be left unanswered. */
  optional: boolean;
  /** What is typed is not to be shown. */
  secret: boolean;
}

/** What a person has put down for one question. */
export interface Draft {
  picked: string[];
  typed: string;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
const string = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** The questions in a request's input, or null unless every one of them can be read. */
export function parseQuestions(input: unknown): Question[] | null {
  const asked = record(input).questions;
  if (!Array.isArray(asked) || !asked.length) return null;
  const headers = asked.map((item) => string(record(item).header));
  const questions = asked.map((item, i): Question => {
    const one = record(item);
    const question = string(one.question);
    const header = headers[i]!;
    const options = (Array.isArray(one.options) ? one.options : []).flatMap((option) => {
      // As it was sent, which is what the provider compares the answer with.
      const label = record(option).label;
      return typeof label === "string" && label ? [{ label, description: string(record(option).description) }] : [];
    });
    // An answer names its option by label, so two that read the same are one.
    const distinct = options.filter((o, n) => options.findIndex((other) => other.label === o.label) === n);
    return {
      // Providers file answers by header. One that is shared or absent cannot tell two apart.
      key: String(header && headers.indexOf(header) === headers.lastIndexOf(header) ? one.header : one.question),
      header,
      question,
      options: distinct,
      multiSelect: one.multiSelect === true,
      freeText: !options.length || one.allowOther === true || one.isOther === true,
      optional: one.allowEmpty === true,
      secret: one.isSecret === true,
    };
  });
  const distinct = new Set(questions.map((q) => q.key)).size === questions.length;
  return distinct && questions.every((q) => q.question) ? questions : null;
}

/** The questions of a permission request, or null where its provider could not be told the answers apart. */
export function providerQuestions(input: unknown, provider: string): Question[] | null {
  const questions = parseQuestions(input);
  // Claude also takes an answer filed under the question's text. The others go by header alone, and
  // Codex picks the first option of every question it finds no answer for.
  const byHeader = questions?.every((q) => q.header && questions.filter((other) => other.header === q.header).length === 1);
  return provider === "claude" || byHeader ? questions : null;
}

export function providerAnswers(
  answers: Record<string, string>,
  provider: string,
  metadata?: unknown,
): Record<string, string> {
  const entries = Object.entries(answers);
  // OpenCode 1 alone trims a header before looking it up. Its version 2 forms, under the same provider, do not.
  if (provider === "opencode" && record(metadata).source === "opencode_question") return Object.fromEntries(entries.map(([key, answer]) => [key.trim(), answer]));
  // An OMP form keeps a field's default only where there is no answer. Its other requests, and other
  // providers, take no answer at all for a refusal.
  const form = provider === "omp" && record(metadata).extensionUiMethod === "form";
  return form ? Object.fromEntries(entries.filter(([, answer]) => answer)) : answers;
}

/** One string per question, the choices of several joined the way Paseo's own question card joins them. */
export function toAnswers(questions: Question[], drafts: Record<string, Draft>): Record<string, string> {
  return Object.fromEntries(
    questions.map((q) => {
      const { picked = [], typed = "" } = drafts[q.key] ?? {};
      const chosen = q.options.map((o) => o.label).filter((label) => picked.includes(label));
      const own = q.freeText && typed.trim() ? [typed.trim()] : [];
      return [q.key, [...chosen, ...own].join(", ")];
    }),
  );
}

export function isAnswered(questions: Question[], answers: Record<string, string>): boolean {
  return questions.every((q) => q.optional || !!answers[q.key]);
}

/**
 * Where to go from the question at `from` when they are shown one at a time: the nearest one after
 * it, and then from the start, that is not seen yet or still needs an answer. Null once all that is
 * left is to send, or to answer the one shown.
 */
export function nextQuestion(questions: Question[], answers: Record<string, string>, seen: string[], from: number): number | null {
  for (let step = 1; step < questions.length; step++) {
    const at = (from + step) % questions.length;
    const q = questions[at]!;
    if (!seen.includes(q.key) || !isAnswered([q], answers)) return at;
  }
  return null;
}

/**
 * What an agent asks with `request_input`, which a person may always answer in their own words.
 * Null unless every question can be read and told apart. The answers are one reply in the task's
 * comments, so none can be left out or kept from the record.
 */
export function inputQuestions(asked: unknown): Question[] | null {
  const questions = parseQuestions({ questions: asked });
  return questions && questions.map((q) => ({ ...q, freeText: true, optional: false, secret: false }));
}

/** Questions written into the message as JSON, which agents do in place of passing them as such. */
export function questionsInMessage(message: string): Question[] | null {
  if (!message.trimStart().startsWith("{")) return null;
  try {
    const { questions, ...rest } = record(JSON.parse(message));
    // With anything else beside them, a form would leave it out.
    return Object.keys(rest).length ? null : inputQuestions(questions);
  } catch {
    return null;
  }
}

/** How questions read as a message, for where their choices cannot be shown. */
export const questionsAsMessage = (questions: Question[]) => questions.map((q) => q.question).join("\n\n");

/** The answers as one reply, each under its question. */
export const toReply = (questions: Question[], answers: Record<string, string>) =>
  questions
    .flatMap((q) => (answers[q.key] ? [`${q.question}\n→ ${q.secret ? "(not recorded)" : answers[q.key]}`] : []))
    .join("\n\n");

/** An option's label as it is shown. Agents mark the one they would pick in its text, which the answer keeps. */
export function readLabel(label: string): { text: string; recommended: boolean } {
  const text = label.replace(/\s*\(recommended\)\s*$/i, "");
  return text && text !== label ? { text, recommended: true } : { text: label, recommended: false };
}

export interface Span {
  text: string;
  style?: "code" | "bold" | "italic";
}

/** The Markdown that occurs within a line, for text too short for more. What is not closed stays as written. */
export function inlineMarkdown(text: string): Span[] {
  const spans: Span[] = [];
  let end = 0;
  for (const match of text.matchAll(/`([^`]+)`|\*\*(\S|\S.*?\S)\*\*|(?<![\w*])\*([^\s*]|[^\s*][^*]*[^\s*])\*(?![\w*])/g)) {
    if (match.index > end) spans.push({ text: text.slice(end, match.index) });
    const [all, code, bold, italic] = match;
    spans.push(code ? { text: code, style: "code" } : bold ? { text: bold, style: "bold" } : { text: italic!, style: "italic" });
    end = match.index + all.length;
  }
  if (end < text.length) spans.push({ text: text.slice(end) });
  return spans;
}

/** The first line with something to read, without its Markdown, for where there is room for one line. */
export function previewOf(text: string): string {
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) continue;
    // More than fits in a line is not worth reading.
    const plain = line.slice(0, 500).replace(/^\s*(#{1,6}\s+|>\s*|[-*+]\s+)+/, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1");
    const read = inlineMarkdown(plain).map((span) => span.text).join("").trim();
    if (read) return read;
  }
  return "";
}
