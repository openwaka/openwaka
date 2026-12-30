import { createHash } from "node:crypto";
import { db, openChannelSecret, privateChatPrefix, sealChannelSecret, tables } from "@waka/db";
import { and, desc, eq, gt, like, sql } from "drizzle-orm";
import { transcriptOf } from "eve/client";
import type { SessionAuthContext } from "eve/context";
import { sessions } from "eve/server";
import { z } from "zod";

import { isNativeClientEnabled } from "../../lib/feature-flags";
import { reminderChatOf } from "./identity";
import { toolReply } from "./tool-reply";
import { verifiedChat } from "./verified-chat";

const cache = tables.chatStateCache;
/** Eve ends a session after 30 idle days, and its messages can be gone from then on. */
const TTL_MS = 30 * 24 * 60 * 60_000;
/** A Slack or Teams private chat holds one session per thread, so the latest few cover "what we just talked about". */
const MAX_CHATS = 3;
const MAX_LINES = 2_000;
const MAX_MESSAGES = 40;
const MAX_MESSAGE_CHARS = 4_000;
const MAX_TOTAL_CHARS = 16_000;
const READ_TIMEOUT_MS = 5_000;

export const privateChatApps = ["telegram", "whatsapp", "imessage", "slack", "teams"] as const;
export type PrivateChatApp = typeof privateChatApps[number];
export type PrivateChatMember = { orgId: string; userId: string; memberId: string };

const stored = z.object({
  sessionId: z.string(),
  auth: z.object({
    authenticator: z.string(), issuer: z.string().optional(), subject: z.string().optional(),
    principalId: z.string(), principalType: z.literal("user"),
    attributes: z.record(z.string(), z.union([z.string(), z.array(z.string())])),
  }),
});

/** The other chat app and the member, when they write to Waka in their own private chat there. Null for scheduled and event runs. */
function ownPrivateChat(auth: SessionAuthContext | null | undefined) {
  const chat = auth?.principalType === "user" ? reminderChatOf(auth) : null;
  if (!auth || chat?.chatType !== "p2p" || chat.platform === "web" || chat.platform === "email") return null;
  const { orgId, memberId, userId, scheduledOccurrenceId, scheduledSegmentId, eventRunId } = auth.attributes;
  if (typeof orgId !== "string" || typeof memberId !== "string" || !memberId || userId !== auth.principalId ||
      scheduledOccurrenceId || scheduledSegmentId || eventRunId) return null;
  return { app: chat.platform satisfies PrivateChatApp, orgId, memberId, userId: auth.principalId };
}

const keyOf = (app: PrivateChatApp, sessionId: string) => `${app}:${createHash("sha256").update(sessionId).digest("hex")}`;

/** Remembers which session holds a member's private chat, so that they can carry on with it in the Waka app. Keeps no message text. */
export async function rememberPrivateChat(session: { id: string; parent?: unknown; auth: { current?: SessionAuthContext | null } }) {
  const auth = session.auth.current, chat = ownPrivateChat(auth);
  // A subagent runs as the same person in a session of its own.
  if (!auth || !chat || session.parent || !await isNativeClientEnabled(chat.orgId)) return;
  const row = { value: sealChannelSecret(JSON.stringify({ sessionId: session.id, auth })), updatedAt: new Date(), expiresAt: new Date(Date.now() + TTL_MS) };
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix LIKE ${privateChatPrefix("%")} AND expires_at <= now()`);
  await db.insert(cache).values({ keyPrefix: privateChatPrefix(chat.memberId), cacheKey: keyOf(chat.app, session.id), ...row })
    .onConflictDoUpdate({ target: [cache.keyPrefix, cache.cacheKey], set: row });
}

export async function forgetPrivateChat(session: { id: string; auth: { current?: SessionAuthContext | null } }) {
  const chat = ownPrivateChat(session.auth.current);
  if (chat) await db.delete(cache).where(and(eq(cache.keyPrefix, privateChatPrefix(chat.memberId)), eq(cache.cacheKey, keyOf(chat.app, session.id))));
}

/** Eve wraps a Slack message in sender and thread details, and escapes its own tags inside the content. */
const written = (text: string) => /[\s\S]*\n<content>\n([\s\S]*)\n<\/content>\n<\/slack_message(?:_edit)?>$/.exec(text)?.[1] ?? text;

type Events = Parameters<typeof transcriptOf>[0];

/** What the member wrote and what Waka answered. The prompt of a scheduled run is Waka's own, so only its result is kept. */
export function privateTranscript(events: Events, auth: Pick<SessionAuthContext, "principalId" | "issuer">) {
  const own = new Set<string>();
  const posts = new Map<string, { name: string; input: unknown }>();
  const kept = [...events].map((event) => {
    // Give transcriptOf only the delivered answer, so clears and conversation selection still apply.
    if (event.type === "call.requested" && ["send_slack_chart", "goal"].includes(event.data.capability.name)) {
      posts.set(event.data.callId, { name: event.data.capability.name, input: event.data.input });
    }
    if (event.type === "call.settled" && event.data.outcome === "completed") {
      const post = posts.get(event.data.callId);
      const text = post && toolReply(post.name, post.input, event.data.output);
      if (text) return { ...event, type: "content.completed" as const,
        data: { partId: event.data.callId, kind: "text", phase: "reply", value: text } };
    }
    if (event.type === "delivery.admitted") {
      // Eve records who sent a delivery without its attributes. Each scheduled run has an issuer of its own.
      const { deliveryId, principal } = event.data;
      if (principal?.id === auth.principalId && principal.issuer === auth.issuer) own.add(deliveryId);
    }
    return event.type === "delivery.consumed" && !own.has(event.data.deliveryId)
      ? { ...event, data: { ...event.data, parts: [], history: [] } } : event;
  });
  return transcriptOf(kept, { maxMessages: MAX_MESSAGES }).messages.map((message) => {
    const text = message.role === "user" ? written(message.text) : message.text;
    return {
      from: message.role === "user" ? "member" as const : "waka" as const,
      text: text.length > MAX_MESSAGE_CHARS ? text.slice(0, MAX_MESSAGE_CHARS) + "…" : text,
    };
  });
}

/** Null when the chat is not this member's own. */
function openRow(member: PrivateChatMember, row: { cacheKey: string; value: string }) {
  const { sessionId, auth } = stored.parse(JSON.parse(openChannelSecret(row.value)));
  const chat = ownPrivateChat(auth);
  if (!chat || row.cacheKey !== keyOf(chat.app, sessionId) || chat.orgId !== member.orgId ||
      chat.memberId !== member.memberId || chat.userId !== member.userId) return null;
  return { app: chat.app, sessionId, auth };
}

/** The member as they last wrote in the private chat that this session holds, and when. Null for any other session. */
export async function privateChatSender(member: PrivateChatMember, app: PrivateChatApp, sessionId: string) {
  const [row] = await db.select({ cacheKey: cache.cacheKey, value: cache.value, wroteAt: cache.updatedAt }).from(cache).where(and(
    eq(cache.keyPrefix, privateChatPrefix(member.memberId)), eq(cache.cacheKey, keyOf(app, sessionId)), gt(cache.expiresAt, new Date()),
  ));
  const auth = row && openRow(member, row)?.auth;
  return auth ? { auth, wroteAt: row.wroteAt } : null;
}

/** Null when the chat no longer belongs to this member, is no longer linked, or cannot be read. */
async function readChat(member: PrivateChatMember, row: { cacheKey: string; value: string }) {
  const chat = openRow(member, row);
  if (!chat) return null;
  const { sessionId, auth } = chat;
  const room = await verifiedChat({ current: auth });
  if (!room || room.sharedRoom) return null;
  const events = [];
  for await (const event of sessions.attach(sessionId).stream({
    startIndex: -MAX_LINES, follow: false, signal: AbortSignal.timeout(READ_TIMEOUT_MS),
  })) events.push(event);
  return { app: chat.app, lastActivityAt: events.at(-1)?.meta?.at ?? null, messages: privateTranscript(events, auth) };
}

/** The member's latest private chats with Waka in other chat apps, newest first. */
export async function readPrivateChats(member: PrivateChatMember, app?: PrivateChatApp) {
  const rows = await db.select({ cacheKey: cache.cacheKey, value: cache.value }).from(cache).where(and(
    eq(cache.keyPrefix, privateChatPrefix(member.memberId)), gt(cache.expiresAt, new Date()), app && like(cache.cacheKey, `${app}:%`),
  )).orderBy(desc(cache.updatedAt)).limit(MAX_CHATS);
  const read = await Promise.all(rows.map((row) => readChat(member, row).catch(() => null)));
  let left = MAX_TOTAL_CHARS;
  const chats = read.flatMap((chat) => {
    if (!chat) return [];
    const messages: typeof chat.messages = [];
    for (const message of chat.messages.toReversed()) {
      if (message.text.length > left) break;
      left -= message.text.length;
      messages.unshift(message);
    }
    return messages.length ? [{ ...chat, messages, earlierMessagesLeftOut: messages.length < chat.messages.length }] : [];
  });
  return { chats, unreadable: read.filter((chat) => !chat).length };
}
