import { db, requireRow, SLACK_INVITATION_PREFIX, tables } from "@waka/db";
import type { SlackInvitations, SlackPeople, SlackPerson } from "@waka/protocol/api";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import { setTimeout as sleep } from "node:timers/promises";

import { deliverFinalReply, SlackRateLimited } from "../../agent/lib/final-reply";
import { slackAttribution, slackLabel } from "../../agent/lib/slack-attribution";
import { MAX_VERIFICATION_PAGES, SLACK_VERIFICATION_MS, slackChannelMembers } from "../../agent/lib/slack-channel-meta";
import { postSlackChannelMessage } from "../../agent/lib/slack-external-review";
import { placeholderEmail } from "../../agent/lib/slack-member";
import { accountsByEmail, readSlackDirectory } from "../../agent/lib/team-directory";
import { record } from "../../agent/lib/tool-support";
import { captureProductEvent } from "../analytics/product-server";
import { SLACK_INVITATION_ACTION_ID, toolsLinkUrl } from "../connect-link";
import { isPhoneOnboardingEnabled } from "../feature-flags";
import { acceptLanguageLocale, isLocale, type Locale } from "../locale";
import type { slackConnectionForTeam } from "../slack-connection";
import { publicSlackChannels } from "./slack-channel-join";

/** An admin, and the Slack workspace of their team. */
type Inviter = { userId: string; connection: NonNullable<Awaited<ReturnType<typeof slackConnectionForTeam>>> };
/**
 * `member` is the person's Waka user ID once they are on the team. `text` is what Waka would write to them, an invitation or
 * a reminder of it, above a button named `start` where the team has the tools page.
 */
type Person = SlackPerson & { member?: string; text: string; start?: string; attribution: string };

const DIRECTORY_MS = 12_000;
/** After this no further message starts. With the directory and the last messages it stays below the route's `maxDuration`. */
const SENDING_MS = 35_000;
const SEND_MS = 8_000;
const AT_ONCE = 3;

type Names = { name: string; admin: string; installed: boolean; ask: string };
const invitation: Record<Locale, (names: Names) => string> = {
  en: ({ name, admin, installed, ask }) => `Hi ${name}, I'm Setall, your team's AI assistant. ${admin} ${installed ? "added me to your Slack" : "asked me to write to you"}. ${ask}`,
  zh: ({ name, admin, installed, ask }) => `${name} 你好，我是 Setall，你们团队的 AI 助手。${admin} ${installed ? "把我加进了你们的 Slack" : "让我来联系你"}。${ask}`,
  "pt-BR": ({ name, admin, installed, ask }) => `Olá, ${name}. Sou a Setall, a assistente de IA da sua equipe. ${admin} ${installed ? "me adicionou ao Slack de vocês" : "me pediu para falar com você"}. ${ask}`,
  de: ({ name, admin, installed, ask }) => `Hallo ${name}, ich bin Setall, der KI-Assistent Ihres Teams. ${admin} hat mich ${installed ? "zu Ihrem Slack hinzugefügt" : "gebeten, Ihnen zu schreiben"}. ${ask}`,
};

const reminder: Record<Locale, (names: Names) => string> = {
  en: ({ name, ask }) => `Hi ${name}, I'm still here if you want a hand. ${ask}`,
  zh: ({ name, ask }) => `${name} 你好，需要帮忙的话，随时来找我。${ask}`,
  "pt-BR": ({ name, ask }) => `Olá, ${name}. Continuo por aqui se você precisar de ajuda. ${ask}`,
  de: ({ name, ask }) => `Hallo ${name}, ich bin weiterhin für Sie da. ${ask}`,
};

/** How both messages end. */
const writeBack: Record<Locale, string> = {
  en: "Ask me a question or give me something to do, right here in this chat.",
  zh: "想问什么，或者有什么事要我做，直接在这里发给我就行。",
  "pt-BR": "Faça uma pergunta ou me passe uma tarefa aqui mesmo, nesta conversa.",
  de: "Stellen Sie mir eine Frage oder geben Sie mir eine Aufgabe, direkt hier in diesem Chat.",
};
/** How they end above a button named `start`, which opens the person's tools page. */
const connectTool: Record<Locale, { invitation: string; reminder: string; start: string }> = {
  en: {
    invitation: "Connect a tool you use, and I can look things up there for you. Or just tell me what you need, right here in this chat.",
    reminder: "Connect a tool you use, or just tell me what you need, right here in this chat.",
    start: "Get started",
  },
  zh: {
    invitation: "把你常用的工具连上，我就能帮你查里面的内容。有事要我做，也可以直接在这里告诉我。",
    reminder: "可以先把你常用的工具连上，也可以直接在这里告诉我要做什么。",
    start: "开始",
  },
  "pt-BR": {
    invitation: "Conecte uma ferramenta que você usa e eu consulto as informações dela para você. Ou me diga do que precisa aqui mesmo, nesta conversa.",
    reminder: "Conecte uma ferramenta que você usa ou me diga do que precisa aqui mesmo, nesta conversa.",
    start: "Começar",
  },
  de: {
    invitation: "Verbinden Sie ein Tool, das Sie nutzen, dann schlage ich dort für Sie nach. Oder sagen Sie mir direkt hier in diesem Chat, was Sie brauchen.",
    reminder: "Verbinden Sie ein Tool, das Sie nutzen, oder sagen Sie mir direkt hier in diesem Chat, was Sie brauchen.",
    start: "Loslegen",
  },
};

/** A name as plain text, so that nothing in it becomes a link, a mention or formatting. */
function plain(value: unknown) {
  return typeof value === "string" ? slackLabel(value)?.replace(/[\\`*~@[\]]/g, "").replace(/(?:_|:\/\/|\s)+/g, " ").trim() : undefined;
}

const cache = tables.chatStateCache;
/** What the row of someone who got an invitation holds, once they got a reminder too, and once they asked Waka to stop. */
const INVITED = "1", REMINDED = "2", STOPPED = "0";
/** Whoever has not come a day after the invitation can get one reminder. */
const remindable = sql<boolean>`(${cache.value} = ${INVITED} AND ${cache.updatedAt} <= now() - interval '1 day')`;
type Workspace = Pick<Inviter["connection"], "organizationId" | "slackTeamId">;
const invitationKey = ({ organizationId, slackTeamId }: Workspace, slackUserId: string) => [organizationId, slackTeamId, slackUserId].join(":");
const invitationOf = (workspace: Workspace, slackUserId: string) =>
  and(eq(cache.keyPrefix, SLACK_INVITATION_PREFIX), eq(cache.cacheKey, invitationKey(workspace, slackUserId)));
/** Then the person counts as new again. */
const forgottenAt = sql`now() + interval '7 days'`;

/** Whether this person asked Waka to stop writing to them. */
export async function slackMessagesStopped(workspace: Workspace, slackUserId: string): Promise<boolean> {
  return await db.$count(cache, and(invitationOf(workspace, slackUserId), eq(cache.value, STOPPED))) > 0;
}

/**
 * Waka no longer writes to this person by itself: no invitation, no reminder and no idea of its own. That holds until they
 * take it back, which leaves them as if they had just been invited.
 */
export async function stopSlackMessages(workspace: Workspace, slackUserId: string, stop: boolean) {
  const own = invitationOf(workspace, slackUserId);
  const updatedAt = sql`now()`;
  if (!stop) return void await db.update(cache).set({ value: INVITED, expiresAt: forgottenAt, updatedAt }).where(and(own, eq(cache.value, STOPPED)));
  const stopped = { value: STOPPED, expiresAt: null, updatedAt };
  await db.insert(cache).values({ keyPrefix: SLACK_INVITATION_PREFIX, cacheKey: invitationKey(workspace, slackUserId), ...stopped })
    .onConflictDoUpdate({ target: [cache.keyPrefix, cache.cacheKey], set: stopped });
}

/** The workspace's full members with what they mean for the team. Whoever was removed from the team or left it is not among them. */
async function readPeople({ userId, connection }: Inviter): Promise<Person[] | { error: "slack_missing_scope" | "slack_unavailable" }> {
  const { organizationId, slackTeamId, botToken } = connection;
  const directory = await readSlackDirectory(botToken, slackTeamId, AbortSignal.timeout(DIRECTORY_MS), MAX_VERIFICATION_PAGES, { include_locale: true })
    .catch(() => ({ users: undefined, error: undefined }));
  if (!directory.users) return { error: directory.error === "missing_scope" ? "slack_missing_scope" : "slack_unavailable" };
  const [members, blocks, invitations, accounts, sender, toolsPage] = await Promise.all([
    db.query.member.findMany({ where: { organizationId }, columns: { userId: true }, with: { user: { columns: { email: true } } } }),
    db.query.slackAutoJoinBlock.findMany({ where: { organizationId }, columns: { email: true } }),
    db.select({ key: cache.cacheKey, remindable }).from(cache).where(and(eq(cache.keyPrefix, SLACK_INVITATION_PREFIX),
      sql`starts_with(${cache.cacheKey}, ${invitationKey(connection, "")})`, or(isNull(cache.expiresAt), gt(cache.expiresAt, sql`now()`)))),
    accountsByEmail(directory.users.flatMap(({ contact }) => contact.email ?? [])),
    db.query.user.findFirst({ where: { id: userId }, columns: { name: true, email: true, locale: true } }).then(requireRow),
    isPhoneOnboardingEnabled(organizationId),
  ]);
  const memberIds = new Set(members.map(member => member.userId));
  const byAddress = new Map(members.map(({ userId, user }) => [user.email, userId]));
  const blocked = new Set(blocks.map(block => block.email));
  const invited = new Map(invitations.map(({ key, remindable }) => [key, remindable]));
  const admin = plain(sender.name) || plain(sender.email.split("@")[0])!;
  return directory.users.flatMap(({ user, contact }): Person[] => {
    const { slackUserId: id, email, slackRealName, slackDisplayName, slackHandle } = contact;
    const name = slackLabel(slackRealName) || slackLabel(slackDisplayName) || slackLabel(slackHandle);
    // The same two ways in which someone who writes to Waka is recognized.
    const account = email ? accounts.get(email) : undefined;
    const placeholder = placeholderEmail(slackTeamId, id);
    const member = account && memberIds.has(account.id) ? account.id : byAddress.get(placeholder);
    if (!name || (!member && (blocked.has(placeholder) || (email && blocked.has(email))))) return [];
    const locale = [account?.locale, acceptLanguageLocale(user.locale), sender.locale].find(isLocale) ?? "en";
    const { first_name, image_192, image_72 } = user.profile ?? {};
    const remindable = member ? undefined : invited.get(invitationKey(connection, id));
    const tool = toolsPage ? connectTool[locale] : undefined;
    const ask = tool?.[remindable ? "reminder" : "invitation"] ?? writeBack[locale];
    return [{
      id, name, member, image: image_192 ?? image_72 ?? null, ...(remindable && { remindable }),
      state: member ? "joined" : remindable === undefined ? "new" : "invited",
      text: (remindable ? reminder : invitation)[locale]({ name: plain(first_name) || plain(slackDisplayName) || plain(name) || id, admin, installed: connection.createdById === userId, ask }),
      start: tool?.start,
      attribution: slackAttribution({ senderName: admin, locale }),
    }];
  }).sort((a, b) => a.name.localeCompare(b.name));
}

/** Channels of this size are often a team. */
const GROUP_LEAST = 3, GROUP_MOST = 50;
const GROUPS = 8;

/** Who is in the workspace's smaller public channels: those that Waka is in first, then the larger ones. Without an answer from Slack a channel is left out. */
async function readGroups(botToken: string) {
  const list = await publicSlackChannels(botToken).catch(() => null);
  const channels = (list?.channels ?? []).filter(({ isExternal, numMembers }) => !isExternal && numMembers >= GROUP_LEAST && numMembers <= GROUP_MOST)
    .sort((a, b) => Number(b.isMember) - Number(a.isMember) || b.numMembers - a.numMembers).slice(0, GROUPS);
  const signal = AbortSignal.timeout(SLACK_VERIFICATION_MS);
  return Promise.all(channels.map(async ({ id, name }) => ({ id, name, members: await slackChannelMembers(botToken, id, signal) })));
}

export async function slackPeople(inviter: Inviter, withGroups = false): Promise<SlackPeople | { error: string }> {
  const [people, groups] = await Promise.all([readPeople(inviter), withGroups ? readGroups(inviter.connection.botToken) : null]);
  if ("error" in people) return people;
  const others = people.filter(person => person.member !== inviter.userId);
  return {
    people: others.map(({ id, name, image, state, remindable }) => ({ id, name, image, state, remindable })),
    message: others.find(person => person.state === "new")?.text ?? null,
    ...(groups && { groups: groups.flatMap(({ id, name, members }) => members ? [{ id, name, people: others.filter(person => members.has(person.id)).map(person => person.id) }] : []) }),
  };
}

/** Slack's own word that it did not send the message. After an internal error it may have. */
function refused(error: unknown) {
  const response = record(record(error)?.response);
  return response?.ok === false && !["internal_error", "fatal_error", "service_unavailable"].includes(String(response.error));
}

/**
 * Remembers the person before writing to them, so neither a second press nor an interrupted request writes twice. Only a
 * clear refusal forgets the message again.
 */
async function write(connection: Inviter["connection"], { id, name, state, text, start, attribution }: Person): Promise<"sent" | "failed" | "limited" | "already"> {
  const row = { keyPrefix: SLACK_INVITATION_PREFIX, cacheKey: invitationKey(connection, id) };
  const own = invitationOf(connection, id);
  const claim = { value: state === "new" ? INVITED : REMINDED, expiresAt: forgottenAt, updatedAt: sql`now()` };
  const [claimed] = state === "new"
    ? await db.insert(cache).values({ ...row, ...claim })
      .onConflictDoUpdate({ target: [cache.keyPrefix, cache.cacheKey], set: claim, setWhere: sql`${cache.expiresAt} <= now()` }).returning({ key: cache.cacheKey })
    : await db.update(cache).set(claim).where(and(own, remindable)).returning({ key: cache.cacheKey });
  if (!claimed) return "already";
  // Not once they asked Waka to stop.
  const claimedRow = and(own, eq(cache.value, claim.value));
  const forget = () => state === "new" ? db.delete(cache).where(claimedRow) : db.update(cache).set({ value: INVITED, updatedAt: sql`now() - interval '1 day'` }).where(claimedRow);
  const url = start && toolsLinkUrl({ orgId: connection.organizationId, slackTeamId: connection.slackTeamId, slackUserId: id, name });
  const button = url && { type: "button", action_id: SLACK_INVITATION_ACTION_ID, text: { type: "plain_text", text: start }, url, style: "primary" };
  try {
    // Posting to a user ID opens their DM with Waka.
    const send = () => postSlackChannelMessage(connection.botToken, id, attribution + "\n\n" + text, AbortSignal.timeout(SEND_MS),
      undefined, button ? [{ type: "actions", elements: [button] }] : undefined);
    await Promise.race([
      deliverFinalReply("slack", send, undefined, undefined, "rate-limit"),
      sleep(SEND_MS, undefined, { ref: false }).then(() => { throw new Error("slack_send_timeout"); }),
    ]);
    return "sent";
  } catch (error) {
    const limited = error instanceof SlackRateLimited;
    if (limited || refused(error)) await forget().catch(() => {});
    return limited ? "limited" : "failed";
  }
}

/**
 * Sends each chosen person who is still new one invitation, and whoever was invited a day ago or more one reminder. People
 * who joined, or who should not hear from Waka again yet, are left out of the answer. When Slack keeps limiting Waka or time
 * runs out, the rest count as failed and can be written to again at once.
 */
export async function inviteSlackPeople(inviter: Inviter, ids: string[], sendingMs = SENDING_MS): Promise<SlackInvitations | { error: string }> {
  const people = await readPeople(inviter);
  if ("error" in people) return people;
  const result: SlackInvitations = { sent: [], failed: [] };
  const queue = [...new Set(ids)].flatMap(id => {
    const person = people.find(person => person.id === id);
    if (!person) result.failed.push(id);
    return person && (person.state === "new" || person.remindable) ? [person] : [];
  });
  let reminded = 0;
  const stopAt = Date.now() + sendingMs;
  let limited = false;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let person = queue.shift(); person; person = queue.shift()) {
      const outcome = limited || Date.now() >= stopAt ? "failed" : await write(inviter.connection, person).catch(() => "failed" as const);
      if (outcome === "limited") limited = true;
      if (outcome === "sent" && person.remindable) reminded++;
      if (outcome !== "already") result[outcome === "sent" ? "sent" : "failed"].push(person.id);
    }
  }));
  const { sent, failed } = result;
  if (sent.length || failed.length) captureProductEvent("waka_slack_teammates_invited", { orgId: inviter.connection.organizationId, userId: inviter.userId }, {
    sent_count: sent.length, failed_count: failed.length, reminded_count: reminded,
  });
  return result;
}
