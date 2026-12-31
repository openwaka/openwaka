import {
  db, openChannelSecret, readImessageSettings, readWhatsappSettings, sealChannelSecret, tables, telegramThreadId, whatsappThreadId,
} from "@waka/db";
import { and, eq, gt, sql } from "drizzle-orm";
import { z } from "zod";

import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import type { SkillSubmissionSummary } from "../../lib/api/skill-submission-types";
import {
  decideSkillSubmission, skillSubmissionDetail, skillSubmissionSummary, type DecisionResult, type SkillDecision, type SubmissionSurface,
} from "../../lib/api/skill-submissions";
import { listSkillsForOrg } from "../../lib/api/skills-api";
import { emailLocale, LOCALES, type Locale } from "../../lib/locale";
import { bestEffortNotice, sendNotice } from "../../lib/notification-emails";
import { SKILL_REVIEW_COPY, skillSubmissionPath, submitterName } from "../../lib/skill-review-copy";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { readTeamsSettings } from "../../lib/teams-config";
import { telegramBotToken } from "../../lib/telegram-bot";
import { liveInternalSlackChat, slackOriginThread } from "./chat-audience";
import { cardText } from "./connector-approval-copy";
import { recordSkillDecision, type DecidedSkill } from "./scheduled-delivery";
import { slackSettledSkillCard, slackSkillCard, teamsSettledSkillCard, teamsSkillCard } from "./skill-review-cards";
import { escapeName, originalThreadLink } from "./slack-attribution";
import { internalSlackRoom, slackChannelVisible, SLACK_VERIFICATION_MS } from "./slack-channel-meta";
import { postMemberDm } from "./slack-dm";
import { postSlackOnce } from "./slack-external-review";
import { scheduledSlackMember } from "./slack-member";
import { requestSlack, slackPermalink } from "./slack-webhook";
import { installedTeamsHandle, verifiedTeamsConversation } from "./teams-directory";
import { connectorFetch } from "./teams-messaging";
import { readTeamsDestination } from "./teams-scheduled";
import type { MemberAuth } from "./tool-support";

/**
 * Tells every admin about a submitted skill and keeps their cards in step. Each admin gets a card in web chat, and in Slack or
 * Teams where Waka can reach them, or else an email. The first decision counts: every other card then says who decided.
 */

const cache = tables.chatStateCache;
const CARD_TTL_MS = 90 * 24 * 60 * 60_000;
const SEND_MS = 20_000;
const cardPrefix = (id: string) => "openwaka:skill-card:" + id;

const receiptSchema = z.discriminatedUnion("platform", [
  z.object({ platform: z.literal("slack"), teamId: z.string(), channel: z.string(), ts: z.string(), locale: z.string() }),
  z.object({
    platform: z.literal("teams"), tenantId: z.string(), botId: z.string(), serviceUrl: z.string(),
    conversationId: z.string(), activityId: z.string(), locale: z.string(),
  }),
]);
type Receipt = z.infer<typeof receiptSchema>;

/** Where an admin's card is, so it can be updated and, in Teams, so a click can be matched to the admin it was sent to. */
export async function skillCards(submissionId: string): Promise<(Receipt & { userId: string })[]> {
  const rows = await db.select().from(cache).where(eq(cache.keyPrefix, cardPrefix(submissionId)));
  return rows.flatMap(row => {
    try {
      const receipt = receiptSchema.parse(JSON.parse(openChannelSecret(row.value)));
      return [{ ...receipt, userId: row.cacheKey.slice(receipt.platform.length + 1) }];
    } catch { return []; }
  });
}

async function saveRow(submissionId: string, cacheKey: string, value: object) {
  const row = { value: sealChannelSecret(JSON.stringify(value)), expiresAt: new Date(Date.now() + CARD_TTL_MS) };
  await db.insert(cache).values({ keyPrefix: cardPrefix(submissionId), cacheKey, ...row })
    .onConflictDoUpdate({ target: [cache.keyPrefix, cache.cacheKey], set: row });
}
const saveCard = (submissionId: string, userId: string, receipt: Receipt) => saveRow(submissionId, `${receipt.platform}:${userId}`, receipt);

/** The Slack channel thread a draft was submitted from. It is kept with the cards, and `skillCards` leaves it out. */
const originSchema = z.object({ teamId: z.string(), connectionId: z.string(), channelId: z.string(), threadTs: z.string(), locale: z.enum(LOCALES) });
const originRow = (submissionId: string) => and(eq(cache.keyPrefix, cardPrefix(submissionId)), eq(cache.cacheKey, "origin"), gt(cache.expiresAt, new Date()));

/** Keeps the thread, so that the decision can be told there too. False when the draft was not submitted from an internal channel thread. */
export async function saveSkillOrigin(auth: MemberAuth, submissionId: string, locale: Locale) {
  const chat = await liveInternalSlackChat(auth);
  const thread = chat && slackOriginThread(auth, chat);
  if (!thread) return false;
  await saveRow(submissionId, "origin", { teamId: chat.teamId, connectionId: chat.connection.id, ...thread, locale } satisfies z.infer<typeof originSchema>);
  return true;
}

/** That thread, while its workspace is still connected to this team. */
async function skillOrigin({ organizationId, id }: DecidedSkill) {
  const [row] = await db.select({ value: cache.value }).from(cache).where(originRow(id));
  if (!row) return null;
  const origin = originSchema.parse(JSON.parse(openChannelSecret(row.value)));
  const connection = await slackConnectionForTeam(origin.teamId, true);
  return connection?.id === origin.connectionId && connection.organizationId === organizationId ? { ...origin, connection } : null;
}

function teamsTarget(receipt: Pick<Extract<Receipt, { platform: "teams" }>, "tenantId" | "botId" | "serviceUrl" | "conversationId">) {
  const settings = readTeamsSettings();
  return settings && installedTeamsHandle(settings, {
    tenantId: receipt.tenantId, serviceUrl: receipt.serviceUrl, conversationType: "personal", conversationId: receipt.conversationId, bot: { id: receipt.botId },
  }, AbortSignal.timeout(SEND_MS), connectorFetch);
}

const activities = (conversationId: string) => "/v3/conversations/" + encodeURIComponent(conversationId) + "/activities";
type Admin = { id: string; user: { id: string; email: string; emailVerified: boolean; locale: string | null } };
type Draft = Parameters<typeof slackSkillCard>[0];

const stillAdmin = async (organizationId: string, admin: Admin) => !!await db.query.member.findFirst({
  where: { id: admin.id, organizationId, userId: admin.user.id, role: "admin", user: { email: admin.user.email } }, columns: { id: true },
});

/** Posts a card in an admin's own Slack DM. Null when they are not a full member of the connected workspace or Slack did not take it. */
export async function postSlackAdminCard(organizationId: string, admin: Admin, card: Record<string, unknown>) {
  const link = await db.query.slackConnection.findFirst({ where: { organizationId }, columns: { slackTeamId: true } });
  if (!link) return null;
  const signal = AbortSignal.timeout(SEND_MS);
  const connection = await slackConnectionForTeam(link.slackTeamId, true);
  if (connection?.organizationId !== organizationId) return null;
  const { botToken } = connection;
  const person = await scheduledSlackMember(botToken, link.slackTeamId, organizationId, admin.user.email, undefined, signal);
  if (person?.id !== admin.id || !/^[UW][A-Z0-9]+$/.test(person.slackUserId) || !await stillAdmin(organizationId, admin)) return null;
  // A Slack user ID opens their DM. Never accept a channel ID as the destination.
  const post = await requestSlack({ botToken, signal }, "chat.postMessage", { channel: person.slackUserId, ...card });
  if (!post.ok) console.warn("[admin card] Slack refused a card", post.error);
  if (!post.ok || typeof post.channel !== "string" || !/^D[A-Z0-9]+$/.test(post.channel) || typeof post.ts !== "string") return null;
  return { teamId: link.slackTeamId, channel: post.channel, ts: post.ts };
}

async function sendSlackCard(organizationId: string, admin: Admin, draft: Draft, locale: Locale) {
  const posted = await postSlackAdminCard(organizationId, admin, slackSkillCard(draft, organizationId, locale));
  if (!posted) return false;
  await saveCard(draft.id, admin.user.id, { platform: "slack", ...posted, locale });
  return true;
}

/** The member's latest private Teams chat with Waka, checked again with Teams. */
async function privateTeamsRoom(organizationId: string, member: { id: string; userId: string }) {
  const chat = await db.query.chat.findFirst({
    where: { organizationId, platform: "teams", chatType: "p2p", threadRootId: member.id }, columns: { channelId: true }, orderBy: { createdAt: "desc" },
  });
  const fields = chat && readTeamsDestination(chat.channelId)?.fields;
  const room = fields && await verifiedTeamsConversation(organizationId, member.userId, fields, AbortSignal.timeout(SEND_MS));
  if (!room || room.scope !== "personal") return null;
  return { tenantId: room.tenant, botId: room.botId, serviceUrl: room.serviceUrl, conversationId: room.room };
}

async function sendTeamsCard(organizationId: string, admin: Admin, draft: Draft, locale: Locale) {
  const room = await privateTeamsRoom(organizationId, { id: admin.id, userId: admin.user.id });
  const target = room && teamsTarget(room);
  if (!target || !await stillAdmin(organizationId, admin)) return false;
  const posted = await target.request(activities(room.conversationId), JSON.parse(JSON.stringify(teamsSkillCard(draft, organizationId, locale))));
  const activityId = posted.ok ? z.object({ id: z.string().min(1) }).safeParse(posted.body).data?.id : undefined;
  if (!activityId) return false;
  await saveCard(draft.id, admin.user.id, { platform: "teams", ...room, activityId, locale });
  return true;
}

const reached = (send: Promise<boolean>, platform: string) => send.catch(() => {
  console.warn("[skills] Could not send a review card", platform);
  return false;
});

/** Sends the draft to every admin and settles the cards of the versions it replaces. Answers with the admins' names. */
export async function announceSkillSubmission(actor: { organizationId: string; userId: string }, id: string, replaced: string[]): Promise<string[]> {
  const { organizationId } = actor;
  const [draft, organization, admins] = await Promise.all([
    skillSubmissionDetail(actor, id, workspaceBlobStore()),
    db.query.organization.findFirst({ where: { id: organizationId }, columns: { name: true } }),
    db.query.member.findMany({
      where: { organizationId, role: "admin", userId: { ne: actor.userId } }, columns: { id: true }, orderBy: { createdAt: "asc", id: "asc" },
      with: { user: { columns: { id: true, name: true, email: true, emailVerified: true, locale: true } } },
    }),
  ]);
  if (!draft?.content || !organization) throw new Error("The submitted skill could not be read.");
  const pending: Draft = { ...draft, content: draft.content };
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix LIKE 'openwaka:skill-card:%' AND expires_at <= now()`);
  const { deliverSkillReview } = await import("../channels/web");
  await Promise.all(admins.map(async admin => {
    const locale = emailLocale(admin.user.locale);
    const copy = SKILL_REVIEW_COPY[locale];
    const [, slack, teams] = await Promise.all([
      reached(deliverSkillReview(admin.id, id, `${cardText(copy.title(submitterName(draft, locale)), "waka-web")}\n\n[${draft.name}](${skillSubmissionPath(draft)})`).then(() => true), "web"),
      reached(sendSlackCard(organizationId, admin, pending, locale), "slack"),
      reached(sendTeamsCard(organizationId, admin, pending, locale), "teams"),
    ]);
    if (slack || teams || !admin.user.emailVerified) return;
    await bestEffortNotice(() => sendNotice(admin.user, language => ({
      kind: "skill_submitted", organizationId, team: organization.name, member: submitterName(draft, language), skill: draft.name, path: skillSubmissionPath(draft),
    })));
  }));
  await Promise.all(replaced.map(older => settleSkillCards(organizationId, older)));
  // Someone may have decided while the other cards were still being sent.
  if ((await skillSubmissionSummary(organizationId, id))?.status !== "pending") await settleSkillCards(organizationId, id);
  return admins.map(({ user }) => user.name.trim() || user.email);
}

/** Replaces the buttons on every card with what happened. */
export async function settleSkillCards(organizationId: string, id: string) {
  const submission = await skillSubmissionSummary(organizationId, id);
  if (!submission || submission.status === "pending") return;
  const [cards, admins] = await Promise.all([
    skillCards(id), db.query.member.findMany({ where: { organizationId, role: "admin" }, columns: { userId: true } }),
  ]);
  await Promise.all(cards.map(card => updateCard(card, submission, admins.some(admin => admin.userId === card.userId)).catch(() => console.warn("[skills] Could not update a review card", card.platform))));
}

async function updateCard(card: Receipt, submission: SkillSubmissionSummary, admin: boolean) {
  const locale = emailLocale(card.locale);
  if (card.platform === "slack") {
    const connection = await slackConnectionForTeam(card.teamId, true);
    if (!connection) return;
    await requestSlack({ botToken: connection.botToken }, "chat.update", { channel: card.channel, ts: card.ts, ...slackSettledSkillCard(submission, locale, admin) });
    return;
  }
  await teamsTarget(card)?.request(activities(card.conversationId) + "/" + encodeURIComponent(card.activityId),
    JSON.parse(JSON.stringify(teamsSettledSkillCard(submission, locale, admin))), { method: "PUT" });
}

/** The draft as an admin sees it now, for a card that has to be shown again. */
export async function pendingSkillDraft(actor: { organizationId: string; userId: string }, id: string): Promise<Draft | null> {
  const draft = await skillSubmissionDetail(actor, id, workspaceBlobStore());
  return draft?.content ? { ...draft, content: draft.content } : null;
}

/** Decides a draft, then updates every card and tells the member. `later` runs that part after the admin has an answer. */
export async function decideSkill(
  actor: { organizationId: string; userId: string }, id: string, decision: SkillDecision, surface: SubmissionSurface, later: (task: Promise<unknown>) => void,
): Promise<DecisionResult> {
  const result = await decideSkillSubmission(actor, id, decision, surface, workspaceBlobStore());
  const { submission } = result;
  if (submission && submission.status !== "pending") {
    const decided = { organizationId: actor.organizationId, id };
    later(Promise.all([settleSkillCards(actor.organizationId, id), result.ok && tellSubmitter(decided).then(told => told && tellOriginThread(decided, told))])
      .catch(() => console.warn("[skills] Could not finish a skill decision")));
  }
  return result;
}

/** The link to the thread a draft was submitted from, for a member who can still open that channel. */
async function originLink(decided: DecidedSkill, member: { id: string; user: { email: string } }, locale: Locale) {
  const origin = await skillOrigin(decided);
  if (!origin) return null;
  const { connection: { botToken }, channelId, threadTs } = origin, signal = AbortSignal.timeout(SLACK_VERIFICATION_MS);
  const person = await scheduledSlackMember(botToken, origin.teamId, decided.organizationId, member.user.email, undefined, signal);
  if (person?.id !== member.id || !await slackChannelVisible(botToken, channelId, undefined, person.slackUserId, signal)) return null;
  const permalink = await slackPermalink(botToken, channelId, threadTs);
  return permalink && originalThreadLink(locale, permalink);
}

/**
 * Tells the member once, privately, on the channel they asked on. Where that fails, in web chat and by email. Answers with what
 * was decided, or nothing when the member has left the team.
 */
export async function tellSubmitter({ organizationId, id }: DecidedSkill, channelFailed = false) {
  const row = await db.query.skillSubmission.findFirst({
    where: { id, organizationId }, columns: { channel: true, createdByUserId: true, returnReason: true }, with: { decidedBy: { columns: { name: true, email: true } } },
  });
  const member = row?.createdByUserId && await db.query.member.findFirst({
    where: { organizationId, userId: row.createdByUserId }, columns: { id: true, userId: true },
    with: { user: { columns: { email: true, emailVerified: true, locale: true } }, organization: { columns: { name: true } } },
  });
  if (!row || !member) return;
  const submission = (await skillSubmissionSummary(organizationId, id))!;
  const locale = emailLocale(member.user.locale);
  const copy = SKILL_REVIEW_COPY[locale];
  const admin = submission.decidedBy ?? copy.someone;
  // The reason is quoted: it is an admin's text, not Waka's.
  const off = row.returnReason === null && (await listSkillsForOrg({ organizationId, userId: member.userId, role: "member" }, workspaceBlobStore()))
    .some(skill => skill.name === submission.name && !skill.enabled);
  const told = { name: submission.name, outcome: row.returnReason !== null ? "returned" : off ? "publishedOff" : "published" } as const;
  const text = row.returnReason === null ? copy.toMember[told.outcome](submission.name, admin)
    : [copy.toMember.returned(submission.name, admin), row.returnReason.split("\n").map(line => "> " + line).join("\n"), copy.toMember.next].join("\n\n");
  const { deliverNotice } = await import("../channels/web");
  if (row.channel !== "web" && !channelFailed) {
    const back = row.channel === "slack" && await originLink({ organizationId, id }, member, locale).catch(() => null);
    const sent = await deliverPrivately(row.channel, { organizationId, memberId: member.id, userId: member.userId }, back ? `${text}\n\n${back}` : text)
      .then(message => message && recordSkillDecision(message, { organizationId, id })).then(() => true, () => false);
    if (sent) return told;
    console.warn("[skills] Could not tell the member on their channel", row.channel);
  }
  await deliverNotice(member.id, "skill-decision:" + id, text).catch(() => console.warn("[skills] Could not tell the member in web chat"));
  if (row.channel === "web" || !member.user.emailVerified) return told;
  await bestEffortNotice(() => sendNotice(member.user, { kind: "skill_decided", organizationId, team: member.organization.name, admin, skill: submission.name, returnReason: row.returnReason, off }));
  return told;
}

/** Leaves the outcome once in the channel thread the draft was submitted from. The reason goes only to the member. */
async function tellOriginThread(decided: DecidedSkill, { name, outcome }: NonNullable<Awaited<ReturnType<typeof tellSubmitter>>>) {
  try {
    const origin = await skillOrigin(decided);
    if (!origin || !await internalSlackRoom(origin.connection, origin.channelId, AbortSignal.timeout(SLACK_VERIFICATION_MS))) return;
    const [claimed] = await db.delete(cache).where(originRow(decided.id)).returning({ key: cache.cacheKey });
    if (claimed) await postSlackOnce(origin.connection.botToken, origin.channelId, SKILL_REVIEW_COPY[origin.locale].toThread[outcome](escapeName(name)), origin.threadTs);
  } catch {
    console.warn("[skills] Could not tell the thread a skill was submitted from");
  }
}

/** Posts a message or card in the member's own Teams chat with Waka. */
export async function postTeamsPrivately(member: { organizationId: string; memberId: string; userId: string }, activity: object) {
  const room = await privateTeamsRoom(member.organizationId, { id: member.memberId, userId: member.userId });
  const target = room && teamsTarget(room);
  const posted = target && await target.request(activities(room.conversationId), JSON.parse(JSON.stringify(activity)));
  // A server error or timeout can follow a successful write. Callers must not duplicate it on another channel.
  if (posted && (posted.status === 408 || posted.status >= 500)) throw new Error("teams_delivery_unknown");
  if (!posted?.ok) throw new Error("teams_recipient_unavailable");
}

/** Sends a message to the member's own chat on this channel. For WhatsApp it returns the message, which Meta can still refuse in a later status. */
export async function deliverPrivately(
  channel: "whatsapp" | "telegram" | "imessage" | "slack" | "teams", member: { organizationId: string; memberId: string; userId: string }, text: string,
) {
  const { memberId } = member;
  switch (channel) {
    case "slack": return void await postMemberDm(member, text);
    case "teams": return postTeamsPrivately(member, { type: "message", textFormat: "markdown", text });
    case "whatsapp": {
      const [settings, binding] = await Promise.all([readWhatsappSettings(), db.query.whatsappBinding.findFirst({ where: { memberId }, columns: { waUserId: true } })]);
      if (!settings || !binding?.waUserId) throw new Error("whatsapp_not_linked");
      const { deliverWhatsapp } = await import("../channels/whatsapp");
      return deliverWhatsapp(whatsappThreadId(settings.phoneNumberId, binding.waUserId), { markdown: text });
    }
    case "imessage": {
      const binding = readImessageSettings() && await db.query.imessageBinding.findFirst({ where: { memberId }, columns: { threadId: true } });
      if (!binding || !binding.threadId) throw new Error("imessage_not_linked");
      const { deliverImessage } = await import("../channels/imessage");
      await deliverImessage(binding.threadId, { markdown: text });
      return;
    }
    case "telegram": {
      const [botToken, binding] = [telegramBotToken(), await db.query.telegramBinding.findFirst({ where: { memberId }, columns: { telegramUserId: true } })];
      if (!botToken || !binding?.telegramUserId) throw new Error("telegram_not_linked");
      const { createTelegramAdapter } = await import("@chat-adapter/telegram");
      await createTelegramAdapter({ botToken, longMessages: "split" }).postMessage(telegramThreadId(binding.telegramUserId), { markdown: text });
    }
  }
}
