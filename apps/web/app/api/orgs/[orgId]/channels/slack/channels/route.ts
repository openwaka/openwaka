import { db } from "@waka/db";

import { json, requireOrgAdmin } from "@/lib/api/org-context";
import { isSlackExternalPermissionsEnabled } from "@/lib/feature-flags";
import {
  DEFAULT_SLACK_CHANNEL_POLICY, normalizeSlackChannelPolicy, saveSlackChannelPolicies, slackChannelPatchSchema,
} from "@/lib/slack-channel-policy";
import { joinedSlackChannels } from "@/lib/slack-joined-channels";
import { invalidateSlackConnections, slackConnectionForTeam } from "@/lib/slack-connection";

type Params = { params: Promise<{ orgId: string }> };

async function admin(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (!await isSlackExternalPermissionsEnabled({ team: { id: orgId } })) return json({ error: "not_found" }, 404);
  return ctx.actor;
}

export async function GET(request: Request, params: Params) {
  const actor = await admin(request, params);
  if (actor instanceof Response) return actor;
  const { organizationId } = actor;
  const row = await db.query.slackConnection.findFirst({ where: { organizationId }, columns: { slackTeamId: true } });
  const connection = await slackConnectionForTeam(row?.slackTeamId, true);
  if (connection?.organizationId !== organizationId) return json({ error: "slack_not_connected" }, 404);
  const { slackTeamId, slackTeamName, allowExternalChannels } = connection;
  const joined = await joinedSlackChannels(connection.botToken).catch(() => null);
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
  const result = await saveSlackChannelPolicies(organizationId, userId, { allowExternalChannels, updates });
  if (!result) return json({ error: "slack_not_connected" }, 404);
  invalidateSlackConnections();
  return json(result);
}
