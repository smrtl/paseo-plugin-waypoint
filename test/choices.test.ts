import { describe, expect, it } from "vitest";
import { z } from "zod";
import { NONE, VIEWS, overlay, pending, schema, type Filters } from "../client/choices";

const defaults = schema.parse({});
const filtered: Filters = { sort: "created", chosen: { priority: ["high"], label: ["ui"], only: ["Ready"] } };

describe("the kept choices", () => {
  it("has a default for everything", () => {
    expect(defaults).toEqual({ board: "auto", cancelled: false, lanes: false, closedLanes: [], backlog: "auto", inbox: "auto", project: "all", views: {} });
  });

  it("keeps what was saved before filters were", () => {
    expect(schema.parse({ board: "list", project: "p1" })).toMatchObject({ board: "list", project: "p1", views: {} });
  });

  it("drops what no longer fits, and only that", () => {
    const read = schema.parse({
      board: "lanes",
      cancelled: true,
      views: {
        all: { sort: "size", priorityAs: "rank", chosen: { priority: ["high", "huge"], label: ["gone", 3], only: ["Blocked", "Ready"] } },
        p1: { sort: "rank", chosen: "none" },
        p2: 7,
      },
    });
    expect(read.board).toBe("auto");
    expect(read.cancelled).toBe(true);
    expect(read.views.all).toEqual({ sort: "default", chosen: { priority: ["high"], label: ["gone"], only: ["Ready"] } });
    expect(read.views.p1).toEqual({ sort: "rank", chosen: NONE.chosen });
    expect(read.views.p2).toEqual(NONE);
    expect(z.json().safeParse(read).success).toBe(true);
  });
});

describe("a change on top of a newer document", () => {
  it("keeps the other view's filters and the other choices", () => {
    const newer = schema.parse({ board: "list", views: { p1: { sort: "rank" } } });
    const merged = overlay(newer, { views: { all: filtered } });
    expect(merged.board).toBe("list");
    expect(merged.views.p1.sort).toBe("rank");
    expect(merged.views.all).toEqual(filtered);
  });

  it("forgets the views changed longest ago", () => {
    const views = Object.fromEntries(Array.from({ length: VIEWS }, (_, i) => [`p${i}`, NONE]));
    const merged = overlay({ ...defaults, views }, { views: { p0: filtered, new: filtered } });
    expect(Object.keys(merged.views)).toHaveLength(VIEWS);
    expect(Object.keys(merged.views).slice(-2)).toEqual(["p0", "new"]);
    expect(merged.views.p1).toBeUndefined();
  });
});

describe("what is left to save", () => {
  it("is nothing once written, whatever the order of the fields", () => {
    const chosen = { board: "list" as const, views: { all: { chosen: filtered.chosen, priorityAs: undefined, sort: filtered.sort } } };
    expect(pending(chosen, overlay(defaults, chosen))).toEqual({});
    expect(pending(chosen, schema.parse(JSON.parse(JSON.stringify(overlay(defaults, chosen)))))).toEqual({});
  });

  it("is nothing once the closed lanes are written", () => {
    expect(pending({ closedLanes: ["p1"] }, schema.parse({ closedLanes: ["p1"] }))).toEqual({});
    expect(pending({ closedLanes: [] }, schema.parse({ closedLanes: ["p1"] }))).toEqual({ closedLanes: [] });
  });

  it("is what differs", () => {
    const saved = overlay(defaults, { views: { p1: filtered } });
    expect(pending({ cancelled: true, views: { p1: filtered, all: filtered } }, saved)).toEqual({ cancelled: true, views: { all: filtered } });
  });
});
