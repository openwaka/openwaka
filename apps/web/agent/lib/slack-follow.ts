import { db } from "@waka/db";
import { callSlackApi } from "eve/channels/slack";

import { appBaseURL } from "../../lib/auth/origin";
import { isLocale, type Locale } from "../../lib/locale";
import { fetchSlack } from "./slack-webhook";

export { followsSlackThread, SLACK_FOLLOW_MS } from "./slack-thread-cache";
export { SLACK_REFUSAL } from "./slack-refusal";

type SlackApp = { id: string; organizationId: string; botUserId: string; appId: string; botToken: string };

export function isSlackHelp(text: string | undefined, botUserId: string) {
  const command = text?.trim() ?? "";
  const mention = command.match(/^<@([^>|]+)(?:\|[^>]+)?>/);
  return (mention?.[1] === botUserId ? command.slice(mention[0].length).trimStart() : command).toLowerCase() === "help";
}

const SLACK_HELP: Record<Locale, string> = {
  en: "I can answer questions, research a topic, draft documents and schedule tasks. DM me or mention @Waka in a channel. Connect accounts at /connector.\nTo stop a running reply, press Stop in the thread.\nSlack help /docs/channel-slack · Privacy /privacy · Support /support",
  zh: "我可以回答问题、查资料、起草文档和安排定时任务。私信我，或在频道里 @Waka。在 /connector 连接账号。\n要中止正在生成的回复，点击对话串里的「停止」按钮。\nSlack 帮助 /docs/channel-slack · 隐私政策 /privacy · 支持 /support",
  "pt-BR": "Posso responder perguntas, pesquisar, redigir documentos e agendar tarefas. Envie uma mensagem direta ou mencione @Waka em um canal. Conecte contas em /connector.\nPara interromper uma resposta, clique em Parar na conversa.\nAjuda do Slack /docs/channel-slack · Privacidade /privacy · Suporte /support",
  de: "Ich kann Fragen beantworten, recherchieren, Dokumente entwerfen und Aufgaben planen. Schreiben Sie mir direkt oder erwähnen Sie @Waka im Kanal. Konten verbinden Sie unter /connector.\nUm eine laufende Antwort abzubrechen, klicken Sie im Thread auf Stopp.\nSlack-Hilfe /docs/channel-slack · Datenschutz /privacy · Support /support",
};

export function slackHelp(locale: Locale, base = appBaseURL()) {
  return base ? SLACK_HELP[locale].replace(/\/(?:connector|docs\/channel-slack|privacy|support)\b/g, path => new URL(path, base).href)
    : SLACK_HELP[locale];
}

export const SLACK_GREETING: Record<Locale, string> = {
  en: [
    "Hi, I'm Waka, your team's AI assistant. I can answer questions, look things up, draft documents and set up scheduled tasks.",
    "• Mention @Waka in any thread, or send me a direct message.",
    "• I follow threads for 7 days after I reply and may answer there without another @mention.",
    "• Slack guests can't use Waka yet.",
  ].join("\n"),
  zh: [
    "大家好，我是 Waka，团队的 AI 助手。我可以回答问题、查资料、起草文档，也能设置定时任务。",
    "• 在任意 thread 里 @Waka，或者直接私信我。",
    "• 每次回复后，我会关注该对话串 7 天，期间即使没有 @ 我，也可能回复。",
    "• Slack 访客暂时不能使用 Waka。",
  ].join("\n"),
  "pt-BR": [
    "Olá, eu sou a Waka, a assistente de IA da equipe. Posso responder perguntas, pesquisar, redigir documentos e criar tarefas agendadas.",
    "• Mencione @Waka em qualquer thread ou me envie uma mensagem direta.",
    "• Acompanho a conversa por 7 dias após responder e posso responder sem outra @menção.",
    "• Convidados do Slack ainda não podem usar a Waka.",
  ].join("\n"),
  de: [
    "Hallo, ich bin Waka, der KI-Assistent Ihres Teams. Ich beantworte Fragen, recherchiere, entwerfe Dokumente und richte geplante Aufgaben ein.",
    "• Erwähnen Sie @Waka in einem beliebigen Thread oder schreiben Sie mir eine Direktnachricht.",
    "• Ich folge Threads nach meiner Antwort 7 Tage lang und kann auch ohne erneute @Erwähnung antworten.",
    "• Slack-Gäste können Waka noch nicht nutzen.",
  ].join("\n"),
};

/** The team's reply language, English when none is set. */
export async function slackTeamLocale(organizationId: string): Promise<Locale> {
  const team = await db.query.organization.findFirst({ where: { id: organizationId }, columns: { replyLanguage: true } });
  return isLocale(team?.replyLanguage) ? team.replyLanguage : "en";
}

type JoinEvent = { type?: unknown; user?: unknown; channel?: unknown; channel_type?: unknown };
type JoinMessageEvent = {
  type?: unknown;
  subtype?: unknown;
  user?: unknown;
  bot_id?: unknown;
  app_id?: unknown;
  channel?: unknown;
  channel_type?: unknown;
  ts?: unknown;
};

export const SLACK_CHANNEL_JOIN_REACTION = "wave";

/** Whether a signed event is Waka joining a public or private channel. */
export function isWakaChannelJoin(app: Pick<SlackApp, "botUserId">, payload: unknown): payload is { event: { channel: string } } {
  const envelope = payload as { type?: unknown; event?: JoinEvent } | null;
  const event = envelope?.event;
  return envelope?.type === "event_callback" && event?.type === "member_joined_channel" && event.user === app.botUserId &&
    typeof event.channel === "string" && !!event.channel && (event.channel_type === "C" || event.channel_type === "G");
}

/** Whether a signed event is a Slack channel/group join system message (`channel_join` or `group_join`). */
export function isSlackChannelJoinMessage(payload: unknown): boolean {
  const envelope = payload as { type?: unknown; event?: JoinMessageEvent } | null;
  const event = envelope?.event;
  return envelope?.type === "event_callback" && event?.type === "message" &&
    (event.subtype === "channel_join" || event.subtype === "group_join");
}

/**
 * Extract the target message when another human member joins a public or private Slack channel
 * (`message.channels` / `message.groups` with subtype `channel_join` or `group_join`).
 * Skips Waka's own join (which gets a greeting from `member_joined_channel`), bots, and DMs/MPIMs.
 */
export function parseSlackChannelJoinMessage(
  app: Pick<SlackApp, "botUserId">,
  payload: unknown,
): { channel: string; ts: string } | null {
  if (!isSlackChannelJoinMessage(payload)) return null;
  const event = (payload as { event: JoinMessageEvent }).event;
  if (typeof event.channel !== "string" || !event.channel || typeof event.ts !== "string" || !event.ts) return null;
  const isChannel = event.channel_type === "channel" || event.channel_type === "group" ||
    (event.channel_type === undefined && (event.channel.startsWith("C") || event.channel.startsWith("G")));
  if (!isChannel) return null;
  if (typeof event.bot_id === "string" && event.bot_id.length > 0) return null;
  if (typeof event.app_id === "string" && event.app_id.length > 0) return null;
  if (event.user === app.botUserId || event.user === "USLACKBOT") return null;
  return { channel: event.channel, ts: event.ts };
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

/**
 * Add a :wave: reaction to another member's channel join system message (`channel_join` / `group_join`).
 * Calls no model, charges no credits, does not start thread following, and degrades silently if an older
 * installation has not re-authorized with `reactions:write`.
 */
export async function reactToChannelJoin(
  app: Pick<SlackApp, "botToken">,
  channel: string,
  timestamp: string,
): Promise<boolean> {
  const response = await callSlackApi({
    api: { fetch: fetchSlack },
    botToken: app.botToken,
    operation: "reactions.add",
    body: { channel, timestamp, name: SLACK_CHANNEL_JOIN_REACTION },
  });
  if (response.ok === true || response.error === "already_reacted") return true;
  console.warn("Could not react to the Slack channel join", { error: response.error });
  return false;
}
