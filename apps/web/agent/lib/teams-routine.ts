import { db } from "@waka/db";

import type { RoutineTeam } from "../../lib/proactive-updates";
import { readTeamsSettings, teamsEnabled } from "../../lib/teams-config";
import { HISTORY_CHARS, type Person, type Room, type RoutineChat } from "./team-lookup";
import { teamsGraphRead } from "./teams-channel-members";
import { installedTeamsHandle, teamsRetryCheck, validService } from "./teams-directory";
import { teamsChannelReaders } from "./teams-event-access";
import { noteTeamsReply } from "./teams-follow";
import {
  isTeamsShared, readTeamsProactivePost, recentTeamsProactivePosts, rememberTeamsProactivePost, teamsFollowEnabled,
} from "./teams-history";
import { privateTeamsChat } from "./teams-interactions";
import { connectorFetch } from "./teams-messaging";
import { renderTeamsMessage, teamsMessage, teamsMessageList, type TeamsGraphMessage } from "./teams-room-history";
import { listTeams } from "./teams-rooms";

const READ_MS = 30_000;
/** Opening a place comes before the turn and its own time limit. */
export const OPEN_MS = 10_000;
const POSTS = 20;
const THREAD_REPLIES = 50;

/** The Teams installation a routine may use, or null while Teams is off, unfinished or not connected. */
export async function teamsRoutineLink(team: RoutineTeam) {
  const link = team.teamsConnection && await db.query.teamsConnection.findFirst({ where: { organizationId: team.id } });
  if (!link?.botId || !validService(link.serviceUrl) || !readTeamsSettings() || !await teamsEnabled(team.id)) return null;
  return { ...link, botId: link.botId, serviceUrl: link.serviceUrl, orgId: team.id, connectionId: link.id };
}
export type TeamsLink = NonNullable<Awaited<ReturnType<typeof teamsRoutineLink>>>;

/**
 * One Teams team, `place`. Only its members can open its channels, unlike a public Slack channel, so a run never reads
 * one Teams team and writes in another, or to someone who is not in it. Null when Teams no longer lists the team.
 */
export async function teamsRoutineChat(team: RoutineTeam, link: TeamsLink, place: string, signal = AbortSignal.timeout(OPEN_MS)): Promise<RoutineChat | null> {
  const { orgId, connectionId, teamsTenantId: tenantId, botId, serviceUrl } = link;
  const settings = readTeamsSettings()!;
  const [home] = (await listTeams(orgId, signal, place)).teams;
  if (!home?.groupId) return null;
  const groupId = home.groupId;
  const channels = home.conversations.filter(channel => !channel.type || channel.type === "standard").map(({ id, name }) => ({ id, name }));
  const at = (room: string) => ({ orgId, connectionId, room });
  const readers = (channelId: string, signal?: AbortSignal) =>
    teamsChannelReaders(link, channelId, { channelData: { team: { aadGroupId: groupId }, channel: { id: channelId } } }, signal);
  const handle = (state: Parameters<typeof installedTeamsHandle>[1], signal: AbortSignal) =>
    installedTeamsHandle(settings, { tenantId, serviceUrl, bot: { id: botId }, ...state }, signal, connectorFetch);

  /** An admin can limit Waka to mentions in a channel. Nothing unasked happens there. */
  const open = async (channelId: string) => !await isTeamsShared(at(channelId)) && await teamsFollowEnabled(at(channelId));

  async function find(requested: string): Promise<Room | null> {
    const name = requested.replace(/^#/, "").toLowerCase();
    const channel = channels.find(item => item.id === requested) ?? channels.find(item => item.name.toLowerCase() === name);
    return channel && await open(channel.id) && await readers(channel.id) ? channel : null;
  }

  function graph(path: string[], query: Record<string, string> = {}) {
    return teamsGraphRead(tenantId, ["teams", groupId, "channels", ...path], new URLSearchParams(query), AbortSignal.timeout(READ_MS));
  }

  function readMessage(message: TeamsGraphMessage) {
    const own = message.from?.application?.id?.toLowerCase() === settings.appId.toLowerCase();
    return { ts: message.id, text: renderTeamsMessage(message)?.text ?? "", own, ...(message.from?.user?.id && { person: message.from.user.id }) };
  }

  /** What the model sees. A person's ID lets it write to them. */
  function shown(messages: TeamsGraphMessage[], budget: { left: number }) {
    return messages.flatMap(message => {
      const item = renderTeamsMessage(message);
      if (!item || (budget.left -= item.text.length) < 0) return [];
      const { id: ts, ...rest } = item;
      return [{ ts, ...rest, ...(message.from?.user?.id && { userId: message.from.user.id }) }];
    });
  }

  return {
    app: "teams",
    about: `Channels are those of the Microsoft Teams team “${home.name}”. Its members can read them, other people cannot. Address people by their name.`,
    installerId: link.createdById,
    list: async () => (await Promise.all(channels.map(async channel => await open(channel.id) ? [channel] : []))).flat(),
    find,
    async read(room, { threadTs, beforeTs }) {
      if (beforeTs && !threadTs) return { error: "Teams returns only the latest posts of a channel." };
      const messages = [room.id, "messages"], budget = { left: HISTORY_CHARS };
      const [page, first] = await Promise.all(threadTs
        ? [graph([...messages, threadTs, "replies"], { $top: String(THREAD_REPLIES) }), graph([...messages, threadTs])]
        : [graph(messages, { $top: String(POSTS), $expand: "replies" })]);
      if (page.status === 403) return { error: "Setall has no access to the messages of this Teams team." };
      const data = page.status === 200 ? teamsMessageList.safeParse(page.body).data : undefined;
      const root = first?.status === 200 ? teamsMessage.safeParse(first.body).data : undefined;
      if (!data || (threadTs && !root)) return { error: "Teams did not return the messages." };
      const next = !!data["@odata.nextLink"];
      if (root) {
        const thread = [root, ...data.value.toSorted((a, b) => a.createdDateTime.localeCompare(b.createdDateTime))];
        const context = shown(thread, budget);
        return { context, hasMore: next || budget.left < 0, wholeThread: !next && budget.left >= 0, messages: thread.map(readMessage) };
      }
      // Newest activity first. The replies of a post are in the order people wrote them.
      const posts = data.value.map(({ replies, ...post }) => ({ post, replies: (replies ?? []).toSorted((a, b) => a.createdDateTime.localeCompare(b.createdDateTime)) }));
      const context = posts.flatMap(({ post, replies }) => {
        const [opening] = shown([post], budget), answers = shown(replies.slice(-POSTS), budget);
        return opening || answers.length ? [{ ...(opening ?? { ts: post.id, text: "[deleted]" }), ...(answers.length && { replies: answers }) }] : [];
      });
      return { context, hasMore: next || budget.left < 0, wholeThread: false, messages: posts.flatMap(({ post, replies }) => [post, ...replies.slice(-POSTS)]).map(readMessage) };
    },
    async admin(admins) {
      const people = await readers(place);
      for (const { memberId } of admins) {
        const person = await people?.memberPerson(memberId);
        if (person) return { id: person.id, label: person.name?.trim() || "an admin" };
      }
      return null;
    },
    async teammate(id): Promise<Person | null> {
      const person = await (await readers(place))?.directoryPerson(id);
      return person ? { id: person.id, label: person.name?.trim() || "a teammate" } : null;
    },
    async openDm(userId, signal) {
      const chat = await privateTeamsChat(handle({ conversationType: "channel", conversationId: place }, signal), { tenantId, botId, userId });
      if (!chat) throw new Error("teams_dm_unavailable");
      return chat;
    },
    async post({ channelId, threadTs, dm }, text, signal) {
      const target = handle(dm ? { conversationType: "personal", conversationId: channelId, replyToActivityId: null } : {
        conversationType: "channel", conversationId: threadTs ? `${channelId};messageid=${threadTs}` : channelId, replyToActivityId: threadTs ?? null,
      }, signal);
      // Someone from outside can join while Teams makes Waka wait.
      const { id } = await teamsRetryCheck.run(async () => dm || !!await readers(channelId, signal), () => target.sendActivity(text));
      if (id) await noteTeamsReply({ orgId, teamsConnectionId: connectionId }, target, { id, text }, id);
      return id || undefined;
    },
    // A channel where Waka may only answer mentions is not open to a run at all.
    paused: async () => false,
    remember: (channelId, root, { kind, text, to }) => rememberTeamsProactivePost(at(channelId), root, { kind, text, team: place, to: to?.label }),
    lastPostAt: async channelId => (await readTeamsProactivePost(at(channelId)))?.at ?? null,
    recentPosts: kind => recentTeamsProactivePosts(link, place, kind),
  };
}
