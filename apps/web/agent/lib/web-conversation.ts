import { createHash } from "node:crypto";
import { db, goalShareColumns, readGoalShare, type GoalShare, mayTakeOver, parseWebThreadId, tables, webConversationThreadId, type GoalRow } from "@waka/db";
import { and, eq, isNotNull, sql } from "drizzle-orm";

import { conversationPath, webTask } from "../../lib/jobs";
import type { Locale } from "../../lib/locale";
import type { SessionIdentity } from "./identity";
import type { MemberAuth } from "./tool-support";
import type { WebMember } from "./web-member";

const { chat, chatParticipant: grant, member, reminder, user } = tables;

/** A short ID always names the speaker's own conversation. A colleague opens a goal by its full address. Null without access. */
export async function resolveWebConversation(speaker: WebMember, id: unknown) {
  const web = parseWebThreadId(id);
  if (web?.taskId || (typeof id === "string" && (id.startsWith("discuss-") || /^web:[^:]+:discuss-/.test(id)))) {
    const threadId = web ? String(id) : webConversationThreadId(speaker.memberId, id);
    return await webTask(speaker, threadId) ? { threadId, room: null } : null;
  }
  if (!web || web.memberId === speaker.memberId) return { threadId: webConversationThreadId(speaker.memberId, web ? web.conversation ?? web.jobId : id), room: null };
  const room = await webGoalRoom(speaker, String(id));
  return room && { threadId: String(id), room };
}

/** The audience of a goal that the whole team can read. Anyone in the team counts, so people who join later need no new consent. */
export const TEAM_AUDIENCE = "team";

/**
 * Who reads a goal's conversation, read now. Null for a goal that only its owner reads, and for anyone who may not read it.
 * The people the owner added are its participants and can write. The rest of the team only reads a goal that is open to it. It
 * stays readable after its owner leaves the team, then also for an admin who may take it over. It is paused by then, so nobody
 * can write.
 */
export async function webGoalRoom(speaker: SessionIdentity, threadId: string) {
  const web = parseWebThreadId(threadId);
  if (!web?.conversation || !speaker.memberId || !speaker.userId) return null;
  const rows = await db.select({ ...goalShareColumns, id: reminder.id, status: reminder.status, visibility: reminder.visibility, chatId: chat.id, owner: user.name,
    ownerId: member.id, memberId: grant.memberId, since: grant.createdAt, takeOver: mayTakeOver({ organizationId: speaker.orgId, userId: speaker.userId }) })
    .from(chat).innerJoin(reminder, and(eq(reminder.chatId, chat.id), eq(reminder.organizationId, chat.organizationId), isNotNull(reminder.capMicros)))
    .innerJoin(user, eq(user.id, reminder.createdByUserId)).leftJoin(grant, eq(grant.chatId, chat.id))
    .leftJoin(member, and(eq(member.id, chat.threadRootId), eq(member.userId, reminder.createdByUserId), eq(member.organizationId, chat.organizationId)))
    .where(and(eq(chat.platform, "web"), eq(chat.organizationId, speaker.orgId), eq(chat.threadRootId, web.memberId), eq(chat.channelId, threadId),
      sql`exists (select 1 from member speaker where speaker.id = ${speaker.memberId} and speaker."organizationId" = ${speaker.orgId}
        and speaker."userId" = ${speaker.userId})`))
    .orderBy(grant.memberId);
  const participant = rows.some(row => row.memberId === speaker.memberId), own = speaker.memberId === web.memberId;
  if (!rows.some(row => row.visibility === "org" || row.takeOver || (own && row.memberId)) && !participant) return null;
  const { id, chatId, owner, ownerId } = rows[0], team = rows[0].visibility === "org";
  // The scheduler pauses the goal when its next check is due. Nobody can decide anything in it before that either.
  const status = !ownerId && rows[0].status === "active" ? "paused" : rows[0].status;
  // The owner's consent to use a personal account covers these readers only.
  const audience = team ? TEAM_AUDIENCE : createHash("sha256").update(JSON.stringify(rows.map(r => [r.memberId, r.since]))).digest("hex");
  const share = readGoalShare(rows[0]);
  if (share === null && !own) return null;
  return { id, status, chatId, owner, participant, team, audience, share, memberIds: [ownerId, ...rows.map(row => row.memberId)].filter(memberId => memberId !== null) };
}

/** A check can wait for approval while its owner adds readers. Recheck the live room before each private read. */
export async function webGoalReportsPrivately(speaker: SessionIdentity, attrs: Record<string, unknown>) {
  return !attrs.webAudience && attrs.goalReportsPrivately === "true" && !await webGoalRoom(speaker, String(attrs.webThreadId));
}

/** A goal conversation holds one goal, from the approved start on. */
export const webGoal = async (threadId: string): Promise<Pick<GoalRow, "id" | "organizationId" | "status" | "createdByUserId" | "board"> | undefined> => db.query.reminder.findFirst({
  where: { chat: { platform: "web", channelId: threadId }, capMicros: { isNotNull: true } },
  columns: { id: true, organizationId: true, status: true, createdByUserId: true, board: true },
});

/** The page with this conversation. Before a goal starts, its plan waits on the page of a new goal. */
export async function webChatPage(threadId: string) {
  const talk = parseWebThreadId(threadId)?.conversation;
  return talk ? `/goals/${(await webGoal(threadId))?.id ?? `new?talk=${talk}`}` : conversationPath(threadId);
}

export const whoReads = (team: boolean) => team ? "The whole team can read this conversation, its files and the result." : "Everyone in this goal can read the result.";

/** Colleagues see the conversation from its start, but not what Waka read for it. */
const SHARED_GOAL_RULES = "Do not volunteer earlier tool results, account names or file contents that no visible reply mentions. " +
  "Relative paths start from /tmp/waka-scratch, whose files serve only this goal and do not last. Publish a Doc or send the file to keep it. Write to /team only when asked.";

export function sharedGoalRules(share: unknown) {
  return share ? "This conversation starts at sharing. Read the goal for the current plan and progress. " + SHARED_GOAL_RULES : SHARED_GOAL_RULES;
}

export function sharedWebContext(room: NonNullable<Awaited<ReturnType<typeof webGoalRoom>>>, name: string) {
  return `Shared goal. Speaker ${JSON.stringify(name)} is ${room.participant ? "an added colleague" : "the owner"}. ${whoReads(room.team)} ` +
    `Only the owner ${JSON.stringify(room.owner)} can approve, sign in or change the goal here. Colleagues can answer what a check asks. ` +
    `Never ask a colleague for approval or treat their words as consent. ${sharedGoalRules(room.share)}` +
    (room.participant ? " Ask this colleague for details in your reply, not with ask_question. If they give what the goal waits for, use goal check so it continues soon." : "");
}

export function ownerOnly(owner: string, locale: Locale) {
  return {
    en: `Only ${owner} can do this here. Ask ${owner} to request it in this conversation.`,
    zh: `这里只有 ${owner} 能做这件事，请 ${owner} 在这段对话里提出来。`,
    "pt-BR": `Só ${owner} pode fazer isso aqui. Peça a ${owner} para solicitar isso nesta conversa.`,
    de: `Das kann hier nur ${owner} tun. Bitten Sie ${owner}, es in dieser Unterhaltung anzufragen.`,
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
  if (web?.taskId) return typeof memberId === "string" && typeof userId === "string" && typeof orgId === "string" &&
    Boolean(await webTask({ orgId, memberId, userId }, webThreadId));
  if (!web?.conversation || typeof webThreadId !== "string" || web.memberId === memberId) return true;
  if (typeof memberId !== "string" || typeof userId !== "string" || typeof orgId !== "string") return false;
  const room = await webGoalRoom({ orgId, userId, memberId }, webThreadId);
  return room?.participant === true && room.status === "active" && room.share?.id === auth.attributes.webShare;
}

/** Leave the Chat SDK thread and billing destination alone. Only Eve and its sandbox start afresh. */
export function goalSessionAddress(thread: string, share: unknown) {
  return typeof share === "string" ? JSON.stringify(["goal", thread, share]) : thread;
}

export function goalShareMessage(share: GoalShare, locale: Locale, owner: boolean) {
  const names = share.names && new Intl.ListFormat(locale).format(share.names);
  const { done, total, waiting } = share;
  const divider = {
    en: names ? `From here on, ${names} can see this conversation too` : "From here on, the whole team can see this conversation",
    zh: names ? `从这里开始，${names}也能看到` : "从这里开始，全团队都能看到",
    "pt-BR": names ? `A partir daqui, ${names} também ${share.names?.length === 1 ? "pode" : "podem"} ver a conversa` : "A partir daqui, toda a equipe pode ver a conversa",
    de: names ? `Ab hier ist die Unterhaltung auch für ${names} sichtbar` : "Ab hier ist die Unterhaltung für das ganze Team sichtbar",
  }[locale];
  const progress = share.progress || {
    en: `${done} of ${total} steps complete.`, zh: `已完成 ${done}/${total} 步。`,
    "pt-BR": `${done} de ${total} etapas concluídas.`, de: `${done} von ${total} Schritten erledigt.`,
  }[locale];
  const needs = waiting && {
    en: `Waiting for the owner: ${waiting}`, zh: `正在等负责人处理：${waiting}`,
    "pt-BR": `Aguardando a pessoa responsável: ${waiting}`, de: `Warte auf die verantwortliche Person: ${waiting}`,
  }[locale];
  return { id: "goal-share:" + share.id, role: "assistant" as const,
    metadata: { at: share.at, ...(owner && { divider }) },
    parts: [{ type: "text" as const, text: [progress, needs].filter(Boolean).join("\n\n") }] };
}
