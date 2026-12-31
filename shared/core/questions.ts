// The questions an agent asks a person, as Paseo's providers send them, and the answers they take back. Pure.

export interface Question {
  /** What the answer is filed under. */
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
    return {
      // Providers file answers by header. One that is shared or absent cannot tell two apart.
      key: header && headers.indexOf(header) === headers.lastIndexOf(header) ? header : question,
      header,
      question,
      options,
      multiSelect: one.multiSelect === true,
      freeText: !options.length || one.allowOther === true || one.isOther === true,
      optional: one.allowEmpty === true,
      secret: one.isSecret === true,
    };
  });
  return questions.every((q) => q.question) ? questions : null;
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
  // Claude takes no reply that is empty throughout, whatever is optional.
  return questions.every((q) => q.optional || !!answers[q.key]) && questions.some((q) => !!answers[q.key]);
}

/**
 * What an agent asks with `request_input`, which a person may always answer in their own words.
 * Null unless every question can be read and told apart.
 */
export function inputQuestions(asked: unknown): Question[] | null {
  const questions = parseQuestions({ questions: asked })?.map((q) => ({ ...q, freeText: true }));
  return questions && new Set(questions.map((q) => q.key)).size === questions.length ? questions : null;
}

/** Questions written into the message as JSON, which agents do in place of passing them as such. */
export function questionsInMessage(message: string): Question[] | null {
  if (!message.trimStart().startsWith("{")) return null;
  try {
    return inputQuestions(record(JSON.parse(message)).questions);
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
