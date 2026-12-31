import { describe, expect, it } from "vitest";
import { inputQuestions, isAnswered, parseQuestions, questionsInMessage, toAnswers, toReply } from "../shared/core/questions";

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

  it("files answers by question where headers do not tell them apart", () => {
    const questions = parseQuestions({ questions: [{ header: "H", question: "a?" }, { header: "H", question: "b?" }] })!;
    expect(questions.map((q) => q.key)).toEqual(["a?", "b?"]);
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
});
