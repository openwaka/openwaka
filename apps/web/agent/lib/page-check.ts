import { randomUUID } from "node:crypto";
import { db, enqueueEvent, EventHandlerConfigError, PAGE_CHANGED, tables, transaction, type Database } from "@waka/db";
import { and, eq, sql } from "drizzle-orm";
import type { RouteHandlerArgs } from "eve/channels";
import { pageChanges, readPage, type PageState } from "../../lib/page-watch";
import { dispatchEvents, privateEventNotice } from "./event-dispatch";
import { minIntervalMinutesForEnv } from "./reminder-cron";

const { chatStateCache: cache, eventSource: source, eventHandler: handler } = tables;

// The cache timestamp is the last check. Compute the next check from it and the
// interval without reading any page bodies or giving the cache an expiry.
function due(tx: Database, id?: string) {
  const next = sql`${cache.updatedAt} + greatest((${source.appTriggerConfig}->>'everyMinutes')::int, ${minIntervalMinutesForEnv()}) * interval '1 minute'`;
  return tx.select({ id: source.id, organizationId: source.organizationId, config: source.appTriggerConfig,
    lastError: source.lastError, title: handler.title, createdByUserId: handler.createdByUserId, checked: cache.updatedAt })
    .from(source).innerJoin(cache, and(eq(cache.keyPrefix, PAGE_CHANGED), eq(cache.cacheKey, source.id)))
    .innerJoin(handler, eq(handler.sourceId, source.id))
    .where(and(id ? eq(source.id, id) : undefined, eq(source.appTriggerId, PAGE_CHANGED), eq(source.status, "active"), eq(handler.status, "active"), sql`${next} <= now()`))
    .orderBy(next);
}

async function check(tx: Database, id: string) {
  // Skip a busy source. The lock and all writes go away together on a crash.
  const [watch] = await due(tx, id).limit(1).for("update", { of: source, skipLocked: true });
  if (!watch) return;
  const key = { keyPrefix: PAGE_CHANGED, cacheKey: watch.id };
  const row = await tx.query.chatStateCache.findFirst({ where: key });
  if (!row || row.updatedAt.getTime() !== watch.checked.getTime()) return;
  const state: PageState = JSON.parse(row.value);
  const url = String(watch.config!.url);
  const save = async (lastError: string | null, updatedAt: Date) => {
    await tx.update(cache).set({ value: JSON.stringify(state), updatedAt }).where(and(eq(cache.keyPrefix, PAGE_CHANGED), eq(cache.cacheKey, watch.id)));
    if (lastError !== watch.lastError) await tx.update(source).set({ lastError }).where(eq(source.id, watch.id));
  };
  const previous = { lines: state.lines, ids: state.ids };
  let page, diff;
  try {
    page = await readPage(url);
    if (state.pending) {
      const run = await tx.query.eventHandlerRun.findFirst({ where: { id: state.pending.runId }, columns: { status: true, outputSummary: true } });
      if (run?.outputSummary === "No output." && (run.status === "completed" || run.status === "skipped")) {
        state.ignored = [...new Set([...(state.ignored ?? []), ...state.pending.patterns])].slice(-100);
      }
      if (run?.status !== "running" && run?.status !== "queued") delete state.pending;
    }
    diff = pageChanges(state, page);
  } catch (error) {
    if (!(error instanceof EventHandlerConfigError)) throw error;
    state.failures++;
    await save(error.message, new Date());
    if (state.failures === 3) return () => privateEventNotice(randomUUID(), watch.organizationId, watch, "page");
    return;
  }
  state.failures = 0;
  const checkedAt = new Date();
  if (!diff) return save(null, checkedAt);
  const payload = JSON.stringify({ url, title: page.title, checkedAt, previousCheckAt: watch.checked, changes: diff.changes, note: diff.note });
  const result = await enqueueEvent({ organizationId: watch.organizationId, sourceId: watch.id, bytes: Buffer.byteLength(payload), tx });
  if (!result.runs.length) {
    // A full queue defers the change, but the read succeeded. Respect the
    // interval so a saturated team cannot monopolize every tick.
    Object.assign(state, previous);
    return save(null, checkedAt);
  }
  if (diff.patterns.length) state.pending = { runId: result.runs[0].id, patterns: diff.patterns };
  await save(null, checkedAt);
  return (to: RouteHandlerArgs["to"]) => dispatchEvents(to, result.runs, payload);
}

/** Four lanes keep slow pages from holding many connections. What the time does not cover stays due for the next tick. */
export async function checkPages(to: RouteHandlerArgs["to"], budgetMs = 20_000) {
  const watches = await due(db).limit(200);
  const end = Date.now() + budgetMs;
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let watch; Date.now() < end && (watch = watches.shift());) {
      const { id } = watch;
      try {
        const deliver = await transaction(tx => check(tx, id), { timeout: 12_000 });
        if (deliver) await deliver(to);
      } catch (error) {
        console.warn("Page check failed", { sourceId: id, error: error instanceof Error ? error.name : "unknown" });
      }
    }
  }));
}
