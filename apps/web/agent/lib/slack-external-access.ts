import { db } from "@waka/db";
import { sql } from "drizzle-orm";
import { z } from "zod";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { isSlackExternalUxEnabled } from "../../lib/feature-flags";
import type { Locale } from "../../lib/locale";
import { resolveSlackChannelPolicy, saveSlackChannelPolicies } from "../../lib/slack-channel-policy";
import { slackHistoryLimits } from "../../lib/slack-config";
import { stripSlackBotMention } from "./approval-ux";
import { readSlackRoom, slackChannelMembers, SLACK_VERIFICATION_MS } from "./slack-channel-meta";
import { slackTeamLocale } from "./slack-follow";
import { resolveSlackMember, scheduledSlackMember } from "./slack-member";
import { isSlackRefusal, SLACK_EXTERNAL_NOTICE as notice, SLACK_REFUSAL } from "./slack-refusal";
import { claimSlackHistoryRead, SLACK_ACCESS_PREFIX, SLACK_INVITER_PREFIX } from "./slack-thread-cache";
import { requestSlack, type SlackWebhookConnection } from "./slack-webhook";

const copy = {
  en: {
    ask: "Ask an admin", on: "Turn on", later: "Not now", title: "Turn on outside access?", cancel: "Cancel",
    card: "USER from outside your team asked Waka in CHANNEL:", open: "Open the message",
    cost: "This turns on “Who can prompt → + External”. Questions from outside use your team’s credits. Waka replies in the thread, where everyone in the channel can see it.",
    denied: "Only full members of the team that added Waka can ask an admin.",
    adminOnly: "Only admins of the team that added Waka can decide this.",
    failed: "I couldn't reach an admin. Please try again later.",
    unavailable: "I can’t verify admin or channel access. No settings changed.",
    already: "Outside access is already on.", accepted: "turned on outside access.", declined: "chose Not now.",
  },
  zh: {
    ask: "请管理员开启", on: "开启", later: "暂不开启", title: "开启外部提问？", cancel: "取消",
    card: "团队外的 USER 在 CHANNEL 问了 Waka：", open: "查看原消息",
    cost: "这会开启「谁能提问 → + 外部成员」。团队外的提问会消耗团队额度，Waka 会直接在话题里回复，频道里的所有人都能看到。",
    denied: "只有接入 Waka 的团队正式成员才能联系管理员开启。",
    adminOnly: "只有接入 Waka 的团队管理员才能决定是否开启。",
    failed: "没能联系上管理员，请稍后重试。",
    unavailable: "无法确认管理员或频道权限，设置未变。",
    already: "外部提问已开启。", accepted: "已开启外部提问。", declined: "选择了暂不开启。",
  },
  "pt-BR": {
    ask: "Pedir a um administrador", on: "Ativar", later: "Agora não", title: "Ativar o acesso externo?", cancel: "Cancelar",
    card: "USER, de fora da sua equipe, perguntou à Waka em CHANNEL:", open: "Abrir a mensagem",
    cost: "Isto ativa “Quem pode chamar → + Externos”. As perguntas de fora usam os créditos da equipe. A Waka responde na conversa, onde todos no canal podem ver.",
    denied: "Só membros plenos da equipe que adicionou a Waka podem pedir a um administrador.",
    adminOnly: "Só administradores da equipe que adicionou a Waka podem decidir isso.",
    failed: "Não consegui contatar um administrador. Tente de novo mais tarde.",
    unavailable: "Não consegui confirmar as permissões do administrador ou do canal. Nada mudou.",
    already: "O acesso externo já está ativo.", accepted: "ativou o acesso externo.", declined: "escolheu Agora não.",
  },
  de: {
    ask: "Admin fragen", on: "Aktivieren", later: "Jetzt nicht", title: "Externen Zugriff aktivieren?", cancel: "Abbrechen",
    card: "USER (nicht aus Ihrem Team) hat Waka in CHANNEL gefragt:", open: "Nachricht öffnen",
    cost: "Damit aktivieren Sie „Wer darf fragen → + Extern“. Fragen von außen verbrauchen Teamguthaben. Waka antwortet im Thread, den alle im Kanal sehen können.",
    denied: "Nur Vollmitglieder des Teams, das Waka hinzugefügt hat, können einen Admin fragen.",
    adminOnly: "Nur Admins des Teams, das Waka hinzugefügt hat, können das entscheiden.",
    failed: "Ich konnte keinen Admin erreichen. Bitte versuchen Sie es später erneut.",
    unavailable: "Ich konnte die Admin- oder Kanalrechte nicht bestätigen. Nichts wurde geändert.",
    already: "Der externe Zugriff ist bereits aktiv.", accepted: "hat den externen Zugriff aktiviert.", declined: "hat „Jetzt nicht“ gewählt.",
  },
};

const ASK = "waka_external_ask";
const ON = "waka_external_on";
const LATER = "waka_external_later";
export const SLACK_ACCESS_ACTIONS = new Set([ASK, ON, LATER]);
const target = z.object({
  connectionId: z.string(), channelId: z.string().regex(/^[CG][A-Z0-9]+$/), threadTs: z.string().regex(/^\d+\.\d+$/),
  requestTs: z.string(), asker: z.string(), question: z.string(), recipient: z.string().optional(),
});
type Target = z.infer<typeof target>;

function button(action_id: string, text: string, request: Target, confirm?: object) {
  return { type: "button", action_id, text: { type: "plain_text", text }, value: JSON.stringify(request), ...(confirm && { confirm }) };
}

function card(text: string, ...elements: ReturnType<typeof button>[]) {
  return { text, blocks: [{ type: "section", text: { type: "mrkdwn", text } }, { type: "actions", elements }] };
}

const mentions = (users: string[]) => users.slice(0, 3).map(user => `<@${user}>`).join(" ");
const named = (text: Record<Locale, string>, locale: Locale, users: string[]) => text[locale].replace("<@USER>", mentions(users));

// Admins decide in the thread, right under the question. Slack asks them to confirm what it costs.
function threadCard(request: Target, locale: Locale, admins: string[]) {
  const { on, later, title, cost, cancel } = copy[locale];
  const plain = (text: string) => ({ type: "plain_text", text });
  return card(named(notice.here, locale, admins),
    button(ON, on, request, { title: plain(title), text: plain(cost), confirm: plain(on), deny: plain(cancel) }), button(LATER, later, request));
}

// One line without markup, so a long link or a mention cannot break the quote.
function excerpt(text: string) {
  const line = text.replace(/<[^>|]*\|([^>]*)>/g, "$1").replace(/<([^>]*)>/g, "$1").replace(/\s+/g, " ").trim();
  return line.length > 200 ? line.slice(0, 199).replace(/&\w*$/, "") + "…" : line;
}

// Who to follow up with while the 24-hour window is open.
const contactKey = (connectionId: string, channel: string) => connectionId + ":" + channel + ":contact";

async function rememberContacts(connectionId: string, channel: string, users: string[]) {
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    SELECT ${SLACK_ACCESS_PREFIX}, ${contactKey(connectionId, channel)}, ${users.slice(0, 3).join(" ")}, now() + interval '24 hours'
    FROM slack_connection WHERE id = ${connectionId} FOR KEY SHARE
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at, updated_at = now()
  `);
}

async function followUp(connectionId: string, channel: string, locale: Locale) {
  const row = await db.query.chatStateCache.findFirst({ where: { keyPrefix: SLACK_ACCESS_PREFIX, cacheKey: contactKey(connectionId, channel) } });
  return row?.value ? named(notice.followUp, locale, row.value.split(" ")) : SLACK_REFUSAL.unknown[locale];
}

// An empty value records a join without an inviter or a completed history lookup. A live join always wins.
export async function rememberSlackInviter(connectionId: string, channel: string, inviter?: string, fromHistory = false) {
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value)
    SELECT ${SLACK_INVITER_PREFIX}, ${connectionId + ":" + channel}, ${inviter ?? ""}
    FROM slack_connection WHERE id = ${connectionId} FOR KEY SHARE
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
    WHERE ${!fromHistory}
  `);
}

async function activeInviter(app: SlackWebhookConnection, channel: string, present: Set<string>) {
  const where = { keyPrefix: SLACK_INVITER_PREFIX, cacheKey: app.id + ":" + channel };
  let inviter = (await db.query.chatStateCache.findFirst({ where }))?.value;
  if (inviter === undefined) {
    const limits = slackHistoryLimits();
    if (limits.unlisted && !await claimSlackHistoryRead(app.slackTeamId)) return;
    const page = await requestSlack(app, "conversations.history", { channel, limit: limits.maxLimit });
    if (!page.ok || !Array.isArray(page.messages)) return;
    const join = page.messages.find(m => m?.subtype === "channel_join" && m.user === app.botUserId);
    await rememberSlackInviter(app.id, channel, typeof join?.inviter === "string" ? join.inviter : undefined, true);
    inviter = (await db.query.chatStateCache.findFirst({ where }))?.value;
  }
  if (!inviter || !/^[UW][A-Z0-9]+$/.test(inviter)) return;
  if (!present.has(inviter)) return;
  const member = await resolveSlackMember(inviter, app.slackTeamId, false, true, AbortSignal.timeout(SLACK_VERIFICATION_MS));
  if (member?.orgId === app.organizationId) return inviter;
}

// Up to ten current admins with an active full Slack account, in join order. With `present`, only those in the channel.
async function teamAdmins(app: SlackWebhookConnection, present?: Set<string>) {
  const { organizationId: orgId, slackTeamId } = app;
  const admins = await db.query.member.findMany({
    where: { organizationId: orgId, role: "admin" }, orderBy: { createdAt: "asc", id: "asc" },
    columns: { id: true }, with: { user: { columns: { email: true } } },
  });
  const found = new Set<string>();
  const signal = AbortSignal.timeout(SLACK_VERIFICATION_MS);
  for (let i = 0; i < admins.length && found.size < 10 && !signal.aborted; i += 10) {
    const matches = await Promise.all(admins.slice(i, i + 10).map(async admin => {
      const match = await scheduledSlackMember(app.botToken, slackTeamId, orgId, admin.user.email, undefined, signal).catch(() => null);
      return match?.id === admin.id ? match.slackUserId : undefined;
    }));
    for (const id of matches) if (id && /^[UW][A-Z0-9]+$/.test(id) && (!present || present.has(id)) && found.size < 10) found.add(id);
  }
  return [...found];
}

// DMs the admins who was asking, what and where, and returns those it reached.
async function askAdmins(app: SlackWebhookConnection, request: Target, locale: Locale, userId?: string) {
  const labels = copy[locale];
  const link = await requestSlack(app, "chat.getPermalink", { channel: request.channelId, message_ts: request.requestTs })
    .then(r => typeof r.permalink === "string" ? `<${r.permalink}|${labels.open}>` : "").catch(() => "");
  const text = [
    labels.card.replace("USER", `<@${request.asker}>`).replace("CHANNEL", `<#${request.channelId}>`),
    request.question && "> " + request.question, link, labels.cost,
  ].filter(Boolean).join("\n");
  const reached = (await Promise.all((await teamAdmins(app)).map(async recipient => {
    const dm = { ...request, recipient };
    const message = card(text, button(ON, labels.on, dm), button(LATER, labels.later, dm));
    const sent = await requestSlack(app, "chat.postMessage", { channel: recipient, ...message, unfurl_links: false }).then(r => r.ok === true).catch(() => false);
    return sent ? [recipient] : [];
  }))).flat();
  captureProductEvent("waka_slack_external_access", { orgId: app.organizationId, source: "slack", userId }, {
    action: userId ? "ask" : "fallback", outcome: reached.length ? "delivered" : "unreachable",
  });
  return reached;
}

export async function joinedExternalChannel(app: SlackWebhookConnection, channelId: string) {
  if (!app.allowExternalChannels || !/^[CG][A-Z0-9]+$/.test(channelId)) return false;
  const room = await readSlackRoom(app.botToken, channelId, AbortSignal.timeout(SLACK_VERIFICATION_MS));
  return room.audience === "external" && room.isMember && !room.archived && !room.isGroupDm;
}

export async function requestOutsideAccess(app: SlackWebhookConnection, channelId: string, threadTs: string, requestTs: string, user: string, text: string) {
  const locale = await slackTeamLocale(app.organizationId);
  const request: Target = { connectionId: app.id, channelId, threadTs, requestTs, asker: user, question: excerpt(stripSlackBotMention(text, app.botUserId)) };
  // Slack sends a message again when the first delivery took over three seconds. Answer it once.
  const first = await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    SELECT ${SLACK_ACCESS_PREFIX}, ${app.id + ":" + channelId + ":" + requestTs}, '', now() + interval '1 hour'
    FROM slack_connection WHERE id = ${app.id} FOR KEY SHARE
    ON CONFLICT (key_prefix, cache_key) DO NOTHING RETURNING 1
  `, "objects");
  if (!first.length) return;
  const rows = await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    SELECT ${SLACK_ACCESS_PREFIX}, ${app.id + ":" + channelId}, ${requestTs}, now() + interval '24 hours'
    FROM slack_connection WHERE id = ${app.id} FOR KEY SHARE
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at, updated_at = now()
    WHERE chat_state_cache.expires_at <= now()
    RETURNING 1
  `, "objects");
  const destination = { channel: channelId, thread_ts: threadTs };
  if (!rows.length) {
    // Slack does not show a private notice in a thread that has no replies yet.
    const thread = threadTs === requestTs ? {} : { thread_ts: threadTs };
    await requestSlack(app, "chat.postEphemeral", { channel: channelId, ...thread, user, text: await followUp(app.id, channelId, locale) });
    return;
  }
  // Ask someone who sees the question: an admin in this channel, or else the person who added Waka.
  const present = await slackChannelMembers(app.botToken, channelId, AbortSignal.timeout(SLACK_VERIFICATION_MS)) ?? new Set<string>();
  const inviter = await activeInviter(app, channelId, present).catch(() => undefined);
  const here = (present.size ? await teamAdmins(app, present) : []).sort((a, b) => Number(b === inviter) - Number(a === inviter));
  const reached = here.length || inviter ? [] : await askAdmins(app, request, locale);
  const contacts = here.length ? here : inviter ? [inviter] : reached;
  const message = here.length ? threadCard(request, locale, here)
    : inviter ? card(named(notice.invite, locale, [inviter]), button(ASK, copy[locale].ask, request))
    : { text: reached.length ? named(notice.asked, locale, reached) : SLACK_REFUSAL.unknown[locale] };
  if (contacts.length) await rememberContacts(app.id, channelId, contacts);
  else {
    // Nobody was reached. Try again soon instead of telling people for a day that the team was asked.
    await db.execute(sql`
      UPDATE chat_state_cache SET expires_at = now() + interval '10 minutes'
      WHERE key_prefix = ${SLACK_ACCESS_PREFIX} AND cache_key = ${app.id + ":" + channelId} AND value = ${requestTs}
    `);
  }
  const posted = await requestSlack(app, "chat.postMessage", { ...destination, ...message });
  if (here.length) captureProductEvent("waka_slack_external_access", { orgId: app.organizationId, source: "slack" },
    { action: "mention", outcome: posted.ok ? "delivered" : "unreachable" });
}

// Consume this notice's button once, even across workers. A press after the 24 hours opens a new window.
async function claimAskButton({ connectionId, channelId, requestTs }: Target) {
  const rows = await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    SELECT ${SLACK_ACCESS_PREFIX}, ${connectionId + ":" + channelId}, ${"asked:" + requestTs}, now() + interval '24 hours'
    FROM slack_connection WHERE id = ${connectionId} FOR KEY SHARE
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(),
      expires_at = CASE WHEN chat_state_cache.expires_at <= now() THEN EXCLUDED.expires_at ELSE chat_state_cache.expires_at END
    WHERE chat_state_cache.value = ${requestTs} OR chat_state_cache.expires_at <= now()
    RETURNING 1
  `, "objects");
  return rows.length > 0;
}

// A failed round can be retried on the same notice.
async function restoreAskButton({ connectionId, channelId, requestTs }: Target) {
  await db.execute(sql`
    UPDATE chat_state_cache SET value = ${requestTs}
    WHERE key_prefix = ${SLACK_ACCESS_PREFIX} AND cache_key = ${connectionId + ":" + channelId} AND value = ${"asked:" + requestTs}
  `);
}

type Question = Record<string, unknown> & { channel: string; ts: string; user: string };

// The question that started this request, and the notice Waka posted under it within the next minutes.
async function waitingQuestion(app: SlackWebhookConnection, { channelId, threadTs, requestTs }: Target) {
  const page = await requestSlack(app, "conversations.replies", {
    channel: channelId, ts: threadTs, oldest: requestTs, latest: (Number(requestTs) + 600).toFixed(6), inclusive: true,
    limit: slackHistoryLimits().maxLimit,
  }).catch(() => null);
  const messages: Record<string, unknown>[] = page?.ok && Array.isArray(page.messages) ? page.messages : [];
  const asked = messages.find(m => m.ts === requestTs);
  const notices = messages.filter(m => (m.user === app.botUserId || m.app_id === app.appId) && isSlackRefusal(m.text));
  const user = asked?.user, content = asked?.text;
  const question: Question | undefined = typeof user === "string" && typeof content === "string" ? {
    ...asked, type: "message", channel: channelId, channel_type: "channel", ts: requestTs, user, text: stripSlackBotMention(content, app.botUserId),
  } : undefined;
  return { question, noticeTs: notices[0]?.ts };
}

export async function handleSlackAccessAction(
  app: SlackWebhookConnection, action: string, value: string, user: string, channel: string, ts: string, answer: (question: Question) => Promise<unknown>,
) {
  const request = target.parse(JSON.parse(value));
  const { channelId, connectionId, threadTs, recipient } = request;
  const { organizationId: orgId, slackTeamId } = app;
  const ask = action === ASK;
  // The buttons work in the thread itself and in the DM of the admin they were sent to.
  const inThread = channel === channelId && !recipient;
  if (connectionId !== app.id || (!inThread && (ask || !channel.startsWith("D") || recipient !== user))) return;
  const locale = await slackTeamLocale(orgId);
  const labels = copy[locale];
  const privateNotice = (text: string) => requestSlack(app, "chat.postEphemeral", { channel, user, text, thread_ts: threadTs });
  const update = (text: string) => requestSlack(app, "chat.update", { channel, ts, text, blocks: [] });
  const unavailable = () => inThread ? privateNotice(labels.unavailable) : update(labels.unavailable);
  const member = await resolveSlackMember(user, slackTeamId, false, true, AbortSignal.timeout(SLACK_VERIFICATION_MS)).catch(() => null);
  const admin = member?.orgId === orgId && await db.query.member.findFirst({ where: { organizationId: orgId, id: member.memberId, role: "admin" }, columns: { id: true } });
  if (member?.orgId !== orgId || (!ask && !admin)) return inThread ? privateNotice(ask ? labels.denied : labels.adminOnly) : unavailable();
  if (!await isSlackExternalUxEnabled({ team: { id: orgId } })) return unavailable();
  const policy = await resolveSlackChannelPolicy(orgId, slackTeamId, channelId);
  if (!policy.enabled || !policy.workspaceAllowExternal || !await joinedExternalChannel(app, channelId)) return unavailable();
  // Another admin may have just turned it on here, so a decision in the thread never asks to repeat the question.
  const alreadyOn = () => update(ask ? notice.askAgain[locale] : inThread ? notice.enabled[locale] : labels.already);
  if (policy.allowExternalPrompt) return alreadyOn();
  if (ask) {
    if (admin) {
      await rememberContacts(connectionId, channelId, [user]);
      return requestSlack(app, "chat.update", { channel, ts, ...threadCard(request, locale, [user]) });
    }
    if (!await claimAskButton(request)) return privateNotice(await followUp(connectionId, channelId, locale));
    const reached = await askAdmins(app, request, locale, member.userId);
    if (reached.length) {
      await rememberContacts(connectionId, channelId, reached);
      return update(named(notice.asked, locale, reached));
    }
    await restoreAskButton(request);
    return privateNotice(labels.failed);
  }
  const decided = (outcome: string) => update(`<#${channelId}> · <@${user}> ${outcome}`);
  if (action === LATER) {
    const result = await (inThread ? update(named(notice.declined, locale, [user])) : decided(labels.declined));
    if (inThread) await rememberContacts(connectionId, channelId, [user]);
    if (result.ok) captureProductEvent("waka_slack_external_access", { orgId, source: "slack", userId: member.userId, key: channel + ":" + ts },
      { action: "later", outcome: "dismissed" });
    return;
  }
  if (action !== ON) return;
  const saved = await saveSlackChannelPolicies(orgId, member.userId, {
    connectionId, slackTeamId, updates: [{ channelId, allowExternalPrompt: true }],
  }, "slack");
  if (!saved) return unavailable();
  if ("alreadyOn" in saved) return alreadyOn();
  const [{ question, noticeTs: found }] = await Promise.all([waitingQuestion(app, request), !inThread && decided(labels.accepted)]);
  const noticeTs = inThread ? ts : found;
  const text = notice[question ? "enabled" : "askAgain"][locale];
  await (noticeTs
    ? requestSlack(app, "chat.update", { channel: channelId, ts: noticeTs, text, blocks: [] })
    : requestSlack(app, "chat.postMessage", { channel: channelId, thread_ts: threadTs, text }));
  if (question) await answer(question);
}
