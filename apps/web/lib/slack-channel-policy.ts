import { captureProductEvent } from "./analytics/product-server";
import { db, tables } from "@waka/db";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { isSlackExternalPermissionsEnabled } from "./feature-flags";
import { isAllowedModelId, upgradeRetiredModelId } from "./model-catalog";
import { usesModelEndpoint } from "./model-endpoint";

const slackPostMode = z.enum(["preview", "auto"]);

const slackChannelPolicySchema = z.object({
  defaultModel: z.string().nullable().default(null),
  // Null follows the switch for all internal channels.
  replyWithoutMention: z.boolean().nullable(),
  allowExternalPrompt: z.boolean(),
  threadReplyMode: slackPostMode,
  newPostsMode: slackPostMode,
});
export type SlackChannelPolicyValue = z.infer<typeof slackChannelPolicySchema>;
export const DEFAULT_SLACK_CHANNEL_POLICY: SlackChannelPolicyValue = {
  defaultModel: null, replyWithoutMention: null, allowExternalPrompt: false, threadReplyMode: "preview", newPostsMode: "preview",
};

export type SlackChannelPolicyUpdate = Partial<SlackChannelPolicyValue> & { channelId: string };

export const slackChannelPatchSchema = z.strictObject({
  allowExternalChannels: z.boolean().optional(),
  replyWithoutMention: z.boolean().optional(),
  updates: z.array(slackChannelPolicySchema.omit({ defaultModel: true }).partial().extend({
    channelId: z.string().regex(/^[CG][A-Z0-9]+$/),
    replyWithoutMention: z.boolean().optional(),
    defaultModel: z.string().refine(value => isAllowedModelId(value, process.env)).nullable().optional(),
  }).strict().refine(update => Object.keys(update).length > 1)).optional(),
});

export function normalizeSlackChannelPolicy(input: unknown): SlackChannelPolicyValue {
  const value = slackChannelPolicySchema.parse(input);
  const defaultModel = value.defaultModel === null ? null : upgradeRetiredModelId(value.defaultModel, process.env);
  if (value.allowExternalPrompt) return { ...value, defaultModel, threadReplyMode: "auto" };
  const unified = value.threadReplyMode === "auto" && value.newPostsMode === "auto" ? "auto" : "preview";
  return { ...value, defaultModel, threadReplyMode: unified, newPostsMode: unified };
}

// The unmentioned-message path has the connection and needs only this indexed lookup before it can skip a channel.
export async function repliesWithoutMention(
  { organizationId, slackTeamId, replyWithoutMention }: Pick<typeof tables.slackConnection.$inferSelect, "organizationId" | "slackTeamId" | "replyWithoutMention">,
  slackChannelId: string,
) {
  const row = await db.query.slackChannelPolicy.findFirst({
    where: { organizationId, slackTeamId, slackChannelId }, columns: { replyWithoutMention: true },
  });
  return row?.replyWithoutMention ?? replyWithoutMention;
}

export async function resolveSlackChannelPolicy(orgId: string, slackTeamId: string, channelId: string) {
  const enabled = await isSlackExternalPermissionsEnabled({ team: { id: orgId } });
  let workspaceAllowExternal = true;
  const defaults = () => ({ enabled, workspaceAllowExternal, ...DEFAULT_SLACK_CHANNEL_POLICY, replyWithoutMention: false });
  const installation = { organizationId: orgId, slackTeamId };
  try {
    const connection = await db.query.slackConnection.findFirst({
      where: installation, columns: { allowExternalChannels: true, replyWithoutMention: true },
    });
    if (!connection) return defaults();
    if (enabled) workspaceAllowExternal = connection.allowExternalChannels;
    const row = await db.query.slackChannelPolicy.findFirst({ where: { ...installation, slackChannelId: channelId } });
    return {
      ...defaults(), ...(enabled && row && normalizeSlackChannelPolicy(row)),
      replyWithoutMention: row?.replyWithoutMention ?? connection.replyWithoutMention,
    };
  } catch {
    console.warn("Slack channel policy unavailable, using review defaults");
    return defaults();
  }
}

/**
 * Save channel settings for the organization's Slack workspace. Fields an update leaves out keep their saved value
 * (or the default). A reply choice equal to the switch for all channels is saved as null, so it follows the switch.
 * Returns null when Slack is not connected, or is connected to a different workspace than expected.
 */
export async function saveSlackChannelPolicies(
  organizationId: string, userId: string | null,
  { allowExternalChannels, replyWithoutMention, updates = [], slackTeamId, connectionId }: {
    allowExternalChannels?: boolean; replyWithoutMention?: boolean; updates?: SlackChannelPolicyUpdate[];
    slackTeamId?: string; connectionId?: string;
  },
  source: "web" | "agent" | "slack" = "web",
) {
  const changed: SlackChannelPolicyValue[] = [];
  const mentionChanges: boolean[] = [];
  let modelsChanged = 0;
  let workspaceChanged = false;
  let replyAllChanged = false;
  const result = await db.transaction(async tx => {
    // Serialize with disconnect so a late update cannot leave orphaned policies.
    const connection = tables.slackConnection;
    const [row] = await tx.select({
      id: connection.id, slackTeamId: connection.slackTeamId,
      allow: connection.allowExternalChannels, replyAll: connection.replyWithoutMention,
    }).from(connection).where(eq(connection.organizationId, organizationId)).for("update");
    if (!row || (connectionId !== undefined && row.id !== connectionId) || (slackTeamId !== undefined && row.slackTeamId !== slackTeamId)) return null;
    // Competing admin cards share the installation lock. Check the role before writing anything.
    const accessCard = source === "slack" && updates.some(update => update.allowExternalPrompt);
    if (accessCard) {
      if (!row.allow || !userId || updates.length !== 1 || allowExternalChannels !== undefined || replyWithoutMention !== undefined) return null;
      const member = tables.member;
      const [admin] = await tx.select({ id: member.id }).from(member).where(and(
        eq(member.organizationId, organizationId), eq(member.userId, userId), eq(member.role, "admin"),
      )).for("share");
      if (!admin) return null;
    }
    const workspace = {
      allowExternalChannels: allowExternalChannels ?? row.allow, replyWithoutMention: replyWithoutMention ?? row.replyAll,
    };
    workspaceChanged = workspace.allowExternalChannels !== row.allow;
    replyAllChanged = workspace.replyWithoutMention !== row.replyAll;
    if (workspaceChanged || replyAllChanged) {
      await tx.update(connection).set({ ...workspace, updatedAt: connection.updatedAt })
        .where(eq(connection.organizationId, organizationId));
    }
    const replies = (policy: SlackChannelPolicyValue) => policy.replyWithoutMention ?? workspace.replyWithoutMention;
    const table = tables.slackChannelPolicy;
    const policies: Record<string, SlackChannelPolicyValue> = {};
    for (const { channelId, ...update } of updates) {
      if (update.defaultModel !== undefined && (usesModelEndpoint(process.env) ||
          (update.defaultModel !== null && !isAllowedModelId(update.defaultModel, process.env)))) throw new Error("Invalid channel model.");
      const [saved] = await tx.select({
        defaultModel: table.defaultModel, replyWithoutMention: table.replyWithoutMention,
        allowExternalPrompt: table.allowExternalPrompt, threadReplyMode: table.threadReplyMode, newPostsMode: table.newPostsMode,
      }).from(table).where(and(eq(table.organizationId, organizationId), eq(table.slackChannelId, channelId)));
      const current = saved ? normalizeSlackChannelPolicy(saved) : DEFAULT_SLACK_CHANNEL_POLICY;
      if (accessCard && current.allowExternalPrompt) return { ...workspace, policies, alreadyOn: true };
      const defined = Object.fromEntries(Object.entries(update).filter(([, value]) => value !== undefined));
      const nextAllowExternal = update.allowExternalPrompt ?? current.allowExternalPrompt;
      if (!nextAllowExternal) {
        if (update.threadReplyMode !== undefined && update.newPostsMode === undefined) defined.newPostsMode = update.threadReplyMode;
        else if (update.newPostsMode !== undefined && update.threadReplyMode === undefined) defined.threadReplyMode = update.newPostsMode;
      }
      const policy = normalizeSlackChannelPolicy({
        ...current, ...defined, ...(update.replyWithoutMention === workspace.replyWithoutMention && { replyWithoutMention: null }),
      });
      const set = { ...policy, updatedByUserId: userId, slackTeamId: row.slackTeamId };
      await tx.insert(table).values({ ...set, organizationId, slackChannelId: channelId })
        .onConflictDoUpdate({ target: [table.organizationId, table.slackChannelId], set });
      if (policy.threadReplyMode !== current.threadReplyMode || policy.newPostsMode !== current.newPostsMode || policy.allowExternalPrompt !== current.allowExternalPrompt) changed.push(policy);
      if (replies(policy) !== replies(current)) mentionChanges.push(replies(policy));
      if (policy.defaultModel !== current.defaultModel) modelsChanged++;
      policies[channelId] = policy;
    }
    return { ...workspace, policies };
  });
  const actor = { userId, orgId: organizationId, source };
  for (let i = 0; i < modelsChanged; i++) captureProductEvent("waka_preference_changed", actor, {
    scope: "channel", setting_class: "channelModel",
  });
  if (result && workspaceChanged) captureProductEvent("waka_channel_policy_changed", actor, {
    channel: "slack", policy_kind: "workspace_external", enabled: result.allowExternalChannels,
  });
  if (result && replyAllChanged) captureProductEvent("waka_channel_policy_changed", actor, {
    channel: "slack", policy_kind: "workspace_reply_without_mention", enabled: result.replyWithoutMention,
  });
  for (const enabled of mentionChanges) captureProductEvent("waka_channel_policy_changed", actor, {
    channel: "slack", policy_kind: "reply_without_mention", enabled,
  });
  for (const policy of changed) captureProductEvent("waka_channel_policy_changed", actor, {
    channel: "slack", policy_kind: "channel", thread_reply: policy.threadReplyMode, new_posts: policy.newPostsMode, external_prompt: policy.allowExternalPrompt,
  });
  return result;
}
