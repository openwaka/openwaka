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
