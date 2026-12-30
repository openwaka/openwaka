import { db, tables } from "@waka/db";
import { applySetCookies } from "better-auth/cookies";
import { isAPIError } from "better-auth/api";
import { and, eq, isNull, ne, sql } from "drizzle-orm";

import { isOrgAdminRole } from "../api/org-role";
import type { Locale } from "../locale";
import { TEAM_NAME_MAX } from "../team-settings";
import { getAuth } from "./auth";
import { createOrganizationRetryingSlugCollision } from "./org-slug";
import { canCreateTeam } from "./team-limit";

/** The person who approved the install, as Slack confirmed them. */
export type SlackInstaller = { email: string; name: string; timeZone: string | null };

const TEAM_LIMIT_CODES = new Set(["TEAM_LIMIT_REACHED", "USER_TEAM_LIMIT_REACHED"]);

/**
 * The account an anonymous installer may be signed in to. An unverified account could belong to someone who only typed this
 * address, and addresses that differ in case are ambiguous: neither is ever signed in to.
 */
export async function findInstallerAccount(email: string): Promise<{ id: string } | "unverified" | null> {
  const users = await db.select({ id: tables.user.id, emailVerified: tables.user.emailVerified }).from(tables.user)
    .where(sql`lower(${tables.user.email}) = ${email}`).limit(2);
  if (users.length === 0) return null;
  return users.length === 1 && users[0].emailVerified ? { id: users[0].id } : "unverified";
}

export async function isTeamAdmin(userId: string, organizationId: string): Promise<boolean> {
  const member = await db.query.member.findFirst({ where: { organizationId, userId }, columns: { role: true } });
  return isOrgAdminRole(member?.role);
}

/** Whether this account has no team while a different account, with the address Slack confirmed, has one. */
export async function hasTeamElsewhere(userId: string, email: string): Promise<boolean> {
  const { member, user } = tables;
  if (await db.query.member.findFirst({ where: { userId }, columns: { id: true } })) return false;
  const [other] = await db.select({ id: member.id }).from(member).innerJoin(user, eq(user.id, member.userId))
    .where(and(sql`lower(${user.email}) = ${email}`, ne(user.id, userId))).limit(1);
  return Boolean(other);
}

/** The one team this account administers that has no Slack workspace yet. With several, the installer did not say which, so none. */
export async function soleTeamWithoutSlack(userId: string): Promise<string | null> {
  const teams = await db.select({ id: tables.member.organizationId, role: tables.member.role }).from(tables.member)
    .leftJoin(tables.slackConnection, eq(tables.slackConnection.organizationId, tables.member.organizationId))
    .where(and(eq(tables.member.userId, userId), isNull(tables.slackConnection.id)));
  const managed = teams.filter(({ role }) => isOrgAdminRole(role));
  return managed.length === 1 ? managed[0].id : null;
}

/** Check before creating an account, so a deployment that already hosts its one team leaves no account without a team. */
export async function installerCanCreateTeam(userId: string | null): Promise<boolean> {
  // A new account administers no team yet, so only the one-team deployment limit can stop it.
  // The callback checks the verified installer's early access before reaching this capacity check.
  if (!userId) return process.env.WAKA_MULTI_TEAM === "1" || await db.$count(tables.organization) === 0;
  return canCreateTeam(userId);
}

export type InstallerSession = {
  userId: string;
  /** `Set-Cookie` values for the browser. Send them only once Slack is connected. */
  cookies: string[];
  /** The browser's request headers with those cookies applied, for further auth calls in the same request. */
  headers: Headers;
  /** End a session this install opened. The browser's earlier session stays. */
  revoke: () => Promise<void>;
};

export async function signInInstaller(
  request: Request,
  account: { userId: string; signedInAt?: Date } | (SlackInstaller & { locale: Locale | null }),
  organizationId?: string,
): Promise<InstallerSession> {
  const auth = await getAuth();
  const { headers: responseHeaders, response } = await auth.api.signInSlackInstaller({
    headers: request.headers,
    body: { provider: "slack", account, organizationId },
    returnHeaders: true,
  });
  const cookies = responseHeaders.getSetCookie();
  const headers = new Headers(request.headers);
  if (cookies.length > 0) applySetCookies(headers, cookies);
  return {
    userId: response.userId,
    cookies,
    headers,
    revoke: async () => {
      if (response.newSessionToken) await (await auth.$context).internalAdapter.deleteSession(response.newSessionToken);
    },
  };
}

/** Create a team named after the Slack workspace and make it the session's active team, as the console does. */
export async function createInstallerTeam(
  session: InstallerSession, workspaceName: string, timeZone: string | null,
): Promise<string | "team_limit" | "early_access_required"> {
  const auth = await getAuth();
  const name = Array.from(workspaceName.replace(/\s+/g, " ").trim()).slice(0, TEAM_NAME_MAX).join("").trim() || "Default";
  const created = await createOrganizationRetryingSlugCollision(async (slug) => {
    try {
      const { headers, response } = await auth.api.createOrganization({
        headers: session.headers,
        body: { name, slug, ...(timeZone ? { timeZone } : {}) },
        returnHeaders: true,
      });
      session.cookies.push(...headers.getSetCookie());
      return { error: null, id: response.id };
    } catch (error) {
      if (!isAPIError(error)) throw error;
      return { error: error.body ?? {}, id: null };
    }
  }, name);
  if (created.id) return created.id;
  const code = (created.error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && TEAM_LIMIT_CODES.has(code)) return "team_limit";
  if (code === "EARLY_ACCESS_REQUIRED") return "early_access_required";
  throw new Error("Slack installer team was not created");
}
