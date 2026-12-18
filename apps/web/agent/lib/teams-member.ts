import { createHash, randomUUID } from "node:crypto";
import { db, requireRow, tables, type TeamsThread } from "@waka/db";
import { eq } from "drizzle-orm";

import { isPlaceholderEmail } from "../../lib/auth/placeholder-email";
import type { TeamsConnection } from "../../lib/teams-connection";
import { callTeamsConnectorApi } from "./teams-connector";

export type TeamsProfile = {
  id: string; tenantId?: string; role?: string; userRole?: string; name?: string; email?: string; userPrincipalName?: string; aadObjectId?: string;
};
const profiles = new Map<string, { profile: TeamsProfile; expires: number; installation: string }>();
export const teamsMembersPath = (id: string) => `/v3/conversations/${encodeURIComponent(id)}/members`;

export function validTeamsProfile(value: unknown): value is TeamsProfile & { tenantId: string } {
  if (!value || typeof value !== "object") return false;
  const profile = value as TeamsProfile;
  return typeof profile.id === "string" && !!profile.id.trim() &&
    typeof profile.tenantId === "string" && !!profile.tenantId.trim() &&
    [profile.role, profile.userRole, profile.email, profile.userPrincipalName, profile.name, profile.aadObjectId]
      .every(value => value == null || typeof value === "string");
}

export function isGuest(profile: TeamsProfile) {
  const roles = [profile.userRole, profile.role].map(value => value?.trim().toLowerCase());
  return /#ext#/i.test(profile.userPrincipalName ?? "") || roles.includes("guest") || roles.includes("anonymous");
}

async function teamsProfile(connection: TeamsConnection, ref: TeamsThread, fresh = false) {
  if (ref.connectionId !== connection.id || ref.tenantId !== connection.teamsTenantId ||
      !ref.userId.trim() || ref.userId === connection.botId) return null;
  const key = JSON.stringify([ref.tenantId, ref.userId]);
  const cached = profiles.get(key);
  if (!fresh && cached?.installation === connection.id && cached.expires > Date.now() &&
      (!ref.aadObjectId || !cached.profile.aadObjectId || ref.aadObjectId === cached.profile.aadObjectId)) return cached.profile;
  const profile = await callTeamsConnectorApi(connection.serviceUrl, ref.conversationId,
    teamsMembersPath(ref.conversationId) + "/" + encodeURIComponent(ref.userId)).catch(() => null);
  profiles.delete(key);
  if (!validTeamsProfile(profile) || profile.id !== ref.userId || profile.role?.toLowerCase() === "bot" ||
      (profile.aadObjectId && ref.aadObjectId && profile.aadObjectId !== ref.aadObjectId)) return null;
  if (profiles.size >= 1000) profiles.delete(profiles.keys().next().value!);
  profiles.set(key, { profile, installation: connection.id, expires: Date.now() + 300_000 });
  return profile;
}

export async function resolveTeamsMember(connection: TeamsConnection, ref: TeamsThread, create = true, fresh = false) {
  const profile = await teamsProfile(connection, ref, fresh);
  if (!profile) return null;
  const { organizationId: orgId, teamsTenantId } = connection;
  const guest = isGuest(profile);
  const external = profile.tenantId !== teamsTenantId;
  const address = profile.email?.toLowerCase().trim();
  const columns = { id: true, userId: true } as const;
  if (address && !isPlaceholderEmail(address)) {
    const matches = await db.query.member.findMany({
      where: { organizationId: orgId, user: { emailVerified: true, email: { ilike: address.replace(/[\\%_]/g, "\\$&") } } },
      columns, limit: 2,
    });
    if (matches.length === 1) return { orgId, userId: matches[0].userId, memberId: matches[0].id, guest, external };
    if (matches.length > 1) return null;
  }
  if (guest || external) return null;
  const email = createHash("sha256").update(JSON.stringify([teamsTenantId, ref.userId])).digest("hex") + "@teams.invalid";
  const found = await db.transaction(async tx => {
    const where = { organizationId: orgId, teamsTenantId, teamsUserId: ref.userId };
    if (await tx.query.teamsAutoJoinBlock.findFirst({ where })) return;
    // The existing membership hooks also cover people removed before their first Teams message.
    if (await tx.query.slackAutoJoinBlock.findFirst({ where: { organizationId: orgId, email: { in: address ? [address, email] : [email] } } })) return;
    const find = () => tx.query.member.findFirst({ where: { organizationId: orgId, user: { email } }, columns });
    const existing = await find();
    if (existing || !create) return existing;
    const [installed] = await tx.select({ id: tables.teamsConnection.id }).from(tables.teamsConnection)
      .where(eq(tables.teamsConnection.id, connection.id)).for("share");
    if (!installed) return;
    await tx.insert(tables.user).values({ id: randomUUID(), email, emailVerified: false, name: profile.name?.trim() || "Teams user" })
      .onConflictDoNothing({ target: tables.user.email });
    const user = await tx.query.user.findFirst({ where: { email }, columns: { id: true } }).then(requireRow);
    await tx.insert(tables.member).values({ id: randomUUID(), organizationId: orgId, userId: user.id, role: "member" })
      .onConflictDoNothing();
    return find();
  });
  return found ? { orgId, userId: found.userId, memberId: found.id, guest, external } : null;
}
