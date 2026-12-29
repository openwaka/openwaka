import { slackMessagesStopped } from "../../lib/api/slack-invitations";
import { joinedSlackChannels } from "../../lib/slack-joined-channels";
import type { RoutineTeam } from "../../lib/proactive-updates";
import { historyLimits, readHistory } from "./slack-channel-history";
import { readSlackRoom, SLACK_VERIFICATION_MS, verifiedSlackAudience } from "./slack-channel-meta";
import { postSlackChannelMessage } from "./slack-external-review";
import { scheduledSlackMember, type SlackUser } from "./slack-member";
import { lastProactivePostAt, recentProactivePosts, rememberProactivePost } from "./slack-proactive-cache";
import { slackThreadActivity } from "./slack-thread-cache";
import { requestSlack, type SlackWebhookConnection } from "./slack-webhook";
import { slackContact } from "./team-directory";
import { HISTORY_CHARS, type ChatReader, type RoutineChat } from "./team-lookup";

type ReaderOptions = {
  connection: SlackWebhookConnection;
  /** The channel an answer goes to. It can be private: the answer stays with the people who can read it. */
  currentChannelId?: string;
  /** The message that started the turn. It is not evidence for its own answer. */
  triggerTs?: string;
  /** Look at the messages Waka has saved before asking Slack. */
  savedFirst?: boolean;
};

/** The public channels Waka has joined, without guests or people from other companies. */
export function slackReader({ connection, currentChannelId, triggerTs, savedFirst }: ReaderOptions): ChatReader {
  const { appId, botToken, botUserId, slackTeamId } = connection;
  return {
    async list() {
      const joined = await joinedSlackChannels(botToken, AbortSignal.timeout(SLACK_VERIFICATION_MS), true);
      return joined.filter(channel => !channel.isPrivate && !channel.isExternal).map(({ id, name }) => ({ id, name }));
    },
    async find(requested) {
      const channel = requested.replace(/^<#([CG][A-Z0-9]+)(?:\|[^>]*)?>$/, "$1");
      const signal = AbortSignal.timeout(SLACK_VERIFICATION_MS);
      const name = channel.replace(/^#/, "").toLowerCase();
      const id = /^[CG][A-Z0-9]+$/.test(channel) ? channel
        : (await joinedSlackChannels(botToken, signal, true)).find(item => item.name.toLowerCase() === name)?.id;
      if (!id) return null;
      const room = await readSlackRoom(botToken, id, signal);
      if (!room.isMember || room.archived || room.isGroupDm) return null;
      if (room.audience !== "public" && !(room.audience === "private" && id === currentChannelId)) return null;
      if (await verifiedSlackAudience(room.audience, botToken, slackTeamId, id, [botUserId], signal) !== room.audience) return null;
      return { id, name: room.channelName ?? id };
    },
    async read(room, { threadTs, beforeTs }) {
      const history = await readHistory({ channelId: room.id, slackTeamId, botToken, label: "#" + room.name,
        ...(savedFirst && { connectionId: connection.id, orgId: connection.organizationId }) }, {
        limit: historyLimits.defaultLimit, budget: HISTORY_CHARS, threadTs, beforeTs: threadTs ? undefined : beforeTs, triggerTs, savedFirst,
      });
      if ("error" in history) return { error: "Slack did not return the messages (" + history.error + ")." };
      const root = threadTs && history.messages.find(message => message.ts === threadTs);
      return {
        context: history.context, hasMore: history.hasMore, saved: history.saved,
        wholeThread: !!root && !history.hasMore && (root.thread_ts ?? threadTs) === threadTs,
        messages: history.messages.map(({ ts, user, bot_id: bot, app_id: app, text }) => ({
          ts, text: text ?? "", own: user === botUserId || app === appId, ...(user && !bot && user !== botUserId && { person: user }),
        })),
      };
    },
  };
}

/** Opens the DM first: its channel ID is what a reply arrives with. */
async function openDm(connection: SlackWebhookConnection, slackUserId: string, signal: AbortSignal) {
  const opened = await requestSlack({ botToken: connection.botToken, signal }, "conversations.open", { users: slackUserId });
  const channelId = (opened.channel as { id?: unknown } | undefined)?.id;
  if (!opened.ok || typeof channelId !== "string" || !/^D[A-Z0-9]+$/.test(channelId)) throw new Error("slack_dm_unavailable");
  return channelId;
}

export function slackRoutineChat(team: RoutineTeam, connection: SlackWebhookConnection): RoutineChat {
  const { id: connectionId, botToken, slackTeamId } = connection;
  const stopped = (slackUserId: string) => slackMessagesStopped({ organizationId: team.id, slackTeamId }, slackUserId);
  return {
    ...slackReader({ connection, savedFirst: true }),
    app: "slack",
    installerId: team.slackConnection?.createdById,
    about: "Channels are Slack channels. To address someone in a channel, write <@ID>.",
    async admin(admins) {
      const signal = AbortSignal.timeout(SLACK_VERIFICATION_MS);
      for (const admin of admins) {
        const person = await scheduledSlackMember(botToken, slackTeamId, team.id, admin.email, undefined, signal).catch(() => undefined);
        if (person?.id === admin.memberId && !await stopped(person.slackUserId)) return { id: person.slackUserId, label: `<@${person.slackUserId}>` };
      }
      return null;
    },
    async teammate(id) {
      if (!/^[UW][A-Z0-9]+$/.test(id)) return null;
      const info = await requestSlack({ botToken, signal: AbortSignal.timeout(SLACK_VERIFICATION_MS) }, "users.info", { user: id }).catch(() => null);
      if (!info?.ok || !slackContact(info.user as SlackUser, id, slackTeamId)) return null;
      return await stopped(id) ? "stopped" : { id, label: `<@${id}>` };
    },
    openDm: (id, signal) => openDm(connection, id, signal),
    post: ({ channelId, threadTs }, text, signal) => postSlackChannelMessage(botToken, channelId, text, signal, threadTs),
    paused: async (channelId, threadTs) => await slackThreadActivity(connection, channelId, threadTs) === "muted",
    remember: (channelId, root, { to, ...post }) => rememberProactivePost(connectionId, channelId, root, { ...post, to: to?.id }),
    lastPostAt: channelId => lastProactivePostAt(connectionId, channelId),
    recentPosts: async kind => (await recentProactivePosts(connectionId, kind)).map(({ to, ...post }) => ({ ...post, ...(to && { to: `<@${to}>` }) })),
  };
}
