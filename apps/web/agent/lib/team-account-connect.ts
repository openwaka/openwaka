import { db, tables } from "@waka/db";
import { and, asc, eq, gt, inArray, lte } from "drizzle-orm";
import { z } from "zod";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { CONNECTED_ACCOUNT_COPY, type AccountKind, type DisconnectStatus } from "../../lib/connected-account-copy";
import { emailLocale, type Locale } from "../../lib/locale";
import { bestEffortNotice, sendNotice } from "../../lib/notification-emails";
import { connectedAccountMarker } from "../../lib/web-chat";
import { adsPlatformName } from "./ads-approval-copy";
import { adsRequest, listOrgConnections, type AdsConnection } from "./ads-client";
import { AisaApiError, aisaApiConfigFromEnv, findOrgProfileId, type AisaApiConfig } from "./aisa-api";
import { cardText } from "./connector-approval-copy";
import { postSlackAdminCard } from "./skill-review";
import { socialPlatformName } from "./social-approval-copy";
import { listTeamAccounts, socialRequest, type SocialAccount } from "./social-client";
import { teamAccountAccess, type TeamAccountActor } from "./team-account-access";
import { slackConnectedAccountCard } from "./team-account-cards";
import { record } from "./tool-support";

/**
 * Follows an ad or social sign-in to its end. The person signs in on AIsa's page, which never calls Waka back, and the new
 * account works for the team at once. So Waka keeps a note of every sign-in it starts and looks at it again when the person
 * says they are done, and every minute in the background, so that the admins hear about the account either way.
 */

type Accounts = { ads: AdsConnection; social: SocialAccount };
type Team = { orgId: string; profileId: string };

const cache = tables.chatStateCache;
const PENDING = "openwaka:account-sign-in";
const SETTLED = "openwaka:account-sign-in-done";
const KEEP_MS = 24 * 60 * 60_000;
/** How long a finished sign-in waits for a check that fails, before the admins are told without it. */
const UNVERIFIED_MS = 60 * 60_000;
const POLL_BATCH = 50;
const POLL_PARALLEL = 5;
const POLL_BUDGET_MS = 40_000;
const REQUEST_MS = 20_000;

const signInSchema = z.object({
  userId: z.string(),
  slack: z.object({ teamId: z.string(), userId: z.string() }).optional(),
  /** The team's accounts when the sign-in started. */
  existing: z.array(z.string()),
  startedAt: z.number(),
});
type SignIn = z.infer<typeof signInSchema>;

const cacheKey = (orgId: string, kind: AccountKind, sessionId: string) => `${orgId}:${kind}:${sessionId}`;

export async function teamAccountsOf<K extends AccountKind>(config: AisaApiConfig, kind: K, team: Team, signal: AbortSignal): Promise<Accounts[K][]> {
  const list = kind === "ads" ? listOrgConnections : listTeamAccounts;
  return await list(config, team.orgId, team.profileId, signal) as Accounts[K][];
}

function accountLabel(kind: AccountKind, account: AdsConnection | SocialAccount) {
  const handle = kind === "social" && account.username ? "@" + account.username.replace(/^@/, "") : null;
  return {
    service: kind === "ads" ? adsPlatformName(account.platform) : socialPlatformName(account.platform),
    account: handle ?? account.displayName ?? account.username ?? account.id,
  };
}

/** Called before the person gets the link. Without the note nobody would hear about the account, so a failure stops the sign-in. */
export async function rememberSignIn(kind: AccountKind, actor: TeamAccountActor, sessionId: string, existing: string[]) {
  const note: SignIn = { userId: actor.userId, ...(actor.slack && { slack: actor.slack }), existing, startedAt: Date.now() };
  await db.insert(cache).values({
    keyPrefix: PENDING, cacheKey: cacheKey(actor.organizationId, kind, sessionId),
    value: JSON.stringify(note), expiresAt: new Date(Date.now() + KEEP_MS),
  });
}

function readNote(value: string): SignIn | null {
  try {
    return signInSchema.parse(JSON.parse(value));
  } catch {
    return null;
  }
}

export type SignInResult<K extends AccountKind> =
  | { status: "connected"; account: Accounts[K] }
  | { status: "pending" | "not_found" | "not_full_member" | "unverified" }
  | { status: "failed"; state: string; error: string; userFixable?: boolean };

/** Where a sign-in stands, for the person who started it. Anyone else's reads as not found. */
export async function checkSignIn<K extends AccountKind>(
  config: AisaApiConfig, kind: K, team: Team, userId: string, sessionId: string, signal: AbortSignal,
): Promise<SignInResult<K>> {
  const row = await db.query.chatStateCache.findFirst({
    where: { keyPrefix: { in: [PENDING, SETTLED] }, cacheKey: cacheKey(team.orgId, kind, sessionId), expiresAt: { gt: new Date() } },
  });
  const note = row && readNote(row.value);
  if (!note || note.userId !== userId) return { status: "not_found" };
  return followSignIn(config, kind, team, sessionId, note, row.keyPrefix === SETTLED, "chat", signal);
}

async function followSignIn<K extends AccountKind>(
  config: AisaApiConfig, kind: K, team: Team, sessionId: string, note: SignIn, settled: boolean, surface: "chat" | "background", signal: AbortSignal,
): Promise<SignInResult<K>> {
  const request = kind === "ads" ? adsRequest : socialRequest;
  const session = record((await request(config, { method: "GET", path: `/apis/v1/${kind}/connect/sessions/${sessionId}`, orgId: team.orgId, signal })).body);
  const state = typeof session?.state === "string" ? session.state : "unknown";
  if (["failed", "expired", "cancelled", "canceled", "error"].includes(state)) {
    await claim(team.orgId, kind, sessionId);
    const problem = record(session?.error);
    return {
      status: "failed", state, error: typeof problem?.message === "string" ? problem.message.slice(0, 300) : "The sign-in did not finish.",
      ...(typeof problem?.isUserFixable === "boolean" && { userFixable: problem.isUserFixable }),
    };
  }
  const made = kind === "ads" ? session?.connectionId : session?.accountId;
  if (state !== "completed" || typeof made !== "string") return { status: "pending" };
  const foreign = typeof session?.profileId === "string" && session.profileId !== team.profileId;
  const account = foreign ? undefined : (await teamAccountsOf(config, kind, team, signal)).find(item => item.id === made);
  if (!account) {
    await claim(team.orgId, kind, sessionId);
    return { status: "not_found" };
  }
  if (settled) return { status: "connected", account };
  const again = note.existing.includes(account.id);
  const actor: TeamAccountActor = { organizationId: team.orgId, userId: note.userId, ...(note.slack && { slack: note.slack }) };
  const access = await teamAccountAccess(actor, "connect");
  // Tell the admins rather than leave an account that nobody checked unannounced.
  if (access === "unverified" && Date.now() - note.startedAt < UNVERIFIED_MS) return { status: "unverified" };
  if (access !== "allowed" && access !== "unverified" && !again) {
    // They left the team or became a guest after the link was sent.
    try {
      await removeAccount(config, kind, team.orgId, account.id, signal);
    } catch (error) {
      if (!(error instanceof AisaApiError) || error.httpStatus !== 404) throw error;
    }
    if (await claim(team.orgId, kind, sessionId)) {
      captureProductEvent("waka_team_account_changed", { orgId: team.orgId, userId: note.userId, source: "agent" }, { kind, action: "refused", surface });
    }
    return { status: "not_full_member" };
  }
  if (await claim(team.orgId, kind, sessionId)) {
    try {
      await announceAccount(kind, actor, account, again, sessionId, surface);
    } catch {
      // The next check announces it.
      console.warn("[accounts] Could not tell the admins about a connected account");
      await db.update(cache).set({ keyPrefix: PENDING }).where(at(SETTLED, team.orgId, kind, sessionId));
    }
  }
  return { status: "connected", account };
}

const at = (prefix: string, orgId: string, kind: AccountKind, sessionId: string) =>
  and(eq(cache.keyPrefix, prefix), eq(cache.cacheKey, cacheKey(orgId, kind, sessionId)));

/** True for the one caller that settles the sign-in. The note stays, so the person can still ask about it. */
async function claim(orgId: string, kind: AccountKind, sessionId: string) {
  const rows = await db.update(cache).set({ keyPrefix: SETTLED }).where(at(PENDING, orgId, kind, sessionId)).returning({ key: cache.cacheKey });
  return rows.length > 0;
}

/** Tells every admin except the person who connected it, in web chat and in a Slack DM, or else by email. Throws when it reached none of them. */
export async function announceAccount(
  kind: AccountKind, actor: TeamAccountActor, account: AdsConnection | SocialAccount, again: boolean, id: string, surface: "chat" | "background",
) {
  const { organizationId, userId } = actor;
  const [organization, member, admins] = await Promise.all([
    db.query.organization.findFirst({ where: { id: organizationId }, columns: { name: true } }),
    db.query.member.findFirst({ where: { organizationId, userId }, columns: { role: true }, with: { user: { columns: { name: true, email: true } } } }),
    db.query.member.findMany({
      where: { organizationId, role: "admin", userId: { ne: userId } }, columns: { id: true }, orderBy: { createdAt: "asc", id: "asc" },
      with: { user: { columns: { id: true, name: true, email: true, emailVerified: true, locale: true } } },
    }),
  ]);
  if (!organization) return;
  const label = accountLabel(kind, account);
  const facts = (locale: Locale) => ({ member: member?.user.name.trim() || member?.user.email || CONNECTED_ACCOUNT_COPY[locale].someone, ...label, again });
  const { deliverConnectedAccount } = await import("../channels/web");
  const sent = await Promise.all(admins.map(async admin => {
    const locale = emailLocale(admin.user.locale);
    const copy = CONNECTED_ACCOUNT_COPY[locale];
    const title = copy.title(facts(locale));
    const reached = (send: Promise<boolean>) => send.catch(() => false);
    const [web, slack] = await Promise.all([
      reached(deliverConnectedAccount(admin.id, `${kind}:${id}`, `${connectedAccountMarker(kind, account.id)}\n\n${cardText(title, "waka-web")}`).then(() => true)),
      reached(postSlackAdminCard(organizationId, admin, slackConnectedAccountCard(kind, account.id, cardText(title, "waka-slack"), locale)).then(Boolean)),
    ]);
    if (!slack && admin.user.emailVerified) {
      await bestEffortNotice(() => sendNotice(admin.user, language => ({ kind: "account_connected", accountKind: kind, team: organization.name, ...facts(language) })));
    }
    return web || slack;
  }));
  if (sent.length && !sent.some(Boolean)) throw new Error("No admin could be told about the account.");
  captureProductEvent("waka_team_account_changed", { orgId: organizationId, userId, source: "agent" }, {
    kind, action: again ? "signed_in_again" : "connected", surface, by: member?.role === "admin" ? "admin" : "member",
  });
}

async function removeAccount(config: AisaApiConfig, kind: AccountKind, orgId: string, id: string, signal: AbortSignal) {
  const request = { method: "DELETE" as const, change: true, orgId, signal };
  if (kind === "ads") await adsRequest(config, { ...request, path: `/apis/v1/ads/connections/${encodeURIComponent(id)}` });
  else await socialRequest(config, { ...request, path: `/apis/v1/social/accounts/${encodeURIComponent(id)}` });
}

/** The account when it is connected for this team now. The ID comes from a button and never grants access to anything. */
async function connectedAccount(kind: AccountKind, orgId: string, id: string, signal: AbortSignal) {
  const config = aisaApiConfigFromEnv();
  const profileId = config && await findOrgProfileId(config, orgId, signal);
  const account = profileId ? (await teamAccountsOf(config!, kind, { orgId, profileId }, signal)).find(item => item.id === id) : undefined;
  return account && { config: config!, account };
}

/** What the card in web chat shows now. */
export async function connectedAccountState(actor: TeamAccountActor, kind: AccountKind, id: string): Promise<"connected" | "gone" | "admin_required" | "failed"> {
  const access = await teamAccountAccess(actor, "manage");
  if (access !== "allowed") return access === "unverified" ? "failed" : "admin_required";
  try {
    return await connectedAccount(kind, actor.organizationId, id, AbortSignal.timeout(REQUEST_MS)) ? "connected" : "gone";
  } catch {
    return "failed";
  }
}

/** The Disconnect button. One click, so the role is read here, at the moment of the change, whatever the card said. */
export async function disconnectAccount(actor: TeamAccountActor, kind: AccountKind, id: string, surface: "web" | "slack"): Promise<DisconnectStatus> {
  const access = await teamAccountAccess(actor, "manage");
  if (access !== "allowed") return access === "unverified" ? "failed" : "admin_required";
  const signal = AbortSignal.timeout(REQUEST_MS);
  try {
    const found = await connectedAccount(kind, actor.organizationId, id, signal);
    if (!found) return "gone";
    await removeAccount(found.config, kind, actor.organizationId, found.account.id, signal);
  } catch (error) {
    if (error instanceof AisaApiError && error.httpStatus === 404) return "gone";
    return error instanceof AisaApiError && error.outcome === "unknown" ? "unknown" : "failed";
  }
  captureProductEvent("waka_team_account_changed", { orgId: actor.organizationId, userId: actor.userId, source: "agent" }, { kind, action: "disconnected", surface, by: "admin" });
  return "disconnected";
}

/** Looks at the sign-ins nobody has reported as done. */
export async function pollSignIns(now = Date.now) {
  const config = aisaApiConfigFromEnv();
  if (!config) return { settled: 0 };
  const started = now();
  await db.delete(cache).where(and(inArray(cache.keyPrefix, [PENDING, SETTLED]), lte(cache.expiresAt, new Date(started))));
  const rows = await db.select().from(cache).where(and(eq(cache.keyPrefix, PENDING), gt(cache.expiresAt, new Date(started)))).orderBy(asc(cache.updatedAt)).limit(POLL_BATCH);
  let settled = 0;
  for (let next = 0; next < rows.length && now() - started < POLL_BUDGET_MS; next += POLL_PARALLEL) {
    await Promise.all(rows.slice(next, next + POLL_PARALLEL).map(async row => {
      const [orgId, kind, sessionId] = row.cacheKey.split(":") as [string, AccountKind, string];
      const note = readNote(row.value);
      try {
        const signal = AbortSignal.timeout(REQUEST_MS);
        const profileId = note && await findOrgProfileId(config, orgId, signal);
        if (!note || !profileId) return void await claim(orgId, kind, sessionId);
        const { status } = await followSignIn(config, kind, { orgId, profileId }, sessionId, note, false, "background", signal);
        if (status === "connected") settled += 1;
      } catch (error) {
        if (error instanceof AisaApiError && error.httpStatus === 404) await claim(orgId, kind, sessionId);
        else console.warn("[accounts] Could not check a sign-in");
      } finally {
        // The next run starts with the ones that waited longest.
        await db.update(cache).set({ updatedAt: new Date() }).where(at(PENDING, orgId, kind, sessionId));
      }
    }));
  }
  return { settled };
}
