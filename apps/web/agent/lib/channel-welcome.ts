import { captureProductEvent } from "../../lib/analytics/product-server";
import { withdrawFirstQuestionOffer } from "./first-question";

export type WelcomeRecipient = { userId: string; orgId: string };

/** Posts the reply to a link. An `offer` to answer the sender's earlier question is withdrawn when it cannot be posted. */
export async function postLinkReply(
  channel: "whatsapp" | "telegram" | "imessage",
  recipient: WelcomeRecipient | undefined,
  send: () => Promise<unknown>,
  offer?: { sender: string },
) {
  let outcome: "success" | "failed" = "failed";
  try {
    await send();
    outcome = "success";
  } catch (error) {
    if (offer) await withdrawFirstQuestionOffer(channel, offer.sender);
    throw error;
  } finally {
    if (recipient) captureProductEvent("waka_channel_welcome_sent", { ...recipient, source: "agent" }, {
      channel, trigger: "link", outcome,
    });
  }
}
