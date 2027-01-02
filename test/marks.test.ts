import { describe, expect, it } from "vitest";
import { cardMarks, prLines } from "../client/marks";
import { prStatus } from "../shared/core/pull-requests";
import type { PrStatus, PullRequest } from "../shared/core/engine-ports";
import { openPullRequest } from "./fake-ports";

const none = { passed: 0, failed: 0, running: 0, skipped: 0 };
const pr = (patch: Partial<PullRequest>): PullRequest => ({ ...openPullRequest("https://forge.test/pr/1", "b"), ...patch });
const status = (patch: Partial<PrStatus>): PrStatus => ({ checks: null, counts: none, failing: [], review: null, ...patch });

describe("what is shown of a pull request", () => {
  it("says nothing of one that is not open", () => {
    expect(prStatus(pr({ state: "merged" }))).toBeNull();
    expect(prStatus(pr({ state: "closed" }))).toBeNull();
  });

  it("has no state of checks where there are none, or they cannot be read", () => {
    expect(prStatus(pr({ checkCounts: none }))).toMatchObject({ checks: null, counts: none });
    expect(prStatus(pr({ checkCounts: null, checksUnread: true, checks: "pending" }))).toMatchObject({ checks: null, counts: null });
  });

  it("has one where there is a check, also a skipped one", () => {
    expect(prStatus(pr({ checkCounts: { ...none, skipped: 1 } }))).toMatchObject({ checks: "passed" });
  });

  it("marks the checks on the card", () => {
    expect(cardMarks(status({ checks: "passed" }))).toMatchObject([{ icon: "Check", tone: "good", label: "checks passed" }]);
    expect(cardMarks(status({ checks: "pending" }))).toMatchObject([{ icon: "Clock", tone: "muted", label: "checks running" }]);
    expect(cardMarks(status({ checks: "failed", failing: ["a", "b"] }))).toMatchObject([
      { icon: "X", tone: "bad", count: 2, label: "2 checks failed" },
    ]);
  });

  it("marks changes requested and approval, but not a review that is required", () => {
    expect(cardMarks(status({ review: "changes_requested" }))).toMatchObject([{ tone: "bad", label: "Changes requested on GitHub" }]);
    expect(cardMarks(status({ review: "approved" }))).toMatchObject([{ tone: "good", label: "Approved on GitHub" }]);
    expect(cardMarks(status({ review: "required" }))).toEqual([]);
  });

  it("has no marks and no lines without a pull request, or without checks and reviews", () => {
    for (const nothing of [null, status({})]) {
      expect(cardMarks(nothing)).toEqual([]);
      expect(prLines(nothing)).toEqual([]);
    }
  });

  it("lists the counts without zeros, the first five failing checks and the review", () => {
    const failing = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const counts = { passed: 7, failed: 8, running: 2, skipped: 0 };
    expect(prLines(status({ checks: "failed", counts, failing, review: "required" }))).toEqual([
      "7 passed, 8 failed, 2 running",
      "a",
      "b",
      "c",
      "d",
      "e",
      "and 3 more",
      "Review required on GitHub",
    ]);
  });

  it("says in the panel that the checks could not be read", () => {
    expect(prLines(status({ counts: null }))).toEqual(["Checks could not be read"]);
  });
});
