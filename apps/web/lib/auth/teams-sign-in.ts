import { defineRequestState } from "@better-auth/core/context";
import { copyMemberFiles, db, mergeMember, readS3BlobConfig, requireRow, tables, transaction, type Database } from "@waka/db";
import type { MicrosoftEntraIDProfile, MicrosoftOptions } from "better-auth/social-providers";
import { getOAuthState } from "better-auth/api";
import { and, eq, notExists, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { directoryEmail, microsoftAccountId, reserveTeamsIdentity, teamsBlocks } from "../../agent/lib/teams-member";
import { afterResponse } from "../after-response";
import { refreshTeamSites } from "../api/sites";
import { captureProductEvent } from "../analytics/product-server";
import { workspaceBlobStore } from "../api/blob-runtime";
import { isTeamsIssuer, MICROSOFT_AUTHORITY, microsoftSignInTenant, verifyMicrosoftIdToken } from "../microsoft-id-token";
import { teamsAccess } from "../teams-access";
import { readTeamsSettings, teamsEnabled } from "../teams-config";
import { isPlaceholderEmail, isTeamsPlaceholderEmail } from "./placeholder-email";
import { lockOrganization, membershipLimit } from "./team-limit";

const providerId = "microsoft";
const MERGE_TIMEOUT_MS = 15_000;

/** Opt-in: the Entra app needs another redirect URI and token claims before the button can work. */
export function teamsSignInSettings() {
  return process.env.TEAMS_SIGN_IN?.trim() === "1" ? readTeamsSettings() : null;
}

/** Who Microsoft says is signing in. `internal` is true only for a proven member of the organization, not a guest. */
type TeamsIdentity = {
  tenant: string;
  accountId: string;
  placeholder: string;
  internal: boolean;
  /** An address whose domain Microsoft verified. Any other address is attacker-controlled. */
  email: string | null;
  /** Every address in the token, verified or not. Only good for refusing someone. */
  addresses: string[];
};

const claims = z.looseObject({
  tid: z.uuid(), oid: z.uuid(), iss: z.string(), ver: z.literal("2.0"), sub: z.string().min(1),
  name: z.string().optional(), email: z.string().optional(), preferred_username: z.string().optional(), upn: z.string().optional(),
  idp: z.string().optional(), acct: z.unknown().optional(), xms_edov: z.unknown().optional(),
});

/** Reads a token whose signature was checked. Null unless it names a person in an accepted organization. */
export function teamsIdentityFrom(payload: unknown, allowedTenants?: string[]): TeamsIdentity | null {
  const token = claims.safeParse(payload).data;
  if (!token || !isTeamsIssuer(token, allowedTenants)) return null;
  const tenant = token.tid.toLowerCase();
  const directoryId = token.oid.toLowerCase();
  const address = (value: string | undefined) => value?.trim().toLowerCase() || null;
  const addresses = [token.email, token.preferred_username, token.upn].map(address).filter(value => value !== null);
  const email = address(token.email);
  const verified = [true, 1, "1", "true"].some(value => value === token.xms_edov);
  // `acct` is 0 for a member and 1 for a guest. Without the claim nobody counts as a member.
  const home = token.idp === undefined || token.idp === token.iss || token.idp === `https://sts.windows.net/${token.tid}/`;
  return {
    tenant, accountId: microsoftAccountId(tenant, directoryId), placeholder: directoryEmail(tenant, directoryId),
    internal: (token.acct === 0 || token.acct === "0") && home && !addresses.some(value => value.includes("#ext#")),
    email: verified && z.email().safeParse(email).success && !isPlaceholderEmail(email) ? email : null,
    addresses,
  };
}

/** Better Auth gives its session hook no provider profile, so this carries the identity there. */
const signingIn = defineRequestState<TeamsIdentity | null>(() => null);

const userByEmail = (database: Pick<Database, "query">, email: string) =>
  database.query.user.findFirst({ where: { email: { ilike: email.replace(/[\\%_]/g, "\\$&") } }, columns: { id: true } });

const hasSeat = async (database: Database, organizationId: string) =>
  await database.$count(tables.member, eq(tables.member.organizationId, organizationId)) < await membershipLimit(database, organizationId);

/**
 * Give a Teams-only account the person's verified address, which makes it an ordinary account. It then takes a seat in its
 * teams, so it stays Teams-only while one of them is full or has removed that address.
 */
async function promote(tx: Database, userId: string, { email, placeholder, addresses }: TeamsIdentity) {
  if (!email || await userByEmail(tx, email)) return;
  const teams = await tx.query.member.findMany({ where: { userId }, columns: { organizationId: true }, orderBy: { organizationId: "asc" } });
  for (const { organizationId } of teams) {
    await lockOrganization(tx, organizationId);
    if (!await hasSeat(tx, organizationId) || (await teamsBlocks(tx, organizationId, addresses)).length) return;
  }
  await tx.update(tables.user).set({ email, emailVerified: true }).where(eq(tables.user.id, userId));
  for (const { organizationId } of teams) await reserveTeamsIdentity(tx, organizationId, placeholder);
}

/** Whether a new person may join on their own, as with a first message in Teams: the access lists come before the switch. */
async function mayJoin(database: Database, { id, allowAutoJoin }: { id: string; allowAutoJoin: boolean }, { email, addresses }: TeamsIdentity) {
  const access = await teamsAccess(id, { email }, { unverified: addresses, database });
  return access === "listed" || (access === "open" && allowAutoJoin);
}

/**
 * Let the person into their Teams-only account, or decide that they may get one. Only an internal member of an
 * organization linked to a team qualifies, under the same rules as a first message in Teams.
 */
async function admitTeamsOnly(identity: TeamsIdentity): Promise<boolean> {
  const { tenant, accountId, placeholder, internal, addresses } = identity;
  const link = internal && await db.query.teamsConnection.findFirst({ where: { teamsTenantId: tenant }, columns: { id: true, organizationId: true } });
  if (!link || !await teamsEnabled(link.organizationId)) return false;
  const { organizationId } = link;
  return transaction(async (tx) => {
    await lockOrganization(tx, organizationId);
    const [current] = await tx.select().from(tables.teamsConnection).where(eq(tables.teamsConnection.id, link.id)).for("update");
    if (!current || (await teamsBlocks(tx, organizationId, [placeholder, ...addresses])).length) return false;
    const user = await tx.query.user.findFirst({
      where: { email: placeholder }, columns: { id: true }, with: { members: { columns: { organizationId: true } } },
    });
    // A membership left from another link of this organization is not theirs to open from here.
    if (user?.members.some(member => member.organizationId !== organizationId)) return false;
    if (!user?.members.length && !await mayJoin(tx, current, identity)) return false;
    if (user) {
      await tx.insert(tables.account).values({ id: randomUUID(), providerId, accountId, userId: user.id, updatedAt: new Date() });
      await promote(tx, user.id, identity);
    }
    return true;
  });
}

/** The address Better Auth uses to find or create the account, or null to refuse the sign-in. */
async function signInAddress(identity: TeamsIdentity): Promise<{ email: string; emailVerified: boolean } | null> {
  const { accountId, email, placeholder } = identity;
  const verified = email ? { email, emailVerified: true } : null;
  const owner = await db.query.account.findFirst({
    where: { providerId, accountId }, columns: {}, with: { user: { columns: { id: true, email: true } } },
  });
  if (owner) {
    if (email && isTeamsPlaceholderEmail(owner.user.email)) await transaction(tx => promote(tx, owner.user.id, identity));
    return verified ?? { email: owner.user.email, emailVerified: false };
  }
  // An existing account wins. Better Auth links it only when its own address is verified too.
  if (email && await userByEmail(db, email)) return verified;
  const admitted = await admitTeamsOnly(identity);
  // Never store or look up an unverified address: whoever controls it could claim the account later, or be impersonated.
  return verified ?? (admitted ? { email: placeholder, emailVerified: false } : null);
}

/**
 * Better Auth's Microsoft provider with its own profile step. The built-in one decodes the callback's ID token without
 * checking it, trusts claims Microsoft does not send, and identifies an account by the object ID without the organization.
 */
export function teamsSignInProvider({ appId, appPassword, allowedTenants }: { appId: string; appPassword: string; allowedTenants?: string[] }): MicrosoftOptions {
  return {
    clientId: appId, clientSecret: appPassword, tenantId: microsoftSignInTenant(allowedTenants), authority: MICROSOFT_AUTHORITY,
    disableDefaultScope: true, scope: ["openid", "profile", "email"], prompt: "select_account", disableIdTokenSignIn: true,
    getUserInfo: async ({ idToken }) => {
      const payload = idToken ? await verifyMicrosoftIdToken(idToken, appId).catch(() => null) : null;
      const identity = teamsIdentityFrom(payload, allowedTenants);
      if (!payload || !identity) return null;
      // Linking to a signed-in account neither opens a Teams-only account nor joins a team.
      const linking = !!(await getOAuthState())?.link;
      const address = linking ? identity.email && { email: identity.email, emailVerified: true } : await signInAddress(identity);
      if (!address) return null;
      if (!linking) await signingIn.set(identity);
      const name = typeof payload.name === "string" ? payload.name.trim() : "";
      return {
        user: { name: name || "Teams user", ...address },
        // The provider stores `oid` as the account ID.
        data: { ...payload, oid: identity.accountId } as unknown as MicrosoftEntraIDProfile,
      };
    },
  };
}

/** What signing in does to someone's place on the linked team. Read once to prepare and again under the locks. */
async function teamPlan(database: Database, link: { id: string; organizationId: string; allowAutoJoin: boolean }, userId: string, identity: TeamsIdentity) {
  const { organizationId } = link;
  const { placeholder, addresses } = identity;
  const user = await database.query.user.findFirst({ where: { id: userId }, columns: { email: true, emailVerified: true } }).then(requireRow);
  const member = await database.query.member.findFirst({ where: { organizationId, userId }, columns: { id: true } });
  const teamsOnly = user.email === placeholder;
  const source = teamsOnly ? undefined : await database.query.member.findFirst({
    where: { organizationId, user: { email: placeholder } }, columns: { id: true, userId: true },
  });
  const admissible = teamsOnly || (user.emailVerified && !isPlaceholderEmail(user.email) && await hasSeat(database, organizationId));
  const open = admissible && !(await teamsBlocks(database, organizationId, [placeholder, user.email, ...addresses])).length;
  return {
    teamsOnly, member,
    // A Teams-only membership is an existing one, so neither the switch nor the access lists strand it.
    source: member || open ? source : undefined,
    join: !member && !source && open && await mayJoin(database, link, identity),
  };
}

/**
 * Put an account that signs in with Microsoft on the team its organization is linked to, and merge the person's Teams-only
 * account into it. Returns the team when the account belongs to it, whether or not it just joined.
 */
export async function joinTeamsOrganization(userId: string): Promise<string | null> {
  const identity = await signingIn.get();
  const link = identity && await db.query.teamsConnection.findFirst({ where: { teamsTenantId: identity.tenant } });
  if (!link || !await teamsEnabled(link.organizationId)) return null;
  const { organizationId } = link;
  if (!identity.internal) {
    return await db.query.member.findFirst({ where: { organizationId, userId }, columns: { id: true } }) ? organizationId : null;
  }
  const { source } = await teamPlan(db, link, userId, identity);
  const stored = !!readS3BlobConfig(process.env) || !!process.env.WAKA_LOCAL_BLOB_DIR?.trim();
  const removeCopied = source && stored
    ? await copyMemberFiles(workspaceBlobStore(process.env, organizationId).objects(), organizationId, source.userId, userId) : null;

  const result = await transaction(async (tx) => {
    // Removals and other joins hold the team lock. Admission in Teams holds the installation row.
    await lockOrganization(tx, organizationId);
    const [current] = await tx.select().from(tables.teamsConnection).where(eq(tables.teamsConnection.id, link.id)).for("update");
    if (!current) return null;
    const plan = await teamPlan(tx, current, userId, identity);
    // The Teams-only account appeared or went away while files were copied. The next sign-in finishes the merge.
    const merge = plan.source && plan.source.id === source?.id ? plan.source : undefined;
    if (merge) {
      await mergeMember(tx, { organizationId, from: { userId: merge.userId, memberId: merge.id }, to: { userId, memberId: plan.member?.id } });
      const member = tables.member;
      await tx.delete(tables.user).where(and(
        eq(tables.user.id, merge.userId), notExists(tx.select({ one: sql`1` }).from(member).where(eq(member.userId, merge.userId))),
      ));
    } else if (plan.join) {
      await tx.insert(tables.member).values({ id: randomUUID(), organizationId, userId, role: "member" });
    } else if (!plan.member) return null;
    if (!plan.teamsOnly) await reserveTeamsIdentity(tx, organizationId, identity.placeholder);
    return { joined: !plan.member, merged: !!merge, teamsOnly: plan.teamsOnly };
  }, { timeout: MERGE_TIMEOUT_MS });
  if (result?.merged) await removeCopied?.().catch(() => console.error(JSON.stringify({ event: "waka.teams_merge_cleanup.failed", orgId: organizationId })));
  if (result?.joined) {
    if (!result.teamsOnly) afterResponse(() => refreshTeamSites(organizationId));
    captureProductEvent("waka_channel_member_joined", { orgId: organizationId, userId, source: "web" }, {
      channel: "teams", account_kind: result.teamsOnly ? "placeholder" : "account",
    });
  }
  return result && organizationId;
}
