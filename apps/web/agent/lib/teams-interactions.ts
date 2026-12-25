import { createHash } from "node:crypto";
import { db, openChannelSecret, sealChannelSecret, tables } from "@waka/db";
import { and, eq, gt, sql } from "drizzle-orm";
import type { ChannelResolveSession } from "eve/channels";
import type { TeamsChannelContext, TeamsChannelEvents, TeamsContext, TeamsHandle, TeamsInvokeActivity, TeamsMessageActivity } from "eve/channels/teams";
import { interaction, type InteractionRequest } from "eve/events";
import { z } from "zod";

import { offeredBudget } from "../../lib/aisa-choices";
import { APPROVAL_COPY, approvalWaitingStatus, inferApprovalLocale, localizeApprovalOutcome } from "../../lib/approval-copy";
import { appBaseURL } from "../../lib/auth/origin";
import { isPlaceholderEmail } from "../../lib/auth/placeholder-email";
import { batchRows, selectedIndices } from "../../lib/batch-selection";
import { CONNECT_LINK_TTL_MS, openConnectLink } from "../../lib/connect-link";
import { alwaysApproved, offeredAlwaysApprove } from "../../lib/connector-always-approve";
import type { Locale } from "../../lib/locale";
import { readTeamsSettings, teamsEnabled, teamsPrivateMessageUrl } from "../../lib/teams-config";
import { saveWaitingApproval } from "../../lib/waiting-approvals";
import { approvalShown } from "./approval-steer";
import { trackOpenedInteraction, trackSettledInteraction, type ApprovalUxState, settledAlwaysApprove } from "./approval-ux";
import { memberLocale } from "./connector-sign-in";
import { rejectedApproval } from "./product-events";
import { adaptiveCard, approvalCard, linkAction, outcomeMessage, runs, settledCard } from "./teams-approval-card";
import { installedTeamsHandle, matchesTeamsThread, teamsRetryCheck, validService } from "./teams-directory";
import { externalRoom } from "./teams-external";
import type { TeamsTurnState } from "./teams-feedback";
import { conversationLink, notePrivateReply, withPrivateChatLink } from "./teams-private-chat";
import { answerScheduledBudget, showScheduledBudget } from "./scheduled-budget";
import { scheduledDecision } from "./turn-limits";
import { teamsRun } from "./teams-scheduled";
import { currentTeamsSender } from "./teams-member";
import { teamsChannelRooms } from "./teams-rooms";
import { approvalTitle } from "./waiting-approvals";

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
  leaseUntil: z.number().optional(), dm: z.string().optional(), cardServiceUrl: z.string().optional(), messageId: z.string().optional(),
});
type Ticket = z.infer<typeof ticket>;
const cache = tables.chatStateCache;
const digest = (...ids: string[]) => createHash("sha256").update(JSON.stringify(ids)).digest("hex");
const prefix = (tenant: string, sender: string) => "openwaka:teams-card:" + digest(tenant, sender);
const keyFor = (item: Ticket) => digest(item.sessionId, item.interactionId);
const recordKey = (item: Ticket) => and(eq(cache.keyPrefix, prefix(item.owner.teamsTenantId, item.owner.teamsUserId)), eq(cache.cacheKey, keyFor(item)));
/** The record of a card, whoever it is for. */
const cardRecord = (key: string) => and(sql`${cache.keyPrefix} LIKE 'openwaka:teams-card:%'`, eq(cache.cacheKey, key));
/** The conversation ID of a channel can carry the thread. */
const roomOf = (conversationId: string) => conversationId.split(";messageid=")[0]!;

function decode(value: string) {
  try { return ticket.parse(JSON.parse(openChannelSecret(value))); } catch { return null; }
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

async function sendCard(target: TeamsHandle, item: Ticket, request: InteractionRequest, dm?: string) {
  const payload = await render(item, request);
  if (!payload) return null;
  dm ??= await privateTeamsChat(target, { tenantId: item.owner.teamsTenantId, botId: item.botId, userId: item.owner.teamsUserId });
  if (!dm) return null;
  const path = "/v3/conversations/" + encodeURIComponent(dm) + "/activities";
  const posted = await teamsRetryCheck.run(() => current(item.owner, item.botId),
    () => target.request(path, payload));
  if (!posted.ok) return null;
  const messageId = z.object({ id: z.string().min(1) }).parse(posted.body).id;
  return { ...item, dm, messageId, cardServiceUrl: target.serviceUrl };
}

/** In the thread the request came from, for the members who read it. */
async function sendRoomCard({ teams, thread }: TeamsChannelContext, item: Ticket, request: InteractionRequest, requester: string, allowed: () => Promise<boolean>) {
  const payload = await render(item, request, requester);
  if (!payload) return null;
  const { id: messageId } = await teamsRetryCheck.run(allowed, () => thread.post(payload));
  return messageId ? { ...item, dm: teams.conversationId, messageId, cardServiceUrl: teams.serviceUrl } : null;
}

async function openRequest(item: Ticket, resolve: ChannelResolveSession) {
  const session = await resolve(item.owner.teamsAddress);
  if (!session || session.id !== item.sessionId) return;
  let request: InteractionRequest | undefined;
  for await (const event of session.stream({ follow: false })) {
    if (event.type === "interaction.opened" && event.data.interactionId === item.interactionId) request = event.data.request;
    if ((event.type === "interaction.settled" && event.data.interactionId === item.interactionId) ||
        event.type === "session.ended" || event.type === "turn.settled") request = undefined;
  }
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

async function retire(target: TeamsHandle, item: Ticket, status: string, settled?: { prompt?: string; always: boolean }) {
  if (!item.dm || !item.messageId) return;
  // Recovery may have posted the card from a personal activity in a different region.
  if (item.cardServiceUrl && item.cardServiceUrl !== target.serviceUrl) {
    const settings = readTeamsSettings();
    if (!settings || !validService(item.cardServiceUrl)) return;
    target = installedTeamsHandle(settings, { tenantId: item.owner.teamsTenantId, serviceUrl: item.cardServiceUrl,
      conversationType: "personal", conversationId: item.dm, bot: { id: item.botId } }, AbortSignal.timeout(30_000));
  }
  let text: string = copy[item.locale][status === "accepted" ? "connected" : "ended"];
  if (!item.login) {
    // Only the requester can answer. Withdrawn and expired requests name nobody.
    const name = await requesterName(item.owner).catch(() => undefined);
    text = settled?.always && status === "accepted" ? alwaysApproved(item.locale, name) : localizeApprovalOutcome(status, item.locale, name, item.scheduledCard ? "scheduled" : undefined);
  }
  // Like Eve's own updates, address the channel without the thread that its conversation ID can carry.
  const room = roomOf(item.dm);
  // A card in the room is already where the person asked.
  const back = room === roomOf(item.owner.teamsConversationId) ? undefined : await conversationLink(item.owner, item.locale);
  const message = settled?.prompt && !item.login ? adaptiveCard({ ...settledCard(settled.prompt, text, item.locale), actions: linkAction(back) })
    : outcomeMessage(text, back);
  const path = "/v3/conversations/" + encodeURIComponent(room) + "/activities/" + encodeURIComponent(item.messageId);
  await target.request(path, message, { method: "PUT" }).catch(() => undefined);
}

export const teamsInteractionEvents = {
  async "interaction.opened"({ data }, ctx) {
    const auth = ctx.session.auth.current;
    const identity = owner.safeParse(auth?.attributes);
    const botId = ctx.channel.state.bot?.id;
    if (auth?.attributes.scheduledOccurrenceId && data.request.kind === "budget" && botId) {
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
      });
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
      trackOpenedInteraction(ctx.channel.state as ApprovalUxState, { interactionId, kind: request.kind, prompt: request.prompt, options: request.options }, locale);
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
      const decision = item.scheduledCard ? scheduledDecision(data.response?.text) : data.outcome;
      await retire(ctx.channel.teams, item, decision, {
        prompt: item.scheduledCard ? undefined : settled?.request.prompt,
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
    if (!item || item.dm || (item.leaseUntil ?? 0) > Date.now() || !await matches(item, activity, target)) continue;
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

const submission = z.object({
  wakaCard: z.string().regex(/^[a-f0-9]{64}$/), choice: z.string().min(1), selection: z.string().optional(), budget: z.string().optional(),
  always: z.literal("true").optional(),
});

/** `requester` is who the card waits for, when someone else in the room clicked it. */
export async function submitTeamsCard(activity: Input, ctx: TeamsContext, resolve: ChannelResolveSession): Promise<"expired" | { requester: string; locale: Locale } | void> {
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
  if (item.scheduledCard) {
    await answerScheduledBudget(item.scheduledCard, data.choice, { channel: "waka-teams", ...item.owner });
    return;
  }
  const open = await openRequest(item, resolve);
  if (!open) return "expired";
  if (open.request.kind === "sign-in" || !open.request.options?.some(option => option.id === data.choice)) return;
  const { interactionId } = item;
  const extra: Record<string, string> = {};
  if (data.choice === "approve") {
    const batch = batchRows(open.request.prompt);
    if (batch) {
      const selection = selectedIndices(data.selection, batch.rows.length);
      if (!selection?.length) return;
      extra.batchInteraction = interactionId;
      extra.batchSelection = selection.join(",");
    }
    if (data.budget !== undefined) {
      const offer = offeredBudget(open.request.prompt);
      if (!offer || String(offer.micros) !== data.budget) return;
      extra.budgetInteraction = interactionId;
      extra.budgetMicros = data.budget;
    }
    if (data.always) {
      if (!offeredAlwaysApprove(open.request.prompt)) return;
      extra.alwaysApprove = interactionId;
    }
  }
  if (item.owner.teamsConversationType === "personal" && item.dm === item.owner.teamsConversationId) {
    extra.teamsServiceUrl = activity.serviceUrl;
  }
  await open.session.respond([{ interactionId, optionId: data.choice }], {
    auth: { authenticator: "waka-teams", principalType: "user", principalId: item.owner.userId,
      attributes: { ...item.owner, ...extra } },
    // Deduplicate delivery retries, but allow another click after a refused answer.
    idempotencyKey: "teams-card:" + digest(data.wakaCard, activity.id),
  });
}
