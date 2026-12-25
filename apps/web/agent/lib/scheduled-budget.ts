import { createHash } from "node:crypto";
import { db, readParts, scheduledTriggerOf, tables } from "@waka/db";
import { and, desc, eq, gt, lte, sql } from "drizzle-orm";
import type { SessionAuthContext } from "eve/context";
import { sessions } from "eve/server";
import { SessionNotActiveError } from "eve/sessions";

import { inferApprovalLocale } from "@waka/protocol/approval-copy";
import { emailLocale, type Locale } from "../../lib/locale";
import { chatAudience } from "./chat-audience";
import { approvalPresentation } from "./product-events";
import { requireMember } from "./tool-support";
import { currentTurnMark, readTurnLimits, type TurnMark } from "./turn-limits";

const cache = tables.chatStateCache;
const prefix = "scheduled-budget";
const day = 24 * 60 * 60_000;
// Short enough for a Telegram callback. Never parse a session ID out of a client-supplied value.
export const scheduledBudgetId = (id: string) => "run-" + createHash("sha256").update(id).digest("hex").slice(0, 32);
const match = (id: string) => and(eq(cache.keyPrefix, prefix), eq(cache.cacheKey, id));

type Route = { sessionId: string; interactionId: string; auth: SessionAuthContext };
type Pending = Route & { creatorId: string };
type Session = { id: string; auth: { current?: SessionAuthContext | null } };
type Progress = NonNullable<TurnMark["checkpoint"]>;

const labels = {
  en: ["Continue", "Stop here"], zh: ["继续", "到此为止"], "pt-BR": ["Continuar", "Parar aqui"], de: ["Fortsetzen", "Hier aufhören"],
} as const;

function scheduledCard(locale: Locale, title: string, { steps, progress }: Progress) {
  const [yes, no] = labels[locale];
  const [fallback, question] = ({
    en: [`Steps completed: ${steps}. The final result is still pending.`, "This automation reached the time limit for one run. Continue? If you stop here or don't answer within 24 hours, I'll send what's done."],
    zh: [`已完成 ${steps} 步，最终结果还没整理完。`, "这个任务到了单次运行的时间上限，要继续吗？选「到此为止」或 24 小时内没回复，我就先交付已完成的部分。"],
    "pt-BR": [`Etapas concluídas: ${steps}. O resultado final ainda está pendente.`, "Esta automação chegou ao limite de tempo de uma execução. Continuar? Se você parar aqui ou não responder em 24 horas, enviarei o que já está pronto."],
    de: [`Abgeschlossene Schritte: ${steps}. Das Endergebnis steht noch aus.`, "Diese Automatisierung hat das Zeitlimit für einen Durchlauf erreicht. Fortsetzen? Wenn Sie hier aufhören oder innerhalb von 24 Stunden nicht antworten, sende ich die bisherigen Ergebnisse."],
  } as const)[locale];
  const plain = (value: string) => value.replace(/\s+/g, " ").replaceAll("<!--", "< !--").trim();
  return {
    prompt: [plain(title).slice(0, 120), plain(progress) || fallback, question].join("\n"),
    options: [{ id: "continue", label: yes, style: "primary" }, { id: "stop-here", label: no, style: "danger" }] as const,
  };
}

/** Reuse delivery's live checks, including the original binding and Slack DM peer. */
async function creator(auth: SessionAuthContext) {
  const { orgId, scheduledRecipientMemberId: memberId, scheduledSegmentId } = auth.attributes;
  if (typeof orgId !== "string" || typeof memberId !== "string" || typeof scheduledSegmentId !== "string") return;
  await requireMember({ current: auth });
  if (auth.authenticator === "waka-slack") {
    const room = await chatAudience({ current: auth });
    if (room.audience !== "direct" || !room.teamAllowed || room.recipient?.memberId !== memberId) return;
  }
  const segment = await db.query.message.findFirst({
    where: { id: scheduledSegmentId, organizationId: orgId, status: "unknown", role: "assistant" },
    columns: {}, with: { turn: { columns: { createdByUserId: true, parts: true } } },
  });
  const userId = segment?.turn.createdByUserId;
  if (!userId) return;
  const member = await db.query.member.findFirst({
    where: { id: memberId, organizationId: orgId, userId }, columns: {}, with: { user: { columns: { locale: true } } },
  });
  if (!member) return;
  const title = scheduledTriggerOf(readParts(segment.turn.parts))?.title ?? String(auth.attributes.eventTitle ?? "");
  return { userId, title, locale: emailLocale(member.user.locale) };
}

/** Only a delivered card is routable. The pause hook hands off immediately if the channel couldn't show one. */
export async function showScheduledBudget(session: Session, interactionId: string,
  post: (card: ReturnType<typeof scheduledCard>, id: string, locale: Locale) => Promise<unknown>) {
  const auth = session.auth.current;
  const progress = currentTurnMark()?.checkpoint;
  if (!auth || !progress) return;
  const cacheKey = scheduledBudgetId(interactionId);
  try {
    const person = await creator(auth);
    if (!person) return;
    const route: Pending = { sessionId: session.id, interactionId, auth, creatorId: person.userId };
    const [opened] = await db.insert(cache).values({
      keyPrefix: prefix, cacheKey, value: JSON.stringify(route), expiresAt: new Date(Date.now() + day),
    }).onConflictDoNothing().returning({ key: cache.cacheKey });
    if (!opened) return;
    // One language per card: the one its title and progress are in, or else the creator's.
    const locale = inferApprovalLocale(["", person.title, progress.progress].join("\n"), person.locale);
    await post(scheduledCard(locale, person.title, progress), cacheKey, locale);
    if (auth.authenticator !== "waka-web") approvalPresentation(auth.attributes, auth.authenticator.replace(/^waka-/, ""), interactionId);
  } catch {
    await db.delete(cache).where(match(cacheKey));
    console.warn("Could not show a scheduled continuation");
  }
}

// Eve's deny terminates the entire turn. Use its structured answer text to distinguish a new
// working window from a handoff. The original scheduled principal never gains interactive tools.
function resume({ sessionId, interactionId, auth }: Route, text: "continue" | "stop" | "expired" | "unavailable") {
  return sessions.respond(sessionId, [{ interactionId, optionId: "approve", text }], { auth });
}

export async function hasScheduledBudget(interactionId: string) {
  return !!await db.query.chatStateCache.findFirst({
    where: { keyPrefix: prefix, cacheKey: scheduledBudgetId(interactionId) }, columns: { cacheKey: true },
  });
}

export async function waitForScheduledBudget(route: Route) {
  if (!await hasScheduledBudget(route.interactionId)) {
    await resume(route, "unavailable");
  }
}

export async function answerScheduledBudget(id: string, choice: string, sender: {
  channel: string; orgId: string; memberId: string; userId: string; threadId?: string;
}) {
  if (choice !== "continue" && choice !== "stop-here") return;
  const row = await db.query.chatStateCache.findFirst({ where: { keyPrefix: prefix, cacheKey: id } });
  if (!row?.expiresAt || row.expiresAt.getTime() <= Date.now()) return;
  const route: Pending = JSON.parse(row.value);
  const { auth } = route;
  if (route.creatorId !== sender.userId || auth.authenticator !== sender.channel || auth.attributes.orgId !== sender.orgId ||
      auth.attributes.scheduledRecipientMemberId !== sender.memberId || (sender.threadId && auth.attributes.threadId !== sender.threadId)) return;
  const person = await creator(auth).catch(() => undefined);
  if (person && person.userId !== sender.userId) return;
  return resume(route, !person ? "unavailable" : choice === "continue" ? "continue" : "stop");
}

/** The choice a message makes by repeating a button's label or number, as on an approval card. Anything else is an ordinary message. */
function typedChoice(text: string | null | undefined) {
  const typed = text?.trim().replace(/[.!。！]+$/u, "").toLowerCase();
  const index = typed ? Object.values(labels).map(pair => pair.findIndex((label, i) => typed === String(i + 1) || typed === label.toLowerCase())).find(i => i >= 0) : undefined;
  return index === undefined ? undefined : index === 0 ? "continue" : "stop-here";
}

async function openCards({ channel, orgId, userId }: { channel: string; orgId: string; userId: string }, threadId?: string) {
  const rows = await db.select().from(cache).where(and(eq(cache.keyPrefix, prefix), gt(cache.expiresAt, new Date()),
    sql`CASE WHEN ${cache.keyPrefix} = ${prefix} THEN ${cache.value}::jsonb ->> 'creatorId' END = ${userId}`)).orderBy(desc(cache.expiresAt));
  return rows.filter(row => {
    const { authenticator, attributes } = (JSON.parse(row.value) as Pending).auth;
    return authenticator === channel && attributes.orgId === orgId && (!threadId || attributes.threadId === threadId);
  });
}

/** Whether this person has an open card in the thread or, without one, anywhere in the app, also one of a run in its own session. */
export async function hasOpenCard(auth: SessionAuthContext | null, threadId?: string) {
  const { orgId, userId } = auth?.attributes ?? {};
  return !!auth && typeof orgId === "string" && typeof userId === "string" &&
    (await openCards({ channel: auth.authenticator, orgId, userId }, threadId)).length > 0;
}

/**
 * Eve holds every message in a session that waits for an answer, so an open card would silence the creator's chat for a day.
 * A typed label answers the card and returns its receipt. Any other message returns null and ends the wait: the run hands
 * over what it has, and the message then runs as its own turn. A run in its own session leaves the chat free, where the same
 * words may answer something else, so only the buttons answer its card.
 */
export async function messageScheduledBudget(auth: SessionAuthContext | null | undefined, text: string | null | undefined, threadId?: string) {
  const { orgId, userId, memberId } = auth?.attributes ?? {};
  if (!auth || typeof orgId !== "string" || typeof userId !== "string" || typeof memberId !== "string") return;
  try {
    const sender = { channel: auth.authenticator, orgId, userId, memberId };
    const card = (await openCards(sender, threadId)).find(row => {
      const { attributes } = (JSON.parse(row.value) as Pending).auth;
      return attributes.scheduledContextMode === "conversation" && attributes.scheduledOverlap !== "true";
    });
    if (!card) return;
    const choice = typedChoice(text);
    const receipt = await answerScheduledBudget(card.cacheKey, choice ?? "stop-here", sender);
    return choice ? receipt : null;
  } catch {
    console.warn("Could not settle a scheduled continuation from a message");
  }
}

/** Web, WhatsApp and Telegram key private sessions by member, so only their own messages can join a run. The web channel
 * overrides this in a goal with colleagues. A message that stopped a paused run must wait for its handoff instead. */
export async function privateChatInput(auth: SessionAuthContext | null | undefined, text: string | null) {
  const thread = auth?.attributes.webThreadId;
  const answer = await messageScheduledBudget(auth, text, typeof thread === "string" ? thread : undefined);
  return { answer, turnPolicy: answer === null ? "steer" as const : { mode: "steer", principal: "retain" } as const };
}

export async function closeScheduledBudget(interactionId: string) {
  await db.delete(cache).where(match(scheduledBudgetId(interactionId)));
}

export async function expireScheduledBudgets() {
  const due = await db.select().from(cache).where(and(eq(cache.keyPrefix, prefix), lte(cache.expiresAt, new Date()))).limit(100);
  for (const row of due) {
    const route: Route = JSON.parse(row.value);
    try {
      await resume(route, "expired");
    } catch (error) {
      if (error instanceof SessionNotActiveError) await closeScheduledBudget(route.interactionId);
      else console.warn("Could not settle a scheduled continuation");
    }
  }
}

export async function waitingInChat(chatId: string) {
  const [row] = await db.select({ id: cache.cacheKey }).from(cache).where(and(eq(cache.keyPrefix, prefix),
    sql`CASE WHEN ${cache.keyPrefix} = ${prefix} THEN ${cache.value}::jsonb #>> '{auth,attributes,scheduledChatId}' END = ${chatId}`)).limit(1);
  return !!row;
}

/** A running agent can outlive the admission timeout. Bound even an orphaned pause. */
export async function keepEventRunLive(id: unknown, waiting = false) {
  if (typeof id !== "string") return;
  const windowMs = waiting ? day : readTurnLimits().minutes * 60_000;
  const expiresAt = new Date(Date.now() + windowMs + 30 * 60_000);
  await db.insert(cache).values({ keyPrefix: "event-run-live", cacheKey: id, value: "", expiresAt })
    .onConflictDoUpdate({ target: [cache.keyPrefix, cache.cacheKey], set: { expiresAt } });
}
