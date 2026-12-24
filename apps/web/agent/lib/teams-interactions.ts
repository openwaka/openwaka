import { createHash } from "node:crypto";
import { db, openChannelSecret, sealChannelSecret, tables } from "@waka/db";
import { and, eq, gt, sql } from "drizzle-orm";
import type { ChannelResolveSession } from "eve/channels";
import type { TeamsChannelEvents, TeamsContext, TeamsHandle, TeamsInvokeActivity, TeamsMessageActivity } from "eve/channels/teams";
import { interaction, type InteractionRequest } from "eve/events";
import { z } from "zod";

import { offeredBudget } from "../../lib/aisa-choices";
import { APPROVAL_COPY, inferApprovalLocale, localizeApprovalOutcome } from "../../lib/approval-copy";
import { appBaseURL } from "../../lib/auth/origin";
import { batchRows, selectedIndices } from "../../lib/batch-selection";
import { CONNECT_LINK_TTL_MS, openConnectLink } from "../../lib/connect-link";
import { alwaysApproved, offeredAlwaysApprove } from "../../lib/connector-always-approve";
import { readTeamsSettings, teamsChatUrl, teamsEnabled, teamsPrivateMessageUrl } from "../../lib/teams-config";
import { saveWaitingApproval } from "../../lib/waiting-approvals";
import { approvalShown } from "./approval-steer";
import { trackOpenedInteraction, trackSettledInteraction, type ApprovalUxState, settledAlwaysApprove } from "./approval-ux";
import { memberLocale } from "./connector-sign-in";
import { approvalCard, settledCard } from "./teams-approval-card";
import { installedTeamsHandle, matchesTeamsThread, teamsRetryCheck, validService } from "./teams-directory";
import { externalRoom } from "./teams-external";
import type { TeamsTurnState } from "./teams-feedback";
import { answerScheduledBudget, showScheduledBudget } from "./scheduled-budget";
import { scheduledDecision } from "./turn-limits";
import { teamsRun } from "./teams-scheduled";
import { currentTeamsSender } from "./teams-member";
import { teamsChannelRooms } from "./teams-rooms";
import { approvalTitle } from "./waiting-approvals";

const copy = {
  en: ["Open a private chat with Waka and send a message to receive your pending card.", "Open private chat", "Connect account", "Account connected", "Sign-in ended", "I sent a card to your private chat with me. Please answer it there."],
  zh: ["请打开和 Waka 的私聊，发一条消息接收待处理的卡片。", "打开私聊", "连接账号", "账号已连接", "登录已结束", "我把一张卡片发到了和你的私聊里，请在那里处理。"],
  "pt-BR": ["Abra uma conversa privada com a Waka e envie uma mensagem para receber o cartão pendente.", "Abrir conversa privada", "Conectar conta", "Conta conectada", "Login encerrado", "Enviei um cartão para a sua conversa privada comigo. Responda por lá."],
  de: ["Öffnen Sie den privaten Chat mit Waka und senden Sie eine Nachricht, um die ausstehende Karte zu erhalten.", "Privaten Chat öffnen", "Konto verbinden", "Konto verbunden", "Anmeldung beendet", "Ich habe Ihnen eine Karte in unseren privaten Chat geschickt. Bitte antworten Sie dort."],
} as const;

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

/** Whether the requester may still use Waka in Teams, whatever happened to the room they asked in. */
export async function currentRequester(attributes: unknown, botId?: string) {
  const id = owner.safeParse(attributes);
  return id.success && current(id.data, botId);
}

function loginLink(request: InteractionRequest, id: Owner) {
  const raw = request.signIn?.url ?? request.link?.url;
  const url = raw && URL.parse(raw);
  const base = appBaseURL();
  if (!url || !base || url.origin !== new URL(base).origin || url.protocol !== "https:" ||
      url.username || url.password || url.search || url.hash || !url.pathname.startsWith("/connect/")) return;
  const link = openConnectLink(url.pathname.slice("/connect/".length));
  if (link && link.kind !== "channel" && link.orgId === id.orgId && link.userId === id.userId && link.memberId === id.memberId) return raw;
}

function adaptiveCard(content: { body: object[]; actions?: object[] }) {
  return { type: "message", attachments: [{ contentType: "application/vnd.microsoft.card.adaptive",
    content: { type: "AdaptiveCard", version: "1.5", ...content } }] };
}

function render(item: Ticket, request: InteractionRequest) {
  const { locale } = item;
  if (!item.login) {
    const card = approvalCard(request, { wakaCard: keyFor(item) }, locale);
    return card && adaptiveCard(card);
  }
  const url = loginLink(request, item.owner);
  return url && adaptiveCard({
    body: [{ type: "RichTextBlock", inlines: [{ type: "TextRun", text: request.signIn?.instructions ?? copy[locale][2] }] }],
    actions: [{ type: "Action.OpenUrl", title: copy[locale][2], url }],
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
  const payload = render(item, request);
  if (!payload) return null;
  dm ??= await privateTeamsChat(target, { tenantId: item.owner.teamsTenantId, botId: item.botId, userId: item.owner.teamsUserId });
  if (!dm) return null;
  const path = "/v3/conversations/" + encodeURIComponent(dm) + "/activities";
  const posted = await teamsRetryCheck.run(() => current(item.owner, item.botId),
    () => target.request(path, JSON.parse(JSON.stringify(payload))));
  if (!posted.ok) return null;
  const messageId = z.object({ id: z.string().min(1) }).parse(posted.body).id;
  return { ...item, dm, messageId, cardServiceUrl: target.serviceUrl };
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

async function deliver(target: TeamsHandle, item: Ticket, request: InteractionRequest, dm?: string) {
  const sent = await sendCard(target, item, request, dm).catch(() => null);
  if (!sent) return false;
  const [saved] = await db.update(cache).set({ value: sealChannelSecret(JSON.stringify(sent)) })
    .where(and(recordKey(item), gt(cache.expiresAt, new Date()))).returning({ key: cache.cacheKey });
  if (!saved) await retire(target, sent, "expired");
  else if (!item.login) await waitsInTeams(sent, request);
  return true;
}

async function waitsInTeams({ owner: person, botId, sessionId, interactionId, locale, messageId }: Ticket, request: InteractionRequest) {
  const room = person.teamsConversationType === "channel" && !person.teamsExternalFingerprint
    ? (await teamsChannelRooms(person.orgId, AbortSignal.timeout(5_000)).catch(() => []))
      .find(channel => channel.id === person.teamsConversationId.split(";")[0])?.name : undefined;
  await saveWaitingApproval({
    orgId: person.orgId, userId: person.userId, sessionId, interactionId, channel: "teams", at: new Date().toISOString(),
    title: approvalTitle(request.kind === "budget" ? APPROVAL_COPY[locale].usageLimitPrompt : request.prompt),
    direct: person.teamsConversationType === "personal", room: room ?? null,
    url: teamsPrivateMessageUrl(person.teamsAadObjectId, botId, messageId!),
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
  let text: string = copy[item.locale][status === "accepted" ? 3 : 4];
  if (!item.login) {
    // Only the requester can answer. Withdrawn and expired requests name nobody.
    const person = await db.query.user.findFirst({ where: { id: item.owner.userId }, columns: { name: true } }).catch(() => undefined);
    const name = person?.name.trim() || undefined;
    text = settled?.always && status === "accepted" ? alwaysApproved(item.locale, name) : localizeApprovalOutcome(status, item.locale, name, item.scheduledCard ? "scheduled" : undefined);
  }
  const message = settled?.prompt && !item.login ? adaptiveCard(settledCard(settled.prompt, text, item.locale))
    : { type: "message", textFormat: "plain", text, attachments: [] };
  const path = "/v3/conversations/" + encodeURIComponent(item.dm) + "/activities/" + encodeURIComponent(item.messageId);
  await target.request(path, JSON.parse(JSON.stringify(message)), { method: "PUT" }).catch(() => undefined);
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
    const { orgId, userId } = item.owner;
    const appId = readTeamsSettings()?.appId;
    const url = appId && teamsChatUrl(appId);
    const hint = (text: string) => ctx.channel.thread.post(
      url && !personal ? { textFormat: "markdown", text: text + " [" + copy[locale][1] + "](" + url + ")" } : text,
    );
    if (await deliver(ctx.channel.teams, item, request, personal ? item.owner.teamsConversationId : undefined)) {
      trackOpenedInteraction(ctx.channel.state as ApprovalUxState, { interactionId, kind: request.kind, prompt: request.prompt, options: request.options }, locale);
      approvalShown(ctx.channel.state, ctx.session, interactionId, locale);
      // Without a word in the room, the request looks ignored. One note covers every card of the turn.
      const state: TeamsTurnState = ctx.channel.state;
      const noted = state.noted ??= {};
      if (personal || item.owner.teamsExternalFingerprint || noted.card) return;
      noted.card = true;
      const readable = async () => await current(item.owner, item.botId) && matchesTeamsThread(orgId, userId, item.owner, ctx.channel);
      if (await readable()) await teamsRetryCheck.run(readable, () => hint(copy[locale][5])).catch(() => undefined);
      return;
    }
    const allowed = async (value: string) => {
      if (await current(item.owner, item.botId) && (item.owner.teamsExternalFingerprint || await matchesTeamsThread(orgId, userId, item.owner, ctx.channel))) return true;
      // A private message may already have claimed the card during Retry-After.
      await db.delete(cache).where(and(recordKey(item), eq(cache.value, value)));
      return false;
    };
    if (!await allowed(lease)) return;
    const pending = sealChannelSecret(JSON.stringify({ ...item, leaseUntil: 0 }));
    const [released] = await db.update(cache).set({ value: pending })
      .where(and(recordKey(item), eq(cache.value, lease), gt(cache.expiresAt, new Date()))).returning({ key: cache.cacheKey });
    if (!released) return;
    await teamsRetryCheck.run(() => allowed(pending), () => hint(copy[locale][0]));
  },
  async "interaction.settled"({ data }, ctx) {
    trackSettledInteraction(ctx.channel.state as ApprovalUxState, data.interactionId);
    const [row] = await db.delete(cache).where(and(
      sql`${cache.keyPrefix} LIKE 'openwaka:teams-card:%'`, eq(cache.cacheKey, digest(ctx.session.id, data.interactionId)),
    )).returning({ value: cache.value });
    const item = row && decode(row.value);
    if (item && await current(item.owner, item.botId)) {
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
  return activity.scope === "personal" && activity.conversation.conversationType === "personal" &&
    !activity.conversation.isGroup && activity.raw.channelId === "msteams" &&
    activity.from.role?.toLowerCase() !== "bot" && activity.from.id !== activity.recipient.id &&
    activity.tenantId === id.teamsTenantId && (!activity.conversation.tenantId || activity.conversation.tenantId === id.teamsTenantId) &&
    activity.recipient.id === item.botId && activity.from.id === id.teamsUserId &&
    activity.from.aadObjectId === id.teamsAadObjectId && await current(id, item.botId) &&
    await currentTeamsSender(activity, target, id);
}

export async function retryPrivateCards(activity: Input, target: TeamsHandle, resolve: ChannelResolveSession) {
  if (activity.scope !== "personal" || !activity.tenantId) return false;
  const keyPrefix = prefix(activity.tenantId, activity.from.id);
  const rows = await db.select().from(cache).where(and(eq(cache.keyPrefix, keyPrefix), gt(cache.expiresAt, new Date())));
  let delivered = false;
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
    if (await deliver(target, item, open.request, activity.conversation.id)) delivered = true;
    else await db.update(cache).set({ value: row.value }).where(and(recordKey(item), eq(cache.value, lease)));
  }
  return delivered;
}

const submission = z.object({
  wakaCard: z.string().regex(/^[a-f0-9]{64}$/), choice: z.string().min(1), selection: z.string().optional(), budget: z.string().optional(),
  always: z.literal("true").optional(),
});

export async function submitTeamsCard(activity: Input, ctx: TeamsContext, resolve: ChannelResolveSession) {
  if (activity.scope !== "personal" || !activity.tenantId || !activity.id.trim() || !activity.replyToId) return;
  const wrapper = z.object({ action: z.object({ data: submission }) }).safeParse(activity.value);
  const data = wrapper.success ? wrapper.data.action.data : submission.safeParse(activity.value).data;
  if (!data) return;
  const keyPrefix = prefix(activity.tenantId, activity.from.id);
  const [row] = await db.select().from(cache).where(and(eq(cache.keyPrefix, keyPrefix),
    eq(cache.cacheKey, data.wakaCard), gt(cache.expiresAt, new Date())));
  const item = row && decode(row.value);
  if (!item || item.login || keyFor(item) !== data.wakaCard || item.dm !== activity.conversation.id || item.messageId !== activity.replyToId ||
      !await matches(item, activity, ctx.teams)) return;
  if (item.scheduledCard) {
    await answerScheduledBudget(item.scheduledCard, data.choice, { channel: "waka-teams", ...item.owner });
    return;
  }
  const open = await openRequest(item, resolve);
  if (!open || open.request.kind === "sign-in" || !open.request.options?.some(option => option.id === data.choice)) return;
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
