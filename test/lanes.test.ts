import { describe, expect, it } from "vitest";
import { cellAt, EVERYWHERE, lanesOf, mostUrgent, visibleBand, type Box } from "../client/lanes";
import type { Attention, Status } from "../shared/core/model";

const task = (id: string, project: string, status: Status, parent: string | null = null) => ({ id, project, status, parent });
const COLUMNS: Status[] = ["todo", "in_progress", "in_review", "done"];

describe("the lanes", () => {
  const tasks = [
    task("a", "p1", "todo"),
    task("b", "p2", "done"),
    task("c", "p1", "backlog"),
    task("d", "p1", "cancelled"),
    task("e", "p1", "todo", "P-1"),
  ];
  const of = (narrowed: boolean, columns = COLUMNS) =>
    lanesOf(["p2", "p3", "p1"], tasks, (t) => t.project, columns, narrowed).map((l) => [l.id, l.cards.map((t) => t.id)]);

  it("come in the order given, each with its own cards", () => {
    expect(of(false)).toEqual([["p2", ["b"]], ["p3", []], ["p1", ["a"]]]);
  });

  it("have cancelled cards only with that column", () => {
    expect(of(false, [...COLUMNS, "cancelled"])[2]).toEqual(["p1", ["a", "d"]]);
  });

  it("without a match are left out while the tasks are narrowed down", () => {
    expect(of(true)).toEqual([["p2", ["b"]], ["p1", ["a"]]]);
    expect(lanesOf(["p1"], [], () => "p1", COLUMNS, true)).toEqual([]);
  });
});

describe("the most urgent card", () => {
  const waiting = (id: string, reason: Attention["reason"], since: string) => ({ id, attention: { reason, since } as Attention });

  it("is the longest waiting for input, before any ready to merge", () => {
    const cards = [waiting("merge", "awaiting_merge", "2026-01-01"), waiting("late", "stalled", "2026-01-03"), waiting("early", "question", "2026-01-02")];
    expect(mostUrgent(cards)?.id).toBe("early");
    expect(mostUrgent(cards.slice(0, 1))?.id).toBe("merge");
    expect(mostUrgent([{ attention: null }])).toBeNull();
  });
});

describe("a drop", () => {
  const box = (left: number, top: number, bottom: number): Box => ({ left, right: left + 100, top, bottom });
  // The cells of one lane, taller than the view, which starts under the headers.
  const cells: [Status, Box][] = [["todo", box(0, 100, 900)], ["done", box(110, 100, 900)]];
  const view: Box = { left: 0, right: 1000, top: 50, bottom: 500 };

  it("lands in the cell under it", () => {
    expect(cellAt(cells, view, 150, 300)).toBe("done");
    expect(cellAt(cells, view, 105, 300)).toBeUndefined();
  });

  it("does nothing outside the lane", () => {
    expect(cellAt(cells, view, 150, 80)).toBeUndefined();
  });

  it("does nothing out of view, over the headers or behind the task panel", () => {
    expect(cellAt(cells, view, 150, 600)).toBeUndefined();
    expect(cellAt(cells, { ...view, top: 150 }, 150, 120)).toBeUndefined();
    expect(cellAt(cells, { ...view, right: 120 }, 150, 300)).toBeUndefined();
  });

  it("follows the board when it is scrolled meanwhile", () => {
    expect(cellAt(cells, view, 150, 80, { x: 0, y: 40 })).toBe("done");
    expect(cellAt(cells, view, 50, 300, { x: 110, y: 0 })).toBe("done");
  });

  it("goes by the columns alone where a card can go to no other lane", () => {
    const columns: [Status, Box][] = [["todo", { ...EVERYWHERE, left: 0, right: 100 }]];
    expect(cellAt(columns, EVERYWHERE, 50, 99999)).toBe("todo");
    expect(cellAt(columns, EVERYWHERE, -1, -1)).toBeUndefined();
  });

  it("has words in the visible part of a cell", () => {
    expect(visibleBand(cells[0][1], view)).toEqual({ top: 0, height: 400 });
    expect(visibleBand(cells[0][1], view, 300)).toEqual({ top: 250, height: 450 });
    expect(visibleBand(cells[0][1], view, 900)).toEqual({ top: 850, height: 0 });
  });
});
