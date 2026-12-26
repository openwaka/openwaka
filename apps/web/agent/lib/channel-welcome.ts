import { captureProductEvent } from "../../lib/analytics/product-server";
import { firstQuestionOffered, withdrawFirstQuestionOffer } from "./first-question";

export type WelcomeRecipient = { userId: string; orgId: string };

/** Posts the reply to a link. An `offer` to answer the sender's earlier question opens once it is posted, and is withdrawn when it cannot be. */
export async function postLinkReply(
  channel: "whatsapp" | "telegram" | "imessage",
  recipient: WelcomeRecipient | undefined,
  send: () => Promise<unknown>,
  offer?: { id: string; sender: string },
) {
  let outcome: "success" | "failed" = "failed";
  try {
    await send();
    outcome = "success";
    if (offer) await firstQuestionOffered(channel, offer);
  } catch (error) {
    if (offer) await withdrawFirstQuestionOffer(channel, offer.sender);
    throw error;
  } finally {
    if (recipient) captureProductEvent("waka_channel_welcome_sent", { ...recipient, source: "agent" }, {
      channel, trigger: "link", outcome,
    });
  }
}
