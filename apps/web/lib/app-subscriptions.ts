import { randomUUID } from "node:crypto";

import { OomolConnectorError, OomolProjectClient, oomolProjectConfigFromEnv } from "@waka/connector-client";
import { db, deleteJobConversations, deleteTaskDiscussions, ensureMainChat, lockDepartingMembers, GOOGLE_COMMENTS, PAGE_CHANGED, RECONNECT_PAUSE, tables, transaction, type SubscriptionAction, type SubscriptionCreation, type Database } from "@waka/db";
import { and, eq, inArray, isNotNull, isNull, ne, or, type SQL } from "drizzle-orm";

export function appProject() {
  const config = oomolProjectConfigFromEnv();
  if (!config) throw new Error("App subscriptions are not configured.");
  return new OomolProjectClient(config);
}

/** Whether this deployment can watch connected apps for events. */
export function appEventsAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.OOMOL_WEBHOOK_SECRET?.trim() && oomolProjectConfigFromEnv(env));
}

export function createSubscription(input: SubscriptionCreation["input"], timeoutMs?: number): SubscriptionCreation {
  const idempotencyKey = randomUUID();
  return { input, idempotencyKey, result: appProject().createTriggerSubscription(input, idempotencyKey, { timeoutMs }) };
}

export const syncSubscription: SubscriptionAction = {
  async readPage(url) {
    const { pageBaseline } = await import("./page-watch");
    return pageBaseline(url);
  },
  async change(tx, id, action) {
    if (action === "delete") return removeSubscriptions(tx, [id]);
    await appProject().setTriggerSubscriptionStatus(id, action, { timeoutMs: 3000 });
  },
  create(input) {
    if (!process.env.OOMOL_WEBHOOK_SECRET?.trim()) throw new Error("Set up the project webhook before resuming.");
    return createSubscription(input, 3000);
  },
  async undo({ input, idempotencyKey, result }) {
    let id;
    try {
      ({ id } = await result);
    } catch (error) {
      const refused = error instanceof OomolConnectorError && error.status < 500 && error.status !== 408;
      if (!refused) await db.insert(tables.chatStateCache).values({
        keyPrefix: lostCreation, cacheKey: idempotencyKey, value: JSON.stringify({ projectId: appProject().projectId, input }),
        expiresAt: new Date(Date.now() + 7 * 86_400_000),
      });
      return;
    }
    await removeSubscriptions(db, [id]);
  },
};

const { eventSource: source, connection, eventHandler } = tables;

export async function detachAppSources(where: SQL, tx?: Database, reconnect = false): Promise<void> {
  if (!tx) return transaction(inner => detachAppSources(where, inner, reconnect));
  if (!reconnect) {
    const watches = await tx.delete(source).where(and(where, eq(source.appTriggerId, PAGE_CHANGED))).returning({ id: source.id });
    const cache = tables.chatStateCache;
    if (watches.length) await tx.delete(cache).where(and(inArray(cache.keyPrefix, [PAGE_CHANGED, "event-source"]),
      inArray(cache.cacheKey, watches.map(watch => watch.id))));
  }
  // The comment switch has no subscription. It stays on through a reconnect and goes with the account or its owner.
  if (!reconnect) await tx.delete(source).where(and(where, eq(source.appTriggerId, GOOGLE_COMMENTS)));
  const rows = await tx.select({ id: source.id, subscription: source.appSubscriptionId }).from(source)
    .where(and(where, eq(source.kind, "app"), ne(source.appTriggerId, GOOGLE_COMMENTS), or(isNotNull(source.appSubscriptionId), isNotNull(source.connectionId)))).for("update");
  if (!rows.length) return;
  await removeSubscriptions(tx, rows.flatMap(row => row.subscription ? [row.subscription] : []));
  const ids = rows.map(row => row.id);
  await tx.update(source).set({
    status: "paused", appSubscriptionId: null, ...(!reconnect && { connectionId: null }),
    lastError: reconnect ? "The account was reconnected. Resume to continue."
      : "The account was disconnected or the creator left the team. Create a new app trigger.",
  }).where(inArray(source.id, ids));
  if (reconnect) await tx.update(eventHandler).set({ consecutiveFailures: RECONNECT_PAUSE })
    .where(and(inArray(eventHandler.sourceId, ids), eq(eventHandler.status, "active"), isNull(eventHandler.reminderId)));
  await tx.update(eventHandler).set({ status: "paused" }).where(inArray(eventHandler.sourceId, ids));
}

/** Pass the transaction that removes the members, and their conversations about jobs go too. Account deletion deletes those itself. */
export async function detachMemberApps(organizationId: string, members: { id: string; userId: string }[], tx?: Database): Promise<void> {
  if (!tx) return transaction(inner => detachSourcesOf(organizationId, members, inner));
  await lockDepartingMembers(tx, members.map(member => member.id));
  await detachSourcesOf(organizationId, members, tx);
  for (const { id } of members) {
    await deleteTaskDiscussions(tx, organizationId, id);
    await deleteJobConversations(tx, organizationId, id);
    await ensureMainChat(organizationId, id, tx);
  }
}

async function detachSourcesOf(organizationId: string, members: { id: string; userId: string }[], tx: Database) {
  const owned = tx.select({ id: connection.id }).from(connection).where(inArray(connection.ownerMemberId, members.map(m => m.id)));
  await detachAppSources(and(eq(source.organizationId, organizationId),
    or(inArray(source.createdByUserId, members.map(m => m.userId)), inArray(source.connectionId, owned)))!, tx);
}

const pendingDeletion = "app-subscription-delete";
const lostCreation = "app-subscription-lost";

/** Queue failed cleanups in the same transaction that removes the local binding. */
async function removeSubscriptions(tx: Database, ids: string[]) {
  const config = oomolProjectConfigFromEnv();
  const pending = new Set(ids);
  if (config) {
    // Bound network work under the transaction deadline even for large purges.
    const project = new OomolProjectClient(config);
    await Promise.all(ids.slice(0, 5).map(async id => {
      try {
        await project.deleteTriggerSubscription(id, { timeoutMs: 1500 });
        pending.delete(id);
      } catch {
        // The reminder tick retries by ID, including after account and team deletion.
      }
    }));
  }
  if (!pending.size) return;
  const value = config?.projectId ?? process.env.OOMOL_PROJECT_ID?.trim() ?? "";
  await tx.insert(tables.chatStateCache).values([...pending].map(cacheKey => ({
    keyPrefix: pendingDeletion, cacheKey, value,
  }))).onConflictDoNothing();
}

/** Repeating a request with its key returns the original subscription, which bills for events until it is deleted. */
async function deleteLostCreations(project: OomolProjectClient) {
  const cache = tables.chatStateCache;
  const rows = await db.query.chatStateCache.findMany({ where: { keyPrefix: lostCreation }, orderBy: { updatedAt: "asc" }, limit: 5 });
  await Promise.all(rows.map(async ({ cacheKey, value, expiresAt }) => {
    const match = and(eq(cache.keyPrefix, lostCreation), eq(cache.cacheKey, cacheKey));
    const { projectId, input } = JSON.parse(value) as { projectId: string; input: SubscriptionCreation["input"] };
    try {
      if (projectId !== project.projectId) throw new Error("Created by another project.");
      const { id } = await project.createTriggerSubscription(input, cacheKey, { timeoutMs: 10_000 });
      if (!await db.$count(source, eq(source.appSubscriptionId, id))) await project.deleteTriggerSubscription(id, { timeoutMs: 3000 });
      await db.delete(cache).where(match);
    } catch {
      if (expiresAt! > new Date()) await db.update(cache).set({ updatedAt: new Date() }).where(match);
      else {
        console.error("Gave up deleting an app subscription with idempotency key " + cacheKey);
        await db.delete(cache).where(match);
      }
    }
  }));
}

export async function retrySubscriptionDeletions() {
  const config = oomolProjectConfigFromEnv();
  if (!config) return;
  const project = new OomolProjectClient(config);
  await deleteLostCreations(project);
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
