import { setTimeout as sleep } from "node:timers/promises";
import { db } from "@waka/db";
import { sql } from "drizzle-orm";

const PREFIX = "aisa-quote-pause";
// One wait before each retry, when AIsa does not say how long to wait.
let retryWaitsMs = [5_000, 15_000];
const MAX_PAUSE_MS = 30_000;
// Later pauses can extend a wait. Go on after this long, so no quote waits forever.
const MAX_WAIT_MS = 60_000;

/** Shorten the waits before quote retries in unit tests. */
export function setQuoteRetryWaitsForTests(waits = [5_000, 15_000]) {
  retryWaitsMs = waits;
}

/**
 * How long to hold quotes after the given failed attempt (0 is the first), and whether to try again. AIsa limits quotes
 * for a while, so a longer wait than `MAX_PAUSE_MS` is left to the person.
 */
export function quoteRetry(attempt: number, retryAfterSeconds: number | null) {
  const asked = retryAfterSeconds === null ? 0 : retryAfterSeconds * 1_000;
  const waitMs = Math.max(asked, retryWaitsMs[attempt] ?? retryWaitsMs.at(-1)!);
  return { pauseMs: Math.min(waitMs, MAX_PAUSE_MS), retry: attempt < retryWaitsMs.length && waitMs <= MAX_PAUSE_MS };
}

/** Hold the team's quotes, in every conversation and subagent. A longer pause already set stays. */
export async function pauseQuotes(orgId: string, pauseMs: number) {
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${PREFIX}, ${orgId}, '1', now() + ${Math.ceil(pauseMs)}::int * interval '1 millisecond')
    ON CONFLICT (key_prefix, cache_key) DO UPDATE
      SET expires_at = greatest(chat_state_cache.expires_at, EXCLUDED.expires_at), updated_at = now()`);
}

/** Wait until the team's pause is over. Rejects when the turn is stopped. */
export async function waitForQuotes(orgId: string, signal: AbortSignal) {
  const deadline = Date.now() + MAX_WAIT_MS;
  for (;;) {
    const [pause] = await db.execute<{ waitMs: number }>(sql`
      SELECT ceil(extract(epoch FROM expires_at - now()) * 1000)::int AS "waitMs" FROM chat_state_cache
      WHERE key_prefix = ${PREFIX} AND cache_key = ${orgId} AND expires_at > now()`, "objects");
    const left = deadline - Date.now();
    if (!pause || left <= 0) return;
    // Spread the quotes that were held, so they do not all arrive at once again.
    await sleep(Math.min(pause.waitMs * (1 + Math.random() / 4), left), undefined, { signal });
  }
}
