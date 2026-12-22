import { createHash } from "node:crypto";
import { db, tables, transaction } from "@waka/db";
import { eq, sql } from "drizzle-orm";
import type { TeamsChannelContext, TeamsChannelEvents, TeamsChannelState, TeamsHandle } from "eve/channels/teams";

import { isLocale, type Locale } from "../../lib/locale";
import { teamsAiNotice } from "../../lib/teams-ai";
import { teamsEnabled } from "../../lib/teams-config";
import { memberLocale } from "./connector-sign-in";
import { matchesTeamsThread, teamsRetryCheck } from "./teams-directory";
import { requireMember, type MemberAuth } from "./tool-support";

const copy = {
  en: {
    progress: "I’m still working on your request. Send !stop to stop it.",
    hello: "Hi, I’m Waka. Mention @Waka here to ask a question or send me a private message. Mention me with “help” for tips.",
    help: "I can answer questions, research a topic and draft documents. Mention @Waka in a group or channel. For private requests, message me directly. Approval and sign-in cards go to your private chat.",
  },
  zh: {
    progress: "我还在处理你的请求。发送 !stop 可以停止处理。",
    hello: "大家好，我是 Waka。可以在这里 @Waka 提问，也可以私聊我。发送「@Waka help」查看使用说明。",
    help: "我可以回答问题、查资料、起草文档。在群聊或频道里，请 @Waka 提问。涉及个人信息时，请直接私聊我。审批卡和登录卡只会发到你的私聊。",
  },
  "pt-BR": {
    progress: "Ainda estou trabalhando na sua solicitação. Envie !stop para interromper.",
    hello: "Olá, sou a Waka. Mencione @Waka aqui para fazer uma pergunta ou envie uma mensagem privada. Para ver dicas, envie “@Waka help”.",
    help: "Posso responder a perguntas, pesquisar e redigir documentos. Em grupos ou canais, mencione @Waka. Para assuntos pessoais, fale comigo em particular. Os cartões de aprovação e de login chegam na conversa privada.",
  },
  de: {
    progress: "Ich bearbeite deine Anfrage noch. Sende !stop, um sie zu stoppen.",
    hello: "Hallo, ich bin Waka. Erwähne hier @Waka, um eine Frage zu stellen, oder schreib mir privat. Mit „@Waka help“ erhältst du Tipps.",
    help: "Ich kann Fragen beantworten, recherchieren und Dokumente entwerfen. Erwähne @Waka in Gruppen und Kanälen. Schreib mir bei persönlichen Anliegen privat. Karten zur Freigabe und Anmeldung erhältst du im privaten Chat.",
  },
} satisfies Record<Locale, { hello: string; help: string; progress: string }>;

type Notice =
  | { kind: "help"; installationId: string; activityId: string }
  | { kind: "hello"; verified: () => Promise<boolean> }
  | { kind: "intro"; installationId: string }
  | { kind: "silent" };

// A room gets one welcome per installation. Explicit help requests are distinct
// per activity, including when the same person asks twice in one thread.
async function claimNotice(target: TeamsHandle, botId: string, notice: Notice) {
  if (!target.tenantId || !target.conversationId) return;
  const { kind } = notice;
  const c = tables.teamsConnection;
  const [link] = await db.select({
    id: c.id, organizationId: c.organizationId, botId: c.botId, locale: tables.organization.replyLanguage,
  }).from(c).innerJoin(tables.organization, eq(c.organizationId, tables.organization.id))
    .where(eq(c.teamsTenantId, target.tenantId));
  if (!link || (link.botId && link.botId !== botId) || !await teamsEnabled(link.organizationId)) return;
  if ("installationId" in notice && notice.installationId !== link.id) return;
  if (kind === "hello" && !await notice.verified()) return;
  const cache = tables.chatStateCache;
  const room = target.conversationId.split(";messageid=")[0];
  if (!room) return;
  const activityId = kind === "help" ? notice.activityId : null;
  const noticeKey = (id: string | null) => createHash("sha256").update(JSON.stringify([link.id, room, id])).digest("hex");
  const cacheKey = noticeKey(activityId);
  const keyPrefix = "openwaka:teams-notice:" + link.organizationId;
  // Directory reads can outlive a disconnect. Recheck before reserving the
  // notice, and serialize with teardown so no markers survive the installation.
  const claimed = await transaction(async tx => {
    const [current] = await tx.select({ botId: c.botId }).from(c).where(eq(c.id, link.id)).for("share");
    if (!current || (current.botId && current.botId !== botId)) return false;
    if (kind === "help") await tx.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${keyPrefix} AND expires_at <= now()`);
    const [row] = await tx.insert(cache).values({
      keyPrefix, cacheKey, value: link.id, expiresAt: kind === "help" ? sql`now() + interval '1 day'` : null,
    }).onConflictDoNothing().returning({ key: cache.cacheKey });
    // A private help reply already carries the notice. Do not repeat it on the first question.
    if (row && kind === "help" && target.conversationType === "personal") {
      await tx.insert(cache).values({ keyPrefix, cacheKey: noticeKey(null), value: link.id }).onConflictDoNothing();
    }
    return !!row;
  });
  if (!claimed || kind === "silent") return;
  const locale = isLocale(link.locale) ? link.locale : "en";
  return kind === "intro" ? teamsAiNotice[locale] : `${copy[locale][kind]}\n\n${teamsAiNotice[locale]}`;
}

export async function teamsNotice(target: TeamsHandle, botId: string, notice: Exclude<Notice, { kind: "intro" }>) {
  const text = await claimNotice(target, botId, notice);
  if (text) await target.sendActivity({ textFormat: "plain", text });
}

// Include the notice in the first private answer instead of sending an extra activity.
export async function privateTeamsIntro(channel: TeamsChannelContext, installationId: unknown) {
  const botId = channel.state.bot?.id;
  if (channel.teams.conversationType !== "personal" || !botId || typeof installationId !== "string") return;
  return claimNotice(channel.teams, botId, { kind: "intro", installationId });
}

type Progress = TeamsChannelState & {
  lastTypingAt?: number;
  progressTurnId?: string;
  progressDueAt?: number;
};
type Context = Parameters<NonNullable<TeamsChannelEvents["turn.started"]>>[1];
type ReplyContext = (binding: TeamsChannelContext, auth: MemberAuth["current"]) => TeamsChannelContext;

export function stopTeamsTyping(state: Progress) {
  delete state.lastTypingAt;
  delete state.progressTurnId;
  delete state.progressDueAt;
}

// An explicit rate limit is the only safe retry. Recheck the turn and destination
// after directory lookups and again before that retry.
async function postProgress(ctx: Context, state: Progress, turnId: string, replyContext: ReplyContext) {
  const auth = ctx.session.auth.current;
  if (!auth) return;
  const channel = replyContext(ctx.channel, auth);
  const locale = await memberLocale(auth.principalId);
  const allowed = async () => {
    if (state.progressTurnId !== turnId) return false;
    const member = await requireMember({ current: auth }).catch(() => null);
    return !!member?.userId && await matchesTeamsThread(member.orgId, member.userId, auth.attributes, channel) &&
      state.progressTurnId === turnId;
  };
  if (await allowed()) await teamsRetryCheck.run(allowed, () => channel.thread.post(copy[locale].progress));
}

// Refresh on activity without keeping a serverless step alive while a tool
// is quiet or the turn is waiting for an approval.
export function createTeamsTypingEvents(replyContext: ReplyContext) {
  function update(ctx: Context, turnId: string, start = false) {
    const state: Progress = ctx.channel.state;
    const principal = ctx.session.auth.current;
    if (start) stopTeamsTyping(state);
    if (principal?.authenticator !== "waka-teams" || principal.attributes.teamsFollow === "true" ||
        principal.attributes.teamsExternalFingerprint !== undefined || ctx.session.schedule ||
        typeof principal.attributes.scheduledOccurrenceId === "string" ||
        typeof principal.attributes.scheduledSegmentId === "string") return;
    const now = Date.now();
    if (start) {
      state.progressTurnId = turnId;
      state.progressDueAt = now + 30_000;
    } else if (state.progressTurnId !== turnId) return;

    if (start || (state.lastTypingAt !== undefined && now - state.lastTypingAt >= 4000)) {
      state.lastTypingAt = now;
      ctx.waitUntil(replyContext(ctx.channel, principal).thread.startTyping().catch(() => undefined));
    }
    if (state.progressDueAt !== undefined && now >= state.progressDueAt) {
      delete state.progressDueAt;
      ctx.waitUntil(postProgress(ctx, state, turnId, replyContext).catch(() => undefined));
    }
  }

  const activity = (event: { scope?: { turnId?: string } }, ctx: Context) =>
    update(ctx, event.scope?.turnId ?? ctx.session.turn.id);
  return {
    "turn.started": ({ data }, ctx) => update(ctx, data.turnId, true),
    "call.requested": activity,
    "call.progress": activity,
    "call.settled": activity,
    "content.delta": activity,
  } satisfies TeamsChannelEvents;
}
