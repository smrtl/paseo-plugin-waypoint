import { describe, expect, it } from "vitest";
import type { Comment, Task } from "../shared/core/model";
import { marked, match, wordsOf } from "../shared/core/search";

const task = (more: Partial<Task> = {}) =>
  ({ key: "WP-7", title: "Rework search", description: "", acceptance: "", labels: [], attention: null, proposal: null, ...more }) as Task;
const comment = (text: string, more: Partial<Comment> = {}) => ({ type: "comment", text, ...more }) as Comment;
const find = (query: string, t: Task, comments: Comment[] = []) => match(t, comments, wordsOf(query));

describe("search", () => {
  it("says nothing of where a match is when the key and title show it", () => {
    expect(find("wp-7 SEARCH", task())).toEqual({ found: null });
  });

  it("looks in everything written about a task", () => {
    const asked = task({
      description: "Find by description",
      acceptance: "Criteria met",
      labels: ["ui"],
      attention: {
        reason: "question",
        message: "Agent asks",
        raisedBy: { kind: "engine" },
        since: "",
        questions: [{ key: "k", header: "Store", question: "Which database?", options: [{ label: "Postgres", description: "" }], multiSelect: false, freeText: false, optional: false, secret: false }],
      },
      proposal: { rationale: "Worth doing", sourceTask: null, sourceSession: null, suggestedPriority: null },
    });
    const review = comment("Looks off", { type: "review", review: { round: 1, verdict: "changes_requested", findings: [{ id: "f", severity: "blocking", location: "a.ts:3", text: "Leaks a handle" }] } });
    for (const [query, field] of [
      ["description", "Description"],
      ["criteria", "Acceptance"],
      ["ui", "Label"],
      ["database", "Question"],
      ["postgres", "Option"],
      ["asks", "Needs input"],
      ["worth", "Proposal"],
      ["off", "Review"],
      ["handle", "Finding"],
    ]) {
      expect(find(query!, asked, [review])?.found?.field).toBe(field);
    }
  });

  it("looks in what an agent asks to be allowed to do", () => {
    expect(match(task(), [], wordsOf("rm build"), "rm -rf build")?.found?.field).toBe("Permission");
  });

  it("wants every word, wherever it is", () => {
    const t = task({ description: "Uses the daemon" });
    expect(find("search daemon", t)?.found?.field).toBe("Description");
    expect(find("daemon later", t, [comment("Do it later")])).not.toBeNull();
    expect(find("daemon never", t)).toBeNull();
  });

  it("shows a stretch around the match, on one line", () => {
    const t = task({ description: `${"before ".repeat(20)}\n\nneedle ${"after ".repeat(40)}` });
    const text = find("needle", t)!.found!.text;
    expect(text).toMatch(/^….*before needle after.*…$/);
    expect(text.length).toBeLessThan(145);
  });

  it("marks the words in a text", () => {
    expect(marked("Search the board", wordsOf("sea ear board"))).toEqual([
      { text: "Sear", hit: true },
      { text: "ch the ", hit: false },
      { text: "board", hit: true },
    ]);
    expect(marked("Nothing", [])).toEqual([{ text: "Nothing", hit: false }]);
  });
});
