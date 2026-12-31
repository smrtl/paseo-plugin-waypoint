// The ranks that put a dragged task in its new place.
type Ranked = { id: string; rank: number };

/**
 * What to save so that `moved` comes between its new neighbours, `above` and `below` it in order.
 * `all` has every rank in use around them, so that none is given out twice. Tasks that share a rank
 * with the one it goes under are set apart, last one first, so that the order holds in between.
 */
export function rankBetween(moved: Ranked, above: Ranked[], below: Ranked[], all: Ranked[]): Ranked[] {
  const others = all.filter((t) => t.id !== moved.id).map((t) => t.rank);
  const before = above.at(-1)?.rank;
  if (before === undefined) {
    if (!below.length) return [];
    const after = below[0].rank;
    const previous = Math.max(...others.filter((r) => r < after));
    return [{ id: moved.id, rank: Number.isFinite(previous) ? (previous + after) / 2 : after - 1 }];
  }
  const end = below.findIndex((t) => t.rank > before);
  const tied = end < 0 ? below : below.slice(0, end);
  const next = Math.min(...others.filter((r) => r > before));
  const step = Number.isFinite(next) ? (next - before) / (tied.length + 2) : 1;
  return [moved, ...tied].map((t, i) => ({ id: t.id, rank: before + step * (i + 1) })).reverse();
}
