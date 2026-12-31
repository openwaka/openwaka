import { db, EventHandlerConfigError, eventSourceAllowsExternal, readWhatsappSettings, whatsappThreadId } from "@waka/db";
import { ownChatAppChats } from "../../lib/api/reminders-api";
import { isSlackExternalPermissionsEnabled } from "../../lib/feature-flags";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { joinedSlackChannels } from "../../lib/slack-joined-channels";
import { reminderChannelNames, reminderChatOf } from "./identity";
import { checkScheduledRecipient } from "./whatsapp-auth";
import type { MemberAuth } from "./tool-support";
import { slackThreadTarget, checkSlackScheduledMember } from "./slack-auth";
import { slackChannelHasMember, SLACK_VERIFICATION_MS } from "./slack-channel-meta";
import { scheduledSlackMember } from "./slack-member";
import { resolveJoinedChannel, scheduleDestination, type SlackDestination } from "./slack-post";
import { sameTeamsConversation } from "./teams-scheduled";

type Actor = { organizationId: string; userId: string };
/** The chat the person is asking in, already verified. */
type ChatActor = Actor & { memberId?: string; chat?: ReturnType<typeof reminderChatOf> };

async function slackActor({ organizationId, userId }: Actor) {
  const member = await db.query.member.findFirst({
    where: { organizationId, userId }, columns: { id: true }, with: { user: { columns: { email: true } } },
  });
  if (!member) throw new Error("slack_member_unavailable");
  const team = await checkSlackScheduledMember(organizationId, userId, member.id);
  const connection = await slackConnectionForTeam(team, true);
  if (connection?.organizationId !== organizationId) throw new Error("slack_not_configured");
  const signal = AbortSignal.timeout(SLACK_VERIFICATION_MS);
  const linked = await scheduledSlackMember(connection.botToken, team, organizationId, member.user.email, undefined, signal);
  if (linked?.id !== member.id) throw new Error("slack_member_unavailable");
  return { connection, slackUserId: linked.slackUserId, signal, memberId: member.id };
}

export async function eventChannels(actor: Actor) {
  const { connection, slackUserId, signal } = await slackActor(actor);
  const joined = await joinedSlackChannels(connection.botToken, signal, true).catch(() => []);
  const allowExternal = connection.allowExternalChannels && await isSlackExternalPermissionsEnabled({ team: { id: actor.organizationId } });
  const channels = [];
  for (let i = 0; i < joined.length && !signal.aborted; i += 3) {
    const eligible = await Promise.all(joined.slice(i, i + 3).map(async ({ id, name, isExternal }) =>
      (!isExternal || allowExternal) && await slackChannelHasMember(connection.botToken, id, slackUserId, signal).catch(() => false)
        ? { id, name } : null));
    for (const channel of eligible) if (channel) channels.push(channel);
  }
  return channels;
}

export const privateApps = ["whatsapp", "telegram", "imessage"] as const;
export function defaultDelivery(auth: MemberAuth) {
  const attrs = auth.current?.attributes;
  if (auth.current?.authenticator === "waka-slack" && typeof attrs?.slackThreadId === "string") {
    const { channelId } = slackThreadTarget(attrs.slackThreadId);
    return channelId.startsWith("D") ? { deliveryChannel: "slack_dm" as const }
      : { deliveryChannel: "chat" as const, deliverySlackChannel: channelId };
  }
  const platform = privateApps.find(app => auth.current?.authenticator === "waka-" + app);
  if (platform) return { deliveryChannel: "chat" as const, deliveryPlatform: platform };
  if (reminderChatOf(auth.current)?.platform === "teams") return { deliveryChannel: "chat" as const, deliveryPlatform: "teams" as const };
  return { deliveryChannel: "web" as const };
}

type PrivateApp = typeof privateApps[number];
type PrivateDestination = { platform: PrivateApp; channelId: string; memberId: string; label: string };
type TeamsConversation = { platform: "teams"; channelId: string; chatType: "p2p" | "group"; memberId: string; label: string };
type Choice = { deliveryPlatform?: "slack" | "teams" | PrivateApp; deliverySlackChannel?: string };

export async function eventPrivateChats(actor: Actor) {
  const { memberId, waUserId, telegram, imessage } = await ownChatAppChats(actor);
  const phone = waUserId && readWhatsappSettings()?.phoneNumberId;
  const threadId = phone && waUserId && whatsappThreadId(phone, waUserId);
  const whatsapp = memberId && waUserId && threadId && await checkScheduledRecipient({
    orgId: actor.organizationId, userId: actor.userId, memberId, waUserId, threadId,
  }).then(() => threadId, () => null);
  return { memberId, whatsapp, telegram, imessage };
}

/** The exact thread or chat a scheduled task made here would answer in. */
function teamsConversation({ chat, memberId }: ChatActor, pinned?: SlackDestination | PrivateDestination | TeamsConversation): TeamsConversation {
  if (chat?.platform !== "teams" || !memberId) {
    throw new EventHandlerConfigError("Results can go to a Teams chat or channel only when the person asks for it from that Teams chat. Nothing changed.");
  }
  const { channelId, chatType } = chat;
  const current = { platform: "teams" as const, channelId, chatType, memberId, label: reminderChannelNames.teams };
  if (!pinned) return current;
  if (!("platform" in pinned) || pinned.platform !== "teams" || pinned.memberId !== memberId || !sameTeamsConversation(pinned.channelId, channelId)) {
    throw new EventHandlerConfigError("The Teams conversation changed. Request fresh approval.");
  }
  // A later message in a group chat can approve the card. The result still answers the message the card was about.
  return pinned;
}

export async function eventDestination(actor: ChatActor, input: Choice, pinned?: SlackDestination | PrivateDestination | TeamsConversation) {
  const { deliveryPlatform: platform, deliverySlackChannel: requested } = input;
  if (platform && platform !== "slack") {
    if (requested) throw new EventHandlerConfigError("Choose a single destination.");
    if (platform === "teams") return teamsConversation(actor, pinned);
    const chats = await eventPrivateChats(actor);
    const channelId = chats[platform];
    const label = reminderChannelNames[platform];
    if (!chats.memberId || !channelId) throw new EventHandlerConfigError(`Your ${label} chat is unavailable. Check your link in Chat apps. Nothing changed.`);
    if (pinned && (!("platform" in pinned) || platform !== pinned.platform || channelId !== pinned.channelId || chats.memberId !== pinned.memberId)) {
      throw new EventHandlerConfigError("The linked chat changed. Request fresh approval.");
    }
    return { platform, channelId, memberId: chats.memberId, label };
  }
  if (pinned && "platform" in pinned) throw new EventHandlerConfigError("Request fresh approval.");
  if (!requested) throw new EventHandlerConfigError("Ask for a Slack channel name or ID.");
  const { connection, slackUserId, signal } = await slackActor(actor).catch(() => {
    throw new EventHandlerConfigError("Connect Slack and verify your Slack membership first.");
  });
  return scheduleDestination({
    resolve: channel => resolveJoinedChannel(connection, slackUserId, channel, { action: "post", requireMembership: true }, signal),
  }, requested, pinned).catch(error => { throw new EventHandlerConfigError(error.message); });
}

export async function eventChannelTarget(item: { organizationId: string; id: string; targetChatId: string | null }, userId: string, memberId: string) {
  const { organizationId, targetChatId } = item;
  const current = targetChatId && await db.query.eventHandler.findFirst({
    where: { organizationId, id: item.id, createdByUserId: userId, status: "active", deliveryChannel: "chat", targetChatId },
    columns: { sourceId: true },
  });
  const chat = current && await db.query.chat.findFirst({
    where: { organizationId, id: targetChatId! }, columns: { platform: true, chatType: true, channelId: true, threadRootId: true },
  });
  // Another app's chat that no longer belongs to this member.
  if (chat && chat.platform !== "slack") throw new Error("destination_changed");
  if (!chat || chat.chatType !== "group" || !/^[CG][A-Z0-9]+$/.test(chat.channelId)) throw new Error("slack_channel_unavailable");
  const actor = await slackActor({ organizationId, userId });
  if (actor.memberId !== memberId) throw new Error("slack_member_unavailable");
  if (actor.connection.id !== chat.threadRootId) throw new Error("slack_installation_changed");
  const target = await resolveJoinedChannel(actor.connection, actor.slackUserId, chat.channelId, { action: "post", scheduled: true }, actor.signal);
  if (!target.ok) throw new Error(target.error);
  if (!target.schedulable || (target.external && !await eventSourceAllowsExternal(organizationId, current.sourceId))) {
    throw new Error("slack_task_audience_unavailable");
  }
  return target;
}
