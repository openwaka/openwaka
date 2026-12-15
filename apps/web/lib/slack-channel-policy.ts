import { db } from "@waka/db";
import { sql } from "drizzle-orm";
import { z } from "zod";

import { isSlackExternalPermissionsEnabled } from "./feature-flags";

export const slackPostMode = z.enum(["preview", "auto"]);
export type SlackPostMode = z.infer<typeof slackPostMode>;

export const slackChannelPolicySchema = z.object({
  allowExternalPrompt: z.boolean(),
  threadReplyMode: slackPostMode,
  newPostsMode: slackPostMode,
  dailyExternalLimit: z.number().int().min(1).max(1000).nullable(),
});
export type SlackChannelPolicyValue = z.infer<typeof slackChannelPolicySchema>;
export const DEFAULT_SLACK_CHANNEL_POLICY: SlackChannelPolicyValue = {
  allowExternalPrompt: false, threadReplyMode: "preview", newPostsMode: "preview", dailyExternalLimit: 20,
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

export async function consumeDailyExternalTurn(orgId: string, slackTeamId: string, channelId: string, limit: number | null) {
  if (limit === null) return { allowed: true, used: 0, limit };
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error("Invalid Slack channel limit");
  const day = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  // Postgres checks the limit against the locked row, including increments by concurrent requests.
  const [claim] = await db.execute<{ used: number }>(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${"slack-ext-limit:" + orgId}, ${`${slackTeamId}:${channelId}:${day}`}, '1', now() + interval '36 hours')
    ON CONFLICT (key_prefix, cache_key) DO UPDATE
      SET value = (chat_state_cache.value::integer + 1)::text, updated_at = now()
      WHERE chat_state_cache.value::integer < ${limit}
    RETURNING value::integer AS used
  `, "objects");
  return { allowed: !!claim, used: claim?.used ?? limit, limit };
}
