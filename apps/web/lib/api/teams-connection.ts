import { db, tables, transaction, type Database } from "@waka/db";
import { and, eq, sql } from "drizzle-orm";

import { captureConversion } from "../analytics/server";
import { readTeamsGraphSettings, teamsEnabled, teamsExternalEnabled, teamsOffered } from "../teams-config";
import type { OrgActor } from "./org-context";

const connection = tables.teamsConnection;

// Hold the membership through the write so a concurrent role change cannot slip past the HTTP check.
export async function teamsAdmin(tx: Pick<Database, "select">, actor: OrgActor) {
  const member = tables.member;
  const [row] = await tx.select({ id: member.id }).from(member).where(and(
    eq(member.organizationId, actor.organizationId), eq(member.userId, actor.userId), eq(member.role, "admin"),
  )).for("share");
  return !!row;
}

export async function bindTeams(actor: OrgActor & { tenantId: string }): Promise<"connected" | "conflict" | "forbidden"> {
  if (!await teamsEnabled(actor.organizationId)) return "forbidden";
  const result = await transaction(async tx => {
    if (!await teamsAdmin(tx, actor)) return "forbidden";
    // A new login must never replace an existing team or tenant binding.
    const [created] = await tx.insert(connection).values({
      // The inbound freshness check reads this timestamp without time zone as UTC.
      createdAt: sql`clock_timestamp() AT TIME ZONE 'UTC'`,
      organizationId: actor.organizationId, teamsTenantId: actor.tenantId, createdById: actor.userId,
    }).onConflictDoNothing().returning({ id: connection.id });
    return created ? "connected" : "conflict";
  });
  if (result === "connected") captureConversion("waka_channel_connected", actor.userId, undefined, {
    org_id: actor.organizationId, channel: "teams",
  });
  return result;
}

export async function disconnectTeams(actor: OrgActor, connectionId: string) {
  const result = await transaction(async tx => {
    if (!await teamsAdmin(tx, actor)) return "forbidden";
    const [removed] = await tx.delete(connection).where(and(
      eq(connection.organizationId, actor.organizationId), eq(connection.id, connectionId),
    )).returning({ id: connection.id });
    if (!removed) return "stale";
    await tx.delete(tables.chatStateCache).where(and(
      eq(tables.chatStateCache.keyPrefix, "openwaka:teams-notice:" + actor.organizationId),
      eq(tables.chatStateCache.value, connectionId),
    ));
    await tx.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-draft:" + actor.organizationId));
    await tx.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-upload:" + actor.organizationId));
    await tx.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-history:" + actor.organizationId));
    return "removed";
  });
  if (result === "removed") captureConversion("waka_channel_disconnected", actor.userId, undefined, {
    org_id: actor.organizationId, channel: "teams",
  });
  return result;
}

export async function setTeamsAccess(
  actor: OrgActor, connectionId: string, access: { allowAutoJoin: boolean } | { allowExternalConnections: boolean },
) {
  if (!await teamsEnabled(actor.organizationId)) return "forbidden";
  return transaction(async tx => {
    if (!await teamsAdmin(tx, actor)) return "forbidden";
    const [updated] = await tx.update(connection).set(access).where(and(
      eq(connection.id, connectionId), eq(connection.organizationId, actor.organizationId),
    )).returning({ id: connection.id });
    return updated ? "ok" : "stale";
  });
}

export async function setTeamsFileAccess(
  actor: OrgActor, connectionId: string,
  grant: { tenantId: string; appId: string; revision: Date } | null,
) {
  if (grant && (!await teamsEnabled(actor.organizationId) || readTeamsGraphSettings()?.appId !== grant.appId)) return "forbidden";
  return transaction(async tx => {
    if (!await teamsAdmin(tx, actor)) return "forbidden";
    // Advance even on a repeated disable so an outstanding consent cannot undo it.
    const [row] = await tx.update(connection).set({
      graphFilesAppId: grant?.appId ?? null,
      updatedAt: sql`greatest(now(), ${connection.updatedAt} + interval '1 millisecond')`,
    }).where(and(
      eq(connection.id, connectionId), eq(connection.organizationId, actor.organizationId),
      grant ? eq(connection.teamsTenantId, grant.tenantId) : undefined,
      grant ? eq(connection.updatedAt, grant.revision) : undefined,
    )).returning({ id: connection.id });
    return row ? "ok" : "stale";
  });
}

export async function teamsStatus(organizationId: string, canManage: boolean) {
  const configured = await teamsOffered(organizationId);
  const graph = readTeamsGraphSettings();
  const [row] = await db.select({
    allowAutoJoin: connection.allowAutoJoin, allowExternalConnections: connection.allowExternalConnections, graphFilesAppId: connection.graphFilesAppId, id: connection.id, tenantId: connection.teamsTenantId, createdAt: connection.createdAt,
    createdBy: tables.user.name,
  }).from(connection).leftJoin(tables.user, eq(connection.createdById, tables.user.id))
    .where(eq(connection.organizationId, organizationId));
  return {
    configured, connected: !!row, canManage, allowAutoJoin: row?.allowAutoJoin ?? true,
    externalRooms: configured && await teamsExternalEnabled(organizationId), allowExternalConnections: row?.allowExternalConnections ?? false,
    fileReadConfigured: configured && !!graph,
    fileReadEnabled: !!graph && graph.appId === row?.graphFilesAppId,
    connectedAt: row?.createdAt.toISOString() ?? null,
    connectionId: canManage ? row?.id ?? null : null,
    tenantId: canManage ? row?.tenantId ?? null : null,
    createdBy: canManage ? row?.createdBy ?? null : null,
  };
}
