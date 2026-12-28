import { createHash } from "node:crypto";
import { db, openChannelSecret, sealChannelSecret, tables, transaction } from "@waka/db";
import { and, eq, gt, sql } from "drizzle-orm";
import type { ChannelResolveSession, RouteHandlerArgs } from "eve/channels";
import type { TeamsChannelContext, TeamsChannelEvents, TeamsContext, TeamsHandle, TeamsInvokeActivity, TeamsMessageActivity, TeamsOutboundActivity } from "eve/channels/teams";
import { interaction, type InteractionRequest } from "eve/events";
import { sessions } from "eve/server";
import type { SessionReader } from "eve/sessions";
import { z } from "zod";

import { offeredBudget } from "../../lib/aisa-choices";
import { APPROVAL_COPY, approvalWaitingStatus, inferApprovalLocale, localizeApprovalOutcome } from "@waka/protocol/approval-copy";
import { approvalTitle, splitDetails } from "@waka/protocol/approval-details";
import { appBaseURL } from "../../lib/auth/origin";
import { isPlaceholderEmail } from "../../lib/auth/placeholder-email";
import { batchRows, selectedIndices } from "@waka/protocol/batch-selection";
import { CONNECT_LINK_TTL_MS, openConnectLink } from "../../lib/connect-link";
import { alwaysApproved, offeredAlwaysApprove } from "@waka/protocol/connector-always-approve";
import type { Locale } from "../../lib/locale";
import { readTeamsSettings, teamsEnabled, teamsPrivateMessageUrl } from "../../lib/teams-config";
import { saveWaitingApproval } from "../../lib/waiting-approvals";
import { declineUnshown, showDetails } from "./approval-details";
import { approvalShown } from "./approval-steer";
import { trackOpenedInteraction, trackSettledInteraction, type ApprovalUxState, settledAlwaysApprove } from "./approval-ux";
import { memberLocale } from "./connector-sign-in";
import { goalUrl } from "./goals";
import { rejectedApproval } from "./product-events";
import { adaptiveCard, approvalCard, detailsMessage, goalCopy, linkAction, outcomeMessage, runs, settledCard } from "./teams-approval-card";
import { installedTeamsHandle, matchesTeamsThread, teamsRetryCheck, validService } from "./teams-directory";
import { externalRoom } from "./teams-external";
import type { TeamsTurnState } from "./teams-feedback";
import { conversationLink, notePrivateReply, withPrivateChatLink } from "./teams-private-chat";
import { answerScheduledBudget, hasScheduledCard, scheduledOutcome, showScheduledBudget } from "./scheduled-budget";
import { teamsRun } from "./teams-scheduled";
import { currentTeamsSender } from "./teams-member";
import { teamsChannelRooms } from "./teams-rooms";

const copy = {
  en: {
    pending: "Open a private chat with Waka and send a message to receive your pending card.",
    connect: "Connect account", connected: "Account connected", ended: "Sign-in ended. Say “try again” and I'll send a new link.",
    approval: "I need your approval. Please answer the card in our private chat.",
    signIn: "You need to sign in to an account first. Please use the card in our private chat.",
    card: "I sent a card to your private chat with me. Please answer it there.",
    openCard: "Open card", requester: (name: string) => `This card is for ${name}.`,
  },
  zh: {
    pending: "请打开和 Waka 的私聊，发一条消息接收待处理的卡片。",
    connect: "连接账号", connected: "账号已连接", ended: "登录已结束。跟我说「再试一次」，我就发新链接。",
    approval: "有一项操作需要你批准，请在和我的私聊里处理卡片。",
    signIn: "需要你先登录账号，请在和我的私聊里打开登录卡片。",
    card: "我把一张卡片发到了和你的私聊里，请在那里处理。",
    openCard: "打开卡片", requester: (name: string) => `这张卡片只供 ${name} 使用。`,
  },
  "pt-BR": {
    pending: "Abra uma conversa privada com a Waka e envie uma mensagem para receber o cartão pendente.",
    connect: "Conectar conta", connected: "Conta conectada", ended: "Login encerrado. Diga “tentar de novo” e eu envio um novo link.",
    approval: "Preciso da sua aprovação. Responda ao cartão na nossa conversa privada.",
    signIn: "Você precisa entrar em uma conta primeiro. Use o cartão na nossa conversa privada.",
    card: "Enviei um cartão para a sua conversa privada comigo. Responda por lá.",
    openCard: "Abrir cartão", requester: (name: string) => `Este cartão é para ${name}.`,
  },
  de: {
    pending: "Öffnen Sie den privaten Chat mit Waka und senden Sie eine Nachricht, um die ausstehende Karte zu erhalten.",
    connect: "Konto verbinden", connected: "Konto verbunden", ended: "Anmeldung beendet. Schreiben Sie „noch einmal versuchen“, dann schicke ich Ihnen einen neuen Link.",
    approval: "Ich brauche Ihre Freigabe. Bitte beantworten Sie die Karte in unserem privaten Chat.",
    signIn: "Sie müssen sich zuerst bei einem Konto anmelden. Bitte nutzen Sie die Karte in unserem privaten Chat.",
    card: "Ich habe Ihnen eine Karte in unseren privaten Chat geschickt. Bitte antworten Sie dort.",
    openCard: "Karte öffnen", requester: (name: string) => `Diese Karte ist für ${name}.`,
  },
} satisfies Record<Locale, unknown>;

const owner = z.object({
  orgId: z.string(), userId: z.string(), memberId: z.string(), teamsTenantId: z.string(),
  teamsConnectionId: z.string(), teamsUserId: z.string(), teamsAadObjectId: z.string(),
  teamsConversationId: z.string(), teamsConversationType: z.string(), teamsReplyToId: z.string(),
  teamsServiceUrl: z.string().optional(), teamsAddress: z.string(), teamsExternalFingerprint: z.string().min(1).optional(),
});
type Owner = z.infer<typeof owner>;
const ticket = z.object({
  botId: z.string(), sessionId: z.string(), interactionId: z.string(), owner,
  locale: z.enum(["en", "zh", "pt-BR", "de"]), login: z.boolean(),
  scheduledCard: z.string().optional(),
  /**
   * The card of a goal, in its owner's private chat. The goal runs in web chat, so the owner has no Teams address. `asked`
   * is the hash of a question on the goal's board. No session waits for that one, so the goal's ID and the time the wait
   * began stand for the session and the interaction. The text stays on the board, which is deleted with the goal.
   * `answered`: where the answer came from, or "page" when nothing waits any more. The record then stays for a day, because
   * people click twice and the board can ask on in the same wait. An answer is "sending" until `leaseUntil` at most. `click`
   * is the first try to send it, which Eve may have taken without saying so.
   */
  goal: z.object({ id: z.string(), threadId: z.string(), asked: z.string().optional(), answered: z.enum(["sending", "teams", "page"]).optional(), click: z.string().optional() }).optional(),
  leaseUntil: z.number().optional(), dm: z.string().optional(), cardServiceUrl: z.string().optional(), messageId: z.string().optional(),
});
type Ticket = z.infer<typeof ticket>;
const cache = tables.chatStateCache;
const DAY_MS = 24 * 60 * 60_000;
/** A goal can wait for days. */
const GOAL_CARD_MS = 30 * DAY_MS;
/** After this, whoever was sending an answer has stopped halfway. */
const SENDING_MS = 2 * 60_000;
const digest = (...ids: string[]) => createHash("sha256").update(JSON.stringify(ids)).digest("hex");
const prefix = (tenant: string, sender: string) => "openwaka:teams-card:" + digest(tenant, sender);
const keyFor = (item: Ticket) => digest(item.sessionId, item.interactionId);
const recordKey = (item: Ticket) => and(eq(cache.keyPrefix, prefix(item.owner.teamsTenantId, item.owner.teamsUserId)), eq(cache.cacheKey, keyFor(item)));
/** The record of a card, whoever it is for. */
const cardRecord = (key: string) => and(sql`${cache.keyPrefix} LIKE 'openwaka:teams-card:%'`, eq(cache.cacheKey, key));
/** The conversation ID of a channel can carry the thread. */
const roomOf = (conversationId: string) => conversationId.split(";messageid=")[0]!;

function decode(value: string) {
  try {
    const item = ticket.parse(JSON.parse(openChannelSecret(value)));
    if (item.goal?.answered === "sending" && (item.leaseUntil ?? 0) < Date.now()) item.goal.answered = undefined;
    return item;
  } catch { return null; }
}

async function current(id: Owner, botId?: string) {
  if (!botId || !await teamsEnabled(id.orgId)) return false;
  const [installation, member] = await Promise.all([
    db.query.teamsConnection.findFirst({ where: {
      id: id.teamsConnectionId, organizationId: id.orgId, teamsTenantId: id.teamsTenantId, botId,
    }, columns: { id: true } }),
    db.query.member.findFirst({ where: { id: id.memberId, organizationId: id.orgId, userId: id.userId }, columns: { id: true } }),
  ]);
  if (!installation || !member) return false;
  if (!id.teamsExternalFingerprint) return true;
  return !!await externalRoom(id, new AbortController().signal).catch(() => undefined);
}

function loginLink(request: InteractionRequest, id: Owner) {
  const raw = request.signIn?.url ?? request.link?.url;
  const url = raw && URL.parse(raw);
  const base = appBaseURL();
  if (!url || !base || url.origin !== new URL(base).origin || url.protocol !== "https:" ||
      url.username || url.password || url.search || url.hash || !url.pathname.startsWith("/connect/")) return;
  const link = openConnectLink(url.pathname.slice("/connect/".length));
  if (link && link.kind !== "channel" && link.orgId === id.orgId && link.userId === id.userId && link.memberId === id.memberId) return { url: raw, link };
}

async function requesterName({ userId }: Owner) {
  const user = await db.query.user.findFirst({ where: { id: userId }, columns: { name: true } });
  return user?.name.trim() || undefined;
}

/**
 * The name to put on a card in an internal room, or undefined when the card must stay private. Everyone there can read an
 * approval, but only the requester's click counts. Questions stay private, because one can carry a live browser link.
 * Anyone can also open a sign-in link, so its page has to check who does: it asks for the requester's own web login only
 * when it adds a team account, or reconnects one they manage, and never for a member who only uses Teams.
 */
async function roomRequester(request: InteractionRequest, id: Owner) {
  if (id.teamsConversationType === "personal" || id.teamsExternalFingerprint) return;
  if (request.kind === "sign-in") {
    const { link } = loginLink(request, id) ?? {};
    if (link?.scope !== "team" || link.chooseScope) return;
    const user = await db.query.user.findFirst({ where: { id: id.userId }, columns: { email: true } });
    if (!user || isPlaceholderEmail(user.email)) return;
  } else if (request.kind !== "approval" && request.kind !== "budget") return;
  return requesterName(id);
}

/** `requester` names the only person who can use a card that others can see. */
async function render(item: Ticket, request: InteractionRequest, requester?: string) {
  const { locale } = item;
  const back = requester ? undefined : await conversationLink(item.owner, locale);
  if (!item.login) {
    const card = approvalCard(request, { wakaCard: keyFor(item) }, locale);
    const waiting = requester ? [runs({ text: approvalWaitingStatus(locale, requester) })] : [];
    return card && adaptiveCard({ body: [...waiting, ...card.body], actions: [...card.actions, ...linkAction(back)] });
  }
  const url = loginLink(request, item.owner)?.url;
  const lines = [...(requester ? [copy[locale].requester(requester)] : []), request.signIn?.instructions ?? copy[locale].connect];
  return url && adaptiveCard({
    body: lines.map(text => runs({ text })),
    actions: [...linkAction({ title: copy[locale].connect, url }), ...linkAction(back)],
  });
}

/** The person's private chat with Waka, or undefined when Teams refuses to open one. */
export async function privateTeamsChat(target: TeamsHandle, person: { tenantId: string; botId: string; userId: string }) {
  const { tenantId, botId, userId } = person;
  const response = await target.request("/v3/conversations", {
    tenantId, bot: { id: botId }, isGroup: false, members: [{ id: userId }], channelData: { tenant: { id: tenantId } },
  });
  return response.ok ? z.object({ id: z.string().min(1) }).parse(response.body).id : undefined;
}

/** Returns the ID of the message, which Teams gives only to one it took. */
async function postTo(dm: string, target: TeamsHandle, item: Pick<Ticket, "owner" | "botId">, payload: TeamsOutboundActivity) {
  const posted = await teamsRetryCheck.run(() => current(item.owner, item.botId),
    () => target.request("/v3/conversations/" + encodeURIComponent(dm) + "/activities", payload));
  return posted.ok ? z.object({ id: z.string().min(1) }).parse(posted.body).id : undefined;
}

async function sendCard(target: TeamsHandle, item: Ticket, request: InteractionRequest, dm?: string) {
  const payload = await render(item, request);
  if (!payload) return null;
  dm ??= await privateTeamsChat(target, { tenantId: item.owner.teamsTenantId, botId: item.botId, userId: item.owner.teamsUserId });
  if (!dm) return null;
  const messageId = await postTo(dm, target, item, payload);
  return messageId ? { ...item, dm, messageId, cardServiceUrl: target.serviceUrl } : null;
}

/** In the thread the request came from, for the members who read it. */
async function sendRoomCard({ teams, thread }: TeamsChannelContext, item: Ticket, request: InteractionRequest, requester: string, allowed: () => Promise<boolean>) {
  const payload = await render(item, request, requester);
  if (!payload) return null;
  const { id: messageId } = await teamsRetryCheck.run(allowed, () => thread.post(payload));
  return messageId ? { ...item, dm: teams.conversationId, messageId, cardServiceUrl: teams.serviceUrl } : null;
}

export const questionHash = (question: string) => digest(question);

/** The question on the card of a goal, while its board still asks the same. */
async function askedOnBoard({ id, asked }: NonNullable<Ticket["goal"]>) {
  const goal = asked && await db.query.reminder.findFirst({ where: { id }, columns: { board: true } });
  const question = goal ? goal.board?.waitingFor : undefined;
  return question && questionHash(question) === asked ? question : undefined;
}

/** `ends`: whether the end of the session closes the request too. */
async function stillOpen(session: SessionReader, interactionId: string, ends = true) {
  let request: InteractionRequest | undefined;
  for await (const event of session.stream({ follow: false })) {
    if (event.type === "interaction.opened" && event.data.interactionId === interactionId) request = event.data.request;
    if ((event.type === "interaction.settled" && event.data.interactionId === interactionId) ||
        (ends && event.type === "session.ended") || event.type === "turn.settled") request = undefined;
  }
  return request;
}

async function openRequest(item: Ticket, resolve: ChannelResolveSession) {
  const session = await resolve(item.owner.teamsAddress);
  if (!session || session.id !== item.sessionId) return;
  const request = await stillOpen(session, item.interactionId);
  return request && { session, request };
}

async function deliver(target: TeamsHandle, item: Ticket, request: InteractionRequest, send: () => Promise<Ticket | null>) {
  const sent = await send().catch(() => null);
  if (!sent) return;
  const [saved] = await db.update(cache).set({ value: sealChannelSecret(JSON.stringify(sent)) })
    .where(and(recordKey(item), gt(cache.expiresAt, new Date()))).returning({ key: cache.cacheKey });
  if (!saved) await retire(target, sent, "expired");
  else if (!item.login) await waitsInTeams(sent, request);
  return sent;
}

const goalRecord = (item: Ticket) => ({ value: sealChannelSecret(JSON.stringify(item)), expiresAt: new Date(Date.now() + (item.goal?.answered && item.goal.answered !== "sending" ? DAY_MS : GOAL_CARD_MS)) });

/** Saves the record of a goal's card unless it changed since `from` was read, so of two changes one counts. Returns the new value. */
async function swap(item: Ticket, from: string) {
  const [saved] = await db.update(cache).set(goalRecord(item)).where(and(recordKey(item), eq(cache.value, from))).returning({ value: cache.value });
  return saved?.value;
}

async function savedGoal(item: Ticket) {
  const [row] = await db.select().from(cache).where(recordKey(item));
  return { value: row?.value, goal: row && decode(row.value)?.goal };
}

/** The board can ask on in the same wait. Until Waka has read the answer it may be asking what was just answered, in any wording. */
async function askOn(item: Ticket) {
  const { value, goal: before } = await savedGoal(item);
  if (!value || !item.goal?.asked || !before?.answered || before.answered === "sending") return;
  const { hasUnread } = await import("../channels/web");
  return await hasUnread(item.goal.threadId, item.owner.memberId) ? undefined : swap(item, value);
}

/**
 * Sends the card of a goal once for each request and each question of its board. `send` gets the data that names the card in a
 * submission. It returns nothing when nothing was sent for certain, so the next call tries again, and throws when it cannot tell.
 */
export async function postGoalCard(item: Ticket, send: (card: { wakaCard: string }) => Promise<{ target: TeamsHandle; dm: string; body: unknown } | "told" | undefined>) {
  const [inserted] = await db.insert(cache).values({
    keyPrefix: prefix(item.owner.teamsTenantId, item.owner.teamsUserId), cacheKey: keyFor(item), ...goalRecord(item),
  }).onConflictDoNothing().returning({ value: cache.value });
  const value = inserted?.value ?? await askOn(item);
  if (!value) return;
  const sent = await send({ wakaCard: keyFor(item) });
  if (!sent) await db.delete(cache).where(and(recordKey(item), eq(cache.value, value)));
  if (!sent || sent === "told") return;
  const { target, dm, body } = sent;
  const posted = { ...item, dm, messageId: z.object({ id: z.string().min(1) }).parse(body).id, cardServiceUrl: target.serviceUrl };
  // It was answered on the page in the meantime.
  if (!await swap(posted, value)) await retire(target, posted, "expired");
}

async function waitsInTeams({ owner: person, botId, sessionId, interactionId, locale, dm, messageId }: Ticket, request: InteractionRequest) {
  const direct = person.teamsConversationType === "personal";
  const inRoom = !direct && roomOf(dm!) === roomOf(person.teamsConversationId);
  const room = person.teamsConversationType === "channel" && !person.teamsExternalFingerprint
    ? (await teamsChannelRooms(person.orgId, AbortSignal.timeout(5_000)).catch(() => []))
      .find(channel => channel.id === person.teamsConversationId.split(";")[0])?.name : undefined;
  await saveWaitingApproval({
    orgId: person.orgId, userId: person.userId, sessionId, interactionId, channel: "teams", at: new Date().toISOString(),
    title: approvalTitle(request.kind === "budget" ? APPROVAL_COPY[locale].usageLimitPrompt : request.prompt),
    direct, room: room ?? null,
    url: inRoom ? (await conversationLink(person, locale))?.url ?? null : teamsPrivateMessageUrl(person.teamsAadObjectId, botId, messageId!),
  }, new Date(Date.now() + 24 * 60 * 60_000)).catch(() => console.warn("A waiting approval could not be saved"));
}

/** `answer`: the words or the option that answered a question, when they are known. */
type Settled = { outcome?: string; prompt?: string; always?: boolean; question?: boolean; answer?: string };

type Reply = { readonly [key: string]: unknown };

/** What a settled request leaves on its card. */
function settledRequest(request?: InteractionRequest, response?: Reply): Settled {
  const question = request?.kind === "question";
  const answer = question && (request.options?.find(option => option.id === response?.optionId)?.label ?? response?.text);
  return { prompt: request?.prompt, question, ...(typeof answer === "string" && { answer }) };
}

/** Without a `target`, for a card of a goal, the card is updated through the address it was sent to. */
async function retire(target: TeamsHandle | undefined, item: Ticket, status: string, settled?: Settled) {
  if (!item.dm || !item.messageId) return;
  // Recovery may have posted the card from a personal activity in a different region.
  if (!target || (item.cardServiceUrl && item.cardServiceUrl !== target.serviceUrl)) {
    const settings = readTeamsSettings();
    if (!settings || !validService(item.cardServiceUrl)) return;
    target = installedTeamsHandle(settings, { tenantId: item.owner.teamsTenantId, serviceUrl: item.cardServiceUrl,
      conversationType: "personal", conversationId: item.dm, bot: { id: item.botId } }, AbortSignal.timeout(target ? 30_000 : 10_000));
  }
  let text: string = copy[item.locale][status === "accepted" ? "connected" : "ended"];
  if (settled?.question && status === "accepted") {
    const answer = Array.from(settled.answer ?? "");
    text = answer.length ? goalCopy[item.locale].given + (answer.length > 200 ? answer.slice(0, 199).join("") + "…" : settled.answer) : goalCopy[item.locale].sent;
  }
  else if (settled?.outcome) text = settled.outcome;
  else if (!item.login) {
    // Only the requester can answer. Withdrawn and expired requests name nobody.
    const name = await requesterName(item.owner).catch(() => undefined);
    text = settled?.always && status === "accepted" ? alwaysApproved(item.locale, name) : localizeApprovalOutcome(status, item.locale, name);
  }
  // Like Eve's own updates, address the channel without the thread that its conversation ID can carry.
  const room = roomOf(item.dm);
  // A card in the room is already where the person asked.
  const back = item.goal ? { title: goalCopy[item.locale].view, url: goalUrl(item.owner.orgId, item.goal.id) }
    : room === roomOf(item.owner.teamsConversationId) ? undefined : await conversationLink(item.owner, item.locale);
  const web = !!item.goal && !settled?.question;
  const message = settled?.prompt && !item.login ? adaptiveCard({ ...settledCard(settled.prompt, text, item.locale, web), actions: linkAction(back) })
    : outcomeMessage(text, back);
  const path = "/v3/conversations/" + encodeURIComponent(room) + "/activities/" + encodeURIComponent(item.messageId);
  await target.request(path, message, { method: "PUT" }).catch(() => undefined);
}

/** Shows on the card of a goal how its request or question ended, wherever that was. Whoever answered does not depend on it. */
export async function settleGoalCard(sessionId: string, interactionId: string, status: string, { request, response, ...settled }: Settled & { request?: InteractionRequest; response?: Reply }) {
  try {
    const record = cardRecord(digest(sessionId, interactionId));
    const item = await transaction(async tx => {
      const [row] = await tx.select().from(cache).where(record).for("update");
      const found = row && decode(row.value);
      if (found?.goal && !found.goal.answered) await tx.update(cache).set(goalRecord({ ...found, goal: { ...found.goal, answered: "page" } })).where(record);
      return found;
    });
    // What the owner writes after the answer to a question of the board settles nothing more.
    if (item?.goal && !(item.goal.asked && item.goal.answered) && await current(item.owner, item.botId)) await retire(undefined, item, status, { prompt: await askedOnBoard(item.goal), ...(request && settledRequest(request, response)), ...settled });
  } catch {
    console.warn("Could not update the card of a goal in Teams");
  }
}

export const teamsInteractionEvents = {
  async "interaction.opened"({ data }, ctx) {
    const auth = ctx.session.auth.current;
    const identity = owner.safeParse(auth?.attributes);
    const botId = ctx.channel.state.bot?.id;
    if (auth?.attributes.scheduledOccurrenceId && hasScheduledCard(auth, data.request) && botId) {
      return showScheduledBudget(ctx.session, data.interactionId, async (card, id, locale) => {
        const target = await teamsRun(auth);
        if (!target || target.scope !== "personal" || target.serviceUrl !== ctx.channel.teams.serviceUrl ||
            target.conversationId !== ctx.channel.state.conversationId) throw new Error("teams_recipient_unavailable");
        const item: Ticket = {
          owner: owner.parse({ ...auth.attributes, teamsAddress: target.address, memberId: target.memberId, userId: target.userId }),
          sessionId: ctx.session.id, interactionId: data.interactionId, scheduledCard: id, locale, botId, login: false,
        };
        const sent = await sendCard(ctx.channel.teams, item, { ...data.request, ...card }, target.conversationId);
        if (!sent) throw new Error("Missing Teams card receipt");
        await db.insert(cache).values({ keyPrefix: prefix(item.owner.teamsTenantId, item.owner.teamsUserId),
          cacheKey: keyFor(item), value: sealChannelSecret(JSON.stringify(sent)), expiresAt: new Date(Date.now() + 24 * 60 * 60_000) });
      }, data);
    }
    if (!auth || auth.authenticator !== "waka-teams" || auth.attributes.scheduledOccurrenceId || !identity.success ||
        identity.data.userId !== auth.principalId || !botId ||
        (data.audience && !data.audience.principalIds.includes(auth.principalId)) ||
        !await current(identity.data, botId)) return;
    const { request, interactionId } = data;
    if (request.kind === "sign-in" && (request.signIn?.waitsOn !== undefined || !loginLink(request, identity.data))) return;
    const locale = inferApprovalLocale(request.prompt, await memberLocale(auth.principalId));
    const item: Ticket = {
      leaseUntil: Date.now() + 60_000, owner: identity.data, botId, sessionId: ctx.session.id, interactionId, locale, login: request.kind === "sign-in",
    };
    const { details } = splitDetails(request.prompt);
    const track = (shownAt?: number) => trackOpenedInteraction(ctx.channel.state as ApprovalUxState,
      { interactionId, kind: request.kind, prompt: request.prompt, options: request.options, subject: data.subject, shownAt }, locale);
    // Only a private chat gets them, and its card right after. Without either, Waka declines the request.
    const long = details.length ? { interactionId, callId: "callId" in data.subject ? data.subject.callId : undefined, locale } : undefined;
    const send = (text: string, notice?: true) => postTo(item.owner.teamsConversationId, ctx.channel.teams, item,
      notice ? { type: "message", textFormat: "markdown", text } : detailsMessage(text));
    if (long && !await showDetails(ctx.session, long, details, send)) return track();
    const keyPrefix = prefix(item.owner.teamsTenantId, item.owner.teamsUserId);
    const expiresAt = new Date(Date.now() + (item.login ? CONNECT_LINK_TTL_MS : 24 * 60 * 60_000));
    await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix LIKE 'openwaka:teams-card:%' AND expires_at <= now()`);
    const lease = sealChannelSecret(JSON.stringify(item));
    const [inserted] = await db.insert(cache).values({
      keyPrefix, cacheKey: keyFor(item), value: lease, expiresAt,
    }).onConflictDoNothing().returning({ key: cache.cacheKey });
    if (!inserted) return;
    const personal = item.owner.teamsConversationType === "personal";
    const external = item.owner.teamsExternalFingerprint;
    const { orgId, userId } = item.owner;
    const known = () => current(item.owner, item.botId);
    const readable = async () => await known() && matchesTeamsThread(orgId, userId, item.owner, ctx.channel);
    const requester = await roomRequester(request, item.owner);
    const inRoom = !!requester && await readable();
    const direct = () => sendCard(ctx.channel.teams, item, request, personal ? item.owner.teamsConversationId : undefined);
    const sent = await deliver(ctx.channel.teams, item, request, async () => {
      if (!inRoom) return direct();
      const card = await sendRoomCard(ctx.channel, item, request, requester, readable).catch(() => null);
      // The room can change while Teams holds the card back, for example when a guest joins. It then goes to the private chat.
      return card || await readable() || !await known() ? card : direct();
    });
    if (sent) {
      track(Date.now());
      approvalShown(ctx.channel.state, ctx.session, interactionId, locale);
      if (personal || sent.dm === ctx.channel.teams.conversationId) return;
      if (external) return notePrivateReply(ctx.channel, locale, known);
      // Without a word in the room, the request looks ignored. One note covers every card of the turn and opens the first.
      const state: TeamsTurnState = ctx.channel.state;
      const noted = state.noted ??= {};
      if (noted.card) return;
      noted.card = true;
      const text = copy[locale][item.login ? "signIn" : request.kind === "approval" || request.kind === "budget" ? "approval" : "card"];
      const url = teamsPrivateMessageUrl(item.owner.teamsAadObjectId, item.botId, sent.messageId!);
      if (await readable()) await teamsRetryCheck.run(readable, () => ctx.channel.thread.post(
        { textFormat: "markdown", text: `${text} [${copy[locale].openCard}](${url})` })).catch(() => undefined);
      return;
    }
    if (long) {
      track();
      await db.delete(cache).where(recordKey(item));
      return declineUnshown(ctx.session, long, send);
    }
    const allowed = async (value: string) => {
      if (external ? await known() : await readable()) return true;
      // A private message may already have claimed the card during Retry-After.
      await db.delete(cache).where(and(recordKey(item), eq(cache.value, value)));
      return false;
    };
    if (!await allowed(lease)) return;
    const pending = sealChannelSecret(JSON.stringify({ ...item, leaseUntil: 0 }));
    const [released] = await db.update(cache).set({ value: pending })
      .where(and(recordKey(item), eq(cache.value, lease), gt(cache.expiresAt, new Date()))).returning({ key: cache.cacheKey });
    if (!released) return;
    if (external) return notePrivateReply(ctx.channel, locale, () => allowed(pending), "waiting");
    await teamsRetryCheck.run(() => allowed(pending), () => ctx.channel.thread.post(personal ? copy[locale].pending : withPrivateChatLink(copy[locale].pending, locale)));
  },
  async "interaction.settled"({ data }, ctx) {
    trackSettledInteraction(ctx.channel.state as ApprovalUxState, data.interactionId);
    const [row] = await db.delete(cache).where(cardRecord(digest(ctx.session.id, data.interactionId))).returning({ value: cache.value });
    const item = row && decode(row.value);
    // A sign-in link outlives a turn that went on to a newer message, so its card stays.
    if (item && !(item.login && data.outcome === "withdrawn") && await current(item.owner, item.botId)) {
      const settled = ctx.view && interaction(ctx.view, data.interactionId);
      const outcome = item.scheduledCard && await scheduledOutcome(ctx, data.interactionId, data.response?.text, item.locale);
      await retire(ctx.channel.teams, item, data.outcome, {
        ...(outcome && { outcome }),
        ...(settled?.request.kind === "approval" && settled.reason === "superseded-by-message" &&
          { outcome: APPROVAL_COPY[item.locale].superseded }),
        // The "continue?" card of a run reviews nothing, so only its outcome stays.
        ...((!item.scheduledCard || settled?.request.kind === "approval") && settledRequest(settled?.request, data.response)),
        always: await settledAlwaysApprove(ctx, { callId: settled?.call?.callId }, data.outcome),
      });
    }
  },
} satisfies TeamsChannelEvents;

type Input = TeamsInvokeActivity | TeamsMessageActivity;
async function matches(item: Ticket, activity: Input, target: TeamsHandle) {
  const id = item.owner;
  return activity.scope === activity.conversation.conversationType && (activity.scope !== "personal" || !activity.conversation.isGroup) &&
    activity.raw.channelId === "msteams" &&
    activity.from.role?.toLowerCase() !== "bot" && activity.from.id !== activity.recipient.id &&
    activity.tenantId === id.teamsTenantId && (!activity.conversation.tenantId || activity.conversation.tenantId === id.teamsTenantId) &&
    activity.recipient.id === item.botId && activity.from.id === id.teamsUserId &&
    activity.from.aadObjectId === id.teamsAadObjectId && await current(id, item.botId) &&
    // Confirm the person alone, as for a private card. The card was posted while the room was internal, and the approved
    // action and Waka's reply check the room again.
    await currentTeamsSender({ ...activity, scope: "personal" }, target, id);
}

/**
 * Returns the language of a delivered card that this chat itself was waiting for. That card needs an answer first, so the
 * message that fetched it cannot start another turn here. Cards from other conversations do not hold it up.
 */
export async function retryPrivateCards(activity: Input, target: TeamsHandle, resolve: ChannelResolveSession) {
  if (activity.scope !== "personal" || !activity.tenantId) return;
  const keyPrefix = prefix(activity.tenantId, activity.from.id);
  const rows = await db.select().from(cache).where(and(eq(cache.keyPrefix, keyPrefix), gt(cache.expiresAt, new Date())));
  let waiting: Locale | undefined;
  for (const row of rows) {
    const item = decode(row.value);
    if (!item || item.goal || item.dm || (item.leaseUntil ?? 0) > Date.now() || !await matches(item, activity, target)) continue;
    const open = await openRequest(item, resolve);
    if (!open) continue;
    // Compare-and-swap keeps simultaneous personal messages from posting twice.
    const lease = sealChannelSecret(JSON.stringify({ ...item, leaseUntil: Date.now() + 60_000 }));
    const [claimed] = await db.update(cache).set({ value: lease })
      .where(and(recordKey(item), eq(cache.value, row.value), gt(cache.expiresAt, new Date())))
      .returning({ key: cache.cacheKey });
    if (!claimed) continue;
    const { id } = activity.conversation;
    if (await deliver(target, item, open.request, () => sendCard(target, item, open.request, id))) {
      if (item.owner.teamsConversationId === id) waiting = item.locale;
    } else await db.update(cache).set({ value: row.value }).where(and(recordKey(item), eq(cache.value, lease)));
  }
  return waiting;
}

/** Only the card of a goal has a field for an `answer`. Without a `choice`, that is what the person sent. */
const submission = z.object({
  wakaCard: z.string().regex(/^[a-f0-9]{64}$/), choice: z.string().min(1).optional(), selection: z.string().optional(), budget: z.string().optional(),
  always: z.literal("true").optional(), answer: z.string().optional(),
});
type Submission = z.infer<typeof submission>;

/** What an approval carries besides the choice, as attributes of the answer. Undefined when the card did not offer it. */
function approvedTerms(prompt: string, interactionId: string, { choice, selection, budget, always }: Submission) {
  const extra: Record<string, string> = {};
  if (choice !== "approve") return extra;
  const batch = batchRows(prompt);
  if (batch) {
    const selected = selectedIndices(selection, batch.rows.length);
    if (!selected?.length) return;
    extra.batchInteraction = interactionId;
    extra.batchSelection = selected.join(",");
  }
  if (budget !== undefined) {
    const offer = offeredBudget(prompt);
    if (!offer || String(offer.micros) !== budget) return;
    extra.budgetInteraction = interactionId;
    extra.budgetMicros = budget;
  }
  if (always) {
    if (!offeredAlwaysApprove(prompt)) return;
    extra.alwaysApprove = interactionId;
  }
  return extra;
}

/** `goal`: why a card of a goal took no answer. */
type Unanswered = { goal: "paused" | "ended"; locale: Locale };

/** Answers what a goal waits for in its own web conversation, as its page does. */
async function answerGoal(item: Ticket & { goal: object }, record: string, data: Submission, activityId: string, target: TeamsHandle, to: RouteHandlerArgs["to"]): Promise<Unanswered | void> {
  const { goal, sessionId, interactionId, locale, owner: { orgId, userId, memberId } } = item;
  const words = data.answer?.trim();
  // Until an answer counts, the same one keeps its ID in every try, so Eve takes it once. Eve can refuse one that counted, and
  // the next click then gets a new ID.
  const click = (!goal.answered && goal.click) || activityId;
  const from = { goalId: goal.id, threadId: goal.threadId, owner: { orgId, userId, memberId }, messageId: "teams-" + digest(click, JSON.stringify(data)) };
  const { answerGoalQuestion, answerGoalRequest, waitsFor } = await import("../channels/web");
  const ended = { goal: "ended", locale } as const;
  // Another click on a card whose answer counted gets no words. Eve can still refuse an answer, which opens the request again.
  if (goal.answered === "sending" || (goal.answered && (goal.asked || !await waitsFor(goal.threadId, interactionId)))) {
    return goal.answered === "page" ? ended : undefined;
  }
  // Read before the answer goes out, because Waka can clear it right after. A session that ended while its request was open
  // still has that question, and the owner's words can start a new session.
  const question = await askedOnBoard(goal);
  const request = goal.asked ? undefined : await stillOpen(sessions.attach(sessionId), interactionId, false);
  if (!goal.asked && !request) return ended;
  const option = data.choice === undefined ? undefined : request?.options?.find(({ id }) => id === data.choice);
  const terms = request && option && approvedTerms(request.prompt, interactionId, data);
  // Only a question takes words, and only when no button was chosen.
  const answer = option ? terms && { option, terms } : data.choice === undefined && (!request || request.kind === "question") && words ? { words } : undefined;
  if (!answer) return;
  const mark = (answered: NonNullable<Ticket["goal"]>["answered"], value: string) => swap({ ...item, leaseUntil: Date.now() + SENDING_MS, goal: { ...goal, click, answered } }, value);
  // Taken first, so of two answers one counts.
  const taken = await mark("sending", record);
  if (!taken) return (await savedGoal(item)).goal?.answered === "page" ? ended : undefined;
  const refused = await (request ? answerGoalRequest(from, { sessionId, interactionId, locale, request, answer }, to)
    : answerGoalQuestion(from, { question, waitingSince: interactionId, words: words! }, to)).catch(async (error: unknown) => {
    await mark(undefined, taken);
    throw error;
  });
  await mark(refused === "paused" ? undefined : refused ? "page" : "teams", taken);
  if (goal.asked && refused !== "paused") await retire(target, item, refused ? "expired" : "accepted", { prompt: question, question: true, answer: words });
  return refused && { goal: refused, locale };
}

/** `requester` is who the card waits for, when someone else in the room clicked it. */
export async function submitTeamsCard(activity: Input, ctx: TeamsContext, { resolve, to }: { resolve: ChannelResolveSession; to: RouteHandlerArgs["to"] }): Promise<"expired" | { requester: string; locale: Locale } | Unanswered | void> {
  if (!activity.tenantId || !activity.id.trim() || !activity.replyToId) return;
  const wrapper = z.object({ action: z.object({ data: submission }) }).safeParse(activity.value);
  const data = wrapper.success ? wrapper.data.action.data : submission.safeParse(activity.value).data;
  if (!data) return;
  const [row] = await db.select().from(cache).where(and(cardRecord(data.wakaCard), gt(cache.expiresAt, new Date())));
  const item = row && decode(row.value);
  if (!item) return "expired";
  // Say nothing about a card unless the click came from that very message.
  if (item.login || keyFor(item) !== data.wakaCard || item.owner.teamsTenantId !== activity.tenantId || item.botId !== activity.recipient.id ||
      !item.dm || roomOf(item.dm) !== roomOf(activity.conversation.id) || item.messageId !== activity.replyToId) return;
  if (activity.from.id !== item.owner.teamsUserId) {
    if (activity.scope === "personal") return;
    const { orgId, teamsConversationType } = item.owner;
    rejectedApproval({ authenticator: "waka-teams", attributes: { orgId, teamsConversationType } }, "wrong_requester");
    const requester = await requesterName(item.owner);
    return requester ? { requester, locale: item.locale } : undefined;
  }
  if (!await matches(item, activity, ctx.teams)) return;
  const { goal } = item;
  if (goal) return answerGoal({ ...item, goal }, row.value, data, activity.id, ctx.teams, to);
  const { choice } = data;
  if (!choice) return;
  if (item.scheduledCard) {
    await answerScheduledBudget(item.scheduledCard, choice, { channel: "waka-teams", ...item.owner });
    return;
  }
  const open = await openRequest(item, resolve);
  if (!open) return "expired";
  if (open.request.kind === "sign-in" || !open.request.options?.some(option => option.id === choice)) return;
  const { interactionId } = item;
  const extra = approvedTerms(open.request.prompt, interactionId, data);
  if (!extra) return;
  if (item.owner.teamsConversationType === "personal" && item.dm === item.owner.teamsConversationId) {
    extra.teamsServiceUrl = activity.serviceUrl;
  }
  await open.session.respond([{ interactionId, optionId: choice }], {
    auth: { authenticator: "waka-teams", principalType: "user", principalId: item.owner.userId,
      attributes: { ...item.owner, ...extra } },
    // Deduplicate delivery retries, but allow another click after a refused answer.
    idempotencyKey: "teams-card:" + digest(data.wakaCard, activity.id),
  });
}
