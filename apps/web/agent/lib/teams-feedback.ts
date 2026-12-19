import { createHash } from "node:crypto";
import { db, tables, transaction } from "@waka/db";
import { eq, sql } from "drizzle-orm";
import type { TeamsChannelEvents, TeamsChannelState, TeamsHandle } from "eve/channels/teams";

import { isLocale, type Locale } from "../../lib/locale";
import { teamsEnabled } from "../../lib/teams-config";

const copy = {
  en: {
    hello: "Hi, I’m Waka. Mention @Waka here to ask a question or send me a private message. Mention me with “help” for tips.",
    help: "I can answer questions, research a topic and draft documents. Mention @Waka in a group or channel. For private requests, message me directly. Approval and sign-in cards go to your private chat.",
  },
  zh: {
    hello: "大家好，我是 Waka。可以在这里 @Waka 提问，也可以私聊我。发送「@Waka help」查看使用说明。",
    help: "我可以回答问题、查资料、起草文档。在群聊或频道里，请 @Waka 提问。涉及个人信息时，请直接私聊我。审批卡和登录卡只会发到你的私聊。",
  },
  "pt-BR": {
    hello: "Olá, sou a Waka. Mencione @Waka aqui para fazer uma pergunta ou envie uma mensagem privada. Para ver dicas, envie “@Waka help”.",
    help: "Posso responder a perguntas, pesquisar e redigir documentos. Em grupos ou canais, mencione @Waka. Para assuntos pessoais, fale comigo em particular. Os cartões de aprovação e de login chegam na conversa privada.",
  },
  de: {
    hello: "Hallo, ich bin Waka. Erwähne hier @Waka, um eine Frage zu stellen, oder schreib mir privat. Mit „@Waka help“ erhältst du Tipps.",
    help: "Ich kann Fragen beantworten, recherchieren und Dokumente entwerfen. Erwähne @Waka in Gruppen und Kanälen. Schreib mir bei persönlichen Anliegen privat. Karten zur Freigabe und Anmeldung erhältst du im privaten Chat.",
  },
} satisfies Record<Locale, { hello: string; help: string }>;

type Notice =
  | { kind: "help"; installationId: string; activityId: string }
  | { kind: "hello"; verified: () => Promise<boolean> }
  | { kind: "silent" };

// A room gets one welcome per installation. Explicit help requests are distinct
// per activity, including when the same person asks twice in one thread.
export async function teamsNotice(target: TeamsHandle, botId: string, notice: Notice) {
  if (!target.tenantId || !target.conversationId) return;
  const { kind } = notice;
  const c = tables.teamsConnection;
  const [link] = await db.select({
    id: c.id, organizationId: c.organizationId, botId: c.botId, locale: tables.organization.replyLanguage,
  }).from(c).innerJoin(tables.organization, eq(c.organizationId, tables.organization.id))
    .where(eq(c.teamsTenantId, target.tenantId));
  if (!link || (link.botId && link.botId !== botId) || !await teamsEnabled(link.organizationId)) return;
  if (kind === "help" && notice.installationId !== link.id) return;
  if (kind === "hello" && !await notice.verified()) return;
  const cache = tables.chatStateCache;
  const room = target.conversationId.split(";messageid=")[0];
  if (!room) return;
  const activityId = kind === "help" ? notice.activityId : null;
  const cacheKey = createHash("sha256").update(JSON.stringify([link.id, room, activityId])).digest("hex");
  const keyPrefix = "openwaka:teams-notice:" + link.organizationId;
  // Directory reads can outlive a disconnect. Recheck before reserving the
  // notice, and serialize with teardown so no markers survive the installation.
  const claimed = await transaction(async tx => {
    const [current] = await tx.select({ botId: c.botId }).from(c).where(eq(c.id, link.id)).for("share");
    if (!current || (current.botId && current.botId !== botId)) return false;
    await tx.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${keyPrefix} AND expires_at <= now()`);
    const [row] = await tx.insert(cache).values({
      keyPrefix, cacheKey, value: link.id, expiresAt: kind === "help" ? sql`now() + interval '1 day'` : null,
    }).onConflictDoNothing().returning({ key: cache.cacheKey });
    return !!row;
  });
  if (!claimed || kind === "silent") return;
  const locale = link.locale;
  await target.sendActivity({ textFormat: "plain", text: copy[isLocale(locale) ? locale : "en"][kind] });
}

type Progress = TeamsChannelState & { lastTypingAt?: number };
type Context = Parameters<NonNullable<TeamsChannelEvents["turn.started"]>>[1];

// As in Telegram, refresh on activity without keeping a serverless step alive
// while a tool is quiet or the turn is waiting for an approval.
function typing(ctx: Context, start = false) {
  const principal = ctx.session.auth.current;
  if (principal?.authenticator !== "waka-teams" || principal.attributes.teamsFollow === "true" || principal.attributes.teamsExternalFingerprint ||
      typeof principal.attributes.scheduledOccurrenceId === "string" ||
      typeof principal.attributes.scheduledSegmentId === "string") return;
  const state: Progress = ctx.channel.state;
  const now = Date.now();
  if (!start && (state.lastTypingAt === undefined || now - state.lastTypingAt < 4000)) return;
  state.lastTypingAt = now;
  ctx.waitUntil(ctx.channel.thread.startTyping().catch(() => undefined));
}

export function stopTeamsTyping(state: Progress) {
  delete state.lastTypingAt;
}

export const teamsTypingEvents = {
  "turn.started": (_, ctx) => typing(ctx, true),
  "call.requested": (_, ctx) => typing(ctx),
  "call.progress": (_, ctx) => typing(ctx),
  "call.settled": (_, ctx) => typing(ctx),
  "content.delta": (_, ctx) => typing(ctx),
} satisfies TeamsChannelEvents;
