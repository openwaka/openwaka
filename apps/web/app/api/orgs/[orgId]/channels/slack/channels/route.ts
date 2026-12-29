import { json, requireOrgAdmin } from "@/lib/api/org-context";
import { saveSlackSettings, slackSettingsError, slackSettingsRooms, slackSettingsWorkspace } from "@/lib/api/slack-channel-settings";
import { selectableModels } from "@/lib/model-catalog";
import { slackChannelPatchSchema } from "@/lib/slack-channel-policy";

type Params = { params: Promise<{ orgId: string }> };

async function admin(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const { externalPermissionsEnabled, connection } = await slackSettingsWorkspace(orgId);
  if (!connection) return json({ error: externalPermissionsEnabled ? "slack_not_connected" : "not_found" }, 404);
  return { ...ctx.actor, connection, externalPermissionsEnabled };
}

export async function GET(request: Request, params: Params) {
  const actor = await admin(request, params);
  if (actor instanceof Response) return actor;
  const { connection, externalPermissionsEnabled } = actor;
  const { slackTeamId, slackTeamName, allowExternalChannels, defaultAllowExternalPrompt, replyWithoutMention } = connection;
  const channels = await slackSettingsRooms(connection);
  if (!channels) return json({ error: "slack_channels_unavailable" }, 502);
  return json({
    externalPermissionsEnabled, catalog: selectableModels(process.env, connection.paidModelsLocked),
    workspaceName: slackTeamName, slackTeamId, allowExternalChannels, defaultAllowExternalPrompt, replyWithoutMention,
    channels,
  });
}

export async function PATCH(request: Request, params: Params) {
  const actor = await admin(request, params);
  if (actor instanceof Response) return actor;
  const parsed = slackChannelPatchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_request" }, 400);
  const { connection, externalPermissionsEnabled } = actor;
  const error = await slackSettingsError(parsed.data, externalPermissionsEnabled, connection);
  if (error) return json({ error }, { not_found: 404, paid_plan_required: 403, single_model_endpoint: 409, slack_channels_unavailable: 502,
    internal_channel_required: 400, invalid_channel: 400 }[error]);
  const result = await saveSlackSettings(actor, connection, parsed.data);
  return result ? json(result) : json({ error: "slack_not_connected" }, 404);
}
