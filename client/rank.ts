// The ranks that put a dragged task in its new place.
type Ranked = { id: string; rank: number };

/** Less room than this between two ranks counts as none. Halving it on and on would end in equal ranks. */
const ROOM = 1e-9;

/**
 * What to save so that `moved` comes between its new neighbours, `above` and `below` it in order.
 * `all` has every rank in use around them, so that none is given out twice. Tasks that share a rank
 * with the one it goes under are set apart. Where there is no room, the tasks after it move up too, as
 * many as it takes. To be saved in the order given, last one first, so that the order holds in between.
 */
export function rankBetween(moved: Ranked, above: Ranked[], below: Ranked[], all: Ranked[]): Ranked[] {
  const others = all.filter((t) => t.id !== moved.id);
  let before = above.at(-1)?.rank;
  if (before === undefined) {
    if (!below.length) return [];
    const after = below[0].rank;
    before = Math.max(...others.map((t) => t.rank).filter((r) => r < after));
    if (!Number.isFinite(before)) return [{ id: moved.id, rank: after - 1 }];
  }
  const start = before;
  const end = below.findIndex((t) => t.rank > start);
  const tied = end < 0 ? below : below.slice(0, end);
  /** Who gets each new rank. Tasks out of sight that share one go on sharing it. */
  const places = [moved, ...tied].map((t) => [t]);
  let step = 1;
  for (const next of [...new Set(others.map((t) => t.rank))].filter((r) => r > start).sort((a, b) => a - b)) {
    step = (next - start) / (places.length + 1);
    if (step >= ROOM) break;
    places.push(others.filter((t) => t.rank === next));
    step = 1;
  }
  return places.flatMap((tasks, i) => tasks.map((t) => ({ id: t.id, rank: start + step * (i + 1) }))).reverse();
}
