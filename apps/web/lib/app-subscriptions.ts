import { OomolProjectClient, oomolProjectConfigFromEnv } from "@waka/connector-client";
import { db, tables, type Database } from "@waka/db";
import { and, eq, inArray, isNotNull, or, type SQL } from "drizzle-orm";

export function appProject() {
  const config = oomolProjectConfigFromEnv();
  if (!config) throw new Error("App subscriptions are not configured.");
  return new OomolProjectClient(config);
}

export async function syncSubscription(id: string, action: "delete" | "paused" | "active") {
  const project = appProject();
  const options = { timeoutMs: 3000 };
  if (action === "delete") await project.deleteTriggerSubscription(id, options);
  else await project.setTriggerSubscriptionStatus(id, action, options);
}

const { eventSource: source, connection } = tables;

/** Remove the billed subscription before losing the local identity needed to remove it. */
export async function detachAppSources(where: SQL, tx: Database = db) {
  const rows = await tx.select({ id: source.id, subscription: source.appSubscriptionId }).from(source)
    .where(and(where, isNotNull(source.appSubscriptionId))).for("update");
  for (const row of rows) {
    await syncSubscription(row.subscription!, "delete");
    await tx.update(source).set({
      status: "paused", appSubscriptionId: null, connectionId: null,
      lastError: "The account was disconnected or the creator left the team. Create a new app trigger.",
    }).where(eq(source.id, row.id));
  }
}

export async function detachMemberApps(member: { organizationId: string; id: string; userId: string }, tx: Database = db) {
  const owned = tx.select({ id: connection.id }).from(connection).where(eq(connection.ownerMemberId, member.id));
  await detachAppSources(and(eq(source.organizationId, member.organizationId),
    or(eq(source.createdByUserId, member.userId), inArray(source.connectionId, owned)))!, tx);
}

const pendingDeletion = "app-subscription-delete";

/** If rollback itself fails, keep just the remote identity until DELETE succeeds or returns 404. */
export async function undoSubscription(project: OomolProjectClient, id: string) {
  try {
    await project.deleteTriggerSubscription(id, { timeoutMs: 3000 });
  } catch {
    await db.insert(tables.chatStateCache).values({ keyPrefix: pendingDeletion, cacheKey: id, value: project.projectId })
      .onConflictDoNothing();
  }
}

export async function retrySubscriptionDeletions() {
  const config = oomolProjectConfigFromEnv();
  if (!config) return;
  const project = new OomolProjectClient(config);
  const cache = tables.chatStateCache;
  const rows = await db.query.chatStateCache.findMany({
    where: { keyPrefix: pendingDeletion, value: project.projectId }, columns: { cacheKey: true },
    orderBy: { updatedAt: "asc" }, limit: 5,
  });
  await Promise.all(rows.map(async ({ cacheKey }) => {
    const match = and(eq(cache.keyPrefix, pendingDeletion), eq(cache.cacheKey, cacheKey));
    try {
      await project.deleteTriggerSubscription(cacheKey, { timeoutMs: 3000 });
      await db.delete(cache).where(match);
    } catch {
      await db.update(cache).set({ updatedAt: new Date() }).where(match);
    }
  }));
}
