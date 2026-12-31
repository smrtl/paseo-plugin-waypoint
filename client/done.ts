// Finished tasks pile up, so the board and the list show only the recent ones until asked for all.
import type { Item } from "./data";

const DAY = 24 * 60 * 60_000;

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

/** What can be chosen, in days, with what is set now if it is something else. */
export function doneOptions(current: number): { value: string; label: string }[] {
  const days = [1 / 24, 4 / 24, 12 / 24, 1, 3, 7, 14, 30];
  if (Number.isFinite(current) && !days.includes(current)) days.push(current);
  return days
    .sort((a, b) => a - b)
    .map((d) => ({ value: String(d), label: d < 1 ? plural(Math.round(d * 24), "hour") : plural(d, "day") }));
}

/** Whether a done task is still within the days its project shows them for. */
export const recentlyDone = (task: Item, now = Date.now()) =>
  now - Date.parse(task.updatedAt) < task.project.settings.doneDays * DAY;
