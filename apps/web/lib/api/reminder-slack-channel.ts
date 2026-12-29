import { db, ensureChat } from "@waka/db";
import { contextModeFor, isOwnedBy, prepareReminderUpdate, resolveTargetChat, type ReminderUpdate } from "@waka/db/reminder-management";

import { readSlackRoom, SLACK_VERIFICATION_MS, slackUnanswered } from "../../agent/lib/slack-channel-meta";
import { automationLine, openSlackDm, ownSlackDm } from "../../agent/lib/slack-dm";
import { postSlackChannelMessage } from "../../agent/lib/slack-external-review";
import { resolveJoinedChannel, slackActor } from "../../agent/lib/slack-post";
import type { OrgActor } from "./org-context";
import { isOrgAdminRole } from "./org-role";
import { joinPublicSlackChannels } from "./slack-channel-join";

/** Where a request wants a task to post: `{ platform: "slack", channelId: "C…" }`, or the member's own DM without a `channelId`. */
export type SlackChoice = { platform?: unknown; channelId?: unknown };

const refuse = <Code extends string>(error: Code) => ({ ok: false as const, error });

/**
 * Everyone in a channel reads the results, so that task belongs to the team. One for the member's own DM is personal. Null
 * when the request asks for the other.
 */
export function slackTaskVisibility({ channelId, visibility }: SlackChoice & { visibility?: unknown }) {
  const fits = channelId === undefined ? "personal" as const : "org" as const;
  return visibility === undefined || visibility === fits ? fits : null;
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

/** Why Slack gave no answer that this request can go on with. */
function failure(error: unknown, signal: AbortSignal) {
  if (slackUnanswered(signal)) return refuse("slack_unavailable");
  const reason = error instanceof Error ? error.message : "";
  if (reason === "slack_not_configured") return refuse("slack_not_connected");
  if (reason === "slack_member_unavailable") return refuse(reason);
  throw error;
}

/** The chat of the member's own DM with Waka, which the task's title opens when Waka knows none yet. `post` writes there now. */
async function slackTaskDm(actor: OrgActor, title: string) {
  const signal = AbortSignal.timeout(SLACK_VERIFICATION_MS);
  try {
    const { connection: { botToken }, slackUserId, memberId } = await slackActor(actor, signal);
    const { organizationId, userId } = actor;
    const open = async () => {
      const user = await db.query.user.findFirst({ where: { id: userId }, columns: { locale: true } });
      return openSlackDm(botToken, slackUserId, automationLine(title, user?.locale));
    };
    const channelId = await ownSlackDm({ botToken, slackUserId, organizationId, memberId }, signal).then(known => known ?? open()).catch(() => null);
    if (!channelId) return refuse("slack_unavailable");
    const chat = await ensureChat({ organizationId, platform: "slack", channelId, chatType: "p2p", threadRootId: memberId });
    return { ok: true as const, chatId: chat.id, post: (text: string) => postSlackChannelMessage(botToken, channelId, text, AbortSignal.timeout(30_000)) };
  } catch (error) {
    return failure(error, signal);
  }
}

/**
 * The chat of a channel that this member may send a task to. `resolveJoinedChannel` decides, as it does for a task made in
 * Slack, and every run checks again. Here only internal channels count. An admin's choice also brings Waka into a public one.
 */
async function slackTaskChannel(actor: OrgActor, channelId: unknown) {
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
      return { ok: true as const, chatId: chat.id, post: null };
    }
    return refuse(slackUnanswered(signal) ? "slack_unavailable" : whyNot(room, target));
  } catch (error) {
    return failure(error, signal);
  }
}

/** The chat that a request for Slack means. Every run starts a new message there, so its task runs in `task` mode. Only the DM has `post`. */
export async function slackTaskChat(actor: OrgActor, { channelId }: SlackChoice, title: string) {
  return channelId === undefined ? slackTaskDm(actor, title) : slackTaskChannel(actor, channelId);
}

/** `prepareReminderUpdate` for an edit that also moves the creator's own task to Slack. */
export async function prepareSlackMove(
  actor: OrgActor, existing: Parameters<typeof prepareReminderUpdate>[1], body: ReminderUpdate & SlackChoice, now: Date,
) {
  const visibility = slackTaskVisibility(body);
  const prepared = await prepareReminderUpdate(actor, existing, { ...body, chatId: undefined, visibility: visibility ?? "org", contextMode: body.contextMode ?? "task" }, now);
  if (!prepared.ok) return prepared;
  // Admins edit other people's tasks, but this one would post for its creator, whose own access to Slack counts.
  if (!existing || !isOwnedBy(actor, existing.createdByUserId)) return refuse("forbidden");
  if (!visibility) return refuse("visibility_invalid");
  if (visibility === "personal" && existing.visibility === "org" && existing.chat?.platform === "slack" && existing.chat.chatType !== "p2p") return refuse("visibility_invalid");
  if (!contextModeFor(body.contextMode, "org").ok) return refuse("context_mode_invalid");
  if (!resolveTargetChat(body.chatId).ok) return refuse("target_invalid");
  const chat = await slackTaskChat(actor, body, prepared.patch.title ?? existing.title);
  return chat.ok ? { ok: true as const, patch: { ...prepared.patch, visibility, chatId: chat.chatId } } : chat;
}
