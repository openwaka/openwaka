import { db } from "@waka/db";

import type { ReminderRoom } from "../../lib/reminder-destination";
import { resolveSlackChannelPolicy } from "../../lib/slack-channel-policy";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { type chatAudience, slackNeedsReview } from "./chat-audience";
import { internalSlackRoom, readSlackRoom, SLACK_VERIFICATION_MS } from "./slack-channel-meta";
import { verifiedTeamsConversation } from "./teams-directory";
import { teamsChannelRooms } from "./teams-rooms";
import { readTeamsDestination } from "./teams-scheduled";

type Chat = { platform: string; channelId: string; chatType: string };
const roomId = ({ platform, channelId }: Chat) => platform === "teams" ? readTeamsDestination(channelId)?.room : channelId.split(":")[0];

/** Resolve names only for a single task under review. A directory outage must not prevent editing. */
export async function reminderRoom(orgId: string, chat: Chat | null, current?: Chat, audience?: Awaited<ReturnType<typeof chatAudience>>): Promise<ReminderRoom | undefined> {
  if (!chat || chat.chatType !== "group") return;
  const here = current?.platform === chat.platform && current.channelId === chat.channelId;
  // Others in a shared chat may not belong to the task's room. Their card names it only when it is this room or a public Slack channel.
  const named = current?.chatType !== "group" || (current.platform === chat.platform && roomId(current) === roomId(chat));
  const signal = AbortSignal.timeout(SLACK_VERIFICATION_MS);
  if (chat.platform === "teams") {
    const target = readTeamsDestination(chat.channelId);
    const group = target?.fields.teamsConversationType === "groupChat";
    const channels = !target || group || !named ? [] : await teamsChannelRooms(orgId, signal).catch(() => []);
    const channel = channels.find(c => c.id === target?.room);
    return { name: channel && `${channel.teamName} › ${channel.name}`, group, current: here, thread: !!target?.fields.teamsReplyToId };
  }
  if (chat.platform !== "slack") return { thread: false, group: true };
  const [id, ts] = chat.channelId.split(":");
  // Slack Connect shows the approval in a DM, outside the original thread.
  const room: ReminderRoom = { thread: !!ts, current: here && audience?.audience !== "external" };
  if (here && audience) return {
    ...room, preview: slackNeedsReview(audience, true),
    ...(audience.isGroupDm ? { group: true } : { name: audience.channelName ? "#" + audience.channelName : `<#${id}>` }),
  };
  const connection = await db.query.slackConnection.findFirst({ where: { organizationId: orgId }, columns: { slackTeamId: true } });
  const live = await slackConnectionForTeam(connection?.slackTeamId).catch(() => null);
  if (id && live?.organizationId === orgId) {
    const info = await readSlackRoom(live.botToken, id, signal);
    if (info.isGroupDm) room.group = true;
    else if (info.channelName && (named || info.audience === "public")) room.name = "#" + info.channelName;
    if (info.audience === "external") room.preview = (await resolveSlackChannelPolicy(orgId, live.slackTeamId, id)).newPostsMode !== "auto";
  }
  return room;
}

/** A display name or a disabled preview does not establish who can read a saved task's results. */
export async function internalTaskRoom(orgId: string, creator: string | null, chat: Chat) {
  if (chat.platform === "teams") {
    const target = readTeamsDestination(chat.channelId);
    if (creator && target && await verifiedTeamsConversation(orgId, creator, target.fields)) {
      return target.fields.teamsConversationType === "groupChat" ? "an internal Teams group chat" : "an internal Teams channel";
    }
  }
  if (chat.platform === "slack") {
    const connection = await db.query.slackConnection.findFirst({ where: { organizationId: orgId }, columns: { slackTeamId: true } });
    const live = await slackConnectionForTeam(connection?.slackTeamId, true);
    const id = chat.channelId.split(":")[0];
    if (live?.organizationId === orgId && id) {
      const room = await internalSlackRoom(live, id, AbortSignal.timeout(SLACK_VERIFICATION_MS));
      if (room) return "internal Slack channel " + (room.channelName ? "#" + room.channelName : `<#${id}>`);
    }
  }
}
