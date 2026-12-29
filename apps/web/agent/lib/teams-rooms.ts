import { db, tables, transaction } from "@waka/db";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { teamsAdmin } from "../../lib/api/teams-connection";
import type { OrgActor } from "../../lib/api/org-context";
import { paidModelsLocked, requiresPaidModel } from "../../lib/model-access";
import { isAllowedModelId, upgradeRetiredModelId } from "../../lib/model-catalog";
import { usesModelEndpoint } from "../../lib/model-endpoint";
import { readTeamsSettings } from "../../lib/teams-config";
import { installedTeamsHandle, validService } from "./teams-directory";

const room = tables.teamsRoom;
const connection = tables.teamsConnection;
const id = z.string().min(1);

/** Teams has no way to list the teams and group chats a bot is in, so remember each one from a verified activity. */
export async function rememberTeamsRoom(connectionId: string, conversationId: string, raw: unknown, scope: "channel" | "groupChat" = "channel") {
  const teamId = scope === "groupChat" ? null
    : z.object({ channelData: z.object({ team: z.object({ id }) }) }).safeParse(raw).data?.channelData.team.id;
  if (teamId !== undefined) await db.insert(room).values({ connectionId, conversationId, teamId }).onConflictDoNothing();
}

const lifecycle = z.object({
  type: z.enum(["conversationUpdate", "installationUpdate"]), channelId: z.literal("msteams"), action: z.string().optional(),
  recipient: z.object({ id }),
  conversation: z.object({ id, conversationType: z.string().optional() }),
  channelData: z.object({
    tenant: z.object({ id }), eventType: z.string().optional(), team: z.object({ id }).optional(), channel: z.object({ id }).optional(),
  }),
  membersAdded: z.array(z.object({ id: z.string() })).optional(),
  membersRemoved: z.array(z.object({ id: z.string() })).optional(),
});

/** Follow Waka being added to or removed from a Teams team or group chat, and channels being deleted. */
export async function trackTeamsRooms(raw: unknown) {
  const event = lifecycle.safeParse(raw).data;
  if (!event) return;
  const { channelData: data, recipient, conversation } = event;
  const { team } = data;
  if (!team && conversation.conversationType !== "groupChat") return;
  const link = await db.query.teamsConnection.findFirst({ where: { teamsTenantId: data.tenant.id }, columns: { id: true, botId: true } });
  if (!link || (link.botId && link.botId !== recipient.id)) return;
  const includesWaka = (people?: { id: string }[]) => people?.some(person => person.id === recipient.id);
  if (includesWaka(event.membersRemoved) || (event.type === "installationUpdate" && event.action?.startsWith("remove"))) {
    await db.delete(room).where(and(eq(room.connectionId, link.id), team ? eq(room.teamId, team.id) : eq(room.conversationId, conversation.id)));
  } else if (data.eventType === "channelDeleted" && data.channel) {
    await db.delete(room).where(and(eq(room.connectionId, link.id), eq(room.conversationId, data.channel.id)));
  } else if (includesWaka(event.membersAdded) || (event.type === "installationUpdate" && event.action?.startsWith("add"))) {
    // A Teams team and its General channel share one ID.
    await rememberTeamsRoom(link.id, team?.id ?? conversation.id, raw, team ? "channel" : "groupChat");
  }
}

export type TeamsChannelRoom = { id: string; name: string; teamId: string; teamName: string; defaultModel: string | null };

const team = z.object({ name: id, aadGroupId: z.string().nullish() });
const channels = z.object({ conversations: z.array(z.object({ id, name: z.string().nullish(), type: z.string().nullish() })) });

/**
 * Every channel Teams lists for the teams Waka was added to, with names read from Teams now. Private channels are not listed.
 */
export async function teamsChannelRooms(organizationId: string, signal: AbortSignal, locked?: boolean): Promise<TeamsChannelRoom[]> {
  const { rows, teams } = await listTeams(organizationId, signal);
  const models = (locked ?? await paidModelsLocked(organizationId)) ? null
    : new Map(rows.map(row => [row.conversationId, upgradeRetiredModelId(row.defaultModel, process.env)]));
  return teams.flatMap(({ key, name, conversations }) => conversations.map(channel => ({
    id: channel.id, name: channel.name, teamId: key, teamName: name, defaultModel: models?.get(channel.id) ?? null,
  }))).sort((a, b) => a.teamName.localeCompare(b.teamName) || a.name.localeCompare(b.name));
}

/** The Teams teams Waka was added to and their channels, read from Teams now. A team Waka has left is skipped. */
export async function listTeams(organizationId: string, signal: AbortSignal, teamId?: string) {
  const settings = readTeamsSettings();
  const link = await db.query.teamsConnection.findFirst({ where: { organizationId }, with: { rooms: true } });
  const rows = link?.rooms.filter(row => row.teamId && (!teamId || row.teamId === teamId)) ?? [];
  if (!settings || !link?.botId || !validService(link.serviceUrl) || !rows.length) return { rows, teams: [] };
  const handle = installedTeamsHandle(settings, {
    tenantId: link.teamsTenantId, serviceUrl: link.serviceUrl, bot: { id: link.botId },
    // Eve requires a conversation for every request. These reads name their own paths.
    conversationType: "channel", conversationId: rows[0]!.conversationId,
  }, signal);
  async function read<T extends z.ZodType>(path: string, schema: T) {
    const response = await handle.request(path, undefined!, { method: "GET" });
    // Waka may have left the team while its connection was unavailable.
    if (response.status === 403 || response.status === 404) return;
    if (!response.ok) throw new Error("teams_channels_unavailable");
    return schema.parse(response.body);
  }
  const teams = await Promise.all([...new Set(rows.map(row => row.teamId!))].map(async key => {
    const path = "/v3/teams/" + encodeURIComponent(key);
    const [details, list] = await Promise.all([read(path, team), read(path + "/conversations", channels)]);
    if (!details || !list) return [];
    // Teams leaves the General channel unnamed.
    const conversations = list.conversations.map(channel => ({
      id: channel.id, type: channel.type?.toLowerCase(), name: channel.name?.trim() || "General",
    }));
    return [{ key, name: details.name, groupId: details.aadGroupId, conversations }];
  }));
  return { rows, teams: teams.flat() };
}

/** Callers verify that Waka can see the channel. Returns "stale" when the installation changed meanwhile. */
export async function saveTeamsChannelModel(actor: OrgActor, target: { connectionId: string; channelId: string; teamId: string; defaultModel: string | null }) {
  const { connectionId, channelId, teamId, defaultModel } = target;
  if (usesModelEndpoint(process.env) || (defaultModel !== null && !isAllowedModelId(defaultModel, process.env))) throw new Error("Invalid channel model.");
  if (requiresPaidModel(defaultModel) && await paidModelsLocked(actor.organizationId)) return "paid_plan_required";
  const result = await transaction(async tx => {
    if (!await teamsAdmin(tx, actor)) return "forbidden";
    const [link] = await tx.select({ id: connection.id }).from(connection)
      .where(and(eq(connection.id, connectionId), eq(connection.organizationId, actor.organizationId))).for("update");
    if (!link) return "stale";
    const [saved] = await tx.select({ defaultModel: room.defaultModel }).from(room)
      .where(and(eq(room.connectionId, connectionId), eq(room.conversationId, channelId)));
    if ((saved?.defaultModel ?? null) === defaultModel) return "unchanged";
    await tx.insert(room).values({ connectionId, conversationId: channelId, teamId, defaultModel })
      .onConflictDoUpdate({ target: [room.connectionId, room.conversationId], set: { defaultModel } });
    return "changed";
  });
  if (result === "changed") captureProductEvent("waka_preference_changed", { orgId: actor.organizationId, userId: actor.userId, source: actor.source },
    { scope: "channel", setting_class: "channelModel" });
  return result;
}
