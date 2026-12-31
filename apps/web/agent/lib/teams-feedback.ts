import { createHash } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { db, tables, transaction } from "@waka/db";
import { eq, sql } from "drizzle-orm";
import type { TeamsChannelContext, TeamsChannelEvents, TeamsChannelState, TeamsHandle } from "eve/channels/teams";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { isLocale, type Locale } from "../../lib/locale";
import { teamsAiNotice } from "../../lib/teams-ai";
import { teamsEnabled } from "../../lib/teams-config";
import { memberLocale } from "./connector-sign-in";
import { matchesTeamsThread, teamsRetryCheck } from "./teams-directory";
import { requireMember, type MemberAuth } from "./tool-support";

const copy = {
  en: {
    progress: "I’m still working on your request. Send !stop to stop it.",
    welcome: "Hi, I’m Setall, your AI coworker. Try one of these here:\n1. Paste your meeting notes and ask for the action items.\n2. “Draft a follow-up email to a customer who asked for a quote.”\n3. “Remind me every Monday at 9:00 to send the weekly report.”",
    hello: "Hi, I’m Setall. Mention @Setall here to ask a question or send me a private message. Mention me with “help” for tips.",
    help: "I can answer questions, research a topic and draft documents. Mention @Setall in a group or channel. For private requests, message me directly. In an internal group or channel, approval cards appear in the conversation, and only the person who asked can answer.",
  },
  zh: {
    progress: "我还在处理你的请求。发送 !stop 可以停止处理。",
    welcome: "你好，我是 Setall，你的 AI 同事。可以直接在这里试试：\n1. 粘贴会议记录，让我整理待办事项。\n2. “给询价的客户写一封跟进邮件。”\n3. “每周一早上 9 点提醒我发周报。”",
    hello: "大家好，我是 Setall。可以在这里 @Setall 提问，也可以私聊我。发送「@Setall help」查看使用说明。",
    help: "我可以回答问题、查资料、起草文档。在群聊或频道里，请 @Setall 提问。涉及个人信息时，请直接私聊我。在内部群聊或频道里，审批卡会出现在原会话中，只有提出请求的人能处理。",
  },
  "pt-BR": {
    progress: "Ainda estou trabalhando na sua solicitação. Envie !stop para interromper.",
    welcome: "Olá, sou a Setall, sua colega de trabalho com IA. Experimente pedir aqui:\n1. Cole as notas de uma reunião e peça a lista de próximos passos.\n2. “Escreva um e-mail de acompanhamento para um cliente que pediu um orçamento.”\n3. “Me lembre toda segunda-feira às 9h de enviar o relatório semanal.”",
    hello: "Olá, sou a Setall. Mencione @Setall aqui para fazer uma pergunta ou envie uma mensagem privada. Para ver dicas, envie “@Setall help”.",
    help: "Posso responder a perguntas, pesquisar e redigir documentos. Em grupos ou canais, mencione @Setall. Para assuntos pessoais, fale comigo em particular. Em grupos e canais internos, os cartões de aprovação aparecem na própria conversa, e só quem pediu pode responder.",
  },
  de: {
    progress: "Ich bearbeite deine Anfrage noch. Sende !stop, um sie zu stoppen.",
    welcome: "Hallo, ich bin Setall, dein KI-Teammitglied. Probier hier eines davon aus:\n1. Füge deine Besprechungsnotizen ein und bitte um eine Aufgabenliste.\n2. „Entwirf eine Follow-up-E-Mail an einen Kunden, der ein Angebot angefragt hat.“\n3. „Erinnere mich jeden Montag um 9 Uhr an den Wochenbericht.“",
    hello: "Hallo, ich bin Setall. Erwähne hier @Setall, um eine Frage zu stellen, oder schreib mir privat. Mit „@Setall help“ erhältst du Tipps.",
    help: "Ich kann Fragen beantworten, recherchieren und Dokumente entwerfen. Erwähne @Setall in Gruppen und Kanälen. Schreib mir bei persönlichen Anliegen privat. In internen Gruppen und Kanälen erscheinen Freigabekarten in der Unterhaltung. Nur wer gefragt hat, kann sie beantworten.",
  },
} satisfies Record<Locale, { welcome: string; hello: string; help: string; progress: string }>;

type Notice =
  | { kind: "help"; installationId: string; activityId: string }
  | { kind: "hello" | "welcome"; verified: () => Promise<boolean | "silent"> }
  | { kind: "intro"; installationId: string }
  | { kind: "silent" };

// A room or private chat gets one welcome per installation. Explicit help requests are distinct
// per activity, including when the same person asks twice in one thread.
async function claimNotice(target: TeamsHandle, botId: string, notice: Notice) {
  if (!target.tenantId || !target.conversationId) return;
  const c = tables.teamsConnection;
  const [link] = await db.select({
    id: c.id, organizationId: c.organizationId, botId: c.botId, locale: tables.organization.replyLanguage,
  }).from(c).innerJoin(tables.organization, eq(c.organizationId, tables.organization.id))
    .where(eq(c.teamsTenantId, target.tenantId));
  if (!link || (link.botId && link.botId !== botId) || !await teamsEnabled(link.organizationId)) return;
  if ("installationId" in notice && notice.installationId !== link.id) return;
  const verified = "verified" in notice ? await notice.verified() : true;
  if (!verified) return;
  const kind = verified === "silent" ? verified : notice.kind;
  const cache = tables.chatStateCache;
  const room = target.conversationId.split(";messageid=")[0];
  if (!room) return;
  const activityId = notice.kind === "help" ? notice.activityId : null;
  const noticeKey = (id: string | null) => createHash("sha256").update(JSON.stringify([link.id, room, id])).digest("hex");
  // An automatic personal install, or one by someone who may not use Waka, only confirms that the organization has the app. One marker
  // covers every employee, and each private chat still gets the AI notice with its first answer.
  const cacheKey = kind === "silent" && target.conversationType === "personal"
    ? createHash("sha256").update(JSON.stringify([link.id, "installed"])).digest("hex") : noticeKey(activityId);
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
  return { orgId: link.organizationId, text: kind === "intro" ? teamsAiNotice[locale] : `${copy[locale][kind]}\n\n${teamsAiNotice[locale]}` };
}

export async function teamsNotice(target: TeamsHandle, botId: string, notice: Exclude<Notice, { kind: "intro" }>) {
  const claimed = await claimNotice(target, botId, notice);
  if (!claimed) return;
  const send = () => target.sendActivity({ textFormat: "plain", text: claimed.text });
  if (notice.kind !== "welcome") {
    await send();
    return;
  }
  // A failed send may still have arrived. Report it and keep the marker so a reinstall cannot repeat the welcome.
  const outcome = await send().then(() => "success" as const, () => "failed" as const);
  captureProductEvent("waka_channel_welcome_sent", { orgId: claimed.orgId, source: "agent" },
    { channel: "teams", trigger: "install", outcome });
}

// Include the notice in the first private answer instead of sending an extra activity.
export async function privateTeamsIntro(channel: TeamsChannelContext, installationId: unknown) {
  const botId = channel.state.bot?.id;
  if (channel.teams.conversationType !== "personal" || !botId || typeof installationId !== "string") return;
  return (await claimNotice(channel.teams, botId, { kind: "intro", installationId }))?.text;
}

export type TeamsTurnState = TeamsChannelState & {
  /** What the current turn already told the person outside its answer. One object, because a group chat reply works on a shallow copy of the state. */
  noted?: { card?: boolean; withheld?: boolean; replied?: boolean; waiting?: boolean; lost?: boolean };
  /** The message that carries the working reaction until the turn ends. */
  working?: { conversationId: string; activityId: string };
};

const PROGRESS_AFTER_MS = 30_000;

type Progress = TeamsTurnState & {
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

/** Time spent waiting for the person does not count, or their answer would at once be met with "I'm still working". */
export function restartTeamsProgress(state: Progress) {
  if (state.progressDueAt !== undefined) state.progressDueAt = Date.now() + PROGRESS_AFTER_MS;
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

// https://learn.microsoft.com/microsoftteams/platform/agents-in-teams/teams-reactions-reference
const WORKING = "1f440_eyes";

function react(teams: TeamsHandle, { conversationId, activityId }: NonNullable<TeamsTurnState["working"]>, method: "PUT" | "DELETE") {
  return teams.request("/v3/conversations/" + encodeURIComponent(conversationId) + "/activities/" + encodeURIComponent(activityId) +
    "/reactions/" + WORKING, {}, { method });
}

async function markWorking(teams: TeamsHandle, state: TeamsTurnState, activityId: unknown) {
  if (typeof activityId !== "string") return;
  // Kept even when Teams does not confirm, because the reaction may still appear.
  state.working = { conversationId: teams.conversationId, activityId };
  // Wait for it, so that a turn that ends at once cannot remove the reaction before it exists. Never hold up the answer.
  await Promise.race([react(teams, state.working, "PUT").catch(() => undefined), setTimeout(2000, undefined, { ref: false })]);
}

/** Teams allows two reaction changes per second across all chats of the bot, so a refused removal is repeated. */
export async function clearWorking(teams: TeamsHandle, state: TeamsTurnState) {
  const { working } = state;
  if (!working) return;
  delete state.working;
  for (const delay of [1000, 3000, 0]) {
    const status = await react(teams, working, "DELETE").then(response => response.status, () => undefined);
    if (status !== 429 || !delay) return;
    await setTimeout(delay);
  }
}

// Refresh on activity without keeping a serverless step alive while a tool
// is quiet or the turn is waiting for an approval.
export function createTeamsTypingEvents(replyContext: ReplyContext) {
  function update(ctx: Context, turnId: string, start = false) {
    const state: Progress = ctx.channel.state;
    const principal = ctx.session.auth.current;
    if (start) {
      stopTeamsTyping(state);
      state.noted = {};
    }
    if (principal?.authenticator !== "waka-teams" || principal.attributes.teamsFollow === "true" ||
        principal.attributes.teamsExternalFingerprint !== undefined || ctx.session.schedule ||
        typeof principal.attributes.scheduledOccurrenceId === "string" ||
        typeof principal.attributes.scheduledSegmentId === "string") return;
    const now = Date.now();
    if (start) {
      state.progressTurnId = turnId;
      state.progressDueAt = now + PROGRESS_AFTER_MS;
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
    async "turn.started"({ data }, ctx) {
      update(ctx, data.turnId, true);
      const state: Progress = ctx.channel.state;
      const auth = ctx.session.auth.current;
      const { teams } = replyContext(ctx.channel, auth);
      // Left over from a turn that never reported its end.
      if (state.working) await clearWorking(teams, state);
      // The turn was admitted as a direct request. An external room sees that Waka is working on it, but no typing or progress text.
      if (state.progressTurnId === data.turnId || (auth?.authenticator === "waka-teams" && auth.attributes.teamsExternalFingerprint)) {
        await markWorking(teams, state, auth?.attributes.teamsMessageId);
      }
    },
    "call.requested": activity,
    "call.progress": activity,
    "call.settled": activity,
    "content.delta": activity,
  } satisfies TeamsChannelEvents;
}
