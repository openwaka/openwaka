import { captureProductEvent } from "../../lib/analytics/product-server";

export type WelcomeRecipient = { userId: string; orgId: string };

type Channel = "whatsapp" | "telegram" | "imessage";

export function recordLinkWelcome(channel: Channel, recipient: WelcomeRecipient, outcome: "success" | "failed") {
  captureProductEvent("waka_channel_welcome_sent", { ...recipient, source: "agent" }, { channel, trigger: "link", outcome });
}

export async function postLinkReply<T>(
  channel: Channel,
  recipient: WelcomeRecipient | undefined,
  send: () => Promise<T>,
) {
  let outcome: "success" | "failed" = "failed";
  try {
    const result = await send();
    outcome = "success";
    return result;
  } finally {
    if (recipient) recordLinkWelcome(channel, recipient, outcome);
  }
}
