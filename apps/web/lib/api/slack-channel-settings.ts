import { db } from "@waka/db";
import type { z } from "zod";

import { isSlackExternalPermissionsEnabled } from "../feature-flags";
import { paidModelsLocked, requiresPaidModel } from "../model-access";
import { usesModelEndpoint } from "../model-endpoint";
import { DEFAULT_SLACK_CHANNEL_POLICY, effectiveAllowExternalPrompt, normalizeSlackChannelPolicy, saveSlackChannelPolicies, type slackChannelPatchSchema } from "../slack-channel-policy";
import { invalidateSlackConnections, slackConnectionForTeam } from "../slack-connection";
import { joinedSlackChannels } from "../slack-joined-channels";
import type { OrgActor } from "./org-context";

export async function slackSettingsWorkspace(organizationId: string) {
  const externalPermissionsEnabled = await isSlackExternalPermissionsEnabled({ team: { id: organizationId } });
  const row = await db.query.slackConnection.findFirst({ where: { organizationId }, columns: { slackTeamId: true } });
  const connection = await slackConnectionForTeam(row?.slackTeamId, true);
  return { externalPermissionsEnabled, connection: connection?.organizationId === organizationId
    ? { ...connection, paidModelsLocked: await paidModelsLocked(organizationId) } : null };
}

type Connection = NonNullable<Awaited<ReturnType<typeof slackSettingsWorkspace>>["connection"]>;

export async function slackSettingsRooms({ organizationId, slackTeamId, botToken, paidModelsLocked, defaultAllowExternalPrompt }: Connection, requireVisibility = false) {
  const joined = await joinedSlackChannels(botToken, undefined, requireVisibility).catch(() => null);
  if (!joined) return null;
  const rows = await db.query.slackChannelPolicy.findMany({ where: { organizationId, slackTeamId } });
  const rowsById = new Map(rows.map(row => [row.slackChannelId, row]));
  return joined.map(channel => {
    const row = rowsById.get(channel.id);
    if (!channel.isExternal) {
      return {
        ...channel,
        policy: row ? normalizeSlackChannelPolicy(paidModelsLocked ? { ...row, defaultModel: null } : row) : DEFAULT_SLACK_CHANNEL_POLICY,
      };
    }
    const policy = normalizeSlackChannelPolicy({
      ...(row ?? DEFAULT_SLACK_CHANNEL_POLICY),
      ...(paidModelsLocked && { defaultModel: null }),
      allowExternalPromptOverride: row?.allowExternalPromptOverride ?? (row?.allowExternalPrompt ? true : null),
      allowExternalPrompt: effectiveAllowExternalPrompt(row, defaultAllowExternalPrompt),
    });
    return { ...channel, policy };
  });
}

/** Chat has already loaded the joined channels to resolve names and show the current values. */
export async function slackSettingsError(
  { allowExternalChannels, defaultAllowExternalPrompt, updates = [] }: z.output<typeof slackChannelPatchSchema>,
  externalPermissionsEnabled: boolean, { botToken, paidModelsLocked }: Connection, rooms?: Awaited<ReturnType<typeof joinedSlackChannels>>,
) {
  const posting = (update: (typeof updates)[number]) => update.allowExternalPrompt !== undefined ||
    update.threadReplyMode !== undefined || update.newPostsMode !== undefined;
  if (!externalPermissionsEnabled && (allowExternalChannels !== undefined || defaultAllowExternalPrompt !== undefined || updates.some(posting))) return "not_found";
  if (usesModelEndpoint(process.env) && updates.some(update => update.defaultModel !== undefined)) return "single_model_endpoint";
  if (paidModelsLocked && updates.some(update => requiresPaidModel(update.defaultModel))) return "paid_plan_required";
  if (!updates.length) return;
  const joined = rooms ?? await joinedSlackChannels(botToken).catch(() => null);
  if (!joined) return "slack_channels_unavailable";
  const channels = new Map(joined.map(channel => [channel.id, channel]));
  if (updates.some(update => update.replyWithoutMention !== undefined && channels.get(update.channelId)?.isExternal)) return "internal_channel_required";
  if (updates.some(update => {
    const room = channels.get(update.channelId);
    return !room || (posting(update) && !room.isExternal);
  })) return "invalid_channel";
}

/** Save only against the installation used to validate the patch and, in chat, to show the card. */
export async function saveSlackSettings(actor: OrgActor, connection: Connection, patch: z.output<typeof slackChannelPatchSchema>) {
  const result = await saveSlackChannelPolicies(actor.organizationId, actor.userId, {
    ...patch, connectionId: connection.id, slackTeamId: connection.slackTeamId,
  }, actor.source);
  if (result && connection.paidModelsLocked) {
    for (const policy of Object.values(result.policies)) policy.defaultModel = null;
  }
  if (result) invalidateSlackConnections();
  return result;
}
