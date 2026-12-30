import { db } from "@waka/db";
import type { z } from "zod";

import { reminderChannelName, sessionIdentity } from "./identity";
import { externalRoom } from "./teams-external";
import { patientTeamsCheck } from "./teams-channel-members";
import { scheduledTeamsPrincipal, teamsRun } from "./teams-scheduled";
import { teamsEnabled } from "../../lib/teams-config";
import { resolveSlackChannelPolicy } from "../../lib/slack-channel-policy";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { readSlackRoom } from "./slack-channel-meta";
import { goalWakeIssuerPrefix, isGoalWake } from "./goal-auth";
import { slackThreadTarget, verifySlackScheduledRun } from "./slack-auth";
import { currentEmailLink } from "./email-auth";
import { currentImessageLink, verifyImessageScheduledRun } from "./imessage-auth";
import { APPROVAL_UNATTENDED } from "./step-answers";
import { currentTelegramLink, verifyTelegramScheduledRun } from "./telegram-auth";
import { webTurnAllowed } from "./web-conversation";
import { verifyWebScheduledRun } from "./web-scheduled";
import { MEMBER_AUTHENTICATORS, verifyInteractiveWhatsapp, verifyScheduledRun } from "./whatsapp-auth";

export type MemberAuth = {
  /** Set by goalReplyAuth only for the final reply of a refused Slack check. */
  refusedSlackGoal?: string;
  current?: {
    principalType: string;
    principalId: string;
    issuer?: string;
    authenticator: string;
    attributes: Record<string, unknown>;
  } | null;
};

export function isExternalSlackSender(auth: MemberAuth) {
  const principal = auth.current;
  return principal?.authenticator === "waka-slack" && principal.principalType === "service" &&
    principal.attributes.slackExternalSender === "true";
}

/** An installation-owned Slack task has no team member's Doc access, even after the audience changes. */
export function isSlackDocGuest(auth: MemberAuth) {
  const current = auth.current;
  return isExternalSlackSender(auth) || (current?.authenticator === "waka-slack" &&
    current.principalType === "service" && !!current.attributes.scheduledOccurrenceId &&
    !current.attributes.scheduledRecipientMemberId && !current.attributes.eventRunId);
}

export function memberScope(auth: MemberAuth) {
  const principal = auth.current;
  if (!principal || !(MEMBER_AUTHENTICATORS as readonly string[]).includes(principal.authenticator) || typeof principal.attributes.orgId !== "string" || !principal.attributes.orgId) return null;
  const scope = sessionIdentity({ current: principal });
  if (principal.authenticator === "waka-teams" &&
      (typeof principal.attributes.teamsConnectionId !== "string" || typeof principal.attributes.teamsTenantId !== "string" ||
        (principal.principalType === "user" && !scope.memberId) ||
        (principal.attributes.scheduledOccurrenceId && typeof principal.attributes.scheduledSegmentId !== "string"))) return null;
  if (isExternalSlackSender(auth)) {
    return principal.principalId === scope.orgId && !principal.attributes.scheduledOccurrenceId &&
      scope.memberId === null && scope.userId === null ? scope : null;
  }
  if (principal.principalType === "user" && scope.userId === principal.principalId) return scope;
  return principal.principalType === "service" && principal.attributes.scheduledOccurrenceId && scope.userId === null && scope.memberId === null ? scope : null;
}

export async function verifiedExternalSlackRoom(auth: MemberAuth, signal?: AbortSignal) {
  const scope = memberScope(auth);
  const { slackTeamId, slackThreadId, slackUserId } = auth.current?.attributes ?? {};
  if (!scope || !isExternalSlackSender(auth) || typeof slackTeamId !== "string" || typeof slackThreadId !== "string" ||
      typeof slackUserId !== "string" || !slackUserId) return;
  const { channelId } = slackThreadTarget(slackThreadId);
  if (channelId.startsWith("D")) return;
  const connection = await slackConnectionForTeam(slackTeamId, true);
  if (connection?.organizationId !== scope.orgId) return;
  const policy = await resolveSlackChannelPolicy(scope.orgId, slackTeamId, channelId);
  if (!policy.enabled || !policy.workspaceAllowExternal || !policy.allowExternalPrompt) return;
  const room = await readSlackRoom(connection.botToken, channelId, signal);
  if (room.audience !== "external") return;
  return { room: [slackTeamId, channelId] as [string, string], channelName: room.channelName, policy, personalAccountsOnly: false };
}

export async function requireMember(auth: MemberAuth) {
  const scope = memberScope(auth);
  if (!scope) throw new Error("A current workspace identity is required.");
  if (isExternalSlackSender(auth)) {
    if (!await verifiedExternalSlackRoom(auth)) throw new Error("External Slack access is no longer available.");
    return scope;
  }
  const attrs = auth.current?.attributes;
  if (!await webTurnAllowed(auth.current)) throw new Error("This goal conversation has changed.");
  if (scheduledTeamsPrincipal(auth.current)) {
    if (!(await patientTeamsCheck(() => teamsRun(auth.current).catch(() => undefined))).value) throw new Error("teams_recipient_unavailable");
    return scope;
  }
  if (attrs?.scheduledOccurrenceId) {
    if (typeof attrs.threadId !== "string" || typeof attrs.scheduledSegmentId !== "string") {
      throw new Error("This scheduled run has no verified recipient.");
    }
    if (attrs.goalId && ((auth.current?.authenticator === "waka-web" && !isGoalWake(auth.current)) || !scope.userId || !await db.query.reminderOccurrence.findFirst({
        where: { id: String(attrs.scheduledOccurrenceId), messageId: String(attrs.scheduledTurnId), status: "executed",
          reminder: { organizationId: scope.orgId, id: String(attrs.goalId), chatId: String(attrs.scheduledChatId),
            createdByUserId: scope.userId, status: auth.refusedSlackGoal === attrs.goalId ? "completed" : "active", capMicros: { isNotNull: true } } }, columns: { id: true },
      }))) throw new Error("The goal is no longer active.");
    if (auth.current?.authenticator === "waka-slack") {
      const recipient = await verifySlackScheduledRun(scope, attrs.scheduledSegmentId, attrs.threadId,
        typeof attrs.slackTeamId === "string" ? attrs.slackTeamId : null, attrs.eventRunId);
      if (recipient === null) {
        if (attrs.scheduledRecipientMemberId || attrs.scheduledVisibility !== "org" || auth.current.principalId !== scope.orgId) {
          throw new Error("slack_member_unavailable");
        }
      } else if ((attrs.scheduledVisibility === "org" || attrs.scheduledRecipientMemberId) && recipient !== attrs.scheduledRecipientMemberId) {
        // A member-bound team task must never fall back to installation-only access.
        throw new Error("slack_member_unavailable");
      }
      return scope;
    }
    if (auth.current?.authenticator === "waka-web") {
      const { segment } = await verifyWebScheduledRun(scope, attrs.scheduledSegmentId, attrs.threadId);
      if (attrs.webRecipientUserId !== undefined && attrs.webRecipientUserId !== segment.turn.createdByUserId) {
        throw new Error("This scheduled run has no verified web recipient.");
      }
      return scope;
    }
    if (auth.current?.authenticator === "waka-telegram") {
      if (typeof attrs.telegramUserId !== "string" ||
          !await verifyTelegramScheduledRun(auth.current, attrs.telegramUserId, attrs.scheduledSegmentId)) {
        throw new Error("This scheduled run has no verified Telegram recipient.");
      }
      return scope;
    }
    if (auth.current?.authenticator === "waka-imessage") {
      if (!await verifyImessageScheduledRun(auth.current, attrs.scheduledSegmentId)) {
        throw new Error("This scheduled run has no verified iMessage recipient.");
      }
      return scope;
    }
    if (typeof attrs.waUserId !== "string") {
      throw new Error("This scheduled run has no verified WhatsApp recipient.");
    }
    await verifyScheduledRun(scope, attrs.scheduledSegmentId, attrs.waUserId, attrs.threadId);
  } else if (auth.current?.authenticator === "waka-email") {
    if (!await currentEmailLink(auth.current)) throw new Error("Your email is no longer linked to this team.");
  } else if (auth.current?.authenticator === "waka-whatsapp") {
    // The binding lookup joins the current membership.
    await verifyInteractiveWhatsapp(auth.current);
  } else {
    const member = scope.userId && await db.query.member.findFirst({ where: { organizationId: scope.orgId, userId: scope.userId }, columns: { id: true } }).then((row) => row ?? null);
    if (!member || member.id !== scope.memberId) throw new Error("A current workspace member is required.");
    if (auth.current?.authenticator === "waka-teams") {
      if (attrs?.teamsExternalFingerprint !== undefined && !await externalRoom(attrs, new AbortController().signal)) {
        throw new Error("The external Teams audience could not be verified.");
      }
      if (typeof attrs?.teamsConnectionId !== "string" || typeof attrs.teamsTenantId !== "string" ||
          !await teamsEnabled(scope.orgId) || !await db.query.teamsConnection.findFirst({
            where: { id: attrs.teamsConnectionId, teamsTenantId: attrs.teamsTenantId, organizationId: scope.orgId },
            columns: { id: true },
          })) throw new Error("Teams is no longer connected to this team.");
    }
    if (auth.current?.authenticator === "waka-telegram" &&
        (typeof attrs?.telegramUserId !== "string" || !await currentTelegramLink(auth.current, attrs.telegramUserId))) {
      throw new Error("Your Telegram account is no longer linked.");
    }
    if (auth.current?.authenticator === "waka-imessage" && !await currentImessageLink(auth.current)) {
      throw new Error("Your iMessage number is no longer linked.");
    }
  }
  return scope;
}

// A goal wake has its own issuer. Only the owner in the original thread can answer it.
export function sameInteractiveRequester(requester: MemberAuth["current"], responder: MemberAuth["current"]) {
  if (isGoalWake(requester) && responder && requester) {
    const prefix = goalWakeIssuerPrefix(responder.attributes);
    return responder.authenticator === requester.authenticator && responder.principalType === "user" &&
      !responder.attributes.scheduledOccurrenceId && requester.principalId === responder.principalId &&
      !!prefix && requester.issuer === prefix + requester.attributes.scheduledOccurrenceId;
  }
  const comment = commentRun({ current: requester });
  if (comment) {
    // The web channel restores the run's own identity for the member who clicks its card.
    return comment === commentRun({ current: responder }) && requester!.principalId === responder!.principalId &&
      requester!.issuer === responder!.issuer && requester!.attributes.memberId === responder!.attributes.memberId;
  }
  if (!requester || !responder || requester.principalId !== responder.principalId ||
      requester.authenticator !== responder.authenticator || requester.issuer !== responder.issuer ||
      requester.attributes.scheduledOccurrenceId || responder.attributes.scheduledOccurrenceId) return false;
  if (requester.principalType === "user" && responder.principalType === "user") {
    return typeof requester.attributes.memberId === "string" && requester.attributes.memberId === responder.attributes.memberId &&
      (requester.authenticator !== "waka-web" || requester.attributes.webThreadId === responder.attributes.webThreadId);
  }
  return isExternalSlackSender({ current: requester }) && isExternalSlackSender({ current: responder }) &&
    requester.attributes.orgId === requester.principalId &&
    ["orgId", "slackTeamId", "slackUserId", "slackThreadId"].every(key =>
      typeof requester.attributes[key] === "string" && !!requester.attributes[key] &&
      requester.attributes[key] === responder.attributes[key]);
}

/** The run ID when an event's result goes to a Slack channel. */
export function channelEvent(auth: MemberAuth) {
  const attrs = auth.current?.attributes;
  return auth.current?.authenticator === "waka-slack" && typeof attrs?.eventRunId === "string" &&
    typeof attrs.threadId === "string" && /^[CG][A-Z0-9]+$/.test(attrs.threadId) ? attrs.eventRunId : undefined;
}

/** The run that answers a member's comment on a Google file. It uses their own accounts, and its approval cards go to their web chat. */
export function commentRun(auth: MemberAuth) {
  const attrs = auth.current?.attributes;
  return auth.current?.authenticator === "waka-web" && auth.current.principalType === "user" &&
    typeof attrs?.eventRunId === "string" && typeof attrs.googleCommentFileId === "string" ? attrs.eventRunId : undefined;
}

/**
 * Whether a call of an unattended run ended because it needs approval. A policy refuses most of these before the tool
 * starts ("rejected"). Some tools check once they run ("failed").
 */
export function refusedApproval(outcome: string, output: unknown, error: unknown) {
  return (outcome === "rejected" || outcome === "failed") && JSON.stringify([output, error]).includes(APPROVAL_UNATTENDED);
}

export function needsUserApproval(auth: MemberAuth) {
  if (auth.current?.attributes.scheduledOccurrenceId && !isGoalWake(auth.current) && !commentRun(auth)) {
    const channel = reminderChannelName(auth.current.authenticator);
    return { type: "denied" as const, reason: `${APPROVAL_UNATTENDED} Ask the person to request it in their ${channel} chat. If you get everything the task needs another way, call report_problem with outcome completed.` };
  }
  return "user-approval" as const;
}

/** Nobody can watch or take over a browser here. */
export function isUnattended(auth: MemberAuth) {
  return needsUserApproval(auth) !== "user-approval" || Boolean(commentRun(auth));
}

export function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function parseToolInput<T extends z.ZodTypeAny>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (!result.success) throw new Error("Invalid tool arguments. Check the input schema.");
  return result.data;
}

export const CALL_FAILED = "This call failed. Tell the user it could not be checked. Treat only a successful empty response as no results.";
export const WRITE_UNKNOWN = "The outcome is unknown and may already have taken effect. Check the result before retrying.";
