// What is kept on the device of how the tasks are shown, and how choices go on top of what is saved.
import { z } from "zod";
import { PRIORITIES } from "../shared/core/model";

export const SORT_VALUES = ["default", "priority", "rank", "created", "updated"] as const;
export type Sort = (typeof SORT_VALUES)[number];

/** The filters of "Show only". */
export const ONLY_NAMES = ["Needs input", "Ready", "Waiting", "Agent attached"] as const;

export interface Filters {
  sort: Sort;
  /** Which of its two priority orders the board had when the backlog chose another order. */
  priorityAs?: "default" | "priority";
  chosen: Record<"priority" | "label" | "only", string[]>;
}

export const NONE: Filters = { sort: "default", chosen: { priority: [], label: [], only: [] } };

/** How many views keep their filters, so that those of projects long gone do not pile up. */
export const VIEWS = 50;

/** A list without the values that mean nothing here. */
const list = (known: (value: string) => boolean) =>
  z
    .array(z.unknown())
    .catch([])
    .transform((values) => values.filter((v): v is string => typeof v === "string" && known(v)));

const oneOf = (values: readonly string[]) => list((v) => values.includes(v));

const view = z
  .object({
    sort: z.enum(SORT_VALUES).catch("default"),
    priorityAs: z.enum(["default", "priority"]).optional().catch(undefined),
    chosen: z
      .object({ priority: oneOf(PRIORITIES), label: list(() => true), only: oneOf(ONLY_NAMES) })
      .catch(NONE.chosen),
  })
  // Paseo takes JSON only: a field left as `undefined` would make the whole document unreadable.
  .transform(({ priorityAs, ...rest }): Filters => (priorityAs ? { ...rest, priorityAs } : rest))
  .catch(NONE);

/** How the rows of the Backlog and the Inbox show their task: unfolded in place, or in the task panel. */
const rows = z.enum(["auto", "list", "drawer"]).catch("auto");

export const schema = z.object({
  // A value that is absent, or that another version wrote, gives way to the default.
  board: z.enum(["auto", "columns", "list"]).catch("auto"),
  cancelled: z.boolean().catch(false),
  /** Whether the board of several projects has a lane for each. */
  lanes: z.boolean().catch(false),
  /** IDs of the projects whose lanes are closed. */
  closedLanes: z.array(z.string()).catch([]),
  backlog: rows,
  inbox: rows,
  /** An ID, or "all". One that is gone by now shows all too. */
  project: z.string().catch("all"),
  /** Filters and sort of each view: "all", or a project's ID. The one changed last is at the end. */
  views: z.record(z.string(), view).catch({}),
});
export type Display = z.infer<typeof schema>;

/** The same for two filters that say the same, in whatever order their fields were set. */
const written = (filters: Filters | undefined) => (filters ? JSON.stringify(view.parse(filters)) : "");

/** Lists say the same when they read the same. */
const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);

/** What is saved, with what was chosen here on top. */
export function overlay(saved: Display, chosen: Partial<Display>): Display {
  const changed = chosen.views ?? {};
  const views = [
    ...Object.entries(saved.views).filter(([scope]) => !(scope in changed)),
    ...Object.entries(changed),
  ];
  return { ...saved, ...chosen, views: Object.fromEntries(views.slice(-VIEWS)) };
}

/** What of the choices is not saved: another window's later choice is not to be undone by the rest. */
export function pending(chosen: Partial<Display>, saved: Display): Partial<Display> {
  const { views, ...rest } = chosen;
  const left: Partial<Display> = Object.fromEntries(
    Object.entries(rest).filter(([key, value]) => differs(value, saved[key as keyof typeof rest])),
  );
  const changed = Object.entries(views ?? {}).filter(([scope, filters]) => written(filters) !== written(saved.views[scope]));
  if (changed.length) left.views = Object.fromEntries(changed);
  return left;
}
