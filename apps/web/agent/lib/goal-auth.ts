import { parseWebThreadId, type Where } from "@waka/db";
import { sql } from "drizzle-orm";
import { calls, type SessionView } from "eve/events";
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

/** Only a check already doing work can finish when marked complete. Access and credit pauses still stop it. */
export function goalWakeStatus(auth: MemberAuth, continuing: boolean): Where<"reminder"> {
  if (auth.refusedSlackGoal && auth.refusedSlackGoal === auth.current?.attributes.goalId) return { status: "completed" };
  if (!continuing) return { status: "active" };
  return { OR: [{ status: "active" }, { status: "paused", RAW: row => sql`${row.board} ->> 'finishCurrentCheck' = 'true'` }] };
}

/** Only the model reply and its delivery can finish a refused post. Never change the session or tool authorization. */
export function goalReplyAuth(auth: MemberAuth, view: SessionView, turnId?: string): MemberAuth {
  const current = auth.current;
  if (!turnId || !view || current?.authenticator !== "waka-slack" || !isGoalWake(current)) return auth;
  const last = calls(view, { turnId }).at(-1);
  if (last?.name !== "goal" || last.state !== "completed") return auth;
  const result = last.output as { delivery?: string; id?: string } | null;
  return result?.delivery === "refused" && result.id === current.attributes.goalId
    ? { current, refusedSlackGoal: result.id } : auth;
}

/** Answers a request of a check when a message crossed it. The message gets its own reply, so the check may end silently. */
export const MESSAGE_FIRST = "A new message arrived. You read it next. The next check is already set. End this check now, without a reply and without asking again.";

/** The same for a question that the owner's own turn asks. That turn always ends with a reply. */
export const COLLEAGUE_FIRST = "This is not an answer. An added colleague wrote, and you read their message next. End this turn now with one short sentence that says so, without asking again.";
