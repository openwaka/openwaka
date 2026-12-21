import { db, tables, teamDocExcerpt } from "@waka/db";
import { and, eq, gt, sql } from "drizzle-orm";
import { callSlackApi } from "eve/channels/slack";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { authBaseURL } from "../../lib/auth/origin";
import { docUrl } from "../../lib/docs-origin";
import { emailLocale } from "../../lib/locale";
import { COVER_LABEL, detectOutOfOfficeStatus } from "../../lib/proactive-updates";
import { readSlackRoom, slackChannelHasMember, verificationApi, verifiedSlackAudience } from "./slack-channel-meta";
import { resolveSlackMember, slackProfile, type SlackUser } from "./slack-member";
import { slackThreadActivity } from "./slack-thread-cache";
import { fetchSlack, type SlackWebhookConnection } from "./slack-webhook";
import { recordWorkspaceActivity } from "./workspace-activity";

const recapPrefix = "openwaka:slack-cover";
const cache = tables.chatStateCache;
const copy = {
  en: ["I found this team Doc", "I’m sharing a source only. I can’t approve requests or make decisions for them.", "While you were away, I answered these questions with team Docs. Please check the threads."],
  zh: ["找到了这份团队文档", "我只提供资料，不能代替同事审批或做决定。", "你不在时，我引用团队文档回答了这些问题。请查看原讨论。"],
  "pt-BR": ["Encontrei este documento da equipe", "Só estou indicando uma fonte. Não posso aprovar nem decidir pela pessoa.", "Durante sua ausência, respondi a estas perguntas usando documentos da equipe. Confira as conversas."],
  de: ["Ich habe dieses Teamdokument gefunden", "Ich nenne nur die Quelle und kann keine Freigaben oder Entscheidungen übernehmen.", "Während deiner Abwesenheit habe ich diese Fragen mit Teamdokumenten beantwortet. Bitte prüfe die Unterhaltungen."],
};

const needsJudgment = /<@|\b(?:approv\w*|decid\w*|decision|permission|authorize|sign.?off|choose|should|opinion|think|prefer|recommend|agree|aprovar|aprovação|decis[aã]o|escolher|genehmig\w*|freigabe|entscheid\w*)\b|批准|同意|审批|决[策定]|建议|觉得|选哪/iu;

export function coverQuestion(text: string) {
  const match = /^\s*(?:hey |hi |hello |oi |hallo )?<@([UW][A-Z0-9]+)(?:\|[^>]+)?>[,，:： ]*([^?？\n]{3,240})[?？]\s*$/iu.exec(text);
  if (!match) return;
  const question = match[2];
  // Only answer factual lookups. No tool calls, delegations, generated decisions or approval interactions.
  if (!/^(?:where|what|when|how (?:do|can) (?:i|we)|wo|wie|wann|was|onde|qual|quando|como)\b|在哪|哪里|何时|什么|怎么/iu.test(question)
      || needsJudgment.test(question)) return;
  return { target: match[1], question };
}

type Event = { type?: string; channel?: string; ts?: string; thread_ts?: string; text?: string; user?: string;
  subtype?: string; bot_id?: string; app_id?: string; edited?: unknown; user_team?: string };

async function away(app: SlackWebhookConnection, id: string, signal: AbortSignal) {
  const result = await callSlackApi({ botToken: app.botToken, api: verificationApi(signal), operation: "users.info", body: { user: id } });
  const user = result.user as SlackUser | undefined;
  if (!result.ok || !slackProfile(user, id, app.slackTeamId)?.internalMember || !user?.profile) return;
  return detectOutOfOfficeStatus(user.profile);
}

async function enabled(app: SlackWebhookConnection) {
  return db.query.organization.findFirst({
    where: { id: app.organizationId, coverOutOfOffice: true, slackConnection: { id: app.id, botTokenSealed: app.botTokenSealed } },
    columns: { replyLanguage: true },
  });
}

async function post(app: SlackWebhookConnection, channel: string, text: string, thread_ts?: string) {
  if (!await enabled(app)) return false;
  const result = await callSlackApi({ botToken: app.botToken, api: { fetch: fetchSlack }, operation: "chat.postMessage",
    body: { channel, text, ...(thread_ts && { thread_ts }), unfurl_links: false, unfurl_media: false },
  });
  if (result.ok) captureProductEvent("waka_cover_delivered", { orgId: app.organizationId, source: "slack" }, { kind: thread_ts ? "answer" : "recap" });
  return result.ok;
}

// The signed message copy is the only producer. An app_mention or Slack retry must never post twice.
export async function handleSlackActivity(app: SlackWebhookConnection, event: Event) {
  const { channel, user, ts, text } = event;
  if (event.type !== "message" || event.subtype || event.bot_id || event.app_id || event.edited ||
      !user || !/^[UW][A-Z0-9]+$/.test(user) || user === app.botUserId || user === "USLACKBOT" ||
      !channel || !ts || !/^\d+\.\d+$/.test(ts) || typeof text !== "string" || !text.trim() ||
      (event.user_team && event.user_team !== app.slackTeamId)) return;
  await recordWorkspaceActivity(app.organizationId, new Date());
  const settings = await enabled(app);
  if (!settings) return;
  const [found, disclaimer, recap] = copy[emailLocale(settings.replyLanguage)];
  const signal = AbortSignal.timeout(10_000);
  const key = app.id + ":" + user;
  const pending = await db.query.chatStateCache.findFirst({ where: { keyPrefix: recapPrefix, cacheKey: key, expiresAt: { gt: new Date() } } });
  if (pending && await away(app, user, signal) === false) {
    // Consume before the DM. A timeout has an unknown outcome and must not trigger another send.
    const [claim] = await db.delete(cache).where(and(eq(cache.keyPrefix, recapPrefix), eq(cache.cacheKey, key),
      gt(cache.expiresAt, new Date()))).returning();
    if (claim) await post(app, user, recap + "\n" + claim.value);
  }
  if (!/^[CG][A-Z0-9]+$/.test(channel)) return;
  const lookup = coverQuestion(text);
  if (!lookup || lookup.target === user || lookup.target === app.botUserId || !app.allowTeamAccountsInChannels) return;
  const thread = event.thread_ts ?? ts;
  if (await slackThreadActivity(app, channel, thread, user)) return;
  const { botToken, slackTeamId } = app;
  if (!await away(app, lookup.target, signal)) return;
  if ((await resolveSlackMember(user, slackTeamId, false, true, signal))?.orgId !== app.organizationId) return;
  const room = await readSlackRoom(botToken, channel, signal);
  if (!room.isMember || room.archived || (room.audience !== "public" && room.audience !== "private")) return;
  if (!await slackChannelHasMember(botToken, channel, lookup.target, signal)) return;
  if (await verifiedSlackAudience(room.audience, botToken, slackTeamId, channel, [user, lookup.target, app.botUserId], signal) !== room.audience) return;

  // An exact, unambiguous title match is a verifiable source. Never search a teammate's private messages.
  const matches = await db.select({ id: tables.doc.id, title: tables.doc.title, visibility: tables.doc.visibility })
    .from(tables.doc).where(and(eq(tables.doc.organizationId, app.organizationId),
      sql`length(${tables.doc.title}) >= 3 AND strpos(lower(${lookup.question}), lower(${tables.doc.title})) > 0`)).limit(2);
  if (matches.length !== 1) return;
  const doc = matches[0];
  const terms = lookup.question.toLowerCase().replace(doc.title.toLowerCase(), "")
    .match(/[\p{L}\p{N}]{4,}/gu)?.filter(word => !/^(where|what|when|from|with|does|this|qual|onde|wann|como)$/.test(word));
  const excerpt = terms?.length ? await teamDocExcerpt(app.organizationId, doc.id, terms, workspaceBlobStore()).catch(() => undefined) : undefined;
  if (excerpt && (needsJudgment.test(excerpt.line) || /[<>&@*_`~]|https?:/i.test(excerpt.line))) return;
  if (!excerpt && !/^(where|wo|onde)\b|在哪|哪里/iu.test(lookup.question)) return;
  const url = docUrl(doc.id, { visibility: doc.visibility, primaryOrigin: authBaseURL(), version: excerpt?.version });
  const title = doc.title.replace(/[<>&|*@]/g, " ");
  const answer = ["*" + COVER_LABEL + "*", excerpt && "“" + excerpt.line + "”", found + " — <" + url + "|" + title + ">", disclaimer]
    .filter(Boolean).join("\n");
  if (signal.aborted || !await post(app, channel, answer, thread)) return;
  const link = "https://slack.com/archives/" + channel + "/p" + ts.replace(".", "");
  const expiresAt = new Date(Date.now() + 30 * 86_400_000);
  await db.insert(cache).values({ keyPrefix: recapPrefix, cacheKey: app.id + ":" + lookup.target, value: link, expiresAt })
    .onConflictDoUpdate({ target: [cache.keyPrefix, cache.cacheKey], set: {
      value: sql`CASE WHEN ${cache.expiresAt} > now() THEN array_to_string((string_to_array(${link} || chr(10) || ${cache.value}, chr(10)))[1:5], chr(10)) ELSE ${link} END`,
      expiresAt, updatedAt: new Date(),
    } });
}
