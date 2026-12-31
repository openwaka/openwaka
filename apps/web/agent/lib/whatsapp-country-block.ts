import { recordWhatsappCountryStatus, whatsappSenderCountry } from "@waka/db";

import { items } from "./scheduled-delivery";
import { record } from "./tool-support";

/** "Business account is restricted from messaging users in this country", which includes replies. */
const COUNTRY_RESTRICTED = 130497;

function outcome({ status, errors }: Record<string, unknown>) {
  if (status === "failed") return items(errors).some((error) => Number(record(error)?.code) === COUNTRY_RESTRICTED) ? "refused" : null;
  if (status === "sent") return "sent";
  // Meta leaves out `delivered` when the person has the chat open.
  return status === "delivered" || status === "read" ? "arrived" : null;
}

/** Remember which countries Meta refuses messages to, from a signed webhook. A failure here must not affect the messages in it. */
export async function recordCountryBlocks(payload: unknown, phoneNumberId: string): Promise<void> {
  for (const entry of items(record(payload)?.entry)) {
    for (const change of items(record(entry)?.changes)) {
      const value = record(record(change)?.value);
      if (record(value?.metadata)?.phone_number_id !== phoneNumberId) continue;
      for (const item of items(value?.statuses).map(record)) {
        const status = item && outcome(item);
        if (!status || typeof item.id !== "string") continue;
        // Meta reports the phone number, or only the business-scoped ID when it has no number.
        const country = [item.recipient_id, item.recipient_user_id].map((id) => typeof id === "string" ? whatsappSenderCountry(id) : null).find(Boolean);
        if (!country) continue;
        const at = new Date(Math.min(Number(item.timestamp) * 1000 || Date.now(), Date.now()));
        await recordWhatsappCountryStatus({ phoneNumberId, country, messageId: item.id, status, at })
          .catch(() => console.warn("Could not update the countries WhatsApp refuses"));
      }
    }
  }
}
