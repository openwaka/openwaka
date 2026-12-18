import { createHash, randomInt } from "node:crypto";
import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";

import { db, hasDatabaseError, transaction, type Database } from "./client";
import { member, teamsAutoJoinBlock, teamsBindCode, teamsChannelPolicy, teamsConnection } from "./schema";

export const TEAMS_BIND_TTL_MS = 10 * 60_000;
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const hash = (code: string) => createHash("sha256").update(code.trim().toUpperCase()).digest("hex");

export function teamsBindCodeIn(text: string) {
  return text.length <= 120 ? text.match(/\bTEAMS(?:-[A-Z0-9]{4}){4}\b/i)?.[0].toUpperCase() : undefined;
}

export function validTeamsServiceUrl(value: string) {
  const url = URL.parse(value);
  return !!url && url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash && !url.port &&
    (url.hostname.endsWith(".botframework.com") || ["smba.trafficmanager.net", "smba.infra.gcc.teams.microsoft.com", "smba.infra.gov.teams.microsoft.us", "smba.infra.dod.teams.microsoft.us"].includes(url.hostname));
}

async function admin(tx: Database, organizationId: string, createdById: string) {
  const [row] = await tx.select({ id: member.id }).from(member).where(and(
    eq(member.organizationId, organizationId), eq(member.userId, createdById), inArray(member.role, ["admin", "owner"]),
  )).for("share");
  return row;
}

export async function startTeamsBinding(organizationId: string, createdById: string, now = new Date()) {
  const group = () => Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join("");
  const code = ["TEAMS", group(), group(), group(), group()].join("-");
  const expiresAt = new Date(now.getTime() + TEAMS_BIND_TTL_MS);
  return transaction(async tx => {
    if (!await admin(tx, organizationId, createdById)) throw new Error("teams_admin_required");
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"teams-bind:" + organizationId}, 0))`);
    await tx.delete(teamsBindCode).where(eq(teamsBindCode.organizationId, organizationId));
    await tx.insert(teamsBindCode).values({ organizationId, createdById, codeHash: hash(code), expiresAt });
    return { code, expiresAt };
  });
}

type Tenant = Pick<typeof teamsConnection.$inferInsert, "teamsTenantId" | "tenantName" | "serviceUrl" | "botId">;

/** Refresh this installation only. Moving either end of a connection requires an explicit disconnect. */
export async function consumeTeamsBindCode({ code, ...tenant }: Tenant & { code: string }) {
  if (!validTeamsServiceUrl(tenant.serviceUrl) || !tenant.teamsTenantId.trim()) return null;
  try {
    return await transaction(async tx => {
      const [claim] = await tx.update(teamsBindCode).set({ consumedAt: sql`clock_timestamp()` }).where(and(
        eq(teamsBindCode.codeHash, hash(code)), isNull(teamsBindCode.consumedAt), gt(teamsBindCode.expiresAt, sql`clock_timestamp()`),
      )).returning();
      if (!claim || !await admin(tx, claim.organizationId, claim.createdById)) return null;
      const { organizationId, createdById } = claim;
      const [connection] = await tx.insert(teamsConnection).values({ ...tenant, organizationId, createdById }).onConflictDoUpdate({
        target: teamsConnection.organizationId, set: { ...tenant, createdById },
        setWhere: eq(teamsConnection.teamsTenantId, tenant.teamsTenantId),
      }).returning();
      return connection ?? null;
    });
  } catch (error) {
    if (hasDatabaseError(error, "23505")) return null;
    throw error;
  }
}

// The provider's conversation reference must survive a disconnect for memory erasure. Never split opaque Teams IDs on ':'.
export type TeamsThread = {
  connectionId: string; tenantId: string; conversationId: string; userId: string;
  conversationType: "personal" | "groupChat" | "channel"; replyToActivityId?: string;
  teamId?: string; channelId?: string; aadObjectId?: string;
};

export function teamsThreadTarget(channelId: string): TeamsThread {
  const ref = JSON.parse(channelId);
  if (![ref?.connectionId, ref?.tenantId, ref?.conversationId, ref?.userId].every(v => typeof v === "string" && v) ||
      !["personal", "groupChat", "channel"].includes(ref.conversationType) ||
      (ref.conversationType !== "personal" && (typeof ref.replyToActivityId !== "string" || !ref.replyToActivityId))) {
    throw new Error("teams_thread_unavailable");
  }
  return ref;
}

export async function blockTeamsAutoJoin(organizationId: string, teamsTenantId: string, teamsUserId: string, tx: Database = db) {
  await tx.insert(teamsAutoJoinBlock).values({ organizationId, teamsTenantId, teamsUserId }).onConflictDoNothing();
}

export function teamsThreadCacheKey(organizationId: string, connectionId: string, thread: Pick<TeamsThread, "conversationId" | "replyToActivityId">) {
  return organizationId + ":" + JSON.stringify([connectionId, thread.conversationId, thread.replyToActivityId]);
}

export async function removeTeamsMemberState(tx: Database, organizationId: string, memberId: string) {
  const chats = await tx.query.chat.findMany({
    where: { organizationId, platform: "teams", threadRootId: memberId }, columns: { channelId: true },
  });
  const refs = chats.map(chat => teamsThreadTarget(chat.channelId));
  if (refs.length) {
    await tx.insert(teamsAutoJoinBlock).values(refs.map(ref => ({
      organizationId, teamsTenantId: ref.tenantId, teamsUserId: ref.userId,
    }))).onConflictDoNothing();
    const keys = refs.map(ref => teamsThreadCacheKey(organizationId, ref.connectionId, ref));
    await tx.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = 'openwaka:teams-thread'
      AND cache_key IN (${sql.join(keys.map(key => sql`${key}`), sql`, `)})`);
  }
  await tx.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix IN ('openwaka:teams-review', 'openwaka:teams-stage')
    AND starts_with(cache_key, ${organizationId + ":" + memberId + ":"})`);
}

export async function clearTeamsState(tx: Database, organizationId: string) {
  const prefix = organizationId + ":";
  await tx.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix LIKE 'openwaka:teams-%' AND starts_with(cache_key, ${prefix})`);
  await tx.execute(sql`DELETE FROM chat_state_lists WHERE key_prefix LIKE 'openwaka:teams-%' AND starts_with(list_key, ${prefix})`);
  for (const table of ["chat_state_locks", "chat_state_queues", "chat_state_subscriptions"]) {
    await tx.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE key_prefix LIKE 'openwaka:teams-%' AND starts_with(thread_id, ${prefix})`);
  }
}

export async function disconnectTeams(organizationId: string) {
  return transaction(async tx => {
    await tx.delete(teamsBindCode).where(eq(teamsBindCode.organizationId, organizationId));
    const [disconnected] = await tx.delete(teamsConnection).where(eq(teamsConnection.organizationId, organizationId)).returning();
    await tx.delete(teamsChannelPolicy).where(eq(teamsChannelPolicy.organizationId, organizationId));
    await clearTeamsState(tx, organizationId);
    return disconnected ?? null;
  });
}
