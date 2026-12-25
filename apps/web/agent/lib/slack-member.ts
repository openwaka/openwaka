import { captureProductEvent } from "../../lib/analytics/product-server";
import { db, hasDatabaseError, requireRow, tables, transaction } from "@waka/db";
import { and, eq, sql } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";
import { callSlackApi } from "eve/channels/slack";

import { isPlaceholderEmail, isSlackPlaceholderEmail, SLACK_EMAIL_DOMAIN, slackPlaceholderPrefix } from "../../lib/auth/placeholder-email";
import { removeRevokedSlackConnection, slackConnectionForTeam, slackTokenRevoked } from "../../lib/slack-connection";
import { MAX_VERIFICATION_PAGES, verificationApi } from "./slack-channel-meta";
import { slackWebhookContext } from "./slack-webhook";

const PROFILE_TTL_MS = 5 * 60_000;
const MAX_CACHED_USERS = 1_000;
const memberSelect = { id: true, organizationId: true, userId: true } as const;

type Member = { memberId: string; orgId: string; userId: string };
type SlackProfile = { email: string | null; name: string; internalMember: boolean; guest: boolean };
/** Only opt-in mention checks distinguish verified external participants from unknown senders. */
export type SlackSender = { member: Member } | { guest: true } | { external: true } | null;
export type SlackUser = {
  id?: string;
  name?: string;
  team_id?: string;
  deleted?: boolean;
  is_bot?: boolean;
  is_app_user?: boolean;
  is_stranger?: boolean;
  is_external?: boolean;
  is_restricted?: boolean;
  is_ultra_restricted?: boolean;
  is_email_confirmed?: boolean;
  is_admin?: boolean;
  is_owner?: boolean;
  is_primary_owner?: boolean;
  tz?: string;
  tz_label?: string;
  /** Only when a request asks for `include_locale`, such as `en-US`. */
  locale?: string;
  real_name?: string;
  profile?: {
    email?: unknown; real_name?: string; display_name?: string; first_name?: string; image_72?: string; image_192?: string;
    status_text?: string; status_emoji?: string; status_expiration?: number; huddle_state?: string;
  };
};

async function memberByEmail(email: string, organizationId: string) {
  const users = await db.query.user.findMany({
    where: { email: { ilike: email.replace(/[\\%_]/g, "\\$&") }, emailVerified: true },
    columns: {},
    with: { members: { where: { organizationId }, columns: memberSelect } },
    limit: 2,
  });
  return users.length === 1 ? users[0].members[0] : undefined;
}

export function placeholderEmail(teamId: string, slackUserId: string) {
  const hash = createHash("sha256").update(`${teamId}:${slackUserId}`).digest("hex").slice(0, 24);
  return `${slackPlaceholderPrefix(teamId)}${hash}@${SLACK_EMAIL_DOMAIN}`;
}

/** Whether this Slack account was removed from the team or left it, so Waka refuses it until it is readmitted. */
export async function slackAutoJoinBlocked(
  organizationId: string, slackTeamId: string, userId: string, profileEmail: string | null, database: Pick<typeof db, "query"> = db,
) {
  const email = placeholderEmail(slackTeamId, userId);
  return !!await database.query.slackAutoJoinBlock.findFirst({
    where: { organizationId, email: { in: profileEmail ? [profileEmail, email] : [email] } }, columns: { email: true },
  });
}

async function slackMember(organizationId: string, slackTeamId: string, userId: string, name: string, create: boolean, profileEmail: string | null) {
  const email = placeholderEmail(slackTeamId, userId);
  const blocked = (database: Pick<typeof db, "query">) => slackAutoJoinBlocked(organizationId, slackTeamId, userId, profileEmail, database);
  const find = () => db.query.member.findFirst({ where: { organizationId, user: { email } }, columns: memberSelect }).then((row) => row ?? null);
  const found = await find();
  if (found) return await blocked(db) ? null : found;
  if (!create) return null;

  // The nested write creates the user and membership atomically. Both have unique keys.
  try {
    const inserted = await db.transaction(async (tx) => {
      if (await blocked(tx)) return null;
      await tx.insert(tables.user).values({ id: randomUUID(), email, name, emailVerified: false }).onConflictDoNothing({ target: tables.user.email });
      const user = await tx.query.user.findFirst({ where: { email }, columns: { id: true } }).then(requireRow);
      const [member] = await tx.insert(tables.member).values({ id: randomUUID(), organizationId, userId: user.id, role: "member" }).returning();
      return requireRow(member);
    });
    if (inserted) captureProductEvent("waka_channel_member_joined", { orgId: organizationId, userId: inserted.userId, source: "slack" }, {
      channel: "slack", account_kind: "placeholder",
    });
    return inserted;
  } catch (error) {
    if (hasDatabaseError(error, "23505")) {
      const created = await find();
      if (created) return await blocked(db) ? null : created;
    }
    throw error;
  }
}

export function slackUserName(user: SlackUser): string | undefined {
  return [user.profile?.real_name, user.real_name, user.profile?.display_name]
    .find((value) => typeof value === "string" && value.trim())?.trim();
}

export function slackProfile(user: SlackUser | undefined, userId: string, teamId: string): SlackProfile | null {
  if (user?.id !== userId || user.team_id !== teamId || user.deleted || user.is_bot || user.is_app_user || user.is_stranger) return null;
  const address = user.profile?.email;
  return {
    email: typeof address === "string" ? address.trim().toLowerCase() || null : null,
    name: slackUserName(user) || "Slack user",
    internalMember: user.is_restricted === false && !user.is_ultra_restricted && !user.is_external,
    guest: user.is_restricted === true || user.is_ultra_restricted === true,
  };
}

// Slack cannot look up a Waka placeholder address. Match its workspace-scoped
// Slack user ID against directory pages when a scheduled channel run has no DM peer.
async function scheduledPlaceholderPeer(botToken: string, teamId: string, email: string, signal?: AbortSignal) {
  const seen = new Set<string>();
  let cursor = "";
  do {
    signal?.throwIfAborted();
    seen.add(cursor);
    const page = await callSlackApi({ botToken, api: verificationApi(signal), operation: "users.list", body: { team_id: teamId, cursor, limit: 200 } });
    if (!page.ok || !Array.isArray(page.members)) return;
    for (const user of page.members as SlackUser[]) {
      if (typeof user?.id === "string" && placeholderEmail(teamId, user.id) === email) return user.id;
    }
    const next = (page.response_metadata as { next_cursor?: unknown } | undefined)?.next_cursor;
    if (typeof next !== "string" || !next || seen.has(next) || seen.size >= MAX_VERIFICATION_PAGES) return;
    cursor = next;
  } while (cursor);
}

/** Whether this person has only a Slack profile here and no web login. */
export async function slackOnlyMember(member: { userId: string } | null): Promise<boolean> {
  if (!member) return false;
  const user = await db.query.user.findFirst({ where: { id: member.userId }, columns: { email: true } });
  return Boolean(user && isSlackPlaceholderEmail(user.email));
}

/**
 * Block (or lift the block on) the Slack account that an email maps to from auto-joining a team. Removing a member
 * blocks their email; this also blocks the Slack user ID behind it, so changing the Slack profile email later does not
 * let them auto-join again as a Slack-only member. Best effort: it needs the team's Slack connection.
 */
export async function setSlackAccountBlock(organizationId: string, email: string, blocked: boolean, request: typeof callSlackApi = callSlackApi) {
  if (isPlaceholderEmail(email)) return;
  const teams = await db.query.slackConnection.findMany({ where: { organizationId }, columns: { slackTeamId: true } });
  for (const { slackTeamId } of teams) {
    const connection = await slackConnectionForTeam(slackTeamId);
    if (!connection) continue;
    const response = await request({ botToken: connection.botToken, operation: "users.lookupByEmail", body: { email } });
    const slackUserId = (response.user as SlackUser | undefined)?.id;
    if (!response.ok || typeof slackUserId !== "string") continue;
    const placeholder = placeholderEmail(slackTeamId, slackUserId);
    const block = tables.slackAutoJoinBlock;
    await transaction(async (tx) => {
      // Serialize with other updates for this account, then act on the membership as it is now: a rejoin or a
      // removal that committed while Slack was answering decides, not the one that started this call.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"slack-account-block:" + organizationId + ":" + email}, 0))`);
      const [user] = await tx.select({ id: tables.user.id }).from(tables.user).where(sql`lower(${tables.user.email}) = ${email}`).limit(1);
      const member = user && await tx.query.member.findFirst({ where: { organizationId, userId: user.id }, columns: { id: true } });
      if (blocked && !member) {
        await tx.insert(block).values({ organizationId, email: placeholder })
          .onConflictDoUpdate({ target: [block.organizationId, block.email], set: { revokedAt: sql`now()` } });
      } else if (!blocked && member) {
        await tx.delete(block).where(and(eq(block.organizationId, organizationId), eq(block.email, placeholder)));
      }
    });
  }
}

export async function scheduledSlackMember(
  botToken: string, teamId: string, organizationId: string, email: string, dmPeer?: string, signal?: AbortSignal,
  onLookupFailure?: () => void,
) {
  if (isSlackPlaceholderEmail(email)) {
    const peer = dmPeer ?? await scheduledPlaceholderPeer(botToken, teamId, email, signal);
    if (!peer || placeholderEmail(teamId, peer) !== email) return;
    const member = await resolveSlackMember(peer, teamId, false, true, signal);
    return member?.orgId === organizationId ? { id: member.memberId, slackUserId: peer } : undefined;
  }
  const response = await callSlackApi({
    botToken, api: verificationApi(signal), operation: dmPeer ? "users.info" : "users.lookupByEmail",
    body: dmPeer ? { user: dmPeer } : { email },
  }).catch(error => {
    onLookupFailure?.();
    throw error;
  });
  const user = response.user as SlackUser | undefined;
  if (!response.ok || !user?.id) return;
  const profile = slackProfile(user, dmPeer ?? user.id, teamId);
  if (!profile?.internalMember || profile.email !== email.toLowerCase()) return;
  const member = await memberByEmail(profile.email, organizationId);
  return member && { id: member.id, slackUserId: user.id, emailConfirmed: user.is_email_confirmed };
}

/**
 * Resolves a Slack sender to a team member. A verified email that matches one account on the team uses that account.
 * Otherwise a full workspace member gets their own Slack-only member, created on the first DM, @mention or eligible channel post. Slack guests
 * (single- and multi-channel) get no member: they are refused, and a member created for them before is no longer used.
 */
export function createSlackSenderResolver(
  request: typeof callSlackApi = callSlackApi,
  now = Date.now,
) {
  const cache = new Map<string, { profile: SlackProfile | null; expiresAt: number }>();
  return async function resolveSlackSender(userId: string, teamId: string | undefined, create = true, verify: boolean | "fresh" | "external" = false, signal?: AbortSignal): Promise<SlackSender> {
    const fresh = verify !== false;
    const verifyInternalMember = verify === true;
    const verified = !fresh && slackWebhookContext.getStore()?.connection;
    const connection = verified ? (verified.slackTeamId === teamId ? verified : null) : await slackConnectionForTeam(teamId, fresh);
    if (!connection) return null;
    const { organizationId, slackTeamId, botToken, botTokenSealed } = connection;
    const key = JSON.stringify([botTokenSealed, userId]);
    const cached = cache.get(key);
    let profile = cached?.profile;
    if (fresh || !cached || cached.expiresAt <= now()) {
      const response = await request({ botToken, ...(signal && { api: verificationApi(signal) }), operation: "users.info", body: { user: userId } });
      if (!response.ok) {
        if (slackTokenRevoked(response.error)) await removeRevokedSlackConnection(connection);
        if (response.error === "user_not_found") return null;
        throw new Error("Slack could not verify the sender.");
      }
      const user = response.user as SlackUser | undefined;
      if (verify === "external" && user?.id === userId) {
        // Require positive evidence of another workspace. A failed lookup or a blocked local user is never external.
        if (user.is_app_user || user.is_bot || user.deleted || user.is_stranger) return null;
        if (typeof user.team_id === "string" && user.team_id && user.team_id !== slackTeamId) {
          return user.is_restricted || user.is_ultra_restricted ? { guest: true } : { external: true };
        }
        if (user.is_external) return null;
      }
      profile = slackProfile(user, userId, slackTeamId);
      cache.delete(key);
      if (cache.size >= MAX_CACHED_USERS) cache.delete(cache.keys().next().value!);
      cache.set(key, { profile, expiresAt: now() + PROFILE_TTL_MS });
    }
    if (!profile || (verifyInternalMember && !profile.internalMember)) return null;
    const matched = profile.email && !isPlaceholderEmail(profile.email)
      ? await memberByEmail(profile.email, organizationId)
      : undefined;
    if (!matched && profile.guest) return { guest: true };
    const member = matched ?? await slackMember(organizationId, slackTeamId, userId, profile.name, create, profile.email);
    return member ? { member: { memberId: member.id, orgId: member.organizationId, userId: member.userId } } : null;
  };
}

/** The member a Slack sender acts as, or null when Waka does not serve them (including Slack guests). */
export function createSlackMemberResolver(
  request: typeof callSlackApi = callSlackApi,
  now = Date.now,
) {
  return memberOf(createSlackSenderResolver(request, now));
}

function memberOf(resolve: ReturnType<typeof createSlackSenderResolver>) {
  return async function resolveSlackMember(...args: Parameters<typeof resolve>): Promise<Member | null> {
    const sender = await resolve(...args);
    return sender && "member" in sender ? sender.member : null;
  };
}

export const resolveSlackSender = createSlackSenderResolver();
export const resolveSlackMember = memberOf(resolveSlackSender);
