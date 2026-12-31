/** How often the engine looks around when nothing wakes it. */
const REST_MS = 5000;
/** Changes that come together share one pass. */
const WAKE_MS = 250;

/** Runs passes one after the other, on one timer that a change shortens. */
export function startLoop(pass: () => Promise<void>): { wake(): void; stop(): void } {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let running = false;
  /** Something changed during the pass, which may have looked at it already. */
  let woken = false;

  const schedule = (delay: number) => {
    clearTimeout(timer);
    if (stopped) return;
    timer = setTimeout(async () => {
      running = true;
      woken = false;
      try {
        await pass();
      } catch (error) {
        console.error("Waypoint engine pass failed", error);
      }
      running = false;
      schedule(woken ? WAKE_MS : REST_MS);
    }, delay);
  };
  schedule(1000);

  return {
    wake() {
      if (running) woken = true;
      else schedule(WAKE_MS);
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
