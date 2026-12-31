import { AsyncLocalStorage } from "node:async_hooks";
import { getCurrentAuthEndpointContext, getCurrentDBAdapterAsyncLocalStorage } from "@better-auth/core/context";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import {
  billingEnabled, db, deleteConnections, deleteEmailMemberState, isBlockedStarterEmailDomain, lockStarterHourlyCap, readStarterHourlyCapMicros,
  requireRow, setTeamsAccountBlock, starterClaimHashes, starterHourlyCapReached, starterSubjectHashes, tables, transaction, whereSql,
  type Database,
} from "@waka/db";
import { isPlaceholderEmail, isTeamPlaceholderEmail, SLACK_EMAIL_DOMAIN, TEAMS_EMAIL_DOMAIN } from "@waka/db/placeholder-email";
import type { BetterAuthOptions, DBAdapter } from "better-auth";
import { APIError } from "better-auth/api";
import { organization, type OrganizationOptions } from "better-auth/plugins";
import { and, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";

import { syncTeamSites } from "../api/sites";
import { detachMemberApps } from "../app-subscriptions";
import { captureProductEvent } from "../analytics/product-server";
import { reportStarterHourlyCapReached } from "../billing/starter-grants";
import { hasResendKey } from "../email";
import { organizationMailDomain } from "../public-mail";
import { clearWaitingApprovals } from "../waiting-approvals";
import { setSlackAccountBlock } from "../../agent/lib/slack-member";
import { photoAdapter } from "./photo-adapter";
import { grantEarlyAccess, hasEarlyAccess, unusedEarlyAccessApproval } from "./early-access";
import { applicationRequired } from "../early-access-config";
import { earlyAccessWelcome } from "../early-access-welcome";

const authTransaction = new AsyncLocalStorage<{ tx: Database; adapter: DBAdapter; earlyAccessApplicationId?: string }>();
const invalidInvitationStore = new AsyncLocalStorage<{ id: string | null }>();
const MAX_TEAMS_PER_USER = 3;
/** A team has at most this many members apart from Slack and Teams auto-members. */
const MEMBERSHIP_LIMIT = 100;

/** Return the active auth endpoint transaction when inside a transactionalOrganization wrapper, else top-level db. */
export function currentAuthTransaction(): Database {
  return authTransaction.getStore()?.tx ?? db;
}

/** Use the approval selected before creation, never one approved halfway through the transaction. */
export async function grantEarlyAccessForNewTeam(userId: string, organizationId: string): Promise<boolean> {
  const context = authTransaction.getStore();
  if (!context?.earlyAccessApplicationId) return false;
  return grantEarlyAccess(context.tx, userId, organizationId, context.earlyAccessApplicationId);
}

export function activeAuthAdapter() {
  return authTransaction.getStore()?.adapter;
}

/** Record an invalid pending invitation inside beforeAcceptInvitation so it is cancelled after tx rollback. */
export function recordInvalidInvitationForCancellation(invitationId: string): boolean {
  const box = invalidInvitationStore.getStore();
  if (!box) return false;
  box.id = invitationId;
  return true;
}

/** Cancel pending invitations issued by `inviterUserId` and/or addressed to `email` within `organizationId`. */
export async function cancelPendingInvitations(
  database: Database,
  input: { organizationId: string; inviterUserId?: string; email?: string | null },
) {
  const emailLower = input.email?.trim().toLowerCase() || null;
  const targetConditions = [
    ...(input.inviterUserId ? [eq(tables.invitation.inviterId, input.inviterUserId)] : []),
    ...(emailLower ? [sql`lower(${tables.invitation.email}) = ${emailLower}`] : []),
  ];
  if (targetConditions.length === 0) return;
  await database
    .update(tables.invitation)
    .set({ status: "canceled" })
    .where(and(
      eq(tables.invitation.organizationId, input.organizationId),
      eq(tables.invitation.status, "pending"),
      targetConditions.length === 1 ? targetConditions[0] : or(...targetConditions),
    ));
}

/** Multi-team hosting requires a commercial license (LICENSE condition 1a). */
export async function canCreateTeam(userId?: string, database: Database = db): Promise<boolean> {
  if (applicationRequired()) {
    const user = userId ? await database.query.user.findFirst({ where: { id: userId } }) : null;
    if (!user || !await hasEarlyAccess(user, database)) return false;
  }
  if (process.env.WAKA_MULTI_TEAM !== "1") return (await database.$count(tables.organization)) === 0;
  if (!userId) return false;
  // Slack-only and Teams-only accounts cannot be admins, so they cannot create a team either.
  const user = await database.query.user.findFirst({ where: { id: userId }, columns: { email: true } });
  if (isTeamPlaceholderEmail(user?.email)) return false;
  const managed = and(eq(tables.member.userId, userId), inArray(tables.member.role, ["admin", "owner"]));
  return (await database.$count(tables.member, managed)) < MAX_TEAMS_PER_USER;
}

/** The number of members at which a team is full. It grows with the team's Slack-only and Teams-only members, which do not use up seats. */
export async function membershipLimit(database: Database, organizationId: string): Promise<number> {
  const domains = [SLACK_EMAIL_DOMAIN, TEAMS_EMAIL_DOMAIN];
  return MEMBERSHIP_LIMIT + await database.$count(tables.member, whereSql("member", {
    organizationId, user: { OR: domains.map(domain => ({ email: { ilike: `%@${domain}` } })) },
  }));
}

// Coordinate with org deletion (shared lock so Site builds do not block membership changes,
// while exclusive org deletion still blocks both) and serialize concurrent membership mutations.
export async function lockOrganization(tx: Database, organizationId: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${`waka:delete-org:${organizationId}`}, 0))`);
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`waka:org-members:${organizationId}`}, 0))`);
}

type PendingTransactionHook = (() => Promise<void>) | { run: () => Promise<void> };

/**
 * Run a Better Auth organization endpoint and its hooks inside one PostgreSQL transaction.
 * Binding `isTransactionActive: true` on Better Auth's adapter ALS ensures internal `runWithTransaction` calls
 * (such as `deleteMember` and `acceptInvitation`'s `createMember`) join this outer transaction instead of
 * escaping onto the non-transactional top-level adapter, and defers queued after-commit hooks until commit.
 */
async function runInAuthTransaction<T>(
  options: BetterAuthOptions,
  work: (tx: Database) => Promise<T>,
  mutation?: "add" | "accept" | "role" | "remove" | "leave",
): Promise<T> {
  const als = await getCurrentDBAdapterAsyncLocalStorage();
  const pendingHooks: PendingTransactionHook[] = [];
  const result = await transaction(async (tx) => {
    const adapter = photoAdapter(drizzleAdapter(tx, { provider: "pg", schema: tables })(options));
    if (mutation) {
      const { body } = getCurrentAuthEndpointContext();
      // Acceptance must use the stored invitation, never an organization supplied by the recipient.
      const organizationId = mutation === "accept"
        ? typeof body?.invitationId === "string" && (await tx.query.invitation.findFirst({
            where: { id: body.invitationId }, columns: { organizationId: true },
          }))?.organizationId
        : body?.organizationId;
      if (typeof organizationId === "string" && organizationId) {
        await lockOrganization(tx, organizationId);
        if (mutation === "remove" || mutation === "leave") {
          // Both Better Auth endpoints reach the same adapter after their permission checks.
          const remove = adapter.delete;
          adapter.delete = async args => {
            if (args.model === "member") {
              const member = await adapter.findOne<typeof tables.member.$inferSelect>({ model: "member", where: args.where });
              if (member) {
                await setTeamsAccountBlock(tx, member.organizationId, member.userId, true);
                await detachMemberApps(member.organizationId, [member], tx);
                await deleteConnections(eq(tables.connection.ownerMemberId, member.id), tx);
                await deleteEmailMemberState(tx, member.id);
                await clearWaitingApprovals({ orgId: member.organizationId, userId: member.userId }, tx);
              }
            }
            return remove(args);
          };
        }
        if (mutation !== "add" && mutation !== "accept") {
          // Only the last-admin checks list members on these endpoints. Better Auth otherwise
          // takes one page of members before filtering for admins, even with a dynamic seat limit.
          const findMany = adapter.findMany;
          adapter.findMany = async <R>(args: Parameters<typeof findMany>[0]): Promise<R[]> => {
            const filter = args.where?.[0];
            if (args.model === "member" && args.where?.length === 1 &&
                filter?.field === "organizationId" && filter.value === organizationId) {
              return await tx.query.member.findMany({ where: { organizationId, role: "admin" } }) as R[];
            }
            return findMany<R>(args);
          };
        }
      }
    }
    // Direct adapter calls and Better Auth's internal getCurrentAdapter must see the same transaction.
    const output = await authTransaction.run({ tx, adapter }, () =>
      als.run({ adapter, pendingHooks, isTransactionActive: true }, () => work(tx)),
    );
    if (mutation) {
      const member = await changedMember(output);
      if (member) await syncTeamSites(member.organizationId, tx);
    }
    return output;
  }, mutation ? { timeout: 120_000 } : undefined);
  for (const hook of pendingHooks) {
    await (typeof hook === "function" ? hook() : hook.run());
  }
  return result;
}

async function changedMember(result: unknown): Promise<{ organizationId: string; userId: string; role?: "admin" | "member" } | null> {
  let payload: unknown = result;
  if (payload && typeof payload === "object" && "response" in payload && !(payload instanceof Response)) {
    payload = (payload as { response?: unknown }).response;
  }
  if (payload instanceof Response) {
    if (!payload.ok) return null;
    payload = await payload.clone().json().catch(() => null);
  }
  if (!payload || typeof payload !== "object") return null;
  const record = "member" in payload ? payload.member : payload;
  if (!record || typeof record !== "object" || !("organizationId" in record) || !("userId" in record) ||
      typeof record.organizationId !== "string" || !record.organizationId ||
      typeof record.userId !== "string" || !record.userId) return null;
  const role = "role" in record ? record.role : null;
  return { organizationId: record.organizationId, userId: record.userId, role: role === "owner" || role === "admin" ? "admin" : role === "member" ? "member" : undefined };
}

function membershipEndpoint<E extends (...args: never[]) => Promise<unknown>>(
  endpoint: E,
  change: "remove" | "leave" | "join",
  options?: { trackInvalidInvitation?: boolean },
) {
  return Object.assign(async (...args: Parameters<E>) => {
    const authOptions = getCurrentAuthEndpointContext().context.options;
    const invalidBox = { id: null as string | null };
    let changed: { organizationId: string; userId: string; email: string; role?: "admin" | "member" } | null = null;
    const run = async () => {
      const result = await inTransaction();
      // After commit, outside the transaction: also (un)block the Slack account behind this email.
      if (changed) {
        if (change !== "join") {
          captureProductEvent("waka_membership_changed", { orgId: changed.organizationId, userId: changed.userId }, {
            action: change, prior_role: changed.role, account_kind: isPlaceholderEmail(changed.email) ? "placeholder" : "account",
          });
        }
        await setSlackAccountBlock(changed.organizationId, changed.email, change !== "join").catch(() => {
          console.error(JSON.stringify({ event: "waka.slack_block.failed", orgId: changed!.organizationId }));
        });
      }
      return result;
    };
    const inTransaction = () => runInAuthTransaction(authOptions, async (tx) => {
      const result = await endpoint(...args);
      const member = await changedMember(result);
      if (!member) return result;
      const { organizationId, userId } = member;
      const user = await tx.query.user.findFirst({ where: { id: userId }, columns: { email: true } }).then(requireRow);
      const email = user.email.toLowerCase();
      changed = { organizationId, userId, email, role: member.role };
      const block = tables.slackAutoJoinBlock;
      if (change !== "join") {
        await tx.insert(block).values({ organizationId, email }).onConflictDoUpdate({
          target: [block.organizationId, block.email], set: { revokedAt: sql`now()` },
        });
        await tx.update(tables.organization).set({ inviteToken: null })
          .where(and(eq(tables.organization.id, organizationId), isNotNull(tables.organization.inviteToken)));
        await cancelPendingInvitations(tx, { organizationId, inviterUserId: userId, email });
      } else {
        await setTeamsAccountBlock(tx, organizationId, userId, false);
        await tx.delete(block).where(and(eq(tables.slackAutoJoinBlock.organizationId, organizationId), eq(tables.slackAutoJoinBlock.email, email)));
      }
      return result;
    }, change === "join" ? options?.trackInvalidInvitation ? "accept" : "add" : change);
    if (!options?.trackInvalidInvitation) return run();
    try {
      return await invalidInvitationStore.run(invalidBox, run);
    } finally {
      if (invalidBox.id) {
        await db
          .update(tables.invitation)
          .set({ status: "canceled" })
          .where(and(eq(tables.invitation.id, invalidBox.id), eq(tables.invitation.status, "pending")));
      }
    }
  }, endpoint);
}

export function transactionalOrganization<const O extends OrganizationOptions>(options: O) {
  const plugin = organization(options);
  const endpoints = plugin.endpoints;
  const create = endpoints.createOrganization;
  // The plugin writes the organization and its creator membership in separate adapter calls.
  endpoints.createOrganization = Object.assign((...args: Parameters<typeof create>) => {
    const authOptions = getCurrentAuthEndpointContext().context.options;
    return runInAuthTransaction(authOptions, () => create(...args));
  }, create);
  endpoints.removeMember = membershipEndpoint(endpoints.removeMember, "remove");
  endpoints.leaveOrganization = membershipEndpoint(endpoints.leaveOrganization, "leave");
  endpoints.addMember = membershipEndpoint(endpoints.addMember, "join");
  endpoints.acceptInvitation = membershipEndpoint(endpoints.acceptInvitation, "join", { trackInvalidInvitation: true });
  const updateRole = endpoints.updateMemberRole;
  endpoints.updateMemberRole = Object.assign((...args: Parameters<typeof updateRole>) => {
    const authOptions = getCurrentAuthEndpointContext().context.options;
    return runInAuthTransaction(authOptions, () => updateRole(...args), "role");
  }, updateRole);
  return plugin;
}

/** The identities a starter claim is made with. `unverified`: the account has none it may claim with. */
async function starterIdentity(database: Database, user: { id: string; email: string; emailVerified: boolean }) {
  const accounts = await database
    .select({ providerId: tables.account.providerId, accountId: tables.account.accountId })
    .from(tables.account)
    .where(eq(tables.account.userId, user.id));
  const hashes = starterClaimHashes({ email: user.email, emailVerified: user.emailVerified, accounts });
  // Placeholder accounts never claim starter credits; when email verification is configured, require a verified identity.
  return { ...hashes, unverified: hashes.primaryHashes.length === 0 && (isPlaceholderEmail(user.email) || hasResendKey()) };
}

async function starterClaimed(database: Database, lookupHashes: string[]): Promise<boolean> {
  if (lookupHashes.length === 0) return false;
  return (await database.$count(tables.starterCreditClaim, inArray(tables.starterCreditClaim.identityHash, lookupHashes))) > 0;
}

const STARTER_IP_PREFIX = "starter-ip-24h";
const STARTER_IP_LIMIT = 2;

function parseStarterIpCount(value: string): number {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function starterIp(headers?: Headers | null) {
  if (headers) {
    return headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim().toLowerCase() || null;
  }
  try {
    // Only Vercel's trusted header. A server-side call may have no endpoint context.
    return getCurrentAuthEndpointContext()?.headers?.get("x-vercel-forwarded-for")?.split(",")[0]?.trim().toLowerCase() || null;
  } catch {
    return null;
  }
}

/** Without a transaction this is a read-only preview. Only the creation transaction can reserve the address. */
async function starterIpAvailable(tx?: Database, headers?: Headers | null) {
  const ip = billingEnabled() && starterIp(headers);
  if (!ip) return true;
  const { lookupHashes, primaryHashes } = starterSubjectHashes(["ip:" + ip]);
  const cache = tables.chatStateCache;
  if (tx) {
    for (const hash of lookupHashes.sort()) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"waka:starter-ip:" + hash}, 0))`);
    }
  }
  const rows = await (tx ?? db).select({ cacheKey: cache.cacheKey, value: cache.value, expiresAt: cache.expiresAt })
    .from(cache)
    .where(and(
      eq(cache.keyPrefix, STARTER_IP_PREFIX),
      inArray(cache.cacheKey, lookupHashes),
      sql`${cache.expiresAt} > now()`,
    ));
  const used = rows.reduce((sum, row) => sum + parseStarterIpCount(row.value), 0);
  if (used >= STARTER_IP_LIMIT) return false;
  if (tx) {
    const primaryKey = primaryHashes[0]!;
    const activePrimary = rows.find(row => row.cacheKey === primaryKey);
    const nextValue = String(activePrimary ? parseStarterIpCount(activePrimary.value) + 1 : 1);
    const expiresAt = activePrimary?.expiresAt ?? new Date(Date.now() + 24 * 60 * 60 * 1000);
    await tx.insert(cache).values({ keyPrefix: STARTER_IP_PREFIX, cacheKey: primaryKey, value: nextValue, expiresAt })
      .onConflictDoUpdate({ target: [cache.keyPrefix, cache.cacheKey], set: { value: nextValue, expiresAt } });
  }
  return true;
}

/**
 * Whether nobody at this address's own domain has had the starter offer. Public mail providers are not limited.
 * Without a transaction this is a read-only preview. `hash` is what the creation transaction records.
 */
async function starterDomain(user: { email: string }, tx?: Database): Promise<{ available: boolean; hash?: string }> {
  const domain = billingEnabled() && !isPlaceholderEmail(user.email) && organizationMailDomain(user.email);
  if (!domain) return { available: true };
  const { lookupHashes, primaryHashes } = starterSubjectHashes(["domain:" + domain]);
  if (tx) {
    for (const hash of lookupHashes.sort()) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`waka:starter-claim:${hash}`}, 0))`);
    }
  }
  if (await starterClaimed(tx ?? db, lookupHashes)) return { available: false };
  // Offers from before domains were recorded.
  const { user: account } = tables;
  const earlier = await (tx ?? db).$count(account, and(
    isNotNull(account.starterCreditsGrantedAt),
    sql`right(lower(${account.email}), ${domain.length + 1}::int) IN (${"@" + domain}, ${"." + domain})`,
  ));
  return { available: earlier === 0, hash: primaryHashes[0]! };
}

/** Without a transaction this is a read-only preview. In a transaction it serializes with grant issuance. */
async function starterHourlyCapAvailable(tx?: Database): Promise<{ available: boolean; capMicros: bigint | null }> {
  const capMicros = billingEnabled() ? readStarterHourlyCapMicros() : null;
  if (capMicros === null) return { available: true, capMicros: null };
  if (tx) await lockStarterHourlyCap(tx);
  return { available: !(await starterHourlyCapReached(capMicros, tx ?? db)), capMicros };
}

/**
 * Whether a team this account creates now would get the starter offer. For display only:
 * `claimStarterCreditsForNewTeam` decides, under its locks, when the team is created.
 */
export async function canClaimStarterCredits(userId: string, headers?: Headers | null): Promise<boolean> {
  const user = await db.query.user.findFirst({
    where: { id: userId }, columns: { id: true, email: true, emailVerified: true, createdAt: true, starterCreditsGrantedAt: true },
  });
  if (!user || user.starterCreditsGrantedAt !== null || (billingEnabled() && isBlockedStarterEmailDomain(user.email))) return false;
  if (await unusedEarlyAccessApproval(db, user)) return false;
  const { lookupHashes, unverified } = await starterIdentity(db, user);
  return !unverified && !(await starterClaimed(db, lookupHashes)) && (await starterDomain(user)).available
    && (await starterHourlyCapAvailable()).available
    && await starterIpAvailable(undefined, headers);
}

export async function claimStarterCreditsForNewTeam(userId: string): Promise<boolean> {
  const tx = authTransaction.getStore()?.tx;
  if (!tx) throw new Error("Team creation requires a transaction");
  const multiTeam = process.env.WAKA_MULTI_TEAM === "1";
  // Lock the creator row for the duration of team creation so concurrent requests serialize cleanly.
  const [user] = await tx
    .select({
      id: tables.user.id,
      email: tables.user.email,
      emailVerified: tables.user.emailVerified,
      createdAt: tables.user.createdAt,
      starterCreditsGrantedAt: tables.user.starterCreditsGrantedAt,
    })
    .from(tables.user)
    .where(eq(tables.user.id, userId))
    .for("no key update");
  if (!user) throw new APIError("UNAUTHORIZED");
  const headers = getCurrentAuthEndpointContext()?.headers;
  const token = headers?.get("x-waka-approval-token");
  if (token) {
    // The creator lock serializes two tabs before either can create a second team.
    const approval = await earlyAccessWelcome(token, tx, true);
    if (!approval || !user.emailVerified || approval.email !== user.email.toLowerCase()) {
      throw new APIError("FORBIDDEN", { code: "APPROVAL_ACCOUNT", message: "This approval belongs to another account" });
    }
    if (approval.claimedAt) throw new APIError("CONFLICT", { code: "APPROVAL_USED", message: "This approval has already been used" });
    if (approval.expired) throw new APIError("FORBIDDEN", { code: "APPROVAL_EXPIRED", message: "This approval has expired" });
    if (!await unusedEarlyAccessApproval(tx, user)) {
      throw new APIError("FORBIDDEN", { code: "APPROVAL_INELIGIBLE", message: "This account is not eligible for this approval" });
    }
    if (headers?.get("x-waka-approval-new-team") !== "confirmed" && await tx.query.member.findFirst({ where: { userId } })) {
      throw new APIError("CONFLICT", { code: "APPROVAL_TEAM_CHOICE", message: "Choose whether to create a new team" });
    }
  }
  if (!await hasEarlyAccess(user, tx, true)) {
    captureProductEvent("waka_early_access_blocked", { userId }, { entry_point: "team_creation" });
    throw new APIError("FORBIDDEN", { code: "EARLY_ACCESS_REQUIRED", message: "Apply for early access or ask a colleague for an invitation" });
  }
  if (!multiTeam) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('waka:single-team', 0))`);
  }
  if (!(await canCreateTeam(userId, tx))) {
    throw new APIError("FORBIDDEN", multiTeam
      ? { code: "USER_TEAM_LIMIT_REACHED", message: "You have reached your team creation limit" }
      : { code: "TEAM_LIMIT_REACHED", message: "This deployment hosts one team" });
  }
  const approval = await unusedEarlyAccessApproval(tx, user, true);
  if (approval) {
    authTransaction.getStore()!.earlyAccessApplicationId = approval.id;
    return false;
  }
  if (user.starterCreditsGrantedAt !== null || (billingEnabled() && isBlockedStarterEmailDomain(user.email))) return false;

  const { primaryHashes, lookupHashes, unverified } = await starterIdentity(tx, user);
  if (unverified) return false;
  // Lock identities, then the email domain, then the address. Preserve linked identities on a repeat claim, but consume
  // neither the identity nor the user's one-time offer when only the domain or the address stands in the way.
  for (const hash of lookupHashes.sort()) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`waka:starter-claim:${hash}`}, 0))`);
  }
  const claimed = await starterClaimed(tx, lookupHashes);
  const domain = claimed ? null : await starterDomain(user, tx);
  if (domain && !domain.available) return false;
  if (domain) {
    const cap = await starterHourlyCapAvailable(tx);
    if (!cap.available) {
      if (cap.capMicros !== null) void reportStarterHourlyCapReached(cap.capMicros);
      return false;
    }
    if (!await starterIpAvailable(tx)) return false;
  }
  const claims = [...primaryHashes, ...(domain?.hash ? [domain.hash] : [])];
  if (claims.length > 0) {
    await tx
      .insert(tables.starterCreditClaim)
      .values(claims.map((identityHash) => ({ identityHash })))
      .onConflictDoNothing();
    if (claimed) return false;
  }

  const claim = await tx.update(tables.user).set({ starterCreditsGrantedAt: sql`now()` })
    .where(and(eq(tables.user.id, userId), isNull(tables.user.starterCreditsGrantedAt)))
    .returning({ id: tables.user.id });
  return claim.length > 0;
}
