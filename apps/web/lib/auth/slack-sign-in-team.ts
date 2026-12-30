import { defineRequestState } from "@better-auth/core/context";
import { db, requireRow, tables, transaction, type Database } from "@waka/db";
import { eq } from "drizzle-orm";
import { callSlackApi } from "eve/channels/slack";
import { randomUUID } from "node:crypto";

import { SLACK_VERIFICATION_MS, verificationApi } from "../../agent/lib/slack-channel-meta";
import { placeholderEmail, slackProfile, type SlackUser } from "../../agent/lib/slack-member";
import { afterResponse } from "../after-response";
import { refreshTeamSites } from "../api/sites";
import { captureProductEvent } from "../analytics/product-server";
import { slackConnectionForTeam } from "../slack-connection";
import { copyChannelMemberFiles, MERGE_TIMEOUT_MS, mergeChannelMember } from "./channel-member-merge";
import { isPlaceholderEmail, SLACK_EMAIL_DOMAIN, slackPlaceholderPrefix } from "./placeholder-email";
import { lockOrganization, membershipLimit } from "./team-limit";

/** Who Slack says is signing in. Better Auth gives its session hook no provider profile, so this carries it there. */
const slackIdentity = defineRequestState<{ slackTeamId: string; slackUserId: string } | null>(() => null);

/** The Slack provider's `mapProfileToUser`: it changes no user field. */
export async function rememberSlackIdentity(profile: Record<string, unknown>) {
  const slackTeamId = profile["https://slack.com/team_id"];
  const slackUserId = profile["https://slack.com/user_id"];
  if (profile.email_verified === true && typeof slackTeamId === "string" && typeof slackUserId === "string") {
    await slackIdentity.set({ slackTeamId, slackUserId });
  }
  return {};
}

/**
 * The Slack workspace a sign-in should open when it returns to a Doc: the one connected to the Doc's team. Someone who
 * belongs to several workspaces with one email otherwise lands in whichever Slack picks, outside the Doc's team.
 */
export async function slackWorkspaceForReturn(callbackURL: unknown): Promise<string | null> {
  if (typeof callbackURL !== "string" || !URL.canParse(callbackURL, "http://localhost")) return null;
  const url = new URL(callbackURL, "http://localhost");
  const docId = /^\/p\/([a-z0-9_-]+)(?:[/?]|$)/i.exec(url.searchParams.get("next") ?? url.pathname)?.[1];
  if (!docId) return null;
  const [row] = await db.select({ slackTeamId: tables.slackConnection.slackTeamId }).from(tables.doc)
    .innerJoin(tables.slackConnection, eq(tables.slackConnection.organizationId, tables.doc.organizationId))
    .where(eq(tables.doc.id, docId)).limit(1);
  return row?.slackTeamId ?? null;
}

/** Whether Slack, asked with the team's own connection, confirms a full member of the workspace with this email. Returns their Slack user ID. */
async function confirmedSlackMember({ slackTeamId, botToken }: { slackTeamId: string; botToken: string }, email: string, slackUserId?: string) {
  const response = await callSlackApi({
    botToken, api: verificationApi(AbortSignal.timeout(SLACK_VERIFICATION_MS)),
    operation: slackUserId ? "users.info" : "users.lookupByEmail", body: slackUserId ? { user: slackUserId } : { email },
  });
  if (response.error === "users_not_found") return null;
  if (!response.ok) throw new Error("Slack could not verify the member.");
  const slackUser = response.user as SlackUser | undefined;
  const id = slackUserId ?? slackUser?.id;
  const profile = id ? slackProfile(slackUser, id, slackTeamId) : null;
  return id && profile?.internalMember && slackUser?.is_email_confirmed === true && profile.email === email ? id : null;
}

async function blockedFromTeam(database: Database, organizationId: string, slackTeamId: string, email: string, slackUserId: string) {
  return Boolean(await database.query.slackAutoJoinBlock.findFirst({
    where: { organizationId, email: { in: [email, placeholderEmail(slackTeamId, slackUserId)] } }, columns: { email: true },
  }));
}

/**
 * The name of the Slack workspace where someone who cannot open a Doc could: signing in there with Slack would join them
 * to the Doc's team. Null for everyone else, so a Doc link tells an outsider neither whose Doc it is nor that it exists.
 */
export async function slackWorkspaceForReader(docId: string, userId: string): Promise<string | null> {
  const doc = await db.query.doc.findFirst({ where: { id: docId }, columns: { organizationId: true, visibility: true } });
  if (!doc || doc.visibility === "specific") return null;
  const { organizationId } = doc;
  const [member, user, connected] = await Promise.all([
    db.query.member.findFirst({ where: { organizationId, userId }, columns: { id: true } }),
    db.query.user.findFirst({ where: { id: userId }, columns: { email: true, emailVerified: true } }),
    db.query.slackConnection.findFirst({ where: { organizationId }, columns: { slackTeamId: true } }),
  ]);
  const email = user?.email.toLowerCase();
  if (member || !email || !user?.emailVerified || isPlaceholderEmail(email)) return null;
  const connection = connected && await slackConnectionForTeam(connected.slackTeamId, true);
  const slackUserId = connection && await confirmedSlackMember(connection, email);
  if (!slackUserId || await blockedFromTeam(db, organizationId, connection.slackTeamId, email, slackUserId)) return null;
  if (await db.$count(tables.member, eq(tables.member.organizationId, organizationId)) >= await membershipLimit(db, organizationId)) return null;
  return connection.slackTeamName;
}

type Connection = NonNullable<Awaited<ReturnType<typeof slackConnectionForTeam>>>;

/** The account's own membership, and the one the same person has from using Waka in Slack before they had an account. */
async function memberships(database: Database, organizationId: string, userId: string, slackOnlyEmail: string) {
  const member = await database.query.member.findFirst({ where: { organizationId, userId }, columns: { id: true } });
  const slackOnly = await database.query.member.findFirst({
    where: { organizationId, user: { email: slackOnlyEmail } }, columns: { id: true, userId: true },
  });
  return { member, slackOnly };
}

/**
 * Put an account on the connected team as the Slack user it was confirmed to be, and merge the person's Slack-only
 * account into it. Otherwise Waka takes them for the account from then on, and the tasks and triggers they made in Slack
 * stop because their creator can no longer be found there.
 */
async function placeOnTeam({ organizationId, slackTeamId }: Connection, userId: string, email: string, slackUserId: string) {
  const slackOnlyEmail = placeholderEmail(slackTeamId, slackUserId);
  // Someone on the team keeps their place. Anyone else needs a free seat, and must not have been removed or have left.
  const admissible = async (database: Database) => !await blockedFromTeam(database, organizationId, slackTeamId, email, slackUserId)
    && await database.$count(tables.member, eq(tables.member.organizationId, organizationId)) < await membershipLimit(database, organizationId);
  const before = await memberships(db, organizationId, userId, slackOnlyEmail);
  if (!before.member && !await admissible(db)) return null;
  const removeCopied = before.slackOnly ? await copyChannelMemberFiles(organizationId, before.slackOnly, userId, "from-slack") : null;

  const result = await transaction(async (tx) => {
    // Removals and other joins hold this lock too, so one that committed while Slack was answering is seen here.
    await lockOrganization(tx, organizationId);
    const { member, slackOnly } = await memberships(tx, organizationId, userId, slackOnlyEmail);
    if (!member && !await admissible(tx)) return null;
    // A Slack-only account that appeared while files were copied waits for the next sign-in.
    const merged = !!slackOnly && slackOnly.id === before.slackOnly?.id;
    if (merged) await mergeChannelMember(tx, organizationId, slackOnly, { userId, memberId: member?.id });
    else if (!member) await tx.insert(tables.member).values({ id: randomUUID(), organizationId, userId, role: "member" });
    return { joined: !member, merged };
  }, { timeout: MERGE_TIMEOUT_MS });
  if (result?.merged) await removeCopied?.().catch(() => console.error(JSON.stringify({ event: "waka.slack_merge_cleanup.failed", orgId: organizationId })));
  return result;
}

/**
 * Add an account that is signing in with Slack to the team its Slack workspace is connected to, as a member, and merge
 * what the person did in Slack without an account into it. Slack must confirm now, through the team's own connection,
 * that this is a full member of the workspace with the account's email. Someone an admin removed stays out. Returns the
 * team when the account belongs to it, whether or not it just joined.
 */
export async function joinSlackWorkspaceTeam(userId: string): Promise<string | null> {
  const identity = await slackIdentity.get();
  // Read the connection fresh: a workspace that was just disconnected must not admit anyone.
  const connection = identity && await slackConnectionForTeam(identity.slackTeamId, true);
  if (!connection) return null;
  const { organizationId, slackTeamId } = connection;
  const { slackUserId } = identity;
  const { member, slackOnly } = await memberships(db, organizationId, userId, placeholderEmail(slackTeamId, slackUserId));
  if (member && !slackOnly) return organizationId;

  try {
    const email = await verifiedEmail(userId);
    if (!email) return member ? organizationId : null;
    if (!member && await blockedFromTeam(db, organizationId, slackTeamId, email, slackUserId)) return null;
    if (!await confirmedSlackMember(connection, email, slackUserId)) return member ? organizationId : null;
    const result = await placeOnTeam(connection, userId, email, slackUserId);
    if (result?.joined) {
      afterResponse(() => refreshTeamSites(organizationId));
      captureProductEvent("waka_channel_member_joined", { orgId: organizationId, userId, source: "slack" }, { channel: "slack", account_kind: "account" });
    }
    return result && organizationId;
  } catch (error) {
    // Someone already on the team still opens it. The next Slack sign-in tries the merge again.
    if (!member) throw error;
    mergeFailed(organizationId, error);
    return organizationId;
  }
}

/**
 * Merge the Slack-only account of someone who joined the team another way, such as by invitation. They may never sign in
 * with Slack, so ask Slack who has their email. Best effort: it needs the team's Slack connection.
 */
export async function mergeSlackOnlyMember(organizationId: string, userId: string): Promise<void> {
  try {
    const connected = await db.query.slackConnection.findFirst({ where: { organizationId }, columns: { slackTeamId: true } });
    const email = connected && await verifiedEmail(userId);
    if (!email) return;
    const { slackTeamId } = connected;
    const anySlackOnly = await db.query.member.findFirst({
      where: { organizationId, user: { email: { like: `${slackPlaceholderPrefix(slackTeamId)}%@${SLACK_EMAIL_DOMAIN}` } } }, columns: { id: true },
    });
    const connection = anySlackOnly && await slackConnectionForTeam(slackTeamId, true);
    const slackUserId = connection && await confirmedSlackMember(connection, email);
    if (!slackUserId || connection.organizationId !== organizationId) return;
    const { member, slackOnly } = await memberships(db, organizationId, userId, placeholderEmail(slackTeamId, slackUserId));
    if (member && slackOnly) await placeOnTeam(connection, userId, email, slackUserId);
  } catch (error) {
    mergeFailed(organizationId, error);
  }
}

async function verifiedEmail(userId: string): Promise<string | null> {
  const user = await db.query.user.findFirst({ where: { id: userId }, columns: { email: true, emailVerified: true } }).then(requireRow);
  return user.emailVerified && !isPlaceholderEmail(user.email) ? user.email.toLowerCase() : null;
}

function mergeFailed(orgId: string, error: unknown) {
  console.error(JSON.stringify({ event: "waka.slack_merge.failed", orgId, reason: error instanceof Error ? error.name : "unknown" }));
}
