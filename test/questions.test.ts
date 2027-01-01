import { describe, expect, it } from "vitest";
import {
  inlineMarkdown,
  inputQuestions,
  isAnswered,
  nextQuestion,
  parseQuestions,
  previewOf,
  providerAnswers,
  providerQuestions,
  questionsInMessage,
  readLabel,
  toAnswers,
  toReply,
} from "../shared/core/questions";

const asked = {
  questions: [
    { question: "Push or digest?", header: "Early bill", options: [{ label: "Digest", description: "Stays" }, { label: "Push" }], multiSelect: false, allowOther: true },
    { question: "Which regulators?", header: "Who", options: [{ label: "SEC" }, { label: "FCA" }], multiSelect: true },
  ],
};

describe("questions", () => {
  it("reads what a provider asks", () => {
    const [first, second] = parseQuestions(asked)!;
    expect(first).toMatchObject({ key: "Early bill", freeText: true, multiSelect: false, optional: false });
    expect(first!.options).toEqual([{ label: "Digest", description: "Stays" }, { label: "Push", description: "" }]);
    expect(second).toMatchObject({ key: "Who", freeText: false, multiSelect: true });
  });

  it("reads questions written into a message, and lets each be answered freely", () => {
    const questions = questionsInMessage(JSON.stringify(asked))!;
    expect(questions.map((q) => q.freeText)).toEqual([true, true]);
    for (const message of ["Which?", "{ not json", '{"a":1}']) expect(questionsInMessage(message)).toBeNull();
    expect(inputQuestions([{ question: "a?" }, { question: "a?" }])).toBeNull();
    expect(toReply(questions, { "Early bill": "Push", Who: "" })).toBe("Push or digest?\n→ Push");
  });

  it("gives up on what it cannot read", () => {
    for (const input of [undefined, {}, { questions: [] }, { questions: [{ header: "x" }] }]) {
      expect(parseQuestions(input)).toBeNull();
    }
  });

  it("files answers by question where headers do not tell them apart, which only Claude takes", () => {
    const input = { questions: [{ header: "H", question: "a?" }, { header: "H", question: "b?" }] };
    expect(providerQuestions(input, "claude")!.map((q) => q.key)).toEqual(["a?", "b?"]);
    expect(providerQuestions(input, "codex")).toBeNull();
    expect(providerQuestions(asked, "codex")).toHaveLength(2);
  });

  it("leaves empty answers out for OMP forms alone", () => {
    const answers = { tests: "", note: "x" };
    expect(providerAnswers(answers, "omp", { extensionUiMethod: "form" })).toEqual({ note: "x" });
    expect(providerAnswers(answers, "omp", { extensionUiMethod: "input" })).toEqual(answers);
    expect(providerAnswers(answers, "muse")).toEqual(answers);
  });

  it("files an answer under the header as sent, but trimmed for OpenCode 1", () => {
    const [q] = providerQuestions({ questions: [{ header: "Scope ", question: "a?" }] }, "codex")!;
    expect(q).toMatchObject({ key: "Scope ", header: "Scope" });
    const answers = { [q!.key]: "x" };
    expect(providerAnswers(answers, "opencode", { source: "opencode_question" })).toEqual({ Scope: "x" });
    expect(providerAnswers(answers, "opencode")).toEqual(answers);
  });

  it("lets optional questions go unanswered", () => {
    const questions = parseQuestions({ questions: [{ header: "Note", question: "Anything?", allowEmpty: true }] })!;
    expect(isAnswered(questions, toAnswers(questions, {}))).toBe(true);
  });

  it("offers each option once", () => {
    const [q] = parseQuestions({ questions: [{ question: "a?", options: [{ label: "A" }, { label: "A" }] }] })!;
    expect(q!.options).toHaveLength(1);
  });

  it("keeps what a reported question could not deliver out of the form", () => {
    const [q] = inputQuestions([{ question: "token?", isSecret: true, allowEmpty: true }])!;
    expect(q).toMatchObject({ secret: false, optional: false });
    expect(questionsInMessage(JSON.stringify({ context: "important", ...asked }))).toBeNull();
  });

  it("joins choices in the order offered, and is complete once each question has an answer", () => {
    const questions = parseQuestions(asked)!;
    const one = toAnswers(questions, { "Early bill": { picked: [], typed: " later " } });
    expect(one).toEqual({ "Early bill": "later", Who: "" });
    expect(isAnswered(questions, one)).toBe(false);
    const both = toAnswers(questions, { "Early bill": { picked: ["Push"], typed: "" }, Who: { picked: ["FCA", "SEC"], typed: "no box for this" } });
    expect(both).toEqual({ "Early bill": "Push", Who: "SEC, FCA" });
    expect(isAnswered(questions, both)).toBe(true);
  });

  it("goes on to what is not seen or not answered yet, and around to what was skipped", () => {
    const questions = parseQuestions({
      questions: [{ header: "A", question: "a?" }, { header: "B", question: "b?", allowEmpty: true }, { header: "C", question: "c?" }],
    })!;
    expect(nextQuestion(questions, { A: "x" }, ["A"], 0)).toBe(1);
    // An optional one is passed by once it has been seen.
    expect(nextQuestion(questions, { A: "x" }, ["A", "B"], 0)).toBe(2);
    expect(nextQuestion(questions, { C: "x" }, ["A", "B", "C"], 2)).toBe(0);
    // Only the one shown is left, or nothing is.
    expect(nextQuestion(questions, { A: "x" }, ["A", "B", "C"], 2)).toBeNull();
    expect(nextQuestion(questions, { A: "x", C: "x" }, ["A", "B", "C"], 1)).toBeNull();
    expect(nextQuestion(questions.slice(0, 1), {}, ["A"], 0)).toBeNull();
  });

  it("takes the recommendation out of a label, unless there is nothing else", () => {
    expect(readLabel("Digest (Recommended)")).toEqual({ text: "Digest", recommended: true });
    expect(readLabel("Recommended reading")).toEqual({ text: "Recommended reading", recommended: false });
    expect(readLabel("(recommended)")).toEqual({ text: "(recommended)", recommended: false });
  });

  it("reads code, bold and italics within a line, and leaves the rest as written", () => {
    expect(inlineMarkdown("Keep `a*b*` and **all** of *it*.")).toEqual([
      { text: "Keep " },
      { text: "a*b*", style: "code" },
      { text: " and " },
      { text: "all", style: "bold" },
      { text: " of " },
      { text: "it", style: "italic" },
      { text: "." },
    ]);
    for (const plain of ["card_declined", "2 * 3 * 4", "src/**/*.ts", "an `open one", "a*b*c"]) {
      expect(inlineMarkdown(plain)).toEqual([{ text: plain }]);
    }
    expect(inlineMarkdown("")).toEqual([]);
  });

  it("previews the first line that says something, without its Markdown", () => {
    expect(previewOf("\n## Which `one` of [these](https://x.test)?\n\nMore")).toBe("Which one of these?");
    expect(previewOf("```\nnpm test\n```")).toBe("npm test");
    expect(previewOf("- **First**")).toBe("First");
    expect(previewOf("  \n")).toBe("");
  });
});
