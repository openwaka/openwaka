import { db, tables } from "@waka/db";
import { and, eq, sql } from "drizzle-orm";

// Interactive messages need not create a charge row. Keep only the last timestamp, never the message.
export async function recordWorkspaceActivity(orgId: string, now: Date) {
  const cache = tables.chatStateCache;
  const state = tables.proactiveRoutineState;
  const values = { updatedAt: now, expiresAt: new Date(now.getTime() + 85 * 86_400_000) };
  await db.insert(cache).values({ keyPrefix: "openwaka:activity", cacheKey: orgId, value: "", ...values })
    .onConflictDoUpdate({ target: [cache.keyPrefix, cache.cacheKey], set: values, setWhere: sql`${cache.updatedAt} < ${now}` });
  await db.update(state).set({ status: "active", pauseReason: null, nextRunAt: null, updatedAt: now })
    .where(and(eq(state.organizationId, orgId), eq(state.status, "auto_paused"), eq(state.pauseReason, "free_84d_quiet")));
}
