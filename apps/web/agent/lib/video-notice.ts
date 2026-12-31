import type { SessionAuthContext } from "eve/context";

import { sendTelegramText } from "../../lib/telegram-bot";
import { deliverFinalReply, RefusedDelivery, slackRefused } from "./final-reply";
import type { reminderChatOf } from "./identity";
import { requireSlackDeliveryTarget, slackThreadTarget } from "./slack-auth";
import { requestSlack } from "./slack-webhook";
import { teamsHandle, teamsRetryCheck, verifyRoom } from "./teams-directory";
import { teamsDestination } from "./teams-scheduled";
import { verifyInteractiveWhatsapp } from "./whatsapp-auth";

/** A fixed receipt to the original verified address. No model, new session or fallback to another chat. */
export async function postVideoNotice(auth: SessionAuthContext, { platform, channelId }: NonNullable<ReturnType<typeof reminderChatOf>>, text: string, id: string) {
  const attrs = auth.attributes;
  const orgId = String(attrs.orgId);
  switch (platform) {
    case "web": {
      const { appendReply } = await import("../channels/web");
      if (!await appendReply(channelId, id, text)) throw new RefusedDelivery("Conversation deleted");
      return;
    }
    case "slack": {
      const target = await requireSlackDeliveryTarget(orgId, attrs, slackThreadTarget(channelId));
      return deliverFinalReply("slack", async () => {
        const response = await requestSlack(target.connection, "chat.postMessage", {
          channel: target.channelId, thread_ts: target.threadTs, text, unfurl_links: false, unfurl_media: false,
        });
        if (slackRefused(response)) throw new RefusedDelivery("Slack refused the video notice");
        if (!response.ok || !response.ts) throw new Error("Missing Slack receipt");
      }, undefined, undefined, "scheduled");
    }
    case "teams": {
      const { default: teams } = await import("../channels/teams");
      const route = teamsDestination(attrs);
      const verify = () => verifyRoom(orgId, auth.principalId, attrs);
      const room = await verify();
      if (!route || !room) throw new RefusedDelivery("Teams room unavailable");
      const { botId, scope, tenant, serviceUrl } = room.destination;
      const handle = teamsHandle(teams, { bot: { id: botId }, conversationType: scope, serviceUrl, tenantId: tenant,
        conversationId: route.fields.teamsConversationId, replyToActivityId: route.fields.teamsReplyToId || null });
      const sent = await teamsRetryCheck.run(async () => !!await verify(), () => handle.sendActivity(text));
      if (!sent.id) throw new Error("Missing Teams receipt");
      return;
    }
    case "telegram": return sendTelegramText(String(attrs.telegramUserId), text);
    case "whatsapp": {
      const { deliverWhatsapp } = await import("../channels/whatsapp");
      await deliverFinalReply("whatsapp", () => deliverWhatsapp(channelId, text, sender => verifyInteractiveWhatsapp(auth, channelId, sender)), undefined, undefined, "scheduled");
      return;
    }
    case "imessage": {
      const { deliverImessage } = await import("../channels/imessage");
      await deliverFinalReply("imessage", () => deliverImessage(channelId, text), undefined, undefined, "scheduled");
      return;
    }
    case "email": {
      const { deliverEmailNotice } = await import("../channels/email");
      await deliverFinalReply("email", () => deliverEmailNotice(auth, channelId, text), undefined, undefined, "scheduled");
    }
  }
}
