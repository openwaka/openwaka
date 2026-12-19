import { captureProductEvent } from "../../lib/analytics/product-server";

export type WelcomeRecipient = { userId: string; orgId: string };

export async function postLinkReply(
  channel: "whatsapp" | "telegram" | "imessage",
  recipient: WelcomeRecipient | undefined,
  send: () => Promise<unknown>,
) {
  let outcome: "success" | "failed" = "failed";
  try {
    await send();
    outcome = "success";
  } finally {
    if (recipient) captureProductEvent("waka_channel_welcome_sent", { ...recipient, source: "agent" }, {
      channel, trigger: "link", outcome,
    });
  }
}
