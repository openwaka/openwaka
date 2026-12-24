import { db } from "@waka/db";

import type { ReminderRoom } from "../../lib/reminder-destination";
import { resolveSlackChannelPolicy } from "../../lib/slack-channel-policy";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { type chatAudience, slackNeedsReview } from "./chat-audience";
import { readSlackRoom, SLACK_VERIFICATION_MS } from "./slack-channel-meta";
import { teamsChannelRooms } from "./teams-rooms";
import { readTeamsDestination } from "./teams-scheduled";

type Chat = { platform: string; channelId: string; chatType: string };

/** Resolve names only for a single task under review. A directory outage must not prevent editing. */
export async function reminderRoom(orgId: string, chat: Chat | null, current?: Chat, audience?: Awaited<ReturnType<typeof chatAudience>>): Promise<ReminderRoom | undefined> {
  if (!chat || chat.chatType !== "group") return;
  const here = current?.platform === chat.platform && current.channelId === chat.channelId;
  const signal = AbortSignal.timeout(SLACK_VERIFICATION_MS);
  if (chat.platform === "teams") {
    const target = readTeamsDestination(chat.channelId);
    const group = target?.fields.teamsConversationType === "groupChat";
    const channels = !target || group ? [] : await teamsChannelRooms(orgId, signal).catch(() => []);
    const channel = channels.find(c => c.id === target?.room);
    return { name: channel && `${channel.teamName} › ${channel.name}`, group, current: here, thread: !!target?.fields.teamsReplyToId };
  }
  if (chat.platform !== "slack") return { thread: false, group: true };
  const [id, ts] = chat.channelId.split(":");
  // Slack Connect shows the approval in a DM, outside the original thread.
  const room: ReminderRoom = { thread: !!ts, current: here && audience?.audience !== "external" };
  if (here && audience) return {
    ...room, name: audience.channelName ? "#" + audience.channelName : `<#${id}>`, preview: slackNeedsReview(audience, true),
  };
  const connection = await db.query.slackConnection.findFirst({ where: { organizationId: orgId }, columns: { slackTeamId: true } });
  const live = await slackConnectionForTeam(connection?.slackTeamId).catch(() => null);
  if (id && live?.organizationId === orgId) {
    const info = await readSlackRoom(live.botToken, id, signal);
    if (info.channelName) room.name = "#" + info.channelName;
    if (info.audience === "external") room.preview = (await resolveSlackChannelPolicy(orgId, live.slackTeamId, id)).newPostsMode !== "auto";
  }
  return room;
}
