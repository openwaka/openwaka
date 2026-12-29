import { db, tables } from "@waka/db";
import { and, asc, desc, eq, sql } from "drizzle-orm";

import { emailEnabledForOrg } from "../../lib/email-channel-config";
import { emailLocale } from "../../lib/locale";
import { memberAuth } from "./whatsapp-auth";

const { user, member, organization, session, chatStateCache: cache } = tables;
const keyPrefix = "openwaka:email-org";
const preference = (id: string) => and(eq(cache.keyPrefix, keyPrefix), eq(cache.cacheKey, id));

export async function readDefaultEmailOrg(userId: string) {
  const [row] = await db.select({ value: cache.value }).from(cache).where(preference(userId));
  return row?.value ?? null;
}

export async function saveDefaultEmailOrg(userId: string, orgId: string) {
  await db.insert(cache).values({ keyPrefix, cacheKey: userId, value: orgId })
    .onConflictDoUpdate({ target: [cache.keyPrefix, cache.cacheKey], set: { value: orgId, expiresAt: null, updatedAt: new Date() } });
}

export async function deleteDefaultEmailOrg(userId: string) {
  await db.delete(cache).where(preference(userId));
}

type Env = Record<string, string | undefined>;

export async function listEmailMemberOrgs(userId: string, env: Env = process.env) {
  const rows = await db.select({ orgId: organization.id, orgName: organization.name, memberId: member.id })
    .from(member).innerJoin(organization, eq(member.organizationId, organization.id))
    .where(eq(member.userId, userId)).orderBy(asc(member.createdAt), asc(member.id));
  const enabled = await Promise.all(rows.map(row => emailEnabledForOrg(row.orgId, env)));
  return rows.filter((_, i) => enabled[i]);
}

export async function resolveEmailMember(senderEmail: string, env: Env = process.env) {
  const matches = await db.select({ id: user.id, email: user.email, name: user.name, locale: user.locale }).from(user)
    .where(and(sql`lower(${user.email}) = lower(${senderEmail.trim()})`, eq(user.emailVerified, true))).limit(2);
  if (matches.length !== 1) return null;
  const account = matches[0]!;
  const orgs = await listEmailMemberOrgs(account.id, env);
  if (!orgs.length) return null;
  const preferred = await readDefaultEmailOrg(account.id);
  let selected = orgs.find(row => row.orgId === preferred);
  if (!selected) {
    const [latest] = await db.select({ active: session.activeOrganizationId }).from(session)
      .where(eq(session.userId, account.id)).orderBy(desc(session.updatedAt)).limit(1);
    selected = orgs.find(row => row.orgId === latest?.active) ?? orgs[0]!;
  }
  return { orgId: selected.orgId, memberId: selected.memberId, userId: account.id,
    email: account.email.toLowerCase(), name: account.name, locale: emailLocale(account.locale) };
}

export async function hasVerifiedEmailMember(senderEmail: string) {
  const matches = await db.select({ id: user.id }).from(user)
    .where(and(sql`lower(${user.email}) = lower(${senderEmail.trim()})`, eq(user.emailVerified, true))).limit(2);
  if (matches.length !== 1) return false;
  const [membership] = await db.select({ id: member.id }).from(member).where(eq(member.userId, matches[0]!.id)).limit(1);
  return Boolean(membership);
}

type EmailMember = Pick<NonNullable<Awaited<ReturnType<typeof resolveEmailMember>>>, "userId" | "memberId" | "orgId" | "email">;

export function emailAuth(identity: EmailMember, extra: Record<string, string> & { emailThreadId: string }) {
  return memberAuth("waka-email", identity, { ...extra, emailSender: identity.email });
}

export async function currentEmailLink(
  auth: { authenticator: string; attributes: Record<string, unknown> } | null | undefined, env: Env = process.env,
) {
  if (auth?.authenticator !== "waka-email") return false;
  const { orgId, userId, memberId, emailSender } = auth.attributes;
  if (typeof orgId !== "string" || typeof userId !== "string" || typeof memberId !== "string" || typeof emailSender !== "string") return false;
  const [row] = await db.select({ email: user.email }).from(member).innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.id, memberId), eq(member.organizationId, orgId), eq(user.id, userId), eq(user.emailVerified, true)));
  return row?.email.toLowerCase() === emailSender && await emailEnabledForOrg(orgId, env);
}
