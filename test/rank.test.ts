import { describe, expect, it } from "vitest";
import { rankBetween } from "../client/rank";

const t = (id: string, rank: number) => ({ id, rank });
/** The order after a drag, with the ranks used. */
function drag(list: { id: string; rank: number }[], from: number, to: number, hidden: { id: string; rank: number }[] = []) {
  const rest = list.filter((_, i) => i !== from);
  const saved = rankBetween(list[from], rest.slice(0, to), rest.slice(to), [...list, ...hidden]);
  const after = list.map((x) => saved.find((s) => s.id === x.id) ?? x);
  const ranks = [...after, ...hidden].map((x) => x.rank);
  return { saved, order: [...after].sort((a, b) => a.rank - b.rank).map((x) => x.id).join(""), distinct: new Set(ranks).size === ranks.length };
}

describe("dragging in the backlog", () => {
  const list = [t("a", 1), t("b", 2), t("c", 3)];

  it.each([
    [2, 0, "cab"],
    [0, 2, "bca"],
    [0, 1, "bac"],
    [2, 1, "acb"],
  ])("moves %i to %i with one save", (from, to, order) => {
    const result = drag(list, from, to);
    expect(result).toMatchObject({ order, distinct: true });
    expect(result.saved).toHaveLength(1);
  });

  it("gives out no rank that a task out of sight has", () => {
    expect(drag([t("b", 2), t("c", 3)], 1, 0, [t("x", 1)])).toMatchObject({ order: "cb", distinct: true });
    expect(drag([t("b", 2), t("c", 3)], 0, 1, [t("x", 4)])).toMatchObject({ order: "cb", distinct: true });
  });

  it("gets between tasks that share a rank", () => {
    expect(drag([t("a", 1), t("b", 1), t("c", 1), t("d", 2), t("e", 5)], 4, 1)).toMatchObject({ order: "aebcd", saved: { length: 3 } });
  });
});
