import { db, tables } from "@waka/db";
import { callSlackApi } from "eve/channels/slack";
import { createHash } from "node:crypto";

import { escapeSlackTextChunk } from "../agent/lib/approval-ux";
import { verificationApi } from "../agent/lib/slack-channel-meta";
import { claimSlackHistoryRead, claimSlackHomeWelcome, releaseSlackHomeWelcome } from "../agent/lib/slack-thread-cache";
import { captureProductEvent } from "./analytics/product-server";
import { isLocale } from "./locale";
import { slackHistoryLimits } from "./slack-config";

type Workspace = { id: string; organizationId: string; slackTeamId: string; slackTeamName: string; botUserId: string; botToken: string };

export async function welcomeSlackUser(
  app: Workspace,
  slackUser: string,
  userId: string,
  trigger: "install" | "first_dm",
  dm?: { channelId: string; beforeTs: string },
) {
  const orgId = app.organizationId;
  const cacheKey = createHash("sha256").update(JSON.stringify([app.slackTeamId, slackUser])).digest("hex");
  let claimedWelcome = false;
  // Without a delivered DM, opening the Messages tab may still welcome them: it checks that the DM is empty first.
  const release = () => claimedWelcome ? releaseSlackHomeWelcome(app.id, slackUser).catch(() => undefined) : undefined;
  try {
    // An installer already welcomed in this workspace needs no second greeting on their first DM.
    const claimed = await db.insert(tables.chatStateCache).values({
      keyPrefix: "slack-welcome-dm", cacheKey, value: "1",
    }).onConflictDoNothing().returning({ key: tables.chatStateCache.cacheKey });
    if (!claimed.length) return;
    // Opening the Messages tab claims the same marker (greetAppHomeMessages), so only one of the welcomes is sent.
    claimedWelcome = await claimSlackHomeWelcome(app.id, slackUser);
    if (!claimedWelcome) return;
    if (trigger === "first_dm" && dm) {
      if (slackHistoryLimits().unlisted && !await claimSlackHistoryRead(app.slackTeamId)) return;
      const history = await callSlackApi({
        botToken: app.botToken, operation: "conversations.history",
        api: verificationApi(AbortSignal.timeout(2000)),
        body: { channel: dm.channelId, latest: dm.beforeTs, inclusive: false, limit: 1 },
      });
      if (!history.ok || (Array.isArray(history.messages) && history.messages.length > 0)) return;
    }
    const [team, user] = await Promise.all([
      db.query.organization.findFirst({ where: { id: orgId }, columns: { replyLanguage: true } }),
      db.query.user.findFirst({ where: { id: userId }, columns: { locale: true } }),
    ]);
    const locale = isLocale(team?.replyLanguage) ? team.replyLanguage : isLocale(user?.locale) ? user.locale : "en";
    const name = escapeSlackTextChunk(app.slackTeamName);
    const text = trigger === "install" ? {
      en: `Welcome! Setall is connected to ${name}. DM me to draft a follow-up, or mention <@${app.botUserId}> in a channel to summarize a discussion. Choose how I work in each channel in Chat apps → Slack → Manage.`,
      zh: `你好，Setall 已接入 ${name}！可以私聊让我起草跟进邮件，也可以在频道里提及 <@${app.botUserId}> 总结讨论。在「聊天应用 → Slack → 管理」里可以设置各个频道。`,
      "pt-BR": `Olá! A Setall está conectada a ${name}. Peça por mensagem direta um e-mail de acompanhamento ou mencione <@${app.botUserId}> em um canal para resumir uma conversa. Configure os canais em Apps de mensagens → Slack → Gerenciar.`,
      de: `Willkommen! Setall ist mit ${name} verbunden. Bitten Sie mich per Direktnachricht um einen E-Mail-Entwurf oder erwähnen Sie <@${app.botUserId}> im Channel für eine Zusammenfassung. Unter Chat-Apps → Slack → Verwalten stellen Sie die Kanäle ein.`,
    }[locale] : {
      en: "Hi, I’m Setall! You can ask me to draft a reply or organize meeting notes. Send help for more ideas.",
      zh: "你好，我是 Setall！可以让我起草回复、整理会议记录，或发送 help 查看更多用法。",
      "pt-BR": "Olá, sou a Setall! Posso redigir respostas e organizar notas de reuniões. Envie help para ver mais ideias.",
      de: "Hallo, ich bin Setall! Ich kann Antworten entwerfen und Besprechungsnotizen ordnen. Senden Sie help für weitere Ideen.",
    }[locale];
    const result = await callSlackApi({ botToken: app.botToken, operation: "chat.postMessage",
      api: verificationApi(AbortSignal.timeout(2000)), body: { channel: slackUser, text, mrkdwn: trigger === "install", unfurl_links: false } });
    captureProductEvent("waka_channel_welcome_sent", { orgId, userId, source: "slack" },
      { channel: "slack", trigger, outcome: result.ok ? "success" : "failed" });
    if (!result.ok) await release();
  } catch {
    // A timeout may have delivered the DM. Never retry or interrupt OAuth or the member's request.
    captureProductEvent("waka_channel_welcome_sent", { orgId, userId, source: "slack" },
      { channel: "slack", trigger, outcome: "failed" });
    await release();
  }
}
