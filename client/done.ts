// Finished tasks pile up, so the board and the list show only the recent ones until asked for all.
import type { Item } from "./data";

const DAY = 24 * 60 * 60_000;

/** Whether a done task is still within the days its project shows them for. */
export const recentlyDone = (task: Item, now = Date.now()) =>
  now - Date.parse(task.updatedAt) < task.project.settings.doneDays * DAY;
