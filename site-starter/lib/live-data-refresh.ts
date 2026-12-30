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

export type RefreshTimers = {
  setTimeout: typeof globalThis.setTimeout;
  clearTimeout: typeof globalThis.clearTimeout;
  now: () => number;
};

/**
 * Schedules a single soft refresh after `waitMs` while the document is visible.
 * If the tab is hidden when due, waits until it becomes visible again.
 * Never schedules a second refresh on its own, so an expired session or failed refresh cannot loop.
 */
export function scheduleLiveDataRefresh(
  waitMs: number,
  refresh: () => void,
  target: VisibilityTarget,
  timers: RefreshTimers = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, now: Date.now },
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

  const triggerOnce = () => {
    if (!active || fired) return;
    fired = true;
    due = false;
    clear();
    refresh();
  };

  const onVisible = () => {
    if (!active || fired || target.visibilityState !== "visible") return;
    if (due || timers.now() >= deadline) triggerOnce();
  };

  timer = timers.setTimeout(() => {
    timer = undefined;
    if (!active || fired) return;
    if (target.visibilityState === "hidden") {
      due = true;
      return;
    }
    triggerOnce();
  }, waitMs);

  target.addEventListener("visibilitychange", onVisible);

  return () => {
    active = false;
    clear();
    target.removeEventListener("visibilitychange", onVisible);
  };
}
