import { readImessageSettings, readWhatsappSettings, telegramThreadId, parseWebThreadId, whatsappThreadId, type ChatType } from "@waka/db";

import { teamsDestination } from "./teams-scheduled";

/** Who an Eve session acts for. Set by chat channels and scheduled runs. */
export type SessionIdentity = { orgId: string; userId: string | null; memberId: string | null };

export function sessionIdentity(auth: { current?: { attributes?: Record<string, unknown> } } | undefined): SessionIdentity {
  const a = auth?.current?.attributes ?? {};
  if (typeof a.orgId !== "string" || !a.orgId) throw new Error("session has no organization");
  return { orgId: a.orgId, userId: typeof a.userId === "string" ? a.userId : null, memberId: typeof a.memberId === "string" ? a.memberId : null };
}

export const reminderChannelNames = { whatsapp: "WhatsApp", telegram: "Telegram", slack: "Slack", teams: "Microsoft Teams", web: "Web chat", imessage: "iMessage", email: "Email" } as const;

export function reminderChatOf(auth: { authenticator: string; attributes: Record<string, unknown> } | null | undefined):
  { platform: keyof typeof reminderChannelNames; channelId: string; chatType: ChatType } | null {
  if (!auth) return null;
  const { waUserId, telegramUserId, slackThreadId, memberId, webThreadId: threadId } = auth.attributes;
  switch (auth.authenticator) {
    case "waka-web":
      if (auth.attributes.webAudience) return null; // No private task destination in a shared goal.
      return typeof memberId === "string" && typeof threadId === "string" && parseWebThreadId(threadId)?.memberId === memberId
        ? { platform: "web", channelId: threadId, chatType: "p2p" }
        : null;
    case "waka-telegram":
      return typeof telegramUserId === "string"
        ? { platform: "telegram", channelId: telegramThreadId(telegramUserId), chatType: "p2p" }
        : null;
    case "waka-teams": {
      const target = teamsDestination(auth.attributes);
      return target && typeof memberId === "string"
        ? { platform: "teams", channelId: target.channelId, chatType: target.chatType }
        : null;
    }
    case "waka-slack":
      return typeof slackThreadId === "string"
        ? { platform: "slack", channelId: slackThreadId, chatType: slackThreadId.startsWith("D") ? "p2p" : "group" }
        : null;
    case "waka-email":
      return typeof auth.attributes.emailThreadId === "string"
        ? { platform: "email", channelId: auth.attributes.emailThreadId, chatType: "p2p" }
        : null;
    case "waka-imessage":
      // The chat is the provider's thread the number writes from; requireMember checks the number is still linked to it.
      return readImessageSettings() && typeof auth.attributes.imessageThreadId === "string"
        ? { platform: "imessage", channelId: auth.attributes.imessageThreadId, chatType: "p2p" }
        : null;
    case "waka-whatsapp": {
      const phoneId = readWhatsappSettings()?.phoneNumberId;
      return phoneId && typeof waUserId === "string"
        ? { platform: "whatsapp", channelId: whatsappThreadId(phoneId, waUserId), chatType: "p2p" }
        : null;
    }
    default:
      return null;
  }
}

export function reminderChannelName(authenticator: string) {
  if (authenticator === "waka-teams") return reminderChannelNames.teams;
  if (authenticator === "waka-slack") return reminderChannelNames.slack;
  if (authenticator === "waka-telegram") return reminderChannelNames.telegram;
  if (authenticator === "waka-web") return reminderChannelNames.web;
  if (authenticator === "waka-email") return reminderChannelNames.email;
  if (authenticator === "waka-imessage") return reminderChannelNames.imessage;
  return reminderChannelNames.whatsapp;
}
