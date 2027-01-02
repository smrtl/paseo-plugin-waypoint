// When to read again what the views show. Changes come in bursts, and each used to read everything.

/** Everything, or only what belongs to these projects. */
export type Scope = "all" | readonly string[];

/** What comes together, such as a change and the answer to the action that made it, shares one read. */
const GATHER_MS = 30;
/** A read that hangs must not hold up the ones after it for longer. */
const LIMIT_MS = 5000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const both = (a: Scope, b: Scope): Scope => (a === "all" || b === "all" ? "all" : [...new Set([...a, ...b])]);

/**
 * Reads one at a time, and no more than one waits. What is returned resolves when a read that began
 * after it was asked for is over, whether it worked or not.
 */
export function createRefresh(read: (scope: Scope) => Promise<unknown>): (scope: Scope) => Promise<void> {
  let last: Promise<void> = Promise.resolve();
  let next: { scope: Scope; over: Promise<void> } | null = null;

  const run = async (own: { scope: Scope }, before: Promise<void>) => {
    await Promise.all([before, sleep(GATHER_MS)]);
    // What is asked for from here on may be about something this read is too early for.
    next = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => (timer = setTimeout(resolve, LIMIT_MS)));
    await Promise.race([read(own.scope).catch(() => undefined), limit]);
    clearTimeout(timer);
  };

  return (scope) => {
    if (next) next.scope = both(next.scope, scope);
    else {
      const own = { scope, over: last };
      own.over = last = run(own, last);
      next = own;
    }
    return next.over;
  };
}

/** What is read for one project, by the second part of its query key. The third is the project. */
const OF_PROJECT = ["tasks", "engine", "search", "status"];

/** Whether a query has to be read again. A single task does not say whose it is, and few are open at once. */
export function isWithin(queryKey: readonly unknown[], scope: Scope): boolean {
  const [app, what, project] = queryKey;
  if (app !== "waypoint") return false;
  return scope === "all" || what === "task" || (OF_PROJECT.includes(what as string) && scope.includes(project as string));
}
