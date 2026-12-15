import { db } from "@waka/db";

import { getLarkChatInfo } from "../../lib/lark-api";
import { larkConnectionById } from "../../lib/lark-connection";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { currentLarkLink } from "./lark-auth";
import { slackThreadTarget } from "./slack-auth";
import { readSlackRoom, verifiedSlackAudience, type SlackAudience } from "./slack-channel-meta";
import { resolveSlackMember, scheduledSlackMember } from "./slack-member";
import { memberScope, requireMember, type MemberAuth } from "./tool-support";

type ChatAudience = { audience: SlackAudience; room?: [string, string] };
const unknown: ChatAudience = { audience: "unknown" };

async function slackRoom(auth: MemberAuth, signal: AbortSignal): Promise<ChatAudience> {
  const identity = memberScope(auth);
  const attrs = auth.current?.attributes;
  if (!identity || !attrs || typeof attrs.slackTeamId !== "string") return unknown;
  const team = attrs.slackTeamId;
  const scheduled = !!attrs.scheduledOccurrenceId;
  const thread = scheduled ? attrs.threadId : attrs.slackThreadId;
  if (typeof thread !== "string") return unknown;
  const { channelId } = slackThreadTarget(thread);
  const connection = await slackConnectionForTeam(team, true);
  if (connection?.organizationId !== identity.orgId) return unknown;
  const { botToken, botUserId } = connection;
  const room = await readSlackRoom(botToken, channelId);
  if (channelId.startsWith("D") && room.audience !== "direct") return unknown;
  const verified = [botUserId];
  if (scheduled) {
    await requireMember(auth);
    const recipient = identity.memberId ?? attrs.scheduledRecipientMemberId;
    if (typeof recipient !== "string" || (room.audience === "direct" && !room.peer)) return unknown;
    const member = await db.query.member.findFirst({
      where: { id: recipient, organizationId: identity.orgId, ...(identity.userId && { userId: identity.userId }) },
      columns: {}, with: { user: { columns: { email: true } } },
    });
    if (!member) return unknown;
    const peer = room.audience === "direct" ? room.peer : undefined;
    const linked = await scheduledSlackMember(botToken, team, identity.orgId, member.user.email, peer);
    if (linked?.id !== recipient) return unknown;
  } else {
    const sender = attrs.slackUserId;
    if (typeof sender !== "string" || (room.audience === "direct" && room.peer !== sender)) return unknown;
    const linked = await resolveSlackMember(sender, team, false, true);
    if (!linked || linked.memberId !== identity.memberId || linked.userId !== identity.userId || linked.orgId !== identity.orgId) return unknown;
    verified.push(sender);
  }
  const audience = await verifiedSlackAudience(room.audience, botToken, team, channelId, verified, signal);
  return { audience, room: [team, channelId] };
}

async function larkRoom(auth: MemberAuth, signal: AbortSignal): Promise<ChatAudience> {
  const identity = memberScope(auth);
  const attrs = auth.current?.attributes;
  if (!identity || !attrs || typeof attrs.larkConnectionId !== "string" || typeof attrs.larkChatId !== "string") {
    return unknown;
  }
  const connectionId = attrs.larkConnectionId;
  const chatId = attrs.larkChatId;
  const scheduled = !!attrs.scheduledOccurrenceId;
  if (scheduled) {
    await requireMember(auth);
  } else if (!(await currentLarkLink(auth.current, connectionId))) {
    return unknown;
  }
  const connection = await larkConnectionById(connectionId);
  if (!connection || connection.organizationId !== identity.orgId) return unknown;
  const info = await getLarkChatInfo(
    { domain: connection.domain, appId: connection.appId, appSecret: connection.appSecret },
    chatId,
    { signal },
  );
  if (info.chatMode === "p2p") {
    if (attrs.larkChatType === "group" || info.external === true) return unknown;
    return { audience: "direct" };
  }
  if (info.chatMode === "group" || info.chatMode === "topic") {
    if (attrs.larkChatType === "p2p") return unknown;
    if (info.external === false) return { audience: "private", room: [connectionId, chatId] };
    if (info.external === true) return { audience: "external", room: [connectionId, chatId] };
    return unknown;
  }
  return unknown;
}

// Share directory reads for one principal and turn. Execution and delivery omit the cache key.
const reads = new WeakMap<object, WeakMap<object, Promise<ChatAudience>>>();
export async function chatAudience(auth: MemberAuth, readScope?: AbortSignal | { id: string } | null): Promise<ChatAudience> {
  const principal = auth.current;
  if (!principal) return unknown;
  if (principal.authenticator !== "waka-slack" && principal.authenticator !== "waka-lark") {
    return ["waka-web", "waka-telegram", "waka-whatsapp"].includes(principal.authenticator) ? { audience: "direct" } : unknown;
  }
  const signal = readScope instanceof AbortSignal ? readScope : undefined;
  signal?.throwIfAborted();
  const read = () => (principal.authenticator === "waka-lark"
    ? larkRoom(auth, signal ?? new AbortController().signal)
    : slackRoom(auth, signal ?? new AbortController().signal)
  ).catch(() => {
    signal?.throwIfAborted();
    return unknown;
  });
  if (!readScope) return read();
  let cache = reads.get(readScope);
  if (!cache) reads.set(readScope, cache = new WeakMap());
  let result = cache.get(principal);
  if (!result) cache.set(principal, result = read());
  return result;
}

export function teamAudience(audience: SlackAudience) {
  return audience === "direct" || audience === "public" || audience === "private" || audience === "group";
}

export async function requireTeamAudience(auth: MemberAuth) {
  const { audience } = await chatAudience(auth);
  if (!teamAudience(audience)) throw new Error("Team resources are unavailable in this chat.");
  return audience;
}

export async function requireScheduledSlackAudience(auth: MemberAuth) {
  const { audience } = await chatAudience(auth);
  const visibility = auth.current?.attributes.scheduledVisibility;
  if (!teamAudience(audience) || (visibility !== "org" && audience !== "direct")) {
    throw new Error("slack_task_audience_unavailable");
  }
}

export async function requireScheduledLarkAudience(auth: MemberAuth) {
  const { audience } = await chatAudience(auth);
  const visibility = auth.current?.attributes.scheduledVisibility;
  if (!teamAudience(audience) || (visibility !== "org" && audience !== "direct")) {
    throw new Error("lark_task_audience_unavailable");
  }
}
