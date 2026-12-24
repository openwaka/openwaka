import { db, openChannelSecret } from "@waka/db";
import { z } from "zod";

import { json, requireOrgAdmin } from "@/lib/api/org-context";
import { joinPublicSlackChannels, publicChannelId, publicSlackChannels } from "@/lib/api/slack-channel-join";
import type { SlackChannels, SlackJoin } from "@waka/protocol/api";

type Params = { params: Promise<{ orgId: string }> };
const selection = z.object({
  channelIds: z.array(z.string().regex(publicChannelId)).min(1).max(50).refine(ids => new Set(ids).size === ids.length),
});

async function admin(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const row = await db.query.slackConnection.findFirst({ where: { organizationId: orgId } });
  if (!row) return json({ error: "slack_not_connected" }, 404);
  return {
    orgId, userId: ctx.actor.userId, workspaceName: row.slackTeamName,
    botToken: openChannelSecret(row.botTokenSealed),
    installUrl: `/api/orgs/${encodeURIComponent(orgId)}/channels/slack/install?reconnect=1`,
  };
}

export async function GET(request: Request, params: Params) {
  const actor = await admin(request, params);
  if (actor instanceof Response) return actor;
  const { workspaceName, installUrl, botToken } = actor;
  const list = await publicSlackChannels(botToken).catch(() => null);
  if (!list) return json({ error: "slack_channels_unavailable" }, 502);
  const channels = { workspaceName, installUrl, channels: list.channels, missingScope: list.missingScope };
  return json(channels satisfies SlackChannels);
}

export async function POST(request: Request, params: Params) {
  const actor = await admin(request, params);
  if (actor instanceof Response) return actor;
  const parsed = selection.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_channels" }, 400);

  const { botToken, installUrl, orgId, userId } = actor;
  const result = await joinPublicSlackChannels({ orgId, userId, botToken }, parsed.data.channelIds);
  if (!result) return json({ error: "slack_channels_unavailable" }, 502);
  const joined = { ...result, ...(result.missingScope && { installUrl }) };
  return json(joined satisfies SlackJoin);
}
