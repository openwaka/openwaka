import { db, requireRow, SLACK_INVITATION_PREFIX, tables } from "@waka/db";
import type { SlackInvitations, SlackPeople, SlackPerson } from "@waka/protocol/api";
import { and, eq, sql } from "drizzle-orm";
import { setTimeout as sleep } from "node:timers/promises";

import { deliverFinalReply, SlackRateLimited } from "../../agent/lib/final-reply";
import { slackAttribution, slackLabel } from "../../agent/lib/slack-attribution";
import { MAX_VERIFICATION_PAGES } from "../../agent/lib/slack-channel-meta";
import { postSlackChannelMessage } from "../../agent/lib/slack-external-review";
import { placeholderEmail } from "../../agent/lib/slack-member";
import { accountsByEmail, readSlackDirectory } from "../../agent/lib/team-directory";
import { record } from "../../agent/lib/tool-support";
import { captureProductEvent } from "../analytics/product-server";
import { acceptLanguageLocale, isLocale, type Locale } from "../locale";
import type { slackConnectionForTeam } from "../slack-connection";

/** An admin, and the Slack workspace of their team. */
type Inviter = { userId: string; connection: NonNullable<Awaited<ReturnType<typeof slackConnectionForTeam>>> };
/** `member` is the person's Waka user ID once they are on the team. `text` is what Waka would write to them. */
type Person = SlackPerson & { member?: string; text: string; attribution: string };

const DIRECTORY_MS = 12_000;
/** After this no further message starts. With the directory and the last messages it stays below the route's `maxDuration`. */
const SENDING_MS = 35_000;
const SEND_MS = 8_000;
const AT_ONCE = 3;

type Names = { name: string; admin: string; installed: boolean };
const invitation: Record<Locale, (names: Names) => string> = {
  en: ({ name, admin, installed }) => `Hi ${name}, I'm Waka, your team's AI assistant. ${admin} ${installed ? "added me to your Slack" : "asked me to write to you"}. Ask me a question or give me something to do, right here in this chat.`,
  zh: ({ name, admin, installed }) => `${name} 你好，我是 Waka，你们团队的 AI 助手。${admin} ${installed ? "把我加进了你们的 Slack" : "让我来联系你"}。想问什么，或者有什么事要我做，直接在这里发给我就行。`,
  "pt-BR": ({ name, admin, installed }) => `Olá, ${name}. Sou a Waka, a assistente de IA da sua equipe. ${admin} ${installed ? "me adicionou ao Slack de vocês" : "me pediu para falar com você"}. Faça uma pergunta ou me passe uma tarefa aqui mesmo, nesta conversa.`,
  de: ({ name, admin, installed }) => `Hallo ${name}, ich bin Waka, der KI-Assistent Ihres Teams. ${admin} hat mich ${installed ? "zu Ihrem Slack hinzugefügt" : "gebeten, Ihnen zu schreiben"}. Stellen Sie mir eine Frage oder geben Sie mir eine Aufgabe, direkt hier in diesem Chat.`,
};

/** A name as plain text, so that nothing in it becomes a link, a mention or formatting. */
function plain(value: unknown) {
  return typeof value === "string" ? slackLabel(value)?.replace(/[\\`*~@[\]]/g, "").replace(/(?:_|:\/\/|\s)+/g, " ").trim() : undefined;
}

const cache = tables.chatStateCache;
const invitationKey = (connection: Inviter["connection"], slackUserId: string) =>
  [connection.organizationId, connection.slackTeamId, slackUserId].join(":");

/** The workspace's full members with what they mean for the team. Whoever was removed from the team or left it is not among them. */
async function readPeople({ userId, connection }: Inviter): Promise<Person[] | { error: "slack_missing_scope" | "slack_unavailable" }> {
  const { organizationId, slackTeamId, botToken } = connection;
  const directory = await readSlackDirectory(botToken, slackTeamId, AbortSignal.timeout(DIRECTORY_MS), MAX_VERIFICATION_PAGES, { include_locale: true })
    .catch(() => ({ users: undefined, error: undefined }));
  if (!directory.users) return { error: directory.error === "missing_scope" ? "slack_missing_scope" : "slack_unavailable" };
  const [members, blocks, invitations, accounts, sender] = await Promise.all([
    db.query.member.findMany({ where: { organizationId }, columns: { userId: true }, with: { user: { columns: { email: true } } } }),
    db.query.slackAutoJoinBlock.findMany({ where: { organizationId }, columns: { email: true } }),
    db.select({ key: cache.cacheKey }).from(cache).where(and(eq(cache.keyPrefix, SLACK_INVITATION_PREFIX),
      sql`starts_with(${cache.cacheKey}, ${invitationKey(connection, "")})`, sql`${cache.expiresAt} > now()`)),
    accountsByEmail(directory.users.flatMap(({ contact }) => contact.email ?? [])),
    db.query.user.findFirst({ where: { id: userId }, columns: { name: true, email: true, locale: true } }).then(requireRow),
  ]);
  const memberIds = new Set(members.map(member => member.userId));
  const byAddress = new Map(members.map(({ userId, user }) => [user.email, userId]));
  const blocked = new Set(blocks.map(block => block.email));
  const invited = new Set(invitations.map(({ key }) => key));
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
    return [{
      id, name, member, image: image_192 ?? image_72 ?? null,
      state: member ? "joined" : invited.has(invitationKey(connection, id)) ? "invited" : "new",
      text: invitation[locale]({ name: plain(first_name) || plain(slackDisplayName) || plain(name) || id, admin, installed: connection.createdById === userId }),
      attribution: slackAttribution({ senderName: admin, locale }),
    }];
  }).sort((a, b) => a.name.localeCompare(b.name));
}

export async function slackPeople(inviter: Inviter): Promise<SlackPeople | { error: string }> {
  const people = await readPeople(inviter);
  if ("error" in people) return people;
  const others = people.filter(person => person.member !== inviter.userId);
  return {
    people: others.map(({ id, name, image, state }) => ({ id, name, image, state })),
    message: others.find(person => person.state === "new")?.text ?? null,
  };
}

/** Slack's own word that it did not send the message. After an internal error it may have. */
function refused(error: unknown) {
  const response = record(record(error)?.response);
  return response?.ok === false && !["internal_error", "fatal_error", "service_unavailable"].includes(String(response.error));
}

/**
 * Remembers the person before writing to them, so neither a second press nor an interrupted request writes twice. Only a
 * clear refusal forgets them again.
 */
async function invite(connection: Inviter["connection"], { id, text, attribution }: Person): Promise<"sent" | "failed" | "limited" | "already"> {
  const row = { keyPrefix: SLACK_INVITATION_PREFIX, cacheKey: invitationKey(connection, id) };
  const expiresAt = sql`now() + interval '7 days'`;
  const [claimed] = await db.insert(cache).values({ ...row, value: "1", expiresAt })
    .onConflictDoUpdate({ target: [cache.keyPrefix, cache.cacheKey], set: { expiresAt, updatedAt: sql`now()` }, setWhere: sql`${cache.expiresAt} <= now()` })
    .returning({ key: cache.cacheKey });
  if (!claimed) return "already";
  try {
    // Posting to a user ID opens their DM with Waka.
    const send = () => postSlackChannelMessage(connection.botToken, id, attribution + "\n\n" + text, AbortSignal.timeout(SEND_MS));
    await Promise.race([
      deliverFinalReply("slack", send, undefined, undefined, "rate-limit"),
      sleep(SEND_MS, undefined, { ref: false }).then(() => { throw new Error("slack_send_timeout"); }),
    ]);
    return "sent";
  } catch (error) {
    const limited = error instanceof SlackRateLimited;
    if (limited || refused(error)) await db.delete(cache).where(and(eq(cache.keyPrefix, row.keyPrefix), eq(cache.cacheKey, row.cacheKey))).catch(() => {});
    return limited ? "limited" : "failed";
  }
}

/**
 * Sends each chosen person who is still new one message. People who joined or were invited before are left out of the
 * answer. When Slack keeps limiting Waka or time runs out, the rest count as failed and can be invited again at once.
 */
export async function inviteSlackPeople(inviter: Inviter, ids: string[], sendingMs = SENDING_MS): Promise<SlackInvitations | { error: string }> {
  const people = await readPeople(inviter);
  if ("error" in people) return people;
  const result: SlackInvitations = { sent: [], failed: [] };
  const queue = [...new Set(ids)].flatMap(id => {
    const person = people.find(person => person.id === id);
    if (!person) result.failed.push(id);
    return person?.state === "new" ? [person] : [];
  });
  const stopAt = Date.now() + sendingMs;
  let limited = false;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let person = queue.shift(); person; person = queue.shift()) {
      const outcome = limited || Date.now() >= stopAt ? "failed" : await invite(inviter.connection, person).catch(() => "failed" as const);
      if (outcome === "limited") limited = true;
      if (outcome !== "already") result[outcome === "sent" ? "sent" : "failed"].push(person.id);
    }
  }));
  const { sent, failed } = result;
  if (sent.length || failed.length) captureProductEvent("waka_slack_teammates_invited", { orgId: inviter.connection.organizationId, userId: inviter.userId }, {
    sent_count: sent.length, failed_count: failed.length,
  });
  return result;
}
