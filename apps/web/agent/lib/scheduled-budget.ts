import { createHash } from "node:crypto";
import { db, readParts, scheduledTriggerOf, tables } from "@waka/db";
import { and, desc, eq, gt, lte, sql } from "drizzle-orm";
import type { SessionAuthContext } from "eve/context";
import { interaction } from "eve/events";
import { sessions } from "eve/server";
import { SessionStrandedError } from "eve/channels";
import { SessionNotActiveError } from "eve/sessions";

import { inferApprovalLocale, localizeApprovalOutcome, localizeStepOutcome } from "@waka/protocol/approval-copy";
import { approvalTitle } from "@waka/protocol/approval-details";
import type { ActivityChannel } from "../../lib/activity";
import { approvedAlways, consumeConnectorTarget, pendingActionPin } from "../../lib/connector-approval-target";
import { emailLocale, type Locale } from "../../lib/locale";
import { saveWaitingApproval } from "../../lib/waiting-approvals";
import { chatAudience } from "./chat-audience";
import { approvalPresentation } from "./product-events";
import { consentingTask } from "./scheduled-consent-run";
import { STEP_ANSWERS, stepDecision } from "./step-answers";
import { requireMember, type MemberAuth } from "./tool-support";
import { currentTurnMark, readTurnLimits, scheduledDecision, type TurnMark } from "./turn-limits";

const cache = tables.chatStateCache;
const prefix = "scheduled-budget";
const day = 24 * 60 * 60_000;
// Short enough for a Telegram callback. Never parse a session ID out of a client-supplied value.
export const scheduledBudgetId = (id: string) => "run-" + createHash("sha256").update(id).digest("hex").slice(0, 32);
const match = (id: string) => and(eq(cache.keyPrefix, prefix), eq(cache.cacheKey, id));

type Route = { sessionId: string; interactionId: string; auth: SessionAuthContext };
type Pending = Route & { creatorId: string; step?: { callId: string; choices: StepChoice[]; review?: string } };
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

/** What a card about one step of a run can answer. */
export type StepChoice = "once" | "always" | "dont-allow";
const stepLabels: Record<StepChoice, Record<Locale, string>> = {
  once: { en: "Only this time", zh: "仅这一次", "pt-BR": "Só desta vez", de: "Nur dieses Mal" },
  // WhatsApp cuts a button after 20 characters.
  always: { en: "Always for this task", zh: "这个任务以后都允许", "pt-BR": "Sempre nesta tarefa", de: "Bei Aufgabe immer" },
  "dont-allow": { en: "Don't allow", zh: "不允许", "pt-BR": "Não permitir", de: "Nicht erlauben" },
};
const stepStyles = { once: "primary", always: "default", "dont-allow": "danger" } as const;
const stepOptions = (choices: StepChoice[], locale: Locale) => choices.map(id => ({ id, label: stepLabels[id][locale], style: stepStyles[id] }));

type View = Parameters<typeof interaction>[0];
type Settled = { session: { id: string; auth: { current?: SessionAuthContext | null } }; view?: View };

/**
 * What a card asked about. The `events` of a channel get a snapshot, and only `eve/events` can read it. Handlers set on
 * an adapter (Telegram, WhatsApp) get Eve's own view, which `eve/events` refuses.
 */
function cardRequest(view: View, interactionId: string): { kind?: string; callId?: string } {
  const internal = (view as { interactions?: Record<string, { request: { kind: string }; subject: { callId?: string } }> }).interactions;
  if (internal) return { kind: internal[interactionId]?.request.kind, callId: internal[interactionId]?.subject.callId };
  const item = interaction(view, interactionId);
  return { kind: item?.request.kind, callId: item?.call?.callId };
}

/** The button that a settled card of a run shows as chosen. An "always" that could not be saved counted once. */
export async function settledChoice({ session, view }: Settled, interactionId: string, text: unknown): Promise<string | undefined> {
  const decision = stepDecision(text);
  // Runs of goals, events and comments have cards of their own, which are answered without a text.
  const isStep = !view || (cardRequest(view, interactionId).kind === "approval" && hasScheduledCard(session.auth.current, { kind: "approval" }));
  if (!isStep) return typeof text === "string" ? text : undefined;
  if (decision !== "accepted") return decision === "declined" ? "dont-allow" : "expired";
  const auth = session.auth.current, callId = view && cardRequest(view, interactionId).callId;
  return text === "always" && auth && callId && await approvedAlways(String(auth.attributes.orgId), auth.principalId, session.id, callId).catch(() => false) ? "always" : "once";
}

/** What replaces the buttons of a card once its request has ended. */
export async function scheduledOutcome(ctx: Settled, interactionId: string, text: unknown, locale: Locale) {
  if (!ctx.view || cardRequest(ctx.view, interactionId).kind !== "approval") return localizeApprovalOutcome(scheduledDecision(text), locale, undefined, "scheduled");
  const choice = await settledChoice(ctx, interactionId, text);
  return localizeStepOutcome(text === "always" && choice === "once" ? "not-saved" : text === STEP_ANSWERS.expired ? "no-answer" : text === STEP_ANSWERS.message ? "message"
    : choice === "expired" ? "ended" : choice as StepChoice, locale);
}

/** Reuse delivery's live checks, including the original binding and Slack DM peer. */
export async function creator(auth: NonNullable<MemberAuth["current"]>) {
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

type Card = { prompt: string; options: readonly { id: string; label: string; style: "primary" | "danger" | "default" }[] };
type Opened = { request?: { kind?: string; prompt?: string }; subject?: object };

/** Whether this request of a scheduled run gets its creator's card: its time limit, or a step that the run may ask about. */
export function hasScheduledCard(auth: SessionAuthContext | null | undefined, { kind }: { kind?: string }) {
  const attrs = auth?.attributes;
  return kind === "budget" || (kind === "approval" && typeof attrs?.scheduledSegmentId === "string" && !attrs.goalId && !attrs.eventRunId);
}

/** What the card of this request says, in one language. Undefined for a step that this run may not ask about. */
async function cardFor(auth: SessionAuthContext, sessionId: string, opened: Opened | undefined, person: NonNullable<Awaited<ReturnType<typeof creator>>>) {
  if (opened?.request?.kind !== "approval") {
    const progress = currentTurnMark()?.checkpoint;
    if (!progress) return;
    // The language its title and progress are in, or else the creator's.
    const locale = inferApprovalLocale(["", person.title, progress.progress].join("\n"), person.locale);
    return { card: scheduledCard(locale, person.title, progress) as Card, locale };
  }
  const { request, subject } = opened;
  const callId = subject && "callId" in subject ? String(subject.callId) : "";
  const pin = await pendingActionPin(db, String(auth.attributes.orgId), auth.principalId, JSON.stringify([sessionId, callId]));
  if (!pin?.asked || !request?.prompt) return;
  const { locale, always, review } = pin.asked;
  const choices: StepChoice[] = always ? ["once", "always", "dont-allow"] : ["once", "dont-allow"];
  return { card: { prompt: request.prompt, options: stepOptions(choices, locale) } as Card, locale, step: { callId, choices, ...(review && { review }) } };
}

/** Only a delivered card is routable. The pause hook hands off immediately if the channel couldn't show one. */
export async function showScheduledBudget(session: Session, interactionId: string,
  post: (card: Card, id: string, locale: Locale, review?: string) => Promise<unknown>, opened?: Opened) {
  const auth = session.auth.current;
  if (!auth) return;
  const cacheKey = scheduledBudgetId(interactionId);
  try {
    const person = await creator(auth);
    const shown = person && await cardFor(auth, session.id, opened, person);
    if (!shown) return;
    const { card, locale, step } = shown;
    const route: Pending = { sessionId: session.id, interactionId, auth, creatorId: person.userId, ...(step && { step }) };
    const expiresAt = new Date(Date.now() + day);
    const [row] = await db.insert(cache).values({
      keyPrefix: prefix, cacheKey, value: JSON.stringify(route), expiresAt, updatedAt: unanswered,
    }).onConflictDoNothing().returning({ key: cache.cacheKey });
    if (!row) return;
    await post(card, cacheKey, locale, step?.review);
    if (step) {
      await holdStep(session.id, expiresAt);
      await saveWaitingApproval({
        orgId: String(auth.attributes.orgId), userId: person.userId, sessionId: session.id, interactionId, channel: auth.authenticator.replace(/^waka-/, "") as ActivityChannel,
        title: approvalTitle(card.prompt), at: new Date().toISOString(), direct: true, room: null, url: null,
        run: String(auth.attributes.scheduledOccurrenceId),
      }, expiresAt).catch(() => console.warn("A waiting approval could not be saved"));
    }
    if (auth.authenticator !== "waka-web") approvalPresentation(auth.attributes, auth.authenticator.replace(/^waka-/, ""), interactionId);
  } catch {
    await db.delete(cache).where(match(cacheKey));
    console.warn("Could not show a scheduled continuation");
  }
}

/** A task has one open card about a step, so runs that overlap never fill its chat. The row says which call has it. */
const askPrefix = "scheduled-ask";
type Holder = { sessionId: string; callId: string; step: string };
const holderField = (name: keyof Holder) => sql`CASE WHEN ${cache.keyPrefix} = ${askPrefix} THEN ${cache.value}::jsonb ->> ${name} END`;
const heldBy = (sessionId: string, callId?: string) => and(eq(cache.keyPrefix, askPrefix), eq(holderField("sessionId"), sessionId),
  callId === undefined ? undefined : eq(holderField("callId"), callId));
/** Time to post the card. Afterwards the claim lasts as long as the card. */
const POSTING_MS = 15 * 60_000;
/** A task that runs once a day would otherwise always find the card of the day before. */
const LAST_HOUR_MS = 60 * 60_000;

/**
 * Takes the task's one card for this call. "held" also when the call already has it, which is how Eve's check after the
 * answer passes. "wait" when another call of this run has it, null when another run does or when this run may not ask.
 */
export async function claimStep(reminderId: string, holder: Holder, mayAsk: boolean): Promise<"held" | "wait" | null> {
  const value = JSON.stringify(holder), claim = { value, expiresAt: new Date(Date.now() + POSTING_MS), updatedAt: new Date() };
  const key = and(eq(cache.keyPrefix, askPrefix), eq(cache.cacheKey, reminderId));
  const [own] = await db.select({ key: cache.cacheKey }).from(cache).where(and(key, heldBy(holder.sessionId, holder.callId)));
  if (own) return "held";
  if (!mayAsk) return null;
  const [taken] = await db.insert(cache).values({ keyPrefix: askPrefix, cacheKey: reminderId, ...claim })
    .onConflictDoUpdate({ target: [cache.keyPrefix, cache.cacheKey], set: claim, setWhere: lte(cache.expiresAt, new Date()) }).returning({ key: cache.cacheKey });
  if (taken) return "held";
  const [row] = await db.select().from(cache).where(key);
  if (!row) return null;
  const other: Holder = JSON.parse(row.value);
  if (other.sessionId === holder.sessionId) return "wait";
  if (!row.expiresAt || row.expiresAt.getTime() > Date.now() + LAST_HOUR_MS || row.expiresAt.getTime() - row.updatedAt.getTime() <= POSTING_MS) return null;
  const open = await db.select().from(cache).where(and(eq(cache.keyPrefix, prefix), eq(sql`CASE WHEN ${cache.keyPrefix} = ${prefix} THEN ${cache.value}::jsonb ->> 'sessionId' END`, other.sessionId)));
  for (const card of open) if (!await settle(card.cacheKey, "expired")) return null;
  const [moved] = await db.update(cache).set(claim).where(and(key, eq(cache.value, row.value))).returning({ key: cache.cacheKey });
  return moved ? "held" : null;
}

async function holdStep(sessionId: string, expiresAt: Date) {
  await db.update(cache).set({ expiresAt }).where(heldBy(sessionId));
}

/** The call that has the task's card in this session, with the action and account it is about. */
export async function askedStep(sessionId: string, callId: string) {
  const [row] = await db.select({ value: cache.value }).from(cache).where(heldBy(sessionId, callId));
  return row ? (JSON.parse(row.value) as Holder).step : null;
}

export async function releaseStep({ sessionId, callId }: { sessionId: string; callId?: string }) {
  await db.delete(cache).where(heldBy(sessionId, callId));
}

// Eve's deny terminates the entire turn. Use its structured answer text to distinguish a new
// working window from a handoff. The original scheduled principal never gains interactive tools.
function resume({ sessionId, interactionId, auth }: Route, text: "continue" | "stop" | "expired" | "unavailable") {
  return sessions.respond(sessionId, [{ interactionId, optionId: "approve", text }], { auth });
}

/**
 * Answers a card about one step. A second answer to a settled approval would reach Eve as a message, so whoever answers
 * first claims the card. The claim ends after a while, in case the answer never arrived.
 */
const unanswered = new Date(0);
const ANSWERING_MS = 2 * 60_000;
async function resumeStep(cacheKey: string, { sessionId, interactionId, auth }: Route, answer: StepChoice | keyof typeof STEP_ANSWERS) {
  const [claimed] = await db.update(cache).set({ updatedAt: new Date() })
    .where(and(match(cacheKey), lte(cache.updatedAt, new Date(Date.now() - ANSWERING_MS)))).returning({ key: cache.cacheKey });
  if (!claimed) return;
  const allowed = answer === "once" || answer === "always";
  // The run keeps its own identity. The mark tells the tool's policy that its creator pressed the button.
  const attributes = { ...auth.attributes, scheduledAnswer: interactionId, scheduledChoice: allowed ? answer : "dont-allow" };
  try {
    return await sessions.respond(sessionId, [{ interactionId, optionId: allowed ? "approve" : "deny", text: allowed ? answer : STEP_ANSWERS[answer] }], { auth: { ...auth, attributes } });
  } catch (error) {
    await db.update(cache).set({ updatedAt: unanswered }).where(match(cacheKey));
    throw error;
  }
}

const sessionGone = (error: unknown) => SessionStrandedError.is(error) || (error instanceof SessionNotActiveError && !error.retryable);

/** Ends the wait of a card without its creator's answer. False while someone else answers it, or when Eve cannot be reached. */
async function settle(cacheKey: string, reason: "expired" | "unavailable") {
  const row = await db.query.chatStateCache.findFirst({ where: { keyPrefix: prefix, cacheKey } });
  if (!row) return true;
  const route: Pending = JSON.parse(row.value);
  try {
    return Boolean(await (route.step ? resumeStep(cacheKey, route, reason) : resume(route, reason)));
  } catch (error) {
    if (sessionGone(error)) {
      // Nothing can answer it any more, such as after an upgrade.
      await closeScheduledBudget(route.interactionId);
      if (route.step) {
        const { sessionId, auth, step: { callId } } = route;
        await releaseStep({ sessionId, callId });
        // It holds the content of the step, and only its call would remove it.
        await consumeConnectorTarget("connector-action-target", String(auth.attributes.orgId), auth.principalId, JSON.stringify([sessionId, callId]));
      }
      return true;
    }
    console.warn("Could not settle a scheduled continuation");
    return false;
  }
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

/** A step whose card could not be shown is skipped at once. Nobody would ever answer it. */
export async function waitForStep({ sessionId, interactionId, auth }: Route) {
  if (await hasScheduledBudget(interactionId)) return;
  await sessions.respond(sessionId, [{ interactionId, optionId: "deny", text: STEP_ANSWERS.unavailable }], {
    auth: { ...auth, attributes: { ...auth.attributes, scheduledAnswer: interactionId, scheduledChoice: "dont-allow" } },
  });
}

export async function answerScheduledBudget(id: string, choice: string, sender: {
  channel: string; orgId: string; memberId: string; userId: string; threadId?: string;
}) {
  const row = await db.query.chatStateCache.findFirst({ where: { keyPrefix: prefix, cacheKey: id } });
  if (!row?.expiresAt || row.expiresAt.getTime() <= Date.now()) return;
  const route: Pending = JSON.parse(row.value);
  const { auth, step } = route;
  const answer = step ? [...step.choices, "message" as const].find(id => id === choice) : choice === "continue" || choice === "stop-here" ? choice : undefined;
  if (!answer) return;
  if (route.creatorId !== sender.userId || auth.authenticator !== sender.channel || auth.attributes.orgId !== sender.orgId ||
      auth.attributes.scheduledRecipientMemberId !== sender.memberId || (sender.threadId && auth.attributes.threadId !== sender.threadId)) return;
  const person = await creator(auth).catch(() => undefined);
  if (person && person.userId !== sender.userId) return;
  if (step) {
    // The task can have been paused, cancelled or handed over while the card waited.
    const live = person && (choice === "dont-allow" || choice === "message" || await consentingTask({ current: auth }));
    return resumeStep(id, route, live ? answer as StepChoice | "message" : "unavailable");
  }
  return resume(route, !person ? "unavailable" : answer === "continue" ? "continue" : "stop");
}

/** The open card that this person was asked with. */
async function askedOf(id: string, sender: { orgId: string; userId: string }) {
  const row = await db.query.chatStateCache.findFirst({ where: { keyPrefix: prefix, cacheKey: id }, columns: { value: true } });
  const route: Pending | null = row ? JSON.parse(row.value) : null;
  return route?.creatorId === sender.userId && route.auth.attributes.orgId === sender.orgId ? route : undefined;
}

/** The full content of a step whose card shows only its beginning, for the person who was asked. */
export async function stepReview(id: string, sender: { orgId: string; userId: string }) {
  return (await askedOf(id, sender))?.step?.review;
}

/** The buttons of a step's open card and the run that waits for them, while this person can still answer. The Waka app shows them too. */
export async function openStep(interactionId: string, sender: { orgId: string; userId: string }) {
  const route = await askedOf(scheduledBudgetId(interactionId), sender);
  const person = route?.step && await creator(route.auth).catch(() => undefined);
  if (!route?.step || person?.userId !== sender.userId) return null;
  const { auth, sessionId, step: { callId, choices } } = route;
  const pin = await pendingActionPin(db, sender.orgId, auth.principalId, JSON.stringify([sessionId, callId]));
  return pin?.asked ? { auth, options: stepOptions(choices, pin.asked.locale) } : null;
}

/** A card that the chat app accepted and then could not deliver. Nobody will ever answer it. */
export async function dropScheduledCard(id: string) {
  await settle(id, "unavailable");
}

/** The choice a message makes by repeating a button's label or number, as on an approval card. Anything else is an ordinary message. */
function typedChoice(text: string | null | undefined, step: Pending["step"]) {
  const typed = text?.trim().replace(/[.!。！]+$/u, "").toLowerCase();
  if (!typed) return;
  const buttons = step ? step.choices.map(id => ({ id, words: Object.values(stepLabels[id]) }))
    : ["continue", "stop-here"].map((id, i) => ({ id, words: Object.values(labels).map(pair => pair[i]!) }));
  return buttons.find(({ words }, i) => typed === String(i + 1) || words.some(label => typed === label.toLowerCase()))?.id;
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
    const { step }: Pending = JSON.parse(card.value);
    const choice = typedChoice(text, step);
    const receipt = await answerScheduledBudget(card.cacheKey, choice ?? (step ? "message" : "stop-here"), sender);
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
  const due = await db.select({ cacheKey: cache.cacheKey }).from(cache).where(and(eq(cache.keyPrefix, prefix), lte(cache.expiresAt, new Date()))).limit(100);
  for (const { cacheKey } of due) await settle(cacheKey, "expired");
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
