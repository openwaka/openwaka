import { db } from "@waka/db";
import { callSlackApi } from "eve/channels/slack";

import { isLocale, type Locale } from "../../lib/locale";
import { isSlackRefusal } from "./slack-refusal";
import { readSlackThreadCache, readWakaSlackPost, SLACK_FOLLOW_MS, slackTsMs, type CachedSlackMessage } from "./slack-thread-cache";
import { fetchSlack } from "./slack-webhook";

export { SLACK_FOLLOW_MS };
export { SLACK_REFUSAL } from "./slack-refusal";

type SlackApp = { id: string; organizationId: string; botUserId: string; appId: string; botToken: string };

function postedByWaka(message: CachedSlackMessage, app: Pick<SlackApp, "botUserId" | "appId">): boolean {
  return (message.user === app.botUserId || message.app_id === app.appId) && !isSlackRefusal(message.text);
}

/**
 * Waka follows a thread while it posted there within the last 7 days: a reply, its channel greeting, a scheduled result
 * or a file. The latest post's time is recorded on delivery and from Slack's echo (recordWakaSlackPost), apart from the
 * thread's 50 cached messages, so busy threads keep it. Threads whose only record is a Waka post in the thread cache,
 * from before that record existed, still count.
 */
export async function followsSlackThread(
  app: Pick<SlackApp, "id" | "botUserId" | "appId">, channelId: string, threadTs: string, now = Date.now(),
): Promise<boolean> {
  if (await readWakaSlackPost(app.id, channelId, threadTs, now)) return true;
  const thread = await readSlackThreadCache(app.id, channelId, threadTs);
  return !!thread?.messages.some((message) => postedByWaka(message, app) && slackTsMs(message.ts) >= now - SLACK_FOLLOW_MS);
}

export const SLACK_GREETING: Record<Locale, string> = {
  en: [
    "Hi, I'm Waka, your team's AI assistant. I can answer questions, look things up, draft documents and set up scheduled tasks.",
    "• Mention @Waka in any thread, or send me a direct message.",
    "• Slack guests can't use Waka yet.",
  ].join("\n"),
  zh: [
    "大家好，我是 Waka，团队的 AI 助手。我可以回答问题、查资料、起草文档，也能设置定时任务。",
    "• 在任意 thread 里 @Waka，或者直接私信我。",
    "• Slack 访客暂时不能使用 Waka。",
  ].join("\n"),
  "pt-BR": [
    "Olá, eu sou a Waka, a assistente de IA da equipe. Posso responder perguntas, pesquisar, redigir documentos e criar tarefas agendadas.",
    "• Mencione @Waka em qualquer thread ou me envie uma mensagem direta.",
    "• Convidados do Slack ainda não podem usar a Waka.",
  ].join("\n"),
};

/** The team's reply language, English when none is set. */
export async function slackTeamLocale(organizationId: string): Promise<Locale> {
  const team = await db.query.organization.findFirst({ where: { id: organizationId }, columns: { replyLanguage: true } });
  return isLocale(team?.replyLanguage) ? team.replyLanguage : "en";
}

type JoinEvent = { type?: unknown; user?: unknown; channel?: unknown; channel_type?: unknown };

/** Whether a signed event is Waka joining a public or private channel. */
export function isWakaChannelJoin(app: Pick<SlackApp, "botUserId">, payload: unknown): payload is { event: { channel: string } } {
  const envelope = payload as { type?: unknown; event?: JoinEvent } | null;
  const event = envelope?.event;
  return envelope?.type === "event_callback" && event?.type === "member_joined_channel" && event.user === app.botUserId &&
    typeof event.channel === "string" && !!event.channel && (event.channel_type === "C" || event.channel_type === "G");
}

/**
 * Post the greeting when Waka itself joins a public or private channel (member_joined_channel). The greeting is a
 * fixed text in the team's reply language (English when none is set), so it calls no model and charges no credits.
 * The caller skips Slack's redeliveries (x-slack-retry-num), so a retry after a slow first attempt does not post twice;
 * a first attempt that failed is not retried. Posting through fetchSlack records the greeting in the thread cache,
 * which makes its thread followed.
 */
export async function greetJoinedChannel(app: SlackApp, channel: string): Promise<boolean> {
  const locale = await slackTeamLocale(app.organizationId);
  const response = await callSlackApi({
    api: { fetch: fetchSlack }, botToken: app.botToken, operation: "chat.postMessage",
    body: { channel, text: SLACK_GREETING[locale] },
  });
  if (!response.ok) console.warn("Could not post the Slack channel greeting", { error: response.error });
  return response.ok === true;
}
