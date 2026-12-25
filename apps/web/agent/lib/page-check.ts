import { randomUUID } from "node:crypto";
import { db, enqueueEvent, EventHandlerConfigError, PAGE_CHANGED, tables, transaction, type Database } from "@waka/db";
import { and, eq, sql } from "drizzle-orm";
import type { RouteHandlerArgs } from "eve/channels";
import { pageChanges, readPage, type PageState } from "../../lib/page-watch";
import { dispatchEvents, privateEventNotice } from "./event-dispatch";
import { runEventScript } from "./event-script";
import { minIntervalMinutesForEnv } from "./reminder-cron";

const { chat, chatStateCache: cache, eventSource: source, eventHandler: handler } = tables;
type Dispatch = (runs: readonly { id: string }[], payload: string) => Promise<void>;

// The cache timestamp is the last check. Compute the next check from it and the
// interval without reading any page bodies or giving the cache an expiry.
function due(tx: Database, id?: string) {
  const next = sql`${cache.updatedAt} + greatest((${source.appTriggerConfig}->>'everyMinutes')::int, ${minIntervalMinutesForEnv()}) * interval '1 minute'`;
  return tx.select({ id: source.id, organizationId: source.organizationId, config: source.appTriggerConfig,
    lastError: source.lastError, title: handler.title, handlerType: handler.handlerType, createdByUserId: handler.createdByUserId, platform: chat.platform, checked: cache.updatedAt })
    .from(source).innerJoin(cache, and(eq(cache.keyPrefix, PAGE_CHANGED), eq(cache.cacheKey, source.id)))
    .innerJoin(handler, eq(handler.sourceId, source.id))
    .leftJoin(chat, eq(chat.id, handler.targetChatId))
    .where(and(id ? eq(source.id, id) : undefined, eq(source.appTriggerId, PAGE_CHANGED), eq(source.status, "active"), eq(handler.status, "active"), sql`${next} <= now()`))
    .orderBy(next);
}

/** Check one page. Returns what to do once the new state is committed. */
async function check(tx: Database, id: string, dispatch: Dispatch) {
  const after: (() => Promise<void>)[] = [];
  // Skip a busy source. The lock and all writes go away together on a crash.
  const [watch] = await due(tx, id).limit(1).for("update", { of: source, skipLocked: true });
  if (!watch) return after;
  const key = { keyPrefix: PAGE_CHANGED, cacheKey: watch.id };
  const row = await tx.query.chatStateCache.findFirst({ where: key });
  if (!row || row.updatedAt.getTime() !== watch.checked.getTime()) return after;
  const state: PageState = JSON.parse(row.value);
  const { pending } = state;
  if (pending) {
    const run = await tx.query.eventHandlerRun.findFirst({ where: { id: pending.runId }, columns: { status: true, outputSummary: true } });
    // Report one change at a time. The outcome decides which version comes next, so the watch stays due until then.
    if (run?.status === "queued" || run?.status === "running") return after;
    delete state.pending;
    // After a failed run the older version stays, so the same change is found again.
    if (run?.status !== "failed") {
      Object.assign(state, pending.version);
      state.silent = watch.handlerType === "agent" && run?.outputSummary === "No output." ? (state.silent ?? 0) + 1 : 0;
      if (state.silent === 10) after.push(() => privateEventNotice(randomUUID(), watch.organizationId, watch, "silent"));
    }
  }
  const url = String(watch.config!.url);
  let page, lastError = null;
  try {
    page = await readPage(url);
    const { version, event } = pageChanges(state, page);
    state.failures = 0;
    if (!event) Object.assign(state, version);
    else {
      const payload = JSON.stringify({ url, title: page.title, checkedAt: new Date(), previousCheckAt: watch.checked, ...event });
      const { runs } = await enqueueEvent({ organizationId: watch.organizationId, sourceId: watch.id, bytes: Buffer.byteLength(payload), tx });
      // A full queue defers the change to the next check. Keep the interval so a saturated team cannot monopolize every tick.
      if (runs.length) {
        state.pending = { runId: runs[0].id, version };
        after.push(() => dispatch(runs, payload));
      }
    }
  } catch (error) {
    if (!(error instanceof EventHandlerConfigError)) throw error;
    lastError = error.message;
    if (++state.failures === 3) after.push(() => privateEventNotice(randomUUID(), watch.organizationId, watch, "page"));
  }
  await tx.update(cache).set({ value: JSON.stringify(state), updatedAt: new Date() }).where(and(eq(cache.keyPrefix, PAGE_CHANGED), eq(cache.cacheKey, watch.id)));
  if (lastError !== watch.lastError) await tx.update(source).set({ lastError }).where(eq(source.id, watch.id));
  return after;
}

/** Four lanes keep slow pages from holding many connections. What the time does not cover stays due for the next tick. */
export async function checkPages(to: RouteHandlerArgs["to"], budgetMs = 20_000, runScript = runEventScript) {
  const watches = await due(db).limit(200);
  const end = Date.now() + budgetMs;
  // The next tick waits for this one, and with it every due task. A script here gets far less time than for a webhook.
  const dispatch: Dispatch = (runs, payload) => dispatchEvents(to, runs, payload, { runScript: input => runScript({ ...input, timeoutMs: 30_000 }) });
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let watch; Date.now() < end && (watch = watches.shift());) {
      const { id } = watch;
      try {
        const after = await transaction(tx => check(tx, id, dispatch), { timeout: 12_000 });
        await Promise.all(after.map(step => step()));
      } catch (error) {
        console.warn("Page check failed", { sourceId: id, error: error instanceof Error ? error.name : "unknown" });
      }
    }
  }));
}
