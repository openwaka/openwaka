import { db } from "@waka/db";
import { callSlackApi } from "eve/channels/slack";

import { isOrgAdminRole } from "../../lib/api/org-role";
import { isPlaceholderEmail } from "../../lib/auth/placeholder-email";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { SLACK_VERIFICATION_MS, verificationApi } from "./slack-channel-meta";
import { slackProfile, type SlackUser } from "./slack-member";
import { memberScope, type MemberAuth } from "./tool-support";

/**
 * Who may connect the team's ad and social accounts, and who may manage them. Every path asks here: the chat tools, a
 * finished sign-in, and the Disconnect button in Slack and web chat. A team policy for this belongs in
 * `teamAccountAccess` and nowhere else.
 *
 * - `connect`: every full member of the company. The job role a person picks for themselves is never read.
 * - `manage`: team admins. Disconnecting, billing, access and the Page an account posts as.
 */
export type TeamAccountAction = "connect" | "manage";
/** `unverified` means that the check itself failed. Callers refuse it like the others, but may ask the person to try again. */
export type TeamAccountAccess = "allowed" | "admin_required" | "not_full_member" | "unverified";

export type TeamAccountActor = {
  organizationId: string;
  userId: string;
  /** The Slack account the person is writing from, which says more than their email address. */
  slack?: { teamId: string; userId: string };
};

/** The person in this chat, or null for Slack guests, other organizations and anything that is not a person. */
export function teamAccountActor(auth: MemberAuth): TeamAccountActor | null {
  const scope = memberScope(auth);
  if (auth.current?.principalType !== "user" || !scope?.userId || !scope.memberId) return null;
  const { slackTeamId, slackUserId } = auth.current.attributes;
  return {
    organizationId: scope.orgId, userId: scope.userId,
    ...(typeof slackTeamId === "string" && typeof slackUserId === "string" && { slack: { teamId: slackTeamId, userId: slackUserId } }),
  };
}

/** Read from the database and Slack on every call, as a role or a membership can change between two steps. */
export async function teamAccountAccess(actor: TeamAccountActor | null, action: TeamAccountAction): Promise<TeamAccountAccess> {
  const refused = action === "manage" ? "admin_required" : "not_full_member";
  if (!actor) return refused;
  try {
    const member = await db.query.member.findFirst({
      where: { organizationId: actor.organizationId, userId: actor.userId }, columns: { role: true }, with: { user: { columns: { email: true } } },
    });
    if (!member) return refused;
    if (isOrgAdminRole(member.role)) return "allowed";
    if (action === "manage") return "admin_required";
    return await slackStanding(actor, member.user.email);
  } catch {
    return "unverified";
  }
}

/** Throws unless the person in this chat is a team admin now. `refusal` names the change and who can make it. */
export async function requireTeamAdmin(auth: MemberAuth, refusal: string) {
  const access = await teamAccountAccess(teamAccountActor(auth), "manage");
  if (access === "allowed") return;
  throw new Error(access === "unverified" ? "Waka could not check whether this person is a team admin. Nothing was changed. Try again in a moment." : refusal);
}

/** What the connect tools answer when the person may not connect an account, or null when they may. */
export function connectRefusal(access: TeamAccountAccess, accounts: "ad accounts" | "social accounts") {
  if (access === "allowed") return null;
  if (access === "unverified") {
    return { ok: false, status: "membership_unverified", error: `Waka could not check that this person is a full member of the company, so no sign-in was started or confirmed. Try again in a moment. A team admin can also connect the team's ${accounts}.` };
  }
  return { ok: false, status: "not_full_member", error: `Only full members of the company can connect ${accounts}. Guests and people from other organizations cannot. Ask a full member or a team admin to do it.` };
}

/**
 * A guest in the company's Slack can still be a member of the Waka team, by invitation or join link, and can write from web
 * chat. So a team that uses Slack is asked there. Someone Slack does not know counts by their Waka membership alone.
 */
async function slackStanding(actor: TeamAccountActor, email: string): Promise<TeamAccountAccess> {
  const links = await db.query.slackConnection.findMany({ where: { organizationId: actor.organizationId }, columns: { slackTeamId: true } });
  if (actor.slack && !links.some(link => link.slackTeamId === actor.slack!.teamId)) return "unverified";
  let standing: TeamAccountAccess = "allowed";
  for (const { slackTeamId } of links) {
    if (actor.slack && actor.slack.teamId !== slackTeamId) continue;
    // A Slack-only account has no address to look up.
    if (!actor.slack && isPlaceholderEmail(email)) return "unverified";
    const connection = await slackConnectionForTeam(slackTeamId, true);
    if (connection?.organizationId !== actor.organizationId) return "unverified";
    const response = await callSlackApi({
      botToken: connection.botToken, api: verificationApi(AbortSignal.timeout(SLACK_VERIFICATION_MS)),
      ...(actor.slack ? { operation: "users.info", body: { user: actor.slack.userId } } : { operation: "users.lookupByEmail", body: { email } }),
    });
    if (!response.ok) {
      if (!actor.slack && response.error === "users_not_found") continue;
      return "unverified";
    }
    const user = response.user as SlackUser | undefined;
    if (!user?.id || (actor.slack && user.id !== actor.slack.userId)) return "unverified";
    // Deactivated, a bot, or from another workspace.
    const profile = slackProfile(user, user.id, slackTeamId);
    if (!profile || profile.guest || user.is_external) return "not_full_member";
    if (!profile.internalMember) standing = "unverified";
  }
  return standing;
}
