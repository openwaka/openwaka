import { createHash } from "node:crypto";
import type { InteractionRequest } from "eve/events";
import { sessions } from "eve/server";
import type { SessionReader } from "eve/sessions";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { splitDetails } from "@waka/protocol/approval-details";
import { batchRows } from "@waka/protocol/batch-selection";
import { shownPart } from "@waka/protocol/shown-part";
import { listWaitingApprovals, type WaitingApproval } from "../../lib/waiting-approvals";
import { privateChatSender, type PrivateChatMember } from "./private-chats";
import { agentActor, agentDimensions } from "./product-events";
import { requireMember } from "./tool-support";

/** Terms of an earlier press. They must never ride along with the answer to another request. */
const PRESSED = new Set(["alwaysApprove", "alwaysSession", "budgetInteraction", "budgetMicros", "budgetSession",
  "batchInteraction", "batchSelection", "batchSession", "batchPreviewHash"]);

/** WhatsApp takes Waka's messages for 24 hours after the person last wrote there. An answer in the app must leave time to send its result. */
const WHATSAPP_ANSWER_MS = 23 * 60 * 60_000;

/** Names a card to the app without its session. */
const keyOf = ({ sessionId, interactionId }: WaitingApproval) => createHash("sha256").update(JSON.stringify([sessionId, interactionId])).digest("hex");

/** The request as the session recorded it, or undefined once it no longer waits. `ends`: whether the end of the session closes it too. */
export async function waitingRequest(session: Pick<SessionReader, "stream">, interactionId: string, ends = true) {
  let request: InteractionRequest | undefined;
  for await (const event of session.stream({ follow: false })) {
    if (event.type === "interaction.opened" && event.data.interactionId === interactionId) request = event.data.request;
    if ((event.type === "interaction.settled" && event.data.interactionId === interactionId) ||
        (ends && event.type === "session.ended") || event.type === "turn.settled") request = undefined;
  }
  return request;
}

/** Checks everything again on each read: that the chat is the member's own, that it is still linked, and that the request still waits. */
async function resolve(member: PrivateChatMember, card: WaitingApproval) {
  const { channel: platform, sessionId, interactionId } = card;
  // Web chat shows its own requests.
  if (platform === "web") return null;
  // A card from a shared room has no private chat behind it.
  const sender = await privateChatSender(member, platform, sessionId);
  if (!sender || !await requireMember({ current: sender.auth }).catch(() => null)) return null;
  const request = await waitingRequest(sessions.attach(sessionId), interactionId);
  if (!request) return null;
  const attributes = Object.fromEntries(Object.entries(sender.auth.attributes).filter(([name]) => !PRESSED.has(name)));
  return {
    key: keyOf(card), platform, sessionId, interactionId, request, auth: { ...sender.auth, attributes },
    /** Only the chat itself lets the person choose the rows of a batch, read all of a long request, or reopen WhatsApp's 24 hours. */
    onCard: Boolean(batchRows(request.prompt) || shownPart(request.prompt) || splitDetails(request.prompt).details.length) ||
      platform === "whatsapp" && Date.now() - sender.wroteAt.getTime() > WHATSAPP_ANSWER_MS,
  };
}

/** What waits for this member in their private chats with Waka, oldest first. */
export async function openRequestsOf(member: PrivateChatMember) {
  const cards = await listWaitingApprovals(member.orgId, member.userId);
  const found = await Promise.all(cards.map((card) => resolve(member, card).catch(() => null)));
  return found.filter((item) => item != null).reverse();
}

/**
 * Answers as the person did in the chat app the request came from, because its tools accept only their requester there.
 * False when the request no longer waits or does not offer this answer.
 */
export async function answerOpenRequest(member: PrivateChatMember, answer: { key: string; optionId: string }) {
  const card = (await listWaitingApprovals(member.orgId, member.userId)).find((item) => keyOf(item) === answer.key);
  const item = card && await resolve(member, card);
  if (!item || item.onCard || !item.request.options?.some((option) => option.id === answer.optionId)) return false;
  await sessions.respond(item.sessionId, [{ interactionId: item.interactionId, optionId: answer.optionId }], {
    // Two devices can answer at once. The first one counts, and the request's own card still works if Eve refuses it.
    auth: item.auth, idempotencyKey: `open-request:${answer.key}`,
  });
  captureProductEvent("waka_approval_answered_in_app", agentActor(item.auth, answer.key), {
    ...agentDimensions(item.auth), decision: answer.optionId === "approve" ? "approve" : "deny",
  });
  return true;
}
