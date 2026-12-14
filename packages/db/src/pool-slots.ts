import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Caps how many callers of one kind may hold a long-lived pool connection at once in this process, so that kind
 * of work can never take every connection of the shared pool (and leave its own nested queries waiting forever).
 * Nested calls inside a held slot reuse it. Returns null when no slot frees up within `waitMs`.
 */
export function poolSlots(limit: number, waitMs: number) {
  const inside = new AsyncLocalStorage<true>();
  let active = 0;
  const waiters: Array<() => void> = [];
  return async function run<T>(work: () => Promise<T>): Promise<{ value: T } | null> {
    if (inside.getStore()) return { value: await work() };
    if (active < limit) active++;
    else {
      const granted = await new Promise<boolean>((resolve) => {
        const grant = () => { clearTimeout(timer); resolve(true); };
        const timer = setTimeout(() => {
          waiters.splice(waiters.indexOf(grant), 1);
          resolve(false);
        }, waitMs);
        waiters.push(grant);
      });
      if (!granted) return null;
    }
    try {
      return { value: await inside.run(true, work) };
    } finally {
      // Hand the slot straight to the next waiter, or free it.
      const next = waiters.shift();
      if (next) next();
      else active--;
    }
  };
}
