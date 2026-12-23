import { OomolProjectClient, oomolProjectConfigFromEnv } from "@waka/connector-client";
import { db, tables, transaction, type SubscriptionAction, type Database } from "@waka/db";
import { and, eq, inArray, isNotNull, or, type SQL } from "drizzle-orm";

export function appProject() {
  const config = oomolProjectConfigFromEnv();
  if (!config) throw new Error("App subscriptions are not configured.");
  return new OomolProjectClient(config);
}

export const syncSubscription: SubscriptionAction = {
  async change(tx, id, action) {
    if (action === "delete") return removeSubscription(tx, id);
    await appProject().setTriggerSubscriptionStatus(id, action, { timeoutMs: 3000 });
  },
  create(input) {
    if (!process.env.OOMOL_WEBHOOK_SECRET?.trim()) throw new Error("Set up the project webhook before resuming.");
    return appProject().createTriggerSubscription(input, undefined, { timeoutMs: 3000 });
  },
  undo: id => removeSubscription(db, id),
};

const { eventSource: source, connection, eventHandler } = tables;

export async function detachAppSources(where: SQL, tx?: Database, reconnect = false): Promise<void> {
  if (!tx) return transaction(inner => detachAppSources(where, inner, reconnect));
  const rows = await tx.select({ id: source.id, subscription: source.appSubscriptionId }).from(source)
    .where(and(where, eq(source.kind, "app"), or(isNotNull(source.appSubscriptionId), isNotNull(source.connectionId)))).for("update");
  if (!rows.length) return;
  // Bound network work under the transaction deadline even for accounts with many subscriptions.
  await Promise.all(rows.map(({ subscription }, index) => subscription && removeSubscription(tx, subscription, index >= 5)));
  const ids = rows.map(row => row.id);
  await tx.update(source).set({
    status: "paused", appSubscriptionId: null, ...(!reconnect && { connectionId: null }),
    lastError: reconnect ? "The account was reconnected. Resume to continue."
      : "The account was disconnected or the creator left the team. Create a new app trigger.",
  }).where(inArray(source.id, ids));
  await tx.update(eventHandler).set({ status: "paused" }).where(inArray(eventHandler.sourceId, ids));
}

export async function detachMemberApps(member: { organizationId: string; id: string; userId: string }, tx?: Database): Promise<void> {
  if (!tx) return transaction(inner => detachMemberApps(member, inner));
  const owned = tx.select({ id: connection.id }).from(connection).where(eq(connection.ownerMemberId, member.id));
  await detachAppSources(and(eq(source.organizationId, member.organizationId),
    or(eq(source.createdByUserId, member.userId), inArray(source.connectionId, owned)))!, tx);
}

const pendingDeletion = "app-subscription-delete";

/** Queue failed cleanups in the same transaction that removes the local binding. */
async function removeSubscription(tx: Database, id: string, defer = false) {
  const config = oomolProjectConfigFromEnv();
  if (config && !defer) {
    try {
      await new OomolProjectClient(config).deleteTriggerSubscription(id, { timeoutMs: 1500 });
      return;
    } catch {
      // The reminder tick retries by ID, including after account and team deletion.
    }
  }
  await tx.insert(tables.chatStateCache).values({ keyPrefix: pendingDeletion, cacheKey: id,
    value: config?.projectId ?? process.env.OOMOL_PROJECT_ID?.trim() ?? "" }).onConflictDoNothing();
}

export async function retrySubscriptionDeletions() {
  const config = oomolProjectConfigFromEnv();
  if (!config) return;
  const project = new OomolProjectClient(config);
  const cache = tables.chatStateCache;
  const rows = await db.query.chatStateCache.findMany({
    where: { keyPrefix: pendingDeletion, value: { in: [project.projectId, ""] } }, columns: { cacheKey: true },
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
