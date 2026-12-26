import { captureProductEvent } from "../../lib/analytics/product-server";
import { chatAudience, liveInternalSlackChat } from "./chat-audience";
import type { OwnCall } from "./connector-judge";
import { memberLocale } from "./connector-sign-in";
import { RefusedDelivery } from "./final-reply";
import { agentActor } from "./product-events";
import { internalSlackRoom, slackChannelVisible, SLACK_VERIFICATION_MS, slackUnanswered } from "./slack-channel-meta";
import { postSlackOnce } from "./slack-external-review";
import { resolveSlackMember } from "./slack-member";
import { claimSlackRelay, readSlackRelay } from "./slack-proactive-cache";
import { relayCall, relayMessage, relayQuestion, type RelayOption } from "./slack-relay-card";
import { slackPermalink } from "./slack-webhook";
import type { MemberAuth } from "./tool-support";

/**
 * Takes the answer to a relayed question back to the person who asked. Nothing here returns the channel, its thread or
 * its link: the results stay in the history of the person who answers, who may not be in that channel.
 */

/** What the agent learns when nothing was sent, or nobody knows. */
const NOT_SENT = {
  chat: "Nothing was sent. This needs a verified member in their own Slack DM with Waka.",
  closed: "This question is closed: it expired, was already handled, or its delivery is unknown. Nothing was sent now.",
  unanswered: "A check did not finish. Nothing was sent. Try again in a minute.",
  asker: "The person who asked can no longer be reached here. Nothing was sent.",
  thread: "The original thread can no longer take the answer. Nothing was sent. Call this tool again to offer a private message instead.",
  empty: "The answer has no text to send. Nothing was sent.",
  refused: "Slack refused the message. Nothing was sent.",
};

const notSent = (reason: keyof typeof NOT_SENT) => ({ status: "not_sent" as const, next: NOT_SENT[reason] });

/** Who answers which question, and whether the person who asked is still on the team. */
async function openQuestion(auth: MemberAuth, relayId: string) {
  const audience = await chatAudience(auth);
  const chat = audience.audience === "direct" ? await liveInternalSlackChat(auth, audience) : null;
  if (!chat) return notSent(audience.unanswered ? "unanswered" : "chat");
  const relay = await readSlackRelay(chat.connection.id, chat.slackUserId, relayId);
  if (relay?.orgId !== chat.orgId) return notSent("closed");
  const signal = AbortSignal.timeout(SLACK_VERIFICATION_MS);
  const asker = await resolveSlackMember(relay.asker.slackUserId, chat.teamId, false, true, signal);
  if (asker?.orgId !== relay.orgId || asker.memberId !== relay.asker.memberId) return notSent("asker");
  const { connection } = chat, { channelId } = relay.origin;
  const canOpen = (slackUserId: string, isPublic?: boolean) =>
    slackChannelVisible(connection.botToken, channelId, isPublic, slackUserId, signal);
  /** The channel, while it can take the answer: it is internal and the person who asked still reads it. */
  const openRoom = async () => {
    const room = await internalSlackRoom(connection, channelId, signal);
    return room && await canOpen(relay.asker.slackUserId, room.isPublic) ? room : null;
  };
  return { chat, relay, signal, canOpen, openRoom };
}

/**
 * The card's question, or why there is none. `sendTo` is where the person said the answer goes, and `check` tells whether
 * Autonomous sends it there without a card.
 */
export async function prepareRelayAnswer(auth: MemberAuth, relayId: string, answer: string, sendTo?: RelayOption, check?: (call: OwnCall) => Promise<unknown>) {
  try {
    const open = await openQuestion(auth, relayId);
    if ("status" in open) return open;
    const { chat, relay, signal } = open;
    const room = await open.openRoom();
    const inside = room && await open.canOpen(chat.slackUserId, room.isPublic);
    if ((!room || !inside) && slackUnanswered(signal)) return notSent("unanswered");
    const options: RelayOption[] = room ? ["post_in_thread", "tell_privately"] : ["tell_privately"];
    const message = relayMessage(relay, options[0], answer);
    if (!message) return notSent("empty");
    // A thread that they cannot open keeps its card, which says so.
    if (sendTo && (sendTo === "tell_privately" || inside) && await check?.(relayCall(relay, sendTo, answer)) === "approved") return { sendTo };
    return relayQuestion(relay, await memberLocale(chat.userId), options, message, !!room && !inside);
  } catch {
    return notSent("unanswered");
  }
}

type Outcome = "sent" | "refused" | "unconfirmed";

async function deliver(auth: MemberAuth, relayId: string, answer: string, option: RelayOption): Promise<{ outcome: Outcome; next: string }> {
  const refused = (reason: keyof typeof NOT_SENT) => ({ outcome: "refused" as const, next: NOT_SENT[reason] });
  const open = await openQuestion(auth, relayId);
  if ("status" in open) return { outcome: "refused", next: open.next };
  const { chat, relay, signal } = open;
  const { botToken, id: connectionId } = chat.connection, { channelId, threadTs } = relay.origin;
  const thread = option === "post_in_thread";
  if (thread && !await open.openRoom()) return refused(slackUnanswered(signal) ? "unanswered" : "thread");
  const permalink = !thread && await open.canOpen(relay.asker.slackUserId) ? await slackPermalink(botToken, channelId, threadTs) : null;
  const message = relayMessage(relay, option, answer, { mention: `<@${relay.asker.slackUserId}>`, permalink });
  if (!message) return refused("empty");
  // Taken before the post, so that of two presses one sends and a lost result is never sent again.
  const claimed = await claimSlackRelay(connectionId, chat.slackUserId, relayId);
  if (!claimed) return refused("closed");
  try {
    await (thread ? postSlackOnce(botToken, channelId, message, threadTs) : postSlackOnce(botToken, relay.asker.slackUserId, message));
  } catch (error) {
    if (!(error instanceof RefusedDelivery)) {
      return { outcome: "unconfirmed", next: "Delivery could not be confirmed. Check with the asker before sending again." };
    }
    await claimed.restore().catch(() => console.warn("Could not reopen a relayed Slack question"));
    return refused("refused");
  }
  const where = thread ? "The answer is in the original thread now." : "The person who asked has the answer in a private message.";
  return { outcome: "sent", next: where + " Confirm in one short sentence without repeating it." };
}

/** Sends the answer after the press, once everything is checked again. It never throws: Eve would run its step again. */
export async function deliverRelayAnswer(auth: MemberAuth, relayId: string, answer: string, option: RelayOption, key: string) {
  const { outcome, next } = await deliver(auth, relayId, answer, option)
    .catch(() => ({ outcome: "refused" as const, next: NOT_SENT.unanswered }));
  captureProductEvent("waka_slack_relay_finished", agentActor(auth.current, key), {
    choice: option === "post_in_thread" ? "thread" : "private", outcome,
  });
  return { status: outcome === "refused" ? "not_sent" as const : outcome, next };
}
