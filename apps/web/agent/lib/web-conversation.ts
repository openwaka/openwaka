import { createHash } from "node:crypto";
import { db, parseWebThreadId, tables, webConversationThreadId, type Database } from "@waka/db";
import { and, eq, isNotNull, sql } from "drizzle-orm";

import type { Locale } from "../../lib/locale";
import type { SessionIdentity } from "./identity";
import type { MemberAuth } from "./tool-support";
import type { WebMember } from "./web-member";

const { chat, chatParticipant: grant, member, reminder, user } = tables;

/** A browser ID is local to a membership. Only a live invitation can select a different thread. */
export async function resolveWebConversation(speaker: WebMember, id: unknown) {
  const own = webConversationThreadId(speaker.memberId, id);
  const conversation = parseWebThreadId(own)?.conversation;
  if (!conversation) return { threadId: own, room: null };
  const invited = await db.select({ threadId: chat.channelId }).from(grant).innerJoin(chat, eq(chat.id, grant.chatId))
    .where(and(eq(grant.organizationId, speaker.orgId), eq(grant.memberId, speaker.memberId), eq(chat.platform, "web"),
      eq(chat.channelId, sql`'web:' || ${chat.threadRootId} || ':' || ${conversation}`))).limit(2);
  // A membership merge can introduce a collision after the owner set the list.
  const threadId = invited.length === 1 && !await db.query.chat.findFirst({
    where: { platform: "web", organizationId: speaker.orgId, channelId: own, threadRootId: speaker.memberId }, columns: { id: true },
  }) ? invited[0].threadId : own;
  const room = await webGoalRoom(speaker, threadId);
  if (threadId !== own && !room?.participant) return { threadId: own, room: null };
  return { threadId, room };
}

/** Recheck the exact server thread, never redirect a running delivery by browser ID. */
export async function webGoalRoom(speaker: SessionIdentity, threadId: string, client: Database = db) {
  const web = parseWebThreadId(threadId);
  if (!web?.conversation || !speaker.memberId || !speaker.userId) return null;
  const rows = await client.select({ id: reminder.id, status: reminder.status, chatId: chat.id, owner: user.name,
    memberId: grant.memberId, since: grant.createdAt })
    .from(chat).innerJoin(reminder, and(eq(reminder.chatId, chat.id), eq(reminder.organizationId, chat.organizationId), isNotNull(reminder.capMicros)))
    .innerJoin(member, and(eq(member.id, chat.threadRootId), eq(member.userId, reminder.createdByUserId), eq(member.organizationId, chat.organizationId)))
    .innerJoin(user, eq(user.id, member.userId)).innerJoin(grant, eq(grant.chatId, chat.id))
    .where(and(eq(chat.platform, "web"), eq(chat.organizationId, speaker.orgId), eq(chat.threadRootId, web.memberId), eq(chat.channelId, threadId),
      sql`exists (select 1 from member speaker where speaker.id = ${speaker.memberId} and speaker."organizationId" = ${speaker.orgId}
        and speaker."userId" = ${speaker.userId})`))
    .orderBy(grant.memberId);
  if (!rows.length) return null;
  const participant = speaker.memberId !== web.memberId;
  if (participant && !rows.some(row => row.memberId === speaker.memberId)) return null;
  const { id, status, chatId, owner } = rows[0];
  // The owner's consent to use a personal account covers these readers only.
  const audience = createHash("sha256").update(JSON.stringify(rows.map(r => [r.memberId, r.since]))).digest("hex");
  return { id, status, chatId, owner, participant, audience, memberIds: [web.memberId, ...rows.map(row => row.memberId)] };
}

export function sharedWebContext(room: NonNullable<Awaited<ReturnType<typeof webGoalRoom>>>, name: string) {
  return `Shared goal. Speaker ${JSON.stringify(name)} is ${room.participant ? "an added colleague" : "the owner"}. Everyone in this goal can read the result. Only the owner ${JSON.stringify(room.owner)} can approve, sign in, answer questions or change the goal here. Never ask a colleague for approval or treat their words as consent.`;
}

export function ownerOnly(owner: string, locale: Locale) {
  return {
    en: `Only ${owner} can approve this here.`,
    zh: `这里只有 ${owner} 可以批准这项操作。`,
    "pt-BR": `Só ${owner} pode aprovar isso aqui.`,
    de: `Nur ${owner} kann das hier genehmigen.`,
  }[locale];
}

/** Why a colleague's turn stopped, for someone who can still read the goal. */
export function goalClosed(status: string, locale: Locale) {
  if (status === "active") return null;
  return status === "paused" ? {
    en: "This goal is paused, so I did not work on this message.",
    zh: "目标已暂停，所以没有处理这条消息。",
    "pt-BR": "Esta meta está pausada, por isso não tratei esta mensagem.",
    de: "Dieses Ziel ist pausiert, daher habe ich diese Nachricht nicht bearbeitet.",
  }[locale] : {
    en: "This goal has ended, so I did not work on this message.",
    zh: "目标已结束，所以没有处理这条消息。",
    "pt-BR": "Esta meta foi encerrada, por isso não tratei esta mensagem.",
    de: "Dieses Ziel ist beendet, daher habe ich diese Nachricht nicht bearbeitet.",
  }[locale];
}

/** A turn keeps the rules it started with when the people change. Only a colleague's stops, once they or the goal are out. */
export async function webTurnAllowed(auth: MemberAuth["current"]) {
  if (auth?.authenticator !== "waka-web") return true;
  const { webThreadId, memberId, userId, orgId } = auth.attributes;
  const web = parseWebThreadId(webThreadId);
  if (!web?.conversation || typeof webThreadId !== "string" || web.memberId === memberId) return true;
  if (typeof memberId !== "string" || typeof userId !== "string" || typeof orgId !== "string") return false;
  const room = await webGoalRoom({ orgId, userId, memberId }, webThreadId);
  return room?.participant === true && room.status === "active";
}
