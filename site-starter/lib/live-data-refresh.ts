/** Server sources enforce at least 5 minutes between fetches; this floor prevents tight client loops. */
export const MIN_WAIT_MS = 30_000;
/** Extra margin so the server clock is safely past nextAttemptAt when the refresh arrives. */
export const SKEW_BUFFER_MS = 2_000;

export type NextRefreshInput = string | null | undefined | readonly (string | null | undefined)[];

/** Milliseconds until the earliest scheduled live-data refresh, or null when auto-refresh should stay off. */
export function nextRefreshDelayMs(
  nextRefreshAt: NextRefreshInput,
  now = Date.now(),
  minWaitMs = MIN_WAIT_MS,
): number | null {
  const values = Array.isArray(nextRefreshAt) ? nextRefreshAt : [nextRefreshAt];
  let earliest = Infinity;
  for (const value of values) {
    if (typeof value !== "string" || !value) continue;
    const at = Date.parse(value);
    if (Number.isFinite(at) && at < earliest) earliest = at;
  }
  if (!Number.isFinite(earliest)) return null;
  return Math.max(minWaitMs, earliest - now + SKEW_BUFFER_MS);
}

export type VisibilityTarget = {
  readonly visibilityState: DocumentVisibilityState;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
};

export type OnlineTarget = {
  readonly onLine: boolean;
  addEventListener(type: "online", listener: () => void): void;
  removeEventListener(type: "online", listener: () => void): void;
};

export type RefreshTimers = {
  setTimeout: (fn: () => void, ms: number) => ReturnType<typeof globalThis.setTimeout>;
  clearTimeout: (id: ReturnType<typeof globalThis.setTimeout>) => void;
  now: () => number;
};

/** Wrap browser globals so invoking them via an object property never triggers `Illegal invocation`. */
const DEFAULT_TIMERS: RefreshTimers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id),
  now: () => Date.now(),
};

/**
 * Schedules a single soft refresh after `waitMs` while the document is visible and the browser is online.
 * If the tab is hidden or offline when due, waits until it is both visible and online again.
 * Never schedules a second refresh on its own, so an expired session or failed refresh cannot loop.
 */
export function scheduleLiveDataRefresh(
  waitMs: number,
  refresh: () => void,
  target: VisibilityTarget,
  timers: RefreshTimers = DEFAULT_TIMERS,
  network?: OnlineTarget,
): () => void {
  if (!Number.isFinite(waitMs) || waitMs < 0) return () => {};
  const deadline = timers.now() + waitMs;
  let active = true;
  let fired = false;
  let due = false;
  let timer: ReturnType<typeof globalThis.setTimeout> | undefined;

  const clear = () => {
    if (timer !== undefined) {
      timers.clearTimeout(timer);
      timer = undefined;
    }
  };

  const canRefreshNow = () => target.visibilityState === "visible" && (network ? network.onLine : true);

  const triggerOnce = () => {
    if (!active || fired) return;
    fired = true;
    due = false;
    clear();
    refresh();
  };

  const onReady = () => {
    if (!active || fired || !canRefreshNow()) return;
    if (due || timers.now() >= deadline) triggerOnce();
  };

  timer = timers.setTimeout(() => {
    timer = undefined;
    if (!active || fired) return;
    if (!canRefreshNow()) {
      due = true;
      return;
    }
    triggerOnce();
  }, waitMs);

  target.addEventListener("visibilitychange", onReady);
  network?.addEventListener("online", onReady);

  return () => {
    active = false;
    clear();
    target.removeEventListener("visibilitychange", onReady);
    network?.removeEventListener("online", onReady);
  };
}
