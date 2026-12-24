import { ensureChat } from "@waka/db";
import { isOwnedBy, prepareReminderUpdate, resolveTargetChat, type ReminderUpdate } from "@waka/db/reminder-management";

import { readSlackRoom, SLACK_VERIFICATION_MS, slackUnanswered } from "../../agent/lib/slack-channel-meta";
import { resolveJoinedChannel, slackActor } from "../../agent/lib/slack-post";
import type { OrgActor } from "./org-context";
import { isOrgAdminRole } from "./org-role";
import { joinPublicSlackChannels } from "./slack-channel-join";

/** Where a request wants a task to post: `{ platform: "slack", channelId: "C…" }`. */
export type SlackChannelChoice = { platform?: unknown; channelId?: unknown };

const refuse = <Code extends string>(error: Code) => ({ ok: false as const, error });

/** Everyone in the channel reads the results, so the task belongs to the team. Null when the request asks for a personal one. */
export function channelTaskVisibility(requested: unknown) {
  return requested === undefined || requested === "org" ? "org" as const : null;
}

/**
 * Slack only describes a channel that Waka is not in while it is public, so the reason may be named. Any other channel
 * that the member is not in must look like one that does not exist.
 */
function whyNot(room: Awaited<ReturnType<typeof readSlackRoom>>, target: Awaited<ReturnType<typeof resolveJoinedChannel>>) {
  if (room.audience === "external" && (!room.isMember || target.ok || target.error === "slack_external_paused")) return "slack_channel_external";
  if (!target.ok && (target.error === "channel_archived" || (room.archived && !room.isMember))) return "slack_channel_archived";
  return target.ok || room.audience === "public" ? "slack_channel_guests" : "slack_channel_not_found";
}

/**
 * The chat of a channel that this member may send a task to. `resolveJoinedChannel` decides, as it does for a task made in
 * Slack, and every run checks again. Here only internal channels count. An admin's choice also brings Waka into a public one.
 */
export async function slackTaskChannel(actor: OrgActor, channelId: unknown) {
  if (typeof channelId !== "string" || !/^[CG][A-Z0-9]{4,32}$/.test(channelId)) return refuse("target_invalid");
  let signal = AbortSignal.timeout(SLACK_VERIFICATION_MS);
  try {
    const { connection, slackUserId, memberId } = await slackActor(actor, signal);
    const { botToken } = connection;
    const room = await readSlackRoom(botToken, channelId, signal);
    if (!room.isMember && room.audience === "public" && !room.archived) {
      if (!isOrgAdminRole(actor.role)) return refuse("slack_channel_not_joined");
      const joined = await joinPublicSlackChannels({ orgId: actor.organizationId, userId: actor.userId, botToken }, [channelId]);
      if (!joined) return refuse("slack_unavailable");
      if (joined.missingScope) return refuse("slack_missing_scope");
      if (joined.failed.length) return refuse("slack_channel_join_failed");
      signal = AbortSignal.timeout(SLACK_VERIFICATION_MS);
    }
    const target = await resolveJoinedChannel(connection, slackUserId, channelId, { action: "post" }, signal);
    if (target.ok && target.internal) {
      const chat = await ensureChat({ organizationId: actor.organizationId, platform: "slack", channelId, chatType: "group", threadRootId: memberId });
      return { ok: true as const, chatId: chat.id };
    }
    return refuse(slackUnanswered(signal) ? "slack_unavailable" : whyNot(room, target));
  } catch (error) {
    if (slackUnanswered(signal)) return refuse("slack_unavailable");
    const reason = error instanceof Error ? error.message : "";
    if (reason === "slack_not_configured") return refuse("slack_not_connected");
    if (reason === "slack_member_unavailable") return refuse(reason);
    throw error;
  }
}

/** `prepareReminderUpdate` for an edit that also moves the creator's own task to a Slack channel. */
export async function prepareSlackChannelMove(
  actor: OrgActor, existing: Parameters<typeof prepareReminderUpdate>[1], body: ReminderUpdate & SlackChannelChoice, now: Date,
) {
  const visibility = channelTaskVisibility(body.visibility);
  const prepared = await prepareReminderUpdate(actor, existing, { ...body, chatId: undefined, visibility: visibility ?? "org" }, now);
  if (!prepared.ok) return prepared;
  // Admins edit other people's tasks, but this one would post for its creator, whose access to the channel counts.
  if (!existing || !isOwnedBy(actor, existing.createdByUserId)) return refuse("forbidden");
  if (!visibility) return refuse("visibility_invalid");
  if (!resolveTargetChat(body.chatId).ok) return refuse("target_invalid");
  const channel = await slackTaskChannel(actor, body.channelId);
  return channel.ok ? { ok: true as const, patch: { ...prepared.patch, visibility, chatId: channel.chatId } } : channel;
}
