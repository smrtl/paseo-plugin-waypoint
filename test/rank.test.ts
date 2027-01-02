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

  it("never runs out of room, whatever is dragged where", () => {
    // Always the same numbers, so that a failure can be looked into.
    let seed = 7;
    const pick = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 30; round++) {
      // Some are out of sight, and some share a rank.
      let all = Array.from({ length: 12 }, (_, i) => ({ id: String.fromCharCode(97 + i), rank: pick(8), hidden: pick(3) === 0 }));
      const inOrder = () => [...all].sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id));
      // Mostly into the same gap, which is what uses it up.
      const into = pick(4);
      for (let move = 0; move < 150; move++) {
        const list = inOrder().filter((x) => !x.hidden);
        const from = pick(list.length);
        const to = Math.min(pick(5) ? into : pick(list.length), list.length - 1);
        const rest = list.filter((_, i) => i !== from);
        const wanted = [...rest.slice(0, to), list[from], ...rest.slice(to)].map((x) => x.id).join("");
        const apart = inOrder().filter((x) => x.id !== list[from].id);
        for (const saved of rankBetween(list[from], rest.slice(0, to), rest.slice(to), all)) {
          all = all.map((x) => (x.id === saved.id ? { ...x, rank: saved.rank } : x));
          // The others keep their order after every single save.
          const now = new Map(all.map((x) => [x.id, x.rank]));
          for (let i = 1; i < apart.length; i++) {
            if (apart[i - 1].rank < apart[i].rank) expect(now.get(apart[i - 1].id)!).toBeLessThan(now.get(apart[i].id)!);
          }
        }
        expect(inOrder().filter((x) => !x.hidden).map((x) => x.id).join("")).toBe(wanted);
      }
    }
  });

  it("moves only as many as it takes to make room", () => {
    const list = [t("a", 1), t("b", 1 + 1e-12), t("c", 2), t("d", 3)];
    expect(drag(list, 3, 1)).toMatchObject({ order: "adbc", distinct: true, saved: { length: 2 } });
    // Also at the top, under one out of sight.
    expect(drag([t("b", 1 + 1e-12), t("c", 2)], 1, 0, [t("x", 1)])).toMatchObject({ order: "cb", distinct: true });
  });
});
