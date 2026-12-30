import { db, tables } from "@waka/db";
import { and, eq, inArray, sql } from "drizzle-orm";

import { isOrgAdminRole } from "../../lib/api/org-role";
import { isPlaceholderEmail, isSlackPlaceholderEmail } from "../../lib/auth/placeholder-email";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { slackChannelMembers } from "./slack-channel-meta";
import { buildSlackMentionLookup } from "./slack-markdown";
import { placeholderEmail, slackProfile, type SlackUser } from "./slack-member";
import { requestSlack } from "./slack-webhook";
import { record } from "./tool-support";

export type SlackContact = {
  slackUserId: string;
  slackDisplayName?: string;
  slackRealName?: string;
  slackHandle?: string;
  email?: string;
};
type Contact = Partial<SlackContact> & {
  name: string;
  source: "team_member" | "slack_workspace";
  role?: "admin" | "member";
  inWorkspace?: true;
};
type Directory =
  | { teamId: string; users: SlackContact[]; status: "ok" | "truncated" }
  | { users: []; status: "not_connected" | "unavailable" };

const cache = new Map<string, { directory: Directory; expiresAt: number }>();
const TTL_MS = 5 * 60_000;
const MAX_WORKSPACES = 200;
const PAGE_SIZE = 200;
const MAX_PAGES = 5;

function text(value: unknown) {
  if (typeof value !== "string") return;
  const trimmed = value.trim();
  if (trimmed && !isPlaceholderEmail(trimmed)) return trimmed;
}

async function slackDirectory(orgId: string, signal: AbortSignal, teamId?: string): Promise<Directory> {
  const slackTeamId = teamId ?? (await db.query.slackConnection.findFirst({
    where: { organizationId: orgId }, columns: { slackTeamId: true },
  }))?.slackTeamId;
  if (!slackTeamId) return { users: [], status: "not_connected" };
  const connection = await slackConnectionForTeam(slackTeamId, true);
  if (connection?.organizationId !== orgId) return { users: [], status: "unavailable" };
  const { botToken, botTokenSealed } = connection;
  const key = JSON.stringify([slackTeamId, botTokenSealed]);
  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.directory;

  const directory = await fetchSlackDirectory(botToken, slackTeamId, signal);
  if (directory.status === "unavailable") return directory;
  cache.delete(key);
  if (cache.size >= MAX_WORKSPACES) cache.delete(cache.keys().next().value!);
  cache.set(key, { directory, expiresAt: Date.now() + TTL_MS });
  return directory;
}

export async function slackMentionLookup(orgId: string, teamId: string) {
  const directory = await slackDirectory(orgId, AbortSignal.timeout(2_000), teamId).catch(() => undefined);
  // An unseen page could contain another member with the same name.
  if (directory?.status === "ok") return buildSlackMentionLookup(directory.users);
}

/** Mention lookup for a verified Slack Connect channel, limited to internal full members currently in that channel. */
export async function slackChannelMentionLookup(orgId: string, teamId: string, channelId: string) {
  if (!/^[CG][A-Z0-9]+$/.test(channelId)) return;
  const signal = AbortSignal.timeout(2_000);
  const connection = await slackConnectionForTeam(teamId, true).catch(() => null);
  if (connection?.organizationId !== orgId) return;
  const [directory, members] = await Promise.all([
    slackDirectory(orgId, signal, teamId).catch(() => undefined),
    slackChannelMembers(connection.botToken, channelId, signal).catch(() => null),
  ]);
  // Require both a complete workspace directory and a complete channel roster so non-members and namesakes fail closed.
  if (directory?.status !== "ok" || !members) return;
  return buildSlackMentionLookup(directory.users.filter((user) => members.has(user.slackUserId)));
}

export function slackContact(user: SlackUser | undefined, userId: string, teamId: string): SlackContact | undefined {
  const profile = slackProfile(user, userId, teamId);
  if (!user || !userId || userId === "USLACKBOT" || !profile?.internalMember) return;
  return {
    slackUserId: userId, email: text(profile.email),
    slackDisplayName: text(user.profile?.display_name),
    slackRealName: text(user.profile?.real_name) ?? text(user.real_name),
    slackHandle: text(user.name),
  };
}

/** The workspace's full members with everything Slack says about them, or Slack's error. `fields` adds request fields. */
export async function readSlackDirectory(
  botToken: string, slackTeamId: string, signal: AbortSignal, maxPages = MAX_PAGES, fields: Record<string, unknown> = {},
): Promise<{ users: { user: SlackUser; contact: SlackContact }[]; truncated: boolean } | { users?: undefined; error: unknown }> {
  const users = new Map<string, { user: SlackUser; contact: SlackContact }>();
  let cursor = "";
  let truncated = false;
  for (let index = 0; index < maxPages; index++) {
    const page = await requestSlack({ botToken, signal }, "users.list", { ...fields, team_id: slackTeamId, limit: PAGE_SIZE, cursor });
    if (!page.ok || !Array.isArray(page.members)) return { error: page.error };
    for (const user of page.members.slice(0, PAGE_SIZE) as SlackUser[]) {
      if (typeof user?.id !== "string") continue;
      const contact = slackContact(user, user.id, slackTeamId);
      if (contact) users.set(user.id, { user, contact });
    }
    const next = record(page.response_metadata)?.next_cursor ?? "";
    if (typeof next !== "string") return { error: undefined };
    truncated = !!next || page.has_more === true || page.members.length > PAGE_SIZE;
    if (!next || next === cursor || page.members.length > PAGE_SIZE) break;
    cursor = next;
  }
  return { users: [...users.values()], truncated };
}

// DM approval needs fresh names and a complete result to rule out ambiguous recipients.
export async function fetchSlackDirectory(botToken: string, slackTeamId: string, signal: AbortSignal): Promise<Directory> {
  const directory = await readSlackDirectory(botToken, slackTeamId, signal);
  if (!directory.users) return { users: [], status: "unavailable" };
  return { teamId: slackTeamId, users: directory.users.map(({ contact }) => contact), status: directory.truncated ? "truncated" : "ok" };
}

// Like Slack sender resolution, accept a verified address only when it identifies one account across Waka.
export async function accountsByEmail(addresses: string[]) {
  const email = sql<string>`lower(${tables.user.email})`;
  const rows = addresses.length ? await db.select({ email, id: sql<string>`min(${tables.user.id})`, locale: sql<string | null>`min(${tables.user.locale})` })
    .from(tables.user).where(and(eq(tables.user.emailVerified, true), inArray(email, addresses)))
    .groupBy(email).having(sql`count(*) = 1`) : [];
  return new Map(rows.map(({ email, ...account }) => [email, account]));
}

export async function teamDirectory(orgId: string, input: { query?: string; limit?: number }, signal: AbortSignal) {
  const [rows, directory] = await Promise.all([
    db.query.member.findMany({
      where: { organizationId: orgId }, columns: { role: true }, orderBy: { id: "asc" },
      with: { user: { columns: { name: true, email: true, emailVerified: true } } },
    }),
    slackDirectory(orgId, signal).catch((): Directory => {
      signal?.throwIfAborted();
      return { users: [], status: "unavailable" };
    }),
  ]);

  const byEmail = new Map<string, Contact>();
  const contacts = rows.map(({ role, user }): Contact => {
    const email = text(user.email);
    const contact: Contact = {
      source: "team_member", name: text(user.name) ?? "Team member", role: isOrgAdminRole(role) ? "admin" : "member",
      ...(email && { email }),
    };
    if ((email && user.emailVerified) || isSlackPlaceholderEmail(user.email)) byEmail.set(user.email.toLowerCase(), contact);
    return contact;
  });
  if ("teamId" in directory) {
    const unique = await accountsByEmail(directory.users.flatMap(({ email }) => email && byEmail.has(email) ? [email] : []));
    for (const { email, ...slack } of directory.users) {
      const member = email && unique.has(email) ? byEmail.get(email) : byEmail.get(placeholderEmail(directory.teamId, slack.slackUserId));
      if (member && !member.slackUserId) {
        Object.assign(member, slack, { inWorkspace: true }, !member.email && email ? { email } : {});
      } else {
        contacts.push({
          source: "slack_workspace", inWorkspace: true, ...slack, ...(email && { email }),
          name: slack.slackRealName ?? slack.slackDisplayName ?? slack.slackHandle ?? slack.slackUserId,
        });
      }
    }
  }

  const query = input.query?.toLowerCase();
  const matches = query ? contacts.filter(person => [
    person.name, person.email, person.slackDisplayName, person.slackRealName, person.slackUserId,
    person.slackHandle && "@" + person.slackHandle,
  ].some(value => value?.toLowerCase().includes(query))) : contacts;
  matches.sort((a, b) => a.source === b.source
    ? a.name.localeCompare(b.name) || (a.slackUserId ?? "").localeCompare(b.slackUserId ?? "")
    : a.source === "team_member" ? -1 : 1);
  const members = matches.slice(0, input.limit ?? 50);
  return { members, totalMatched: matches.length, truncated: members.length < matches.length, slackDirectory: directory.status };
}
