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
import { isPlaceholderEmail } from "./placeholder-email";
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

/**
 * Add an account that is signing in with Slack to the team its Slack workspace is connected to, as a member. Slack must
 * confirm now, through the team's own connection, that this is a full member of the workspace with the account's email.
 * Someone an admin removed stays out. Returns the team when the account belongs to it, whether or not it just joined.
 */
export async function joinSlackWorkspaceTeam(userId: string): Promise<string | null> {
  const identity = await slackIdentity.get();
  // Read the connection fresh: a workspace that was just disconnected must not admit anyone.
  const connection = identity && await slackConnectionForTeam(identity.slackTeamId, true);
  if (!connection) return null;
  const { organizationId, slackTeamId, botToken } = connection;
  const { slackUserId } = identity;
  const isMember = async (database: Database) =>
    Boolean(await database.query.member.findFirst({ where: { organizationId, userId }, columns: { id: true } }));
  if (await isMember(db)) return organizationId;

  const user = await db.query.user.findFirst({ where: { id: userId }, columns: { email: true, emailVerified: true } }).then(requireRow);
  const email = user.email.toLowerCase();
  if (!user.emailVerified || isPlaceholderEmail(email)) return null;
  const isBlocked = async (database: Database) => Boolean(await database.query.slackAutoJoinBlock.findFirst({
    where: { organizationId, email: { in: [email, placeholderEmail(slackTeamId, slackUserId)] } }, columns: { email: true },
  }));
  if (await isBlocked(db)) return null;

  const response = await callSlackApi({
    botToken, api: verificationApi(AbortSignal.timeout(SLACK_VERIFICATION_MS)), operation: "users.info", body: { user: slackUserId },
  });
  if (!response.ok) throw new Error("Slack could not verify the member.");
  const slackUser = response.user as SlackUser | undefined;
  const profile = slackProfile(slackUser, slackUserId, slackTeamId);
  if (!profile?.internalMember || slackUser?.is_email_confirmed !== true || profile.email !== email) return null;

  const result = await transaction(async (tx) => {
    // Removals and other joins hold this lock too, so one that committed while Slack was answering is seen here.
    await lockOrganization(tx, organizationId);
    if (await isMember(tx)) return "member";
    if (await isBlocked(tx)) return null;
    if (await tx.$count(tables.member, eq(tables.member.organizationId, organizationId)) >= await membershipLimit(tx, organizationId)) return null;
    const inserted = await tx.insert(tables.member).values({ id: randomUUID(), organizationId, userId, role: "member" })
      .onConflictDoNothing({ target: [tables.member.organizationId, tables.member.userId] }).returning({ id: tables.member.id });
    return inserted.length > 0 ? "joined" : "member";
  });
  if (result === "joined") {
    afterResponse(() => refreshTeamSites(organizationId));
    captureProductEvent("waka_channel_member_joined", { orgId: organizationId, userId, source: "slack" }, { channel: "slack", account_kind: "account" });
  }
  return result && organizationId;
}
