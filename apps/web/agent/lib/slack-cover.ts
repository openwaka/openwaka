import { db } from "@waka/db";
import { tool } from "ai";
import { z } from "zod";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { isLocale, LOCALES, type Locale } from "../../lib/locale";
import { recordHumanActivity } from "../../lib/proactive-updates";
import { runBoundedTurn } from "./bounded-turn";
import { COVER_PROMPT } from "./proactive-prompts";
import { withoutBroadcast } from "./proactive-runner";
import { readSlackRoom, SLACK_VERIFICATION_MS, verifiedSlackAudience } from "./slack-channel-meta";
import { slackEventMessage } from "./slack-event-access";
import { postSlackChannelMessage } from "./slack-external-review";
import { claimCover, claimCoverRecap, hasCoverRecap, isCovered, rememberCover } from "./slack-proactive-cache";
import type { SlackUser } from "./slack-member";
import { slackThreadActivity } from "./slack-thread-cache";
import { requestSlack, slackWebhookContext, type SlackWebhookConnection } from "./slack-webhook";
import { slackContact } from "./team-directory";
import { teamLookup, type LookupSource } from "./team-lookup";
import { record } from "./tool-support";

const COVER_STEPS = 8;
const COVER_COST_USD = 0.25;
const COVER_TIMEOUT_MS = 90_000;
const SEND_TIMEOUT_MS = 15_000;

const AWAY_TEXT = /\b(?:ooo|pto|out of (?:the )?office|vacation(?:ing)?|on holidays?|annual leave|parental leave|(?:maternity|paternity|sick) leave|on leave|out sick|off sick)\b|休假|请假|年假|病假|产假|度假|不在办公室|外出休|\b(?:férias|de folga|de licença|fora do escritório|urlaub|abwesend|krankgeschrieben|elternzeit)(?![\p{L}])/iu;
const AWAY_EMOJI = /^:(?:palm_tree|desert_island|beach_with_umbrella|beach_umbrella|face_with_thermometer):$|🌴|🏝|🏖|🤒/u;
const CALENDAR_EMOJI = /^:(?:calendar|date|spiral_calendar_pad|spiral_calendar):$|📅|📆|🗓/u;
const ALL_DAY_MS = 12 * 60 * 60_000;

/**
 * Whether a Slack status says its owner is away. A calendar emoji alone also marks meetings, so it counts only when
 * the status lasts longer than a working day. A status past its expiration no longer counts.
 */
export function detectOutOfOfficeStatus(profile: SlackUser["profile"], now = Date.now()): boolean {
  const text = profile?.status_text ?? "", emoji = profile?.status_emoji ?? "";
  const expiresAt = (profile?.status_expiration ?? 0) * 1_000;
  if (expiresAt && expiresAt <= now) return false;
  return AWAY_TEXT.test(text) || AWAY_EMOJI.test(emoji) || AWAY_EMOJI.test(text) ||
    (CALENDAR_EMOJI.test(emoji) && expiresAt - now > ALL_DAY_MS);
}

type Question = { channel: string; user: string; text: string; ts: string; threadTs: string; absentId: string };

/** The part of the check that needs no lookup: a new message by a person, in a channel, that mentions one other person and not Waka. */
export function coverCandidate(event: unknown, botUserId: string): Question | null {
  const message = slackEventMessage(event, botUserId);
  const raw = record(event);
  if (!message || !raw || raw.edited || raw.subtype || raw.channel_type === "mpim" || raw.channel_type === "im") return null;
  const mentioned = new Set([...message.text.matchAll(/<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g)].map(match => match[1]!));
  const [absentId] = mentioned;
  if (mentioned.size !== 1 || !absentId || absentId === message.user || absentId === botUserId || /<!(?:channel|here|everyone|subteam)/.test(message.text)) return null;
  const threadTs = typeof raw.thread_ts === "string" && /^\d+\.\d+$/.test(raw.thread_ts) ? raw.thread_ts : message.ts;
  return { ...message, threadTs, absentId };
}

async function slackUser(connection: SlackWebhookConnection, user: string) {
  const info = await requestSlack({ botToken: connection.botToken, signal: AbortSignal.timeout(SLACK_VERIFICATION_MS) }, "users.info", { user });
  return info.ok ? info.user as SlackUser : undefined;
}

/** The rest of the check, cheapest first. Null when any part cannot be confirmed. */
async function verifiedQuestion(connection: SlackWebhookConnection, question: Question) {
  const { organizationId, botToken, botUserId, slackTeamId } = connection;
  const org = await db.query.organization.findFirst({ where: { id: organizationId }, columns: { coverOutOfOffice: true } });
  if (!org?.coverOutOfOffice || await isCovered(connection.id, question.channel, question.threadTs)) return null;
  // Waka already takes part in this thread and reads the message there, or someone muted it.
  if (await slackThreadActivity(connection, question.channel, question.threadTs)) return null;
  const absentUser = await slackUser(connection, question.absentId);
  const absent = slackContact(absentUser, question.absentId, slackTeamId);
  if (!absent || !detectOutOfOfficeStatus(absentUser?.profile)) return null;
  if (!slackContact(await slackUser(connection, question.user), question.user, slackTeamId)) return null;
  const signal = AbortSignal.timeout(SLACK_VERIFICATION_MS);
  const room = await readSlackRoom(botToken, question.channel, signal);
  if (!room.isMember || room.archived || room.isGroupDm || (room.audience !== "public" && room.audience !== "private")) return null;
  if (await verifiedSlackAudience(room.audience, botToken, slackTeamId, question.channel, [botUserId, question.user, question.absentId], signal) !== room.audience) return null;
  if (await absentAnswered(connection, question)) return null;
  return { absentName: absent.slackDisplayName ?? absent.slackRealName ?? absent.slackHandle ?? "" };
}

/** Whether the absent teammate wrote in the thread after the question. Unknown counts as answered. */
async function absentAnswered({ botToken }: SlackWebhookConnection, { channel, threadTs, ts, absentId }: Question) {
  const thread = await requestSlack({ botToken, signal: AbortSignal.timeout(SLACK_VERIFICATION_MS) }, "conversations.replies",
    { channel, ts: threadTs, oldest: ts, limit: 100 }).catch(() => null);
  if (!thread?.ok || !Array.isArray(thread.messages)) return true;
  return thread.messages.some(message => record(message)?.user === absentId && Number(record(message)?.ts) > Number(ts));
}

const COPY: Record<Locale, { label: (name: string) => string; source: string; message: string; disclaimer: (name: string) => string; recap: string }> = {
  en: {
    label: name => `Covering while ${name} is out`, source: "Source", message: "Slack message",
    disclaimer: name => `I can only share what the team has written down. I can't approve or decide anything for ${name}.`,
    recap: "Welcome back. While you were out, I answered questions meant for you in these threads:",
  },
  zh: {
    label: name => `${name} 不在，由我代为回答`, source: "来源", message: "Slack 消息",
    disclaimer: name => `我只能转述团队已有的记录，不能代替 ${name} 批准或做决定。`,
    recap: "欢迎回来。你不在的时候，我在这些对话串里代为回答了问你的问题：",
  },
  "pt-BR": {
    label: name => `Respondendo enquanto ${name} está fora`, source: "Fonte", message: "Mensagem no Slack",
    disclaimer: name => `Só posso informar o que a equipe já registrou. Não posso aprovar nem decidir nada por ${name}.`,
    recap: "Que bom ter você de volta. Enquanto você estava fora, respondi a perguntas para você nestas conversas:",
  },
  de: {
    label: name => `Vertretung, während ${name} abwesend ist`, source: "Quelle", message: "Slack-Nachricht",
    disclaimer: name => `Ich kann nur weitergeben, was das Team festgehalten hat. Für ${name} etwas freigeben oder entscheiden kann ich nicht.`,
    recap: "Willkommen zurück. Während Ihrer Abwesenheit habe ich in diesen Threads Fragen an Sie beantwortet:",
  },
};

const escapeName = (name: string) => name.replace(/\s+/g, " ").replace(/[\\`*_~<>[\]@]/g, "").trim().slice(0, 80);
const linkText = (text: string) => text.replace(/[\\[\]<>|\s]+/g, " ").trim().slice(0, 120);

/** The label, sources and disclaimer come from here, so an answer can never appear without them. */
export function coverReply(locale: Locale, absentName: string, answer: string, sources: { title: string | null; url: string }[]) {
  const copy = COPY[locale], name = escapeName(absentName);
  const links = sources.map(({ title, url }) => `[${linkText(title ?? copy.message)}](${url})`).join(", ");
  return [`_${copy.label(name)}_`, withoutBroadcast(answer).trim(), `${copy.source}: ${links}`, `_${copy.disclaimer(name)}_`].join("\n\n");
}

async function permalink({ botToken }: SlackWebhookConnection, channel: string, ts: string) {
  const result = await requestSlack({ botToken, signal: AbortSignal.timeout(SLACK_VERIFICATION_MS) }, "chat.getPermalink", { channel, message_ts: ts }).catch(() => null);
  return result?.ok && typeof result.permalink === "string" ? result.permalink : null;
}

async function citation(connection: SlackWebhookConnection, source: LookupSource) {
  if (source.kind === "doc") return { title: source.title, url: source.url };
  const url = await permalink(connection, source.channelId, source.ts);
  return url ? { title: null, url } : null;
}

/** Answer a question to an out-of-office teammate, or stay silent. Returns null when the message never qualified. */
export async function coverQuestion(connection: SlackWebhookConnection, event: unknown): Promise<"delivered" | "silent" | "failed" | "no_credits" | null> {
  const question = coverCandidate(event, connection.botUserId);
  if (!question) return null;
  const check = verifiedQuestion(connection, question);
  // Share only the eligibility decision with the quiet channel handler. Cover owns even a silent outcome.
  const store = slackWebhookContext.getStore();
  if (store) store.covering = check.then(Boolean, () => true);
  const verified = await check;
  if (!verified) return null;
  const { organizationId } = connection;
  const lookup = teamLookup({ connection, currentChannelId: question.channel, triggerTs: question.ts });
  const run: { outcome: "delivered" | "silent" | "failed" | "no_credits"; sources: number; closed: boolean } = { outcome: "silent", sources: 0, closed: false };
  const tools = {
    list_team_docs: lookup.tools.list_team_docs, read_team_doc: lookup.tools.read_team_doc,
    list_channels: lookup.tools.list_channels, read_channel: lookup.tools.read_channel,
    no_cover: tool({
      description: "Stay silent. Use it whenever the message asks for more than a documented fact, or the fact was not found.",
      inputSchema: z.object({ reason: z.string().max(300) }),
      execute() {
        run.closed = true;
        return { ok: true };
      },
    }),
    post_cover_answer: tool({
      description: "Post the documented fact in the thread. Works once, and only with sources read in this turn.",
      inputSchema: z.object({
        answer: z.string().trim().min(1).max(1_200), language: z.enum([...LOCALES, "other"]),
        sources: z.array(z.string().max(120)).min(1).max(4),
      }),
      async execute({ answer, language, sources }) {
        if (run.closed) return { ok: false, error: "This turn has already ended." };
        const opened = [...new Set(sources)].map(id => lookup.sources.get(id));
        if (opened.some(source => !source)) return { ok: false, error: "Cite only the sourceId of Docs and messages you have read in this turn." };
        const links = (await Promise.all(opened.map(source => citation(connection, source!)))).filter(link => link !== null);
        if (!links.length) return { ok: false, error: "The source link is unavailable. Use another source or call no_cover." };
        if (run.closed) return { ok: false, error: "This turn has already ended." };
        run.closed = true;
        // The teammate may have answered, or an admin may have turned this off, while the model was reading.
        const org = await db.query.organization.findFirst({ where: { id: organizationId }, columns: { coverOutOfOffice: true, replyLanguage: true } });
        if (!org?.coverOutOfOffice || await absentAnswered(connection, question)) return { ok: true };
        if (!await claimCover(connection.id, question.channel, question.threadTs)) return { ok: true };
        const locale = language !== "other" ? language : isLocale(org.replyLanguage) ? org.replyLanguage : "en";
        try {
          await postSlackChannelMessage(connection.botToken, question.channel, coverReply(locale, verified.absentName, answer, links),
            AbortSignal.timeout(SEND_TIMEOUT_MS), question.threadTs);
        } catch {
          run.outcome = "failed";
          return { ok: false, error: "Delivery could not be confirmed." };
        }
        run.outcome = "delivered";
        run.sources = links.length;
        const link = await permalink(connection, question.channel, question.threadTs);
        if (link) await rememberCover(connection.id, question.absentId, link).catch(() => console.warn("Could not remember a covered thread"));
        return { ok: true };
      },
    }),
  };
  try {
    const result = await runBoundedTurn({
      organizationId, instructions: COVER_PROMPT, tools, finalTools: ["no_cover"],
      // JSON keeps the message inside its own string, whatever it contains.
      prompt: `Absent colleague: ${JSON.stringify(verified.absentName)}\nChannel ID: ${question.channel}\n` +
        (question.threadTs !== question.ts ? `Thread: threadTs ${question.threadTs}. Read it when the message depends on it.\n` : "") +
        `Now: ${new Date().toISOString()}\nMessage: ${JSON.stringify(question.text.replaceAll(`<@${question.absentId}>`, "@" + verified.absentName))}`,
      maxSteps: COVER_STEPS, maxCostUsd: COVER_COST_USD, timeoutMs: COVER_TIMEOUT_MS,
    });
    if (result !== "completed" && run.outcome === "silent") run.outcome = "no_credits";
  } catch (error) {
    console.warn("Out-of-office cover stopped", { error: error instanceof Error ? error.name : typeof error });
    if (run.outcome === "silent") run.outcome = "failed";
  }
  const actor = { orgId: organizationId, source: "system" as const, key: `${question.channel}:${question.ts}` };
  if (run.outcome === "delivered") captureProductEvent("waka_ooo_cover_delivered", actor, { source_count: run.sources });
  else captureProductEvent("waka_ooo_cover_not_sent", actor, { reason: run.outcome });
  return run.outcome;
}

/** After a covered teammate's away status clears, their next message brings them one DM with the threads Waka answered. */
export async function sendCoverRecap(connection: SlackWebhookConnection, userId: string): Promise<boolean> {
  if (!await hasCoverRecap(connection.id, userId)) return false;
  const user = await slackUser(connection, userId);
  if (!slackContact(user, userId, connection.slackTeamId) || detectOutOfOfficeStatus(user?.profile)) return false;
  const threads = await claimCoverRecap(connection.id, userId);
  if (!threads.length) return false;
  const org = await db.query.organization.findFirst({ where: { id: connection.organizationId }, columns: { replyLanguage: true } });
  const locale = isLocale(org?.replyLanguage) ? org.replyLanguage : "en";
  const text = [COPY[locale].recap, threads.map((link, index) => `${index + 1}. ${link}`).join("\n")].join("\n\n");
  // The links are already taken, so an unconfirmed DM is not sent twice.
  const sent = await postSlackChannelMessage(connection.botToken, userId, text, AbortSignal.timeout(SEND_TIMEOUT_MS)).then(() => true, () => false);
  captureProductEvent("waka_ooo_recap_finished", { orgId: connection.organizationId, source: "system" }, {
    outcome: sent ? "delivered" : "failed", thread_count: threads.length,
  });
  return sent;
}

/** What the proactive features take from a message nobody addressed to Waka. Call it once per message, not for retries. */
export async function observeSlackMessage(connection: SlackWebhookConnection, event: unknown): Promise<void> {
  const raw = record(event);
  const message = slackEventMessage(event, connection.botUserId);
  // Slack names the sender's own workspace on messages from people of another company.
  const outside = [raw?.user_team, raw?.team].some(team => typeof team === "string" && team !== connection.slackTeamId);
  if (!message || outside) return;
  await Promise.all([
    recordHumanActivity(connection.organizationId),
    sendCoverRecap(connection, message.user),
    coverQuestion(connection, event),
  ]);
}
