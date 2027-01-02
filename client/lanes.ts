// The board's lanes (spec 11.2): which show, what is in them, and where a dragged card lands.
import type { Attention, Status } from "../shared/core/model";

type Carded = { status: Status; parent: string | null };

export interface Lane<T> {
  id: string;
  /** Its cards of all columns, in no particular order. */
  cards: T[];
}

/**
 * A lane for each ID, in that order, with the cards `laneOf` puts in it. Sub-tasks have no card.
 * While the tasks are `narrowed` down by filters or a search, a lane without a card is left out;
 * else it stays, so that tasks can be added to it.
 */
export function lanesOf<T extends Carded>(ids: string[], tasks: T[], laneOf: (task: T) => string, columns: Status[], narrowed: boolean): Lane<T>[] {
  const cards = tasks.filter((t) => !t.parent && columns.includes(t.status));
  return ids
    .map((id) => ({ id, cards: cards.filter((t) => laneOf(t) === id) }))
    .filter((lane) => !narrowed || lane.cards.length);
}

/** The card that most needs a person: needs input comes before ready to merge, then the longest wait. */
export function mostUrgent<T extends { attention: Attention | null }>(cards: T[]): T | null {
  const rank = (a: Attention) => `${a.reason === "awaiting_merge" ? 1 : 0} ${a.since}`;
  let first: T | null = null;
  for (const card of cards) {
    if (card.attention && (!first || rank(card.attention) < rank(first.attention!))) first = card;
  }
  return first;
}

export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export const EVERYWHERE: Box = { left: -Infinity, right: Infinity, top: -Infinity, bottom: Infinity };

const within = (box: Box, x: number, y: number) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;

/**
 * The column a card let go at this point lands in. `cells` are those the card may go to, as they
 * were measured when the drag started, `scrolled` by this much since. Nothing is hit outside what
 * is in `view`.
 */
export function cellAt(cells: [Status, Box][], view: Box, x: number, y: number, scrolled = { x: 0, y: 0 }): Status | undefined {
  if (!within(view, x, y)) return;
  return cells.find(([, box]) => within(box, x + scrolled.x, y + scrolled.y))?.[0];
}

/** The part of a cell that is in view, from the cell's own top. */
export function visibleBand(cell: Box, view: Box, scrolledY = 0): { top: number; height: number } {
  const top = cell.top - scrolledY;
  const from = Math.max(top, view.top);
  const to = Math.min(cell.bottom - scrolledY, view.bottom);
  return { top: from - top, height: Math.max(0, to - from) };
}
