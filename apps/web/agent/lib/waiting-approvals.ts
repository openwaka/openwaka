import { GOOGLE_COMMENT_HOLD_MS, type ApprovalOutcome } from "@waka/db";
import type { SessionAuthContext } from "eve/context";
import { callSlackApi } from "eve/channels/slack";
import { sessions } from "eve/server";

import type { ActivityChannel } from "../../lib/activity";
import { approvalTitle } from "@waka/protocol/approval-details";
import { resolveSlackBotToken, slackConnectionForTeam, slackOpenUrl } from "../../lib/slack-connection";
import { saveWaitingApproval, sweepWaitingApprovals, type WaitingApproval } from "../../lib/waiting-approvals";
import { isGoalWake } from "./goal-auth";
import { readSlackRoom, SLACK_VERIFICATION_MS, verificationApi } from "./slack-channel-meta";
import { commentRun, memberScope } from "./tool-support";
import { STEP_ANSWERS } from "./step-answers";

type Session = { id: string; auth: { current?: SessionAuthContext | null } };
type Card = Pick<WaitingApproval, "interactionId" | "title"> & { channel: ActivityChannel; direct?: boolean; room?: string | null; url?: string | null };

/**
 * Call only after the chat app accepted the card, so Activity never lists one the person cannot find. An ordinary
 * scheduled run saves its own card in `showScheduledBudget`. Never throws: the card is already there.
 */
export async function approvalWaits(session: Session | undefined, card: Card) {
  const auth = session?.auth.current;
  if (!session || !auth || (auth.attributes.scheduledOccurrenceId && !isGoalWake(auth) && !commentRun({ current: auth }))) return;
  const scope = memberScope({ current: auth });
  if (!scope?.userId) return;
  const expiresAt = commentRun({ current: auth }) ? new Date(Date.now() + GOOGLE_COMMENT_HOLD_MS) : undefined;
  await saveWaitingApproval({
    orgId: scope.orgId, userId: scope.userId, sessionId: session.id, interactionId: card.interactionId,
    channel: card.channel, title: approvalTitle(card.title), at: new Date().toISOString(),
    direct: card.direct ?? true, room: card.room ?? null, url: card.url ?? null,
  }, expiresAt, card.channel === "web" ? auth.attributes.webThreadId : undefined)
    .catch(() => console.warn("A waiting approval could not be saved"));
}

/** Where a Slack card is: a link to that message, and the channel the request came from. */
export async function slackCardPlace(teamId: string | null | undefined, conversationId: string, card: { channelId: string; ts: string }) {
  const direct = conversationId.startsWith("D");
  const connection = teamId ? await slackConnectionForTeam(teamId).catch(() => null) : null;
  const botToken = teamId ? await resolveSlackBotToken({ teamId }).catch(() => null) : null;
  if (!botToken) return { direct, room: null, url: slackOpenUrl(connection) };
  const signal = AbortSignal.timeout(SLACK_VERIFICATION_MS);
  const [room, link] = await Promise.all([
    direct ? null : readSlackRoom(botToken, conversationId, signal).catch(() => null),
    callSlackApi({ botToken, api: verificationApi(signal), operation: "chat.getPermalink", body: { channel: card.channelId, message_ts: card.ts } }).catch(() => null),
  ]);
  return { direct, room: room?.channelName ?? null, url: link?.ok && typeof link.permalink === "string" ? link.permalink : slackOpenUrl(connection) };
}

/** How a settled request ended, null when that is not known. */
export function approvalOutcome({ outcome, text }: { outcome?: string; text?: unknown }, kind?: string): ApprovalOutcome | null {
  // Stopping at a usage limit and letting its card run out both resume the run, so Eve records them as accepted.
  if (kind === "budget" && (text === "stop" || text === "expired")) return text === "stop" ? "denied" : "expired";
  // A scheduled run skips a step nobody approved by declining it, also when the person never did.
  if (text === STEP_ANSWERS.expired) return "expired";
  if (text === STEP_ANSWERS.message || text === STEP_ANSWERS.unavailable) return "withdrawn";
  switch (outcome) {
    case "accepted": return "approved";
    case "declined": return "denied";
    case "expired": return "expired";
    // Over without a decision, for example because the person wrote something else or the turn was cancelled.
    case "withdrawn": case "interrupted": case "abandoned": return "withdrawn";
    default: return null;
  }
}

/** The turns before the card have ended too, so nothing counts until the card's own request opened. */
async function endingOf({ sessionId, interactionId }: WaitingApproval) {
  let request: { kind?: string } | undefined;
  for await (const event of sessions.attach(sessionId).stream({ follow: false, signal: AbortSignal.timeout(10_000) })) {
    if (event.type === "interaction.opened" && event.data.interactionId === interactionId) request = event.data.request ?? {};
    else if (request && event.type === "interaction.settled" && event.data.interactionId === interactionId) {
      return approvalOutcome({ outcome: event.data.outcome, text: event.data.response?.text }, request.kind);
    } else if (request && (event.type === "session.ended" || event.type === "turn.settled")) return "withdrawn";
  }
}

export const checkWaitingApprovals = () => sweepWaitingApprovals(endingOf);
