import { db } from "@waka/db";
import type { TeamsHandle, TeamsInvokeActivity, TeamsMessageActivity } from "eve/channels/teams";
import { z } from "zod";

import { acceptLanguageLocale, type Locale } from "../../lib/locale";
import { validService } from "./teams-directory";

/** What the cards that Waka sends to one person in Teams share: reading a press, and changing the card that was pressed. */

export type TeamsPress = TeamsMessageActivity | TeamsInvokeActivity;

/** The data of the pressed button, or undefined when it belongs to another kind of card. */
export function pressedData<T>({ value }: TeamsPress, schema: z.ZodType<T>): T | undefined {
  return z.object({ action: z.object({ data: schema }) }).safeParse(value).data?.action.data ?? schema.safeParse(value).data;
}

/** The connection of a press in someone's private chat with Waka. Null for any other place. It does not say who pressed. */
export async function privatePress(activity: TeamsPress, target: TeamsHandle) {
  const { tenantId, recipient, conversation, replyToId } = activity;
  if (activity.scope !== "personal" || conversation.isGroup || !tenantId || !replyToId || !validService(activity.serviceUrl) || target.conversationId !== conversation.id) return null;
  const link = await db.query.teamsConnection.findFirst({ where: { teamsTenantId: tenantId, botId: recipient.id }, columns: { id: true, organizationId: true } });
  return link && {
    tenantId, link,
    replaceCard: (message: object) => target.request("/v3/conversations/" + encodeURIComponent(conversation.id) + "/activities/" + encodeURIComponent(replyToId),
      JSON.parse(JSON.stringify(message)), { method: "PUT" }).catch(() => console.warn("Could not update a Teams card")),
  };
}

/** The language of the person's Teams app, for someone Waka does not know. */
export function pressLocale({ raw: { locale } }: TeamsPress): Locale {
  return acceptLanguageLocale(typeof locale === "string" ? locale : null) ?? "en";
}
