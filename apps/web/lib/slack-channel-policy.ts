import { db } from "@waka/db";
import { z } from "zod";

import { isSlackExternalPermissionsEnabled } from "./feature-flags";

const slackPostMode = z.enum(["preview", "auto"]);

const slackChannelPolicySchema = z.object({
  allowExternalPrompt: z.boolean(),
  threadReplyMode: slackPostMode,
  newPostsMode: slackPostMode,
});
export type SlackChannelPolicyValue = z.infer<typeof slackChannelPolicySchema>;
export const DEFAULT_SLACK_CHANNEL_POLICY: SlackChannelPolicyValue = {
  allowExternalPrompt: false, threadReplyMode: "preview", newPostsMode: "preview",
};

export const slackChannelPatchSchema = z.strictObject({
  allowExternalChannels: z.boolean().optional(),
  updates: z.array(slackChannelPolicySchema.extend({ channelId: z.string().regex(/^[CG][A-Z0-9]+$/) }).strict()).optional(),
});

export function normalizeSlackChannelPolicy(input: unknown): SlackChannelPolicyValue {
  const value = slackChannelPolicySchema.parse(input);
  return value.allowExternalPrompt ? { ...value, threadReplyMode: "auto" } : value;
}

export async function resolveSlackChannelPolicy(orgId: string, slackTeamId: string, channelId: string) {
  const enabled = await isSlackExternalPermissionsEnabled({ team: { id: orgId } });
  let workspaceAllowExternal = true;
  const defaults = () => ({ enabled, workspaceAllowExternal, ...DEFAULT_SLACK_CHANNEL_POLICY });
  if (!enabled) return defaults();
  const installation = { organizationId: orgId, slackTeamId };
  try {
    const connection = await db.query.slackConnection.findFirst({
      where: installation, columns: { allowExternalChannels: true },
    });
    if (!connection) return defaults();
    workspaceAllowExternal = connection.allowExternalChannels;
    const row = await db.query.slackChannelPolicy.findFirst({ where: { ...installation, slackChannelId: channelId } });
    return row ? { enabled, workspaceAllowExternal, ...normalizeSlackChannelPolicy(row) } : defaults();
  } catch {
    console.warn("Slack channel policy unavailable, using review defaults");
    return defaults();
  }
}
