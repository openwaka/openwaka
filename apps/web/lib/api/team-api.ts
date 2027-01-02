import { db, hasDatabaseError, isCurrentImessageLink, isCurrentWhatsappLink, memberPhotoUrl, readImessageSettings, readWhatsappSettings, requireRow, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { captureProductEvent } from "../analytics/product-server";
import { accessFailureReason } from "../analytics/access-reason";
import { captureConversion } from "../analytics/server";
import { bestEffortNotice, notifyTeamAdmins } from "../notification-emails";
import { getAuth } from "../auth/auth";
import { authBaseURL } from "../auth/origin";
import { normalizeInviteBatch } from "../invite-emails";
import type { Locale } from "../locale";
import { memberDepartment, type MemberDepartment } from "./member-department";
import type { OrgActor } from "./org-context";
import { isOrgAdminRole } from "./org-role";

export type MemberChatApps = {
  memberId: string;
  userId: string;
  name: string;
  email: string;
  role: string;
  /** The member linked their own WhatsApp account to the team number. Yes or no only. */
  whatsapp: boolean;
  /** The member linked their own Telegram account to the deployment's bot. Yes or no only. */
  telegram: boolean;
  /** The member linked their own number or Apple ID through the deployment's current iMessage line. Yes or no only. */
  imessage: boolean;
};

/** One row on the Members page. Only admins get the department, which they confirm there. */
export type OrgMember = { id: string; userId: string; role: string; createdAt: string; user: { name: string; email: string; image: string | null } } & Partial<MemberDepartment>;

/** The team's members by join time. Not capped at the first 100 the way Better Auth's member list is. */
export async function listOrgMembers(actor: OrgActor): Promise<{ members: OrgMember[] }> {
  const rows = await db.query.member.findMany({
    where: { organizationId: actor.organizationId },
    orderBy: { createdAt: "asc", id: "asc" },
    columns: { id: true, userId: true, role: true, createdAt: true, department: true, confirmedDepartment: true },
    with: { user: { columns: { name: true, email: true, image: true } } },
  });
  const admin = isOrgAdminRole(actor.role);
  return { members: rows.map(({ department, confirmedDepartment, ...row }) => ({
    ...row, user: { ...row.user, image: memberPhotoUrl(row.userId, row.user.image) }, createdAt: row.createdAt.toISOString(),
    ...(admin && memberDepartment({ department, confirmedDepartment })),
  })) };
}

/**
 * Whether each member linked their WhatsApp, Telegram and iMessage accounts. Any member can see it; yes or no only, never the number.
 * Slack has no per-member link, so it is not listed.
 */
export async function listMemberChatApps(actor: OrgActor): Promise<{ members: MemberChatApps[] }> {
  const whatsappNumber = readWhatsappSettings()?.displayNumber ?? null;
  const imessageLine = readImessageSettings()?.line ?? null;
  const members = await db.query.member.findMany({
    where: { organizationId: actor.organizationId },
    orderBy: { createdAt: "asc", id: "asc" },
    columns: { id: true, userId: true, role: true },
    with: {
      user: { columns: { name: true, email: true } },
      whatsappBinding: { columns: { waUserId: true, teamNumber: true } },
      telegramBinding: { columns: { boundAt: true } },
      imessageBinding: { columns: { handle: true, line: true } },
    },
  });
  return {
    members: members.map((member) => ({
      memberId: member.id,
      userId: member.userId,
      name: member.user.name,
      email: member.user.email,
      role: member.role,
      whatsapp: isCurrentWhatsappLink(member.whatsappBinding, whatsappNumber),
      telegram: member.telegramBinding?.boundAt != null,
      imessage: isCurrentImessageLink(member.imessageBinding, imessageLine),
    })),
  };
}

/** Reusable invite token containing 32 random bytes encoded as base64url. */
function newInviteToken(): string {
  return randomBytes(32).toString("base64url");
}

export async function readInviteLink(actor: OrgActor): Promise<{ token: string | null }> {
  const org = await db.query.organization.findFirst({ where: { id: actor.organizationId }, columns: { inviteToken: true } }).then((row) => row ?? null);
  return { token: org?.inviteToken ?? null };
}

/** Generate or reset the reusable invite link, immediately invalidating the old token. */
export async function resetInviteLink(actor: OrgActor): Promise<{ token: string }> {
  const token = newInviteToken();
  await db
    .update(tables.organization)
    .set({ inviteToken: token })
    .where(eq(tables.organization.id, actor.organizationId))
    .returning()
    .then(([row]) => requireRow(row));
  return { token };
}

export async function disableInviteLink(actor: OrgActor): Promise<{ token: null }> {
  await db
    .update(tables.organization)
    .set({ inviteToken: null })
    .where(eq(tables.organization.id, actor.organizationId))
    .returning()
    .then(([row]) => requireRow(row));
  return { token: null };
}

/** Treat tokens with non-base64url characters as missing without querying the database. */
function plausibleToken(token: string): boolean {
  return /^[A-Za-z0-9_-]{20,128}$/.test(token);
}

export type JoinInfo =
  | { ok: true; organization: { id: string; name: string; logo: string | null }; member: boolean }
  | { ok: false; status: 404; error: "not_found" };

/**
 * Show the team's name and avatar to anyone with this token, as with emailed invitation previews.
 * Anonymous callers (userId null) always get member: false. Reset, disabled and other invalid tokens all return
 * 404.
 */
export async function readJoinInfo(token: string, userId: string | null): Promise<JoinInfo> {
  if (!plausibleToken(token)) return { ok: false, status: 404, error: "not_found" };
  const org = await db.query.organization.findFirst({ where: { inviteToken: token }, columns: { id: true, name: true, logo: true } }).then((row) => row ?? null);
  if (!org) return { ok: false, status: 404, error: "not_found" };
  const organization = { id: org.id, name: org.name, logo: org.logo };
  if (!userId) return { ok: true, organization, member: false };
  const member = await db.query.member.findFirst({ where: { organizationId: org.id, userId }, columns: { id: true } }).then((row) => row ?? null);
  return { ok: true, organization, member: Boolean(member) };
}

export type JoinResult =
  | { ok: true; organizationId: string; joined: boolean }
  | { ok: false; status: number; error: "not_found" | "join_failed"; code?: string };

/**
 * A reusable invite link always grants the member role. Return immediately for existing members.
 * Better Auth's server-only addMember writes the membership so member limits and organization hooks still apply.
 */
export async function joinWithInviteLink(token: string, userId: string): Promise<JoinResult> {
  const info = await readJoinInfo(token, userId);
  if (!info.ok) {
    captureProductEvent("waka_join_failed", { userId }, { method: "link", reason: "invalid" });
    return info;
  }
  if (info.member) return { ok: true, organizationId: info.organization.id, joined: false };
  try {
    await (await getAuth()).api.addMember({ body: { userId, organizationId: info.organization.id, role: "member" } });
  } catch (error) {
    const code = (error as { body?: { code?: string } })?.body?.code;
    // Concurrent joins may report that the user is already a member on the second request. Treat that as success.
    if ((code === "USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION" ||
        hasDatabaseError(error, "23505", "member_organizationId_userId_key")) &&
        await db.query.member.findFirst({ where: { organizationId: info.organization.id, userId }, columns: { id: true } })) {
      return { ok: true, organizationId: info.organization.id, joined: false };
    }
    captureProductEvent("waka_join_failed", { userId, orgId: info.organization.id }, { method: "link", reason: accessFailureReason({ code }) });
    return { ok: false, status: 400, error: "join_failed", ...(code ? { code } : {}) };
  }
  captureConversion("waka_invite_accepted", userId, undefined, { org_id: info.organization.id, method: "link" });
  await bestEffortNotice(async () => {
    const joined = await db.query.user.findFirst({ where: { id: userId }, columns: { name: true, email: true } }).then((row) => row ?? null);
    if (joined) await notifyTeamAdmins(info.organization.id, (team) => ({ kind: "joined_by_link", organizationId: info.organization.id, team, member: joined.name.trim() || joined.email }));
  });
  return { ok: true, organizationId: info.organization.id, joined: true };
}

const INVITE_ROLES = new Set(["admin", "member"]);

type BatchInviteError = { code?: string; status?: number; message?: string };
type BatchInviteItemResult = { email: string; id: string | null; error: BatchInviteError | null };
export type BatchInviteResult =
  | { ok: true; results: BatchInviteItemResult[] }
  | { ok: false; status: number; error: string; max?: number };

function buildInternalInviteHeaders(requestHeaders: Headers, baseUrl: string): Headers {
  const headers = new Headers({ "content-type": "application/json" });
  for (const name of ["cookie", "accept-language", "x-vercel-forwarded-for", "user-agent"]) {
    const value = requestHeaders.get(name);
    if (value) headers.set(name, value);
  }
  headers.set("origin", requestHeaders.get("origin") ?? baseUrl);
  return headers;
}

/** Email invitations nobody accepted yet, including expired ones, as the Members page lists them. */
export function pendingInvitations({ organizationId }: OrgActor, emails?: string[]) {
  return db.query.invitation.findMany({
    where: { organizationId, status: "pending", ...(emails && { email: { in: emails } }) },
    columns: { id: true, email: true, role: true, expiresAt: true },
    with: { user: { columns: { name: true } } },
    orderBy: { createdAt: "asc", id: "asc" },
  });
}

/** Revoke an invitation of the actor's team for an admin verified in chat. Better Auth checks the role. */
export async function revokeInvitation({ organizationId, userId }: OrgActor, invitationId: string) {
  await (await getAuth()).api.cancelInvitationAsMember({ body: { userId, organizationId, invitationId }, headers: new Headers() });
}

/**
 * Send pending member invitations again for an admin verified in chat, as the Members page does: one that is still open keeps
 * its link and gets more time, an expired one is replaced by a new one.
 */
export async function resendInvitations(actor: OrgActor, emails: string[]): Promise<BatchInviteResult> {
  const before = await pendingInvitations(actor, emails);
  const sent = await batchInviteMembers(actor, { emails, role: "member", resend: true }, null);
  if (!sent.ok) return sent;
  for (const { email, id } of sent.results) {
    for (const old of id ? before.filter((row) => row.email === email && row.id !== id) : []) {
      await revokeInvitation(actor, old.id).catch(() => undefined);
    }
  }
  return sent;
}

/**
 * Create up to INVITE_BATCH_MAX team invitations in one HTTP request.
 * Delegates each address to Better Auth's invite-member handler so role validation, membership limits,
 * per-team 24-hour email caps (invite_daily_limit) and locale-aware email delivery stay in one place.
 * The page passes its request headers, which carry the admin's session. Chat has none and passes null: the actor is the
 * member verified for that chat, and only the member role can be granted. Only chat resends in a batch.
 */
export async function batchInviteMembers(
  actor: OrgActor,
  input: { emails: unknown; role: unknown; resend?: true },
  requestHeaders: Headers | null,
): Promise<BatchInviteResult> {
  const result = await createBatchInvitations(actor, input, requestHeaders);
  const failures = new Map<ReturnType<typeof accessFailureReason>, number>();
  if (!result.ok) failures.set(accessFailureReason({ code: result.error, status: result.status }), 1);
  else {
    for (const item of result.results) {
      if (!item.error) continue;
      const reason = accessFailureReason(item.error);
      failures.set(reason, (failures.get(reason) ?? 0) + 1);
    }
  }
  for (const [reason, count] of failures) {
    captureProductEvent("waka_invite_failed", { userId: actor.userId, orgId: actor.organizationId, source: actor.source }, { method: input.resend ? "resend" : "email", reason, count });
  }
  return result;
}

async function createBatchInvitations(
  actor: OrgActor,
  input: { emails: unknown; role: unknown; resend?: true },
  requestHeaders: Headers | null,
): Promise<BatchInviteResult> {
  const role = typeof input.role === "string" ? input.role : "";
  if (!INVITE_ROLES.has(role) || (!requestHeaders && role !== "member")) {
    return { ok: false, status: 400, error: "invalid_input" };
  }
  const batch = normalizeInviteBatch(input.emails);
  if (!batch.ok) return { status: 400, ...batch };

  const auth = await getAuth();
  const { organizationId, userId } = actor;
  let invite: (email: string) => Promise<Response>;
  if (requestHeaders) {
    const baseUrl = authBaseURL();
    const headers = buildInternalInviteHeaders(requestHeaders, baseUrl);
    invite = (email) => auth.handler(new Request(`${baseUrl}/api/auth/organization/invite-member`, {
      method: "POST",
      headers: new Headers(headers),
      body: JSON.stringify({ email, role, organizationId }),
    }));
  } else {
    invite = (email) => auth.api.inviteAsMember({
      body: { userId, organizationId, email, role: "member", resend: input.resend }, headers: new Headers(), asResponse: true,
    });
  }
  const results: BatchInviteItemResult[] = [];
  let dailyLimitReached = false;

  for (const email of batch.emails) {
    if (dailyLimitReached) {
      results.push({ email, id: null, error: { code: "invite_daily_limit", status: 429 } });
      continue;
    }
    let response: Response;
    try {
      response = await invite(email);
    } catch {
      results.push({ email, id: null, error: { code: "request_failed", status: 500 } });
      continue;
    }
    const data: unknown = await response.json().catch(() => null);
    const body = data !== null && typeof data === "object" ? (data as Record<string, unknown>) : null;
    if (response.ok && typeof body?.id === "string") {
      results.push({ email, id: body.id, error: null });
      continue;
    }
    if (results.length === 0 && response.status === 401) {
      return { ok: false, status: 401, error: "unauthorized" };
    }
    const code = typeof body?.code === "string" ? body.code : undefined;
    const message = typeof body?.message === "string" ? body.message : undefined;
    if (code === "invite_daily_limit") dailyLimitReached = true;
    results.push({
      email,
      id: null,
      error: {
        ...(code ? { code } : {}),
        status: response.status,
        ...(message ? { message } : {}),
      },
    });
  }

  return { ok: true, results };
}

/** Change the team's name, picture, reply language, time zone or Waka's name for an admin verified in chat. Better Auth checks the role, validates the fields and syncs the billing customer. */
export async function updateTeamProfile(
  { organizationId, userId, source }: OrgActor,
  data: { name?: string; wakaName?: string | null; logo?: string | null; replyLanguage?: Locale | null; timeZone?: string | null },
) {
  await (await getAuth()).api.updateOrganizationAsMember({ body: { userId, organizationId, data }, headers: new Headers() });
  for (const [key, setting] of [["replyLanguage", "language"], ["timeZone", "time_zone"]] as const) {
    if (data[key] !== undefined) captureProductEvent("waka_preference_changed", { userId, orgId: organizationId, source }, { scope: "team", setting_class: setting });
  }
}
