import { db } from "@waka/db";

import { slackOpenUrl } from "../../lib/slack-connection";
import { readTeamsSettings, teamsChatUrl } from "../../lib/teams-config";

/** Opens the chat one person has with Waka in the app they write in. Null where the app has no such link. */
export async function privateChatUrl(organizationId: string, authenticator: string | undefined) {
  if (authenticator === "waka-slack") {
    return slackOpenUrl(await db.query.slackConnection.findFirst({ where: { organizationId }, columns: { slackTeamId: true, appId: true } }) ?? null);
  }
  const appId = authenticator === "waka-teams" && readTeamsSettings()?.appId;
  return appId ? teamsChatUrl(appId) : null;
}

/** A refusal in a shared room, with where the request does work. The model may not write links of its own, so it gets them here. */
export function movedToPrivate(reason: string, chatUrl: string | null | undefined, pageUrl?: string) {
  return [
    reason,
    chatUrl && `Give the person this link to open their own chat with Setall: ${chatUrl}`,
    pageUrl && `${chatUrl ? "Or this link to the page" : "Give the person this link to the page"}: ${pageUrl}`,
  ].filter(Boolean).join(" ");
}
