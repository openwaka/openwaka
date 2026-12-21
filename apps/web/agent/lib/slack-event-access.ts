import { db } from "@waka/db";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { joinedSlackChannels } from "../../lib/slack-joined-channels";
import { readSlackRoom, slackChannelHasMember, SLACK_VERIFICATION_MS, verifiedSlackAudience } from "./slack-channel-meta";
import { scheduledSlackMember } from "./slack-member";
import { record } from "./tool-support";

export function slackEventMessage(input: unknown, botUserId: string) {
  const event = record(input);
  if (event?.type !== "message" || typeof event.user !== "string" || !event.user ||
      event.user === botUserId || event.user === "USLACKBOT" || event.bot_id || event.bot_profile || event.app_id ||
      (event.subtype && event.subtype !== "file_share" && event.subtype !== "thread_broadcast") ||
      typeof event.channel !== "string" || !/^[CG][A-Z0-9]+$/.test(event.channel) ||
      typeof event.text !== "string" || typeof event.ts !== "string") return null;
  return { channel: event.channel, user: event.user, text: event.text, ts: event.ts };
}

/** The sender and the bot's access never authorize a listener. Verify the owner on every event. */
export async function readableSlackSource(organizationId: string, memberId: string, channel: string | null, teamId?: string) {
  const member = await db.query.member.findFirst({
    where: { id: memberId, organizationId }, columns: { id: true }, with: { user: { columns: { email: true } } },
  });
  if (!member) return null;
  const team = teamId ?? (await db.query.slackConnection.findFirst({ where: { organizationId }, columns: { slackTeamId: true } }))?.slackTeamId;
  const connection = await slackConnectionForTeam(team, true);
  if (!team || connection?.organizationId !== organizationId) return null;
  const { botToken, botUserId } = connection;
  const signal = AbortSignal.timeout(SLACK_VERIFICATION_MS);
  const owner = await scheduledSlackMember(botToken, team, organizationId, member.user.email, undefined, signal);
  if (owner?.id !== memberId) return null;
  if (channel === null) return { slackTeamId: team, slackChannelId: null, name: "Slack" };
  const id = /^[CG][A-Z0-9]+$/.test(channel) ? channel :
    (await joinedSlackChannels(botToken, signal, true)).find(c => c.name.toLowerCase() === channel.replace(/^#/, "").toLowerCase())?.id;
  if (!id) return null;
  const room = await readSlackRoom(botToken, id, signal);
  if (!room.isMember || room.archived || room.isGroupDm || (room.audience !== "public" && room.audience !== "private")) return null;
  if (room.audience === "private" && !await slackChannelHasMember(botToken, id, owner.slackUserId, signal)) return null;
  const audience = await verifiedSlackAudience(room.audience, botToken, team, id, [botUserId, owner.slackUserId], signal);
  if (audience !== room.audience) return null;
  return { slackTeamId: team, slackChannelId: id, name: "#" + (room.channelName ?? id) };
}
