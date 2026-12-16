import { z } from "zod";

export const discordSnowflake = z.string().regex(/^\d{17,20}$/);
const scope = z.enum(["internal", "external"]);
const postMode = z.enum(["preview", "auto"]);
export const discordPolicySchema = z.object({
  channelScope: scope,
  allowExternalPrompt: z.boolean(),
  allowedRoleIds: z.array(discordSnowflake).min(1).nullable(),
  threadReplyMode: postMode,
  newPostsMode: postMode,
});

export type DiscordChannelScope = z.infer<typeof scope>;
export type DiscordPostMode = z.infer<typeof postMode>;
export type DiscordChannelPolicy = z.infer<typeof discordPolicySchema>;

export function normalizeChannelPolicy(policy: DiscordChannelPolicy): DiscordChannelPolicy {
  if (policy.channelScope === "internal") {
    return { channelScope: "internal", allowExternalPrompt: false, allowedRoleIds: null, threadReplyMode: "auto", newPostsMode: "auto" };
  }
  return {
    ...policy,
    allowedRoleIds: policy.allowedRoleIds && [...new Set(policy.allowedRoleIds)].sort(),
    threadReplyMode: policy.allowExternalPrompt ? "auto" : policy.threadReplyMode,
  };
}

export const discordChannelPatchSchema = z.strictObject({
  allowExternalChannels: z.boolean().optional(),
  updates: z.array(discordPolicySchema.extend({ channelId: discordSnowflake }).strict()).optional(),
});

const policy = discordPolicySchema.transform(normalizeChannelPolicy);
const role = z.object({ id: discordSnowflake, name: z.string().min(1) });
const managedChannel = z.object({
  id: discordSnowflake, name: z.string().min(1), detectedScope: scope, policy,
});
const channelsResponse = z.object({
  guildId: discordSnowflake,
  guildName: z.string().min(1),
  allowExternalChannels: z.boolean(),
  roles: z.array(role),
  channels: z.array(managedChannel),
});
const patchResponse = z.object({
  allowExternalChannels: z.boolean(),
  policies: z.record(discordSnowflake, policy),
});

export type DiscordRole = z.infer<typeof role>;
export type DiscordManagedChannel = z.infer<typeof managedChannel>;
export type DiscordChannelsResponse = z.infer<typeof channelsResponse>;
export type DiscordChannelsPatchPayload = z.infer<typeof discordChannelPatchSchema>;
export type DiscordChannelsPatchResponse = z.infer<typeof patchResponse>;
export type DiscordChannelFilterTab = DiscordChannelScope | "all";

export function parseDiscordChannelsResponse(body: unknown): DiscordChannelsResponse | null {
  return channelsResponse.safeParse(body).data ?? null;
}

export function parseDiscordChannelsPatchResponse(body: unknown): DiscordChannelsPatchResponse | null {
  return patchResponse.safeParse(body).data ?? null;
}

export function policiesEqual(a: DiscordChannelPolicy, b: DiscordChannelPolicy) {
  const left = normalizeChannelPolicy(a);
  const right = normalizeChannelPolicy(b);
  return left.channelScope === right.channelScope && left.allowExternalPrompt === right.allowExternalPrompt &&
    left.allowedRoleIds?.join() === right.allowedRoleIds?.join() &&
    left.threadReplyMode === right.threadReplyMode && left.newPostsMode === right.newPostsMode;
}

export function isPermissiveDelta(before: DiscordChannelPolicy, after: DiscordChannelPolicy): boolean {
  const prev = normalizeChannelPolicy(before);
  const next = normalizeChannelPolicy(after);
  const previousRoles = prev.allowedRoleIds;
  const broaderRoles = previousRoles !== null &&
    (next.allowedRoleIds === null || next.allowedRoleIds.some(id => !previousRoles.includes(id)));
  return (prev.channelScope === "external" && next.channelScope === "internal") ||
    (next.allowExternalPrompt && (!prev.allowExternalPrompt || broaderRoles)) ||
    (prev.threadReplyMode !== "auto" && next.threadReplyMode === "auto") ||
    (prev.newPostsMode !== "auto" && next.newPostsMode === "auto");
}

export function computePendingPatch(
  initial: DiscordChannelsResponse,
  draftToggle: boolean,
  draftPolicies: Record<string, DiscordChannelPolicy>,
): { changeCount: number; payload: DiscordChannelsPatchPayload } {
  const payload: DiscordChannelsPatchPayload = {};
  const toggleChanged = draftToggle !== initial.allowExternalChannels;
  if (toggleChanged) payload.allowExternalChannels = draftToggle;
  const updates = [];
  for (const channel of initial.channels) {
    const draft = draftPolicies[channel.id];
    if (draft && !policiesEqual(channel.policy, draft)) {
      updates.push({ channelId: channel.id, ...normalizeChannelPolicy(draft) });
    }
  }
  if (updates.length) payload.updates = updates;
  return { changeCount: Number(toggleChanged) + updates.length, payload };
}

export function filterDiscordChannels(channels: readonly DiscordManagedChannel[], query: string, tab: DiscordChannelFilterTab) {
  const needle = query.trim().toLowerCase();
  return channels.filter(channel => (tab === "all" || channel.policy.channelScope === tab) &&
    channel.name.toLowerCase().includes(needle));
}

export function buildDraftPolicies(channels: readonly DiscordManagedChannel[]): Record<string, DiscordChannelPolicy> {
  return Object.fromEntries(channels.map(channel => [channel.id, normalizeChannelPolicy(channel.policy)]));
}

export function applyPatchResponse(initial: DiscordChannelsResponse, patch: DiscordChannelsPatchResponse): DiscordChannelsResponse {
  return {
    ...initial,
    allowExternalChannels: patch.allowExternalChannels,
    channels: initial.channels.map(channel => {
      const updated = patch.policies[channel.id];
      return updated ? { ...channel, policy: normalizeChannelPolicy(updated) } : channel;
    }),
  };
}
