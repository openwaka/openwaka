import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import { callSlackApi } from "eve/channels/slack";

import { slackAudience } from "@/agent/lib/slack-channel-meta";
import { json, requireOrgAdmin } from "@/lib/api/org-context";
import { isSlackExternalPermissionsEnabled } from "@/lib/feature-flags";
import {
  DEFAULT_SLACK_CHANNEL_POLICY, normalizeSlackChannelPolicy, slackChannelPatchSchema, type SlackChannelPolicyValue,
} from "@/lib/slack-channel-policy";
import { invalidateSlackConnections, slackConnectionForTeam } from "@/lib/slack-connection";

type Params = { params: Promise<{ orgId: string }> };

async function admin(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (!await isSlackExternalPermissionsEnabled({ team: { id: orgId } })) return json({ error: "not_found" }, 404);
  return ctx.actor;
}

async function joinedChannels(botToken: string) {
  const channels = new Map<string, { id: string; name: string; isPrivate: boolean; isExternal: boolean }>();
  const seen = new Set<string>();
  let cursor = "";
  do {
    seen.add(cursor);
    const page = await callSlackApi({
      botToken, operation: "conversations.list",
      body: { types: "public_channel,private_channel", exclude_archived: true, limit: 200, cursor },
    });
    if (!page.ok || !Array.isArray(page.channels)) throw new Error("Slack channel list unavailable");
    for (const channel of page.channels) {
      const id = channel?.id;
      if (channel?.is_member !== true || channel.is_archived || typeof id !== "string" || !/^[CG][A-Z0-9]+$/.test(id)) continue;
      channels.set(id, {
        id, name: channel.name || id, isPrivate: channel.is_private === true, isExternal: slackAudience(channel, id) === "external",
      });
    }
    const next = (page.response_metadata as { next_cursor?: unknown } | undefined)?.next_cursor;
    cursor = typeof next === "string" ? next : "";
  } while (cursor && !seen.has(cursor) && seen.size < 10);
  return [...channels.values()].sort((a, b) => Number(b.isExternal) - Number(a.isExternal) || a.name.localeCompare(b.name));
}

export async function GET(request: Request, params: Params) {
  const actor = await admin(request, params);
  if (actor instanceof Response) return actor;
  const { organizationId } = actor;
  const row = await db.query.slackConnection.findFirst({ where: { organizationId }, columns: { slackTeamId: true } });
  const connection = await slackConnectionForTeam(row?.slackTeamId, true);
  if (connection?.organizationId !== organizationId) return json({ error: "slack_not_connected" }, 404);
  const { slackTeamId, slackTeamName, allowExternalChannels } = connection;
  const joined = await joinedChannels(connection.botToken).catch(() => null);
  if (!joined) return json({ error: "slack_channels_unavailable" }, 502);
  const rows = await db.query.slackChannelPolicy.findMany({ where: { organizationId, slackTeamId } });
  const policies = new Map(rows.map(row => [row.slackChannelId, normalizeSlackChannelPolicy(row)]));
  return json({
    workspaceName: slackTeamName, slackTeamId, allowExternalChannels,
    channels: joined.map(channel => ({ ...channel, policy: policies.get(channel.id) ?? DEFAULT_SLACK_CHANNEL_POLICY })),
  });
}

export async function PATCH(request: Request, params: Params) {
  const actor = await admin(request, params);
  if (actor instanceof Response) return actor;
  const parsed = slackChannelPatchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_request" }, 400);
  const { organizationId, userId } = actor;
  const { allowExternalChannels, updates = [] } = parsed.data;
  const result = await db.transaction(async tx => {
    // Serialize with disconnect so a late update cannot leave orphaned policies.
    const connection = tables.slackConnection;
    const [row] = await tx.select({ slackTeamId: connection.slackTeamId, allow: connection.allowExternalChannels })
      .from(connection).where(eq(connection.organizationId, organizationId)).for("update");
    if (!row) return null;
    if (allowExternalChannels !== undefined && allowExternalChannels !== row.allow) {
      await tx.update(connection).set({ allowExternalChannels, updatedAt: connection.updatedAt })
        .where(eq(connection.organizationId, organizationId));
    }
    const table = tables.slackChannelPolicy;
    const policies: Record<string, SlackChannelPolicyValue> = {};
    for (const update of updates) {
      const policy = normalizeSlackChannelPolicy(update);
      const set = { ...policy, updatedByUserId: userId, slackTeamId: row.slackTeamId };
      await tx.insert(table).values({ ...set, organizationId, slackChannelId: update.channelId })
        .onConflictDoUpdate({ target: [table.organizationId, table.slackChannelId], set });
      policies[update.channelId] = policy;
    }
    return { allowExternalChannels: allowExternalChannels ?? row.allow, policies };
  });
  if (!result) return json({ error: "slack_not_connected" }, 404);
  invalidateSlackConnections();
  return json(result);
}
