import type { ModelOption } from "./model-catalog";

export type SlackPostMode = "preview" | "auto";

export type SlackChannelPolicy = {
  defaultModel?: string | null;
  /** Null or missing follows the switch for all internal channels. */
  replyWithoutMention?: boolean | null;
  /** Null or missing follows the workspace default for external channels. */
  allowExternalPromptOverride?: boolean | null;
  allowExternalPrompt: boolean;
  threadReplyMode: SlackPostMode;
  newPostsMode: SlackPostMode;
};

export type SlackManagedChannel = {
  id: string;
  name: string;
  isPrivate: boolean;
  isExternal: boolean;
  policy: SlackChannelPolicy;
};

export type SlackChannelsResponse = {
  catalog?: readonly ModelOption[];
  externalPermissionsEnabled?: boolean;
  workspaceName: string;
  slackTeamId: string;
  allowExternalChannels: boolean;
  defaultAllowExternalPrompt: boolean;
  replyWithoutMention: boolean;
  channels: SlackManagedChannel[];
};

type SlackChannelPolicyUpdate = { channelId: string } & Partial<SlackChannelPolicy>;

export type SlackChannelsPatchPayload = {
  allowExternalChannels?: boolean;
  defaultAllowExternalPrompt?: boolean;
  replyWithoutMention?: boolean;
  updates?: SlackChannelPolicyUpdate[];
};

export type SlackChannelFilterTab = "external" | "all";

function isPostMode(value: unknown): value is SlackPostMode {
  return value === "preview" || value === "auto";
}

/**
 * Enforces the server and Slack platform invariants:
 * - When external participants can prompt Waka, thread replies must auto-send because bots cannot send DM review cards to external accounts.
 * - When external prompting is off, replies and new posts share a single posting mode; mismatched legacy rows collapse conservatively to preview.
 */
export function normalizeChannelPolicy(policy: SlackChannelPolicy): SlackChannelPolicy {
  if (policy.allowExternalPrompt) return { ...policy, threadReplyMode: "auto" };
  const unified: SlackPostMode = policy.threadReplyMode === "auto" && policy.newPostsMode === "auto" ? "auto" : "preview";
  return { ...policy, threadReplyMode: unified, newPostsMode: unified };
}

function parseChannelPolicy(raw: unknown): SlackChannelPolicy | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (
    (value.replyWithoutMention != null && typeof value.replyWithoutMention !== "boolean") ||
    (value.allowExternalPromptOverride != null && typeof value.allowExternalPromptOverride !== "boolean") ||
    typeof value.allowExternalPrompt !== "boolean" ||
    !isPostMode(value.threadReplyMode) ||
    !isPostMode(value.newPostsMode)
  ) {
    return null;
  }
  return normalizeChannelPolicy({
    ...(typeof value.defaultModel === "string" || value.defaultModel === null ? { defaultModel: value.defaultModel } : {}),
    ...(typeof value.replyWithoutMention === "boolean" && { replyWithoutMention: value.replyWithoutMention }),
    ...(value.allowExternalPromptOverride === null || typeof value.allowExternalPromptOverride === "boolean"
      ? { allowExternalPromptOverride: value.allowExternalPromptOverride }
      : {}),
    allowExternalPrompt: value.allowExternalPrompt,
    threadReplyMode: value.threadReplyMode,
    newPostsMode: value.newPostsMode,
  });
}

function parseManagedChannel(raw: unknown): SlackManagedChannel | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (
    typeof value.id !== "string" ||
    !value.id.trim() ||
    typeof value.name !== "string" ||
    typeof value.isPrivate !== "boolean" ||
    typeof value.isExternal !== "boolean"
  ) {
    return null;
  }
  const policy = parseChannelPolicy(value.policy);
  if (!policy) return null;
  return {
    id: value.id,
    name: value.name,
    isPrivate: value.isPrivate,
    isExternal: value.isExternal,
    policy,
  };
}

/** Parses `GET /api/orgs/{orgId}/channels/slack/channels`; returns null on malformed payloads. */
export function parseSlackChannelsResponse(body: unknown): SlackChannelsResponse | null {
  if (!body || typeof body !== "object") return null;
  const value = body as Record<string, unknown>;
  if (
    typeof value.workspaceName !== "string" ||
    typeof value.slackTeamId !== "string" ||
    !value.slackTeamId.trim() ||
    typeof value.allowExternalChannels !== "boolean" ||
    !Array.isArray(value.channels)
  ) {
    return null;
  }
  const channels: SlackManagedChannel[] = [];
  for (const item of value.channels) {
    const channel = parseManagedChannel(item);
    if (!channel) return null;
    channels.push(channel);
  }
  return {
    catalog: Array.isArray(value.catalog) ? value.catalog : [],
    externalPermissionsEnabled: value.externalPermissionsEnabled === true,
    workspaceName: value.workspaceName,
    slackTeamId: value.slackTeamId,
    allowExternalChannels: value.allowExternalChannels,
    defaultAllowExternalPrompt: value.defaultAllowExternalPrompt === true,
    replyWithoutMention: value.replyWithoutMention === true,
    channels,
  };
}

/**
 * A channel's policy after `PATCH /api/orgs/{orgId}/channels/slack/channels` saved `change`. Only the changed fields come
 * from the response: another control may have saved something newer meanwhile.
 */
export function policyAfterSave({ id, policy }: SlackManagedChannel, change: Partial<SlackChannelPolicy>, body: Record<string, unknown>): SlackChannelPolicy {
  const { policies } = body;
  const saved = policies && typeof policies === "object" ? parseChannelPolicy((policies as Record<string, unknown>)[id]) : null;
  const fields = new Set(Object.keys(change) as (keyof SlackChannelPolicy)[]);
  if (fields.has("allowExternalPrompt") || fields.has("threadReplyMode") || fields.has("newPostsMode")) {
    fields.add("allowExternalPromptOverride");
    fields.add("threadReplyMode");
    fields.add("newPostsMode");
  }
  return normalizeChannelPolicy({
    ...policy,
    ...change,
    ...(saved && Object.fromEntries(
      [...fields]
        .filter((field) => field !== "allowExternalPromptOverride" || "allowExternalPromptOverride" in saved)
        .map((field) => [field, saved[field] ?? null]),
    )),
  });
}

/**
 * What `change` opens up in an external channel: external prompts, thread replies or new posts that go out without a
 * review. Empty when it only narrows. Letting outsiders prompt Waka also opens thread replies that were reviewed before.
 */
export function openedPermissions(policy: SlackChannelPolicy, change: Partial<SlackChannelPolicy>) {
  const before = normalizeChannelPolicy(policy);
  const nextAllowExternal = change.allowExternalPrompt ?? before.allowExternalPrompt;
  const merged: SlackChannelPolicy = { ...before, ...change };
  if (!nextAllowExternal) {
    if (change.threadReplyMode !== undefined && change.newPostsMode === undefined) merged.newPostsMode = change.threadReplyMode;
    else if (change.newPostsMode !== undefined && change.threadReplyMode === undefined) merged.threadReplyMode = change.newPostsMode;
  }
  const after = normalizeChannelPolicy(merged);
  return (["allowExternalPrompt", "threadReplyMode", "newPostsMode"] as const)
    .filter((field) => after[field] !== before[field] && (after[field] === true || after[field] === "auto"));
}

export function filterSlackChannels(
  channels: readonly SlackManagedChannel[],
  query: string,
  tab: SlackChannelFilterTab,
): SlackManagedChannel[] {
  const needle = query.trim().toLowerCase();
  return channels.filter((channel) => {
    if (tab === "external" && !channel.isExternal) return false;
    if (needle && !channel.name.toLowerCase().includes(needle)) return false;
    return true;
  });
}
