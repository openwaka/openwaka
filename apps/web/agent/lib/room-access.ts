import { db } from "@waka/db";
import { canManageReminder, isCreatorOnlyTask, isTeammatesRoomTask, type ReminderActor } from "@waka/db/reminder-management";

import { slackConnectionForTeam } from "../../lib/slack-connection";
import { slackChannelVisible, SLACK_VERIFICATION_MS } from "./slack-channel-meta";
import { scheduledSlackMember } from "./slack-member";
import { roomPerson } from "./teams-directory";
import { readTeamsDestination } from "./teams-scheduled";

/**
 * Whether this member can open a Slack or Teams room right now: a public Slack channel, or a room they are in.
 * False when the app does not confirm it.
 */
async function canOpenRoom(organizationId: string, userId: string, chat: { platform: string; channelId: string }) {
  if (chat.platform === "teams") {
    const target = readTeamsDestination(chat.channelId);
    return !!target && !!await roomPerson(organizationId, userId, target.fields);
  }
  if (chat.platform !== "slack") return false;
  const [channel] = chat.channelId.split(":");
  const [connection, user] = await Promise.all([
    db.query.slackConnection.findFirst({ where: { organizationId }, columns: { slackTeamId: true } }),
    db.query.user.findFirst({ where: { id: userId }, columns: { email: true } }),
  ]);
  const live = connection && await slackConnectionForTeam(connection.slackTeamId, true);
  if (!channel || !user || live?.organizationId !== organizationId) return false;
  const signal = AbortSignal.timeout(SLACK_VERIFICATION_MS);
  const linked = await scheduledSlackMember(live.botToken, live.slackTeamId, organizationId, user.email, undefined, signal);
  return !!linked && await slackChannelVisible(live.botToken, channel, undefined, linked.slackUserId, signal);
}

type RoomTask = Parameters<typeof isTeammatesRoomTask>[1] & { chat: { platform: string; channelId: string } | null };

/** The task's chat when this admin can change a teammate's instruction there now. Undefined when they cannot, or when the rule does not apply. */
async function openRoom(actor: ReminderActor, task: RoomTask) {
  if (!task.chatId || !task.chat || actor.userId === null || !canManageReminder(actor, task) || !isTeammatesRoomTask(actor, task)) return;
  return await canOpenRoom(actor.organizationId, actor.userId, task.chat).catch(() => false) ? task.chatId : undefined;
}

/** Whether the edit form must lock the instruction: it is a teammate's, and this person cannot open its room. */
export async function instructionLocked(actor: ReminderActor, task: RoomTask): Promise<boolean> {
  return isCreatorOnlyTask(actor, task) && !await openRoom(actor, task);
}

/**
 * An admin can change the instruction of a teammate's task only in a room they can open. Its runs read the room for the
 * creator, so a new instruction could otherwise bring a private channel's messages to someone outside it.
 */
export async function withRoomAccess<A extends ReminderActor>(
  actor: A,
  task: RoomTask & { instruction: string } | null,
  instruction: unknown,
): Promise<A & { openChatId?: string }> {
  if (!task || instruction === undefined || instruction === task.instruction) return actor;
  return { ...actor, openChatId: await openRoom(actor, task) };
}
