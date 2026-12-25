import { parseWebThreadId } from "@waka/db";
import type { MemberAuth } from "./tool-support";

// Eve records the issuer on delivery.admitted but omits attributes. Bind the
// queued wake to its owner's membership and the exact interactive thread.
export function goalWakeIssuerPrefix(attrs: Record<string, unknown>) {
  const { orgId, memberId, slackTeamId, slackUserId, slackThreadId, webThreadId } = attrs;
  if (!orgId || !memberId || typeof orgId !== "string" || typeof memberId !== "string") return;
  const web = parseWebThreadId(webThreadId);
  if (web?.conversation && web.memberId === memberId) return `goal:${JSON.stringify([orgId, memberId, webThreadId])}:`;
  if (typeof slackThreadId !== "string" || !/^[DCG][A-Z0-9]+:\d+\.\d+$/.test(slackThreadId) ||
      ![slackTeamId, slackUserId].every(value => typeof value === "string" && value)) return;
  return `goal:${JSON.stringify([orgId, memberId, slackTeamId, slackUserId, slackThreadId])}:`;
}

export function isGoalWake(auth: MemberAuth["current"]) {
  if (!auth || auth.principalType !== "user" || !["waka-slack", "waka-web"].includes(auth.authenticator)) return false;
  const attrs = auth.attributes;
  const prefix = goalWakeIssuerPrefix(attrs);
  const thread = auth.authenticator === "waka-web" ? attrs.webThreadId : attrs.slackThreadId;
  return !!prefix && !!attrs.goalId && auth.principalId === attrs.userId && !!thread && attrs.threadId === thread &&
    attrs.scheduledContextMode === "conversation" && !!attrs.scheduledSegmentId && !!attrs.scheduledOccurrenceId &&
    auth.issuer === prefix + attrs.scheduledOccurrenceId;
}

/** Answers a request of a check when the owner's message crossed it. The message gets its own reply, so the check may end silently. */
export const MESSAGE_FIRST = "I sent you a message while you prepared this. You read it next. End this check now, without a reply and without asking again.";
