import { createHash, randomUUID } from "node:crypto";
import { db, requireRow, tables, transaction } from "@waka/db";
import { eq, sql } from "drizzle-orm";
import type { TeamsHandle, TeamsMessageActivity } from "eve/channels/teams";
import { z } from "zod";

import { isPlaceholderEmail } from "../../lib/auth/placeholder-email";
import { isLocale } from "../../lib/locale";
import { teamsEnabled } from "../../lib/teams-config";
import { followsTeamsThread, rememberTeamsMessage, teamsChannelContext } from "./teams-history";

const profile = z.object({
  id: z.string().min(1), tenantId: z.string().min(1), aadObjectId: z.string().min(1),
  role: z.string().nullish(), userRole: z.string().nullish(), name: z.string().nullish(),
  email: z.string().nullish(), userPrincipalName: z.string().nullish(),
});
type Profile = z.infer<typeof profile>;

const refusal = {
  en: "I can’t verify access to this team. Please ask a team admin.",
  zh: "我无法确认你有权使用这个团队，请联系团队管理员。",
  "pt-BR": "Não consegui confirmar seu acesso à equipe. Fale com um administrador.",
  de: "Ich konnte Ihren Teamzugriff nicht bestätigen. Wenden Sie sich an einen Teamadministrator.",
};

function internal(person: Profile, tenant: string) {
  const role = person.userRole?.trim().toLowerCase();
  return person.tenantId === tenant && person.role?.toLowerCase() !== "bot" &&
    !/^(guest|anonymous|external)$/i.test(person.role?.trim() ?? "") &&
    (role === "user" || role === "member" || role === "owner" || role === "admin" ||
      (!role && !!person.userPrincipalName?.trim())) &&
    !/#ext#/i.test(person.userPrincipalName ?? "");
}

async function readMembers(target: TeamsHandle, room: string, suffix = "") {
  // Eve's public method requires a body argument, but Connector GET must omit it.
  const path = "/v3/conversations/" + encodeURIComponent(room) + "/members" + suffix;
  const response = await target.request(path, undefined!, { method: "GET" });
  return response.ok ? response.body : null;
}

/** A room is eligible only when every human in its current roster is verifiably internal. */
export async function teamsRoster(target: TeamsHandle, room: string, tenant: string, botId: string) {
  const roster = await readMembers(target, room);
  if (!Array.isArray(roster)) return null;
  const humans = z.array(profile).safeParse(roster.filter(person => person?.id !== botId));
  return humans.success && humans.data.every(person => internal(person, tenant)) ? humans.data : null;
}

export async function teamsSender(activity: Pick<TeamsMessageActivity, "conversation" | "scope" | "from" | "recipient">, target: TeamsHandle, tenant: string) {
  const room = activity.conversation.id.split(";messageid=")[0];
  if (!room || !activity.from.aadObjectId) return null;
  const result = profile.safeParse(await readMembers(target, room, "/" + encodeURIComponent(activity.from.id)));
  if (!result.success || result.data.id !== activity.from.id || result.data.aadObjectId !== activity.from.aadObjectId ||
      !internal(result.data, tenant)) return null;
  if (activity.scope !== "personal") {
    const humans = await teamsRoster(target, room, tenant, activity.recipient.id);
    if (!humans?.some(person => person.id === activity.from.id)) return null;
  }
  return result.data;
}

export function teamsProfileMatchesUser(person: Profile, user: { email: string; emailVerified: boolean }) {
  const email = person.email?.trim().toLowerCase();
  return user.email === directoryEmail(person.tenantId, person.aadObjectId) ||
    (user.emailVerified && !!email && user.email.toLowerCase() === email && email === person.userPrincipalName?.trim().toLowerCase());
}

export async function currentTeamsSender(
  activity: Parameters<typeof teamsSender>[0], target: TeamsHandle,
  id: { teamsTenantId: string; userId: string },
) {
  const person = await teamsSender(activity, target, id.teamsTenantId).catch(() => null);
  if (!person) return false;
  const user = await db.query.user.findFirst({ where: { id: id.userId }, columns: { email: true, emailVerified: true } });
  return !!user && teamsProfileMatchesUser(person, user);
}

function directoryEmail(tenant: string, directoryId: string) {
  return createHash("sha256").update(JSON.stringify([tenant, directoryId])).digest("hex") + "@teams.invalid";
}

async function resolveMember(link: typeof tables.teamsConnection.$inferSelect, person: Profile, botId: string, serviceUrl: string, enroll: boolean) {
  const { organizationId, teamsTenantId } = link;
  const placeholder = directoryEmail(teamsTenantId, person.aadObjectId);
  const email = person.email?.trim().toLowerCase();
  const upn = person.userPrincipalName?.trim().toLowerCase();
  if (isPlaceholderEmail(email) || isPlaceholderEmail(upn)) return null;

  return transaction(async tx => {
    const c = tables.teamsConnection;
    const [current] = await tx.select().from(c).where(eq(c.id, link.id)).for("update");
    if (!current || (current.botId && current.botId !== botId)) return null;

    const blocked = await tx.query.slackAutoJoinBlock.findMany({
      where: { organizationId, email: { in: [placeholder, ...(email ? [email] : []), ...(upn ? [upn] : [])] } },
      columns: { email: true },
    });
    if (blocked.some(entry => entry.email !== placeholder)) return null;
    const admitted = async (member: { id: string; userId: string }) => {
      if (current.serviceUrl !== serviceUrl || current.botId !== botId) {
        await tx.update(c).set({ botId, serviceUrl }).where(eq(c.id, link.id));
      }
      return member;
    };

    const columns = { id: true, userId: true } as const;
    // Never promote an unverified or alternate contact address to a console identity.
    if (email && upn === email) {
      const matches = await tx.query.member.findMany({
        where: { organizationId, user: { emailVerified: true, email: { ilike: email.replace(/[\\%_]/g, "\\$&") } } },
        columns, limit: 2,
      });
      if (matches.length > 1) return null;
      if (matches.length === 1) {
        // Once an Entra identity has a console membership, never auto-create a second
        // one after removal or a profile rename. Explicit readmission still matches above.
        if (!blocked.length) await tx.insert(tables.slackAutoJoinBlock)
          .values({ organizationId, email: placeholder }).onConflictDoNothing();
        return admitted(matches[0]!);
      }
    }
    if (blocked.length) return null;
    const existing = await tx.query.member.findFirst({ where: { organizationId, user: { email: placeholder } }, columns });
    if (existing) return admitted(existing);
    if (!enroll) return null;
    await tx.insert(tables.user).values({
      id: randomUUID(), email: placeholder, emailVerified: false, name: person.name?.trim() || "Teams user",
    }).onConflictDoNothing({ target: tables.user.email });
    const user = await tx.query.user.findFirst({ where: { email: placeholder }, columns: { id: true } }).then(requireRow);
    const [member] = await tx.insert(tables.member).values({
      id: randomUUID(), userId: user.id, organizationId, role: "member",
    }).returning({ id: tables.member.id, userId: tables.member.userId });
    return admitted(requireRow(member));
  });
}

async function shouldRefuse(connectionId: string, activity: TeamsMessageActivity) {
  // Limit public notices per room, even if each mention starts a fresh thread.
  const room = activity.conversation.id.split(";messageid=")[0];
  const key = createHash("sha256").update(JSON.stringify([connectionId, room,
    activity.scope === "personal" ? activity.id : null])).digest("hex");
  const cache = tables.chatStateCache;
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = 'openwaka:teams-refusal' AND expires_at <= now()`);
  const expiresAt = sql`now() + interval '10 minutes'`;
  const [claimed] = await db.insert(cache).values({
    keyPrefix: "openwaka:teams-refusal", cacheKey: key, value: "1", expiresAt,
  }).onConflictDoUpdate({
    target: [cache.keyPrefix, cache.cacheKey], set: { expiresAt }, setWhere: sql`${cache.expiresAt} <= now()`,
  }).returning({ key: cache.cacheKey });
  return !!claimed;
}

/** Called only after the Teams adapter has verified the webhook and the service URL. */
export async function admitTeamsMessage(activity: TeamsMessageActivity, target: TeamsHandle, refuse: (text: string) => Promise<unknown>) {
  if (!activity.tenantId) return null;
  const link = await db.query.teamsConnection.findFirst({ where: { teamsTenantId: activity.tenantId } });
  if (!link || !await teamsEnabled(link.organizationId) || (link.botId && link.botId !== activity.recipient.id)) return null;
  const follow = activity.scope !== "personal" && !activity.isBotMentioned;
  const timestamp = typeof activity.raw.timestamp === "string" ? Date.parse(activity.raw.timestamp) : Date.now();
  // A delayed delivery from an earlier installation cannot provide context or start a follow-up.
  if (follow && (!Number.isFinite(timestamp) || timestamp < link.createdAt.getTime())) return null;
  const room = { orgId: link.organizationId, connectionId: link.id, room: activity.conversation.id.split(";messageid=")[0]! };
  const root = activity.scope === "channel" ? target.replyToActivityId : "";
  const topLevel = activity.scope === "channel" && root === activity.id && !activity.replyToId;
  // Unaddressed top-level posts supply background only. Other messages outside
  // an active thread need neither a directory lookup nor a membership write.
  if (follow && !topLevel && (root == null || !await followsTeamsThread(room, root))) return null;
  const person = await teamsSender(activity, target, link.teamsTenantId).catch(() => null);
  const remember = () => rememberTeamsMessage(room, { id: activity.id, text: activity.text, timestamp })
    .catch(() => console.warn("Could not cache Teams channel context"));
  if (follow && topLevel) {
    if (person) await remember();
    return null;
  }
  const member = person && await resolveMember(link, person, activity.recipient.id, activity.serviceUrl, !follow);
  if (!member) {
    if (!follow && await shouldRefuse(link.id, activity)) {
      const team = await db.query.organization.findFirst({ where: { id: link.organizationId }, columns: { replyLanguage: true } });
      if (team) await refuse(refusal[isLocale(team.replyLanguage) ? team.replyLanguage : "en"]);
    }
    return null;
  }
  let context: string | undefined;
  if (topLevel && timestamp >= link.createdAt.getTime()) {
    context = await teamsChannelContext(room, timestamp, activity.id).catch(() => undefined);
    await remember();
  }
  return {
    context, memberId: member.id, connectionId: link.id,
    auth: {
      authenticator: "waka-teams", principalType: "user" as const, principalId: member.userId,
      attributes: {
        orgId: link.organizationId, userId: member.userId, memberId: member.id,
        teamsTenantId: link.teamsTenantId, teamsAadObjectId: person.aadObjectId,
        teamsConversationId: activity.conversation.id, teamsConversationType: activity.scope,
        teamsReplyToId: target.replyToActivityId ?? "",
      },
    },
  };
}
