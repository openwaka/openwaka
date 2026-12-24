import { db, openChannelSecret } from "@waka/db";
import type { ToolContext } from "eve/tools";

import { isOrgAdminRole } from "../../lib/api/org-role";
import { disconnectTeams } from "../../lib/api/teams-connection";
import type { Actor, Change, Input } from "../tools/workspace_settings";
import { DICTIONARY } from "../../lib/i18n";
import { readTeamsSettings } from "../../lib/teams-config";
import { memberLocale } from "./connector-sign-in";
import { slackThreadTarget } from "./slack-auth";

type Principal = NonNullable<ToolContext["session"]["auth"]["current"]>;

// A detached chat cannot receive normal agent output. Only this fixed receipt may use the just-verified address.
async function sendReceipt({ authenticator, attributes }: Principal, text: string) {
  if (authenticator === "waka-whatsapp" && typeof attributes.threadId === "string") {
    const { deliverWhatsapp } = await import("../channels/whatsapp");
    await deliverWhatsapp(attributes.threadId, text);
  }
  if (authenticator === "waka-imessage" && typeof attributes.imessageThreadId === "string") {
    const { deliverImessage } = await import("../channels/imessage");
    await deliverImessage(attributes.imessageThreadId, text);
  }
  if (authenticator === "waka-telegram" && typeof attributes.telegramUserId === "string") {
    const { sendTelegramText } = await import("../../lib/telegram-bot");
    await sendTelegramText(attributes.telegramUserId, text);
  }
}

const names = { slack: "Slack", teams: "Microsoft Teams", whatsapp: "WhatsApp", telegram: "Telegram", imessage: "iMessage" };
const hints = {
  slack: "slackDisconnectHint", teams: "teamsDisconnectHint", telegram: "telegramDisconnectHint",
  whatsapp: "whatsappUnlinkHint", imessage: "imessageUnlinkHint",
} as const;
const copy = {
  en: {
    here: "Waka stops answering here.", done: "Disconnected. Waka will stop answering here.",
  },
  zh: {
    here: "Waka 将不再在这里回复。", done: "已断开连接，Waka 将不再在这里回复。",
  },
  "pt-BR": {
    here: "A Waka deixará de responder aqui.", done: "Conexão encerrada. A Waka deixará de responder aqui.",
  },
  de: {
    here: "Waka antwortet hier nicht mehr.", done: "Verbindung getrennt. Waka antwortet hier nicht mehr.",
  },
};

export async function disconnectChatApp(actor: Actor, { app, language }: Input, current: Principal): Promise<Change> {
  if (!app) throw new Error("Specify the chat app.");
  const { organizationId, memberId } = actor;
  const team = app === "slack" || app === "teams";
  if (team && !isOrgAdminRole(actor.role)) throw new Error("Only a team admin can disconnect this app.");
  if (!team && actor.sharedRoom) throw new Error("Disconnect your own account in a direct chat.");
  const installation = { where: { organizationId }, columns: { id: true } } as const;
  const binding = { where: { memberId }, columns: { boundAt: true } } as const;
  const link = app === "slack" ? await db.query.slackConnection.findFirst(installation)
    : app === "teams" ? await db.query.teamsConnection.findFirst(installation)
    : app === "imessage" ? await db.query.imessageBinding.findFirst(binding)
    : app === "telegram" ? await db.query.telegramBinding.findFirst(binding)
    : await db.query.whatsappBinding.findFirst(binding);
  const id = link && "id" in link ? link.id : link?.boundAt?.toISOString();
  if (!id) throw new Error("This is already disconnected. Nothing changed.");
  const here = current.authenticator === "waka-" + app;
  const thread = current.attributes.slackThreadId;
  return {
    heading: "disconnectApp",
    lines: (labels, locale) => [{ label: names[app], from: labels.on, to: labels.off }, DICTIONARY[locale][hints[app]], ...(here ? [copy[locale].here] : [])],
    pin: [app, id, here],
    async apply() {
      const locale = language ?? await memberLocale(actor.userId);
      // The ordinary Teams delivery rechecks the installation and will no longer have a destination after removal.
      if (app === "teams" && here) {
        const { installedTeamsHandle, verifyRoom } = await import("./teams-directory");
        const { attributes } = current;
        const room = await verifyRoom(organizationId, actor.userId, attributes);
        const settings = readTeamsSettings();
        if (!room || room.destination.installation !== id || !settings) throw new Error("Teams access changed. Request fresh approval.");
        const { tenant, serviceUrl, botId, scope } = room.destination;
        const removed = await disconnectTeams(actor, id);
        if (removed !== "removed") throw new Error("Teams connection changed. Request fresh approval.");
        const target = installedTeamsHandle(settings, {
          tenantId: tenant, serviceUrl, bot: { id: botId }, conversationType: scope,
          conversationId: String(attributes.teamsConversationId), replyToActivityId: String(attributes.teamsReplyToId ?? "") || null,
        }, AbortSignal.timeout(5000));
        await target.sendActivity(copy[locale].done).catch(() => {});
        return { app, connected: false };
      }
      const removed = app === "slack" ? await (await import("../../lib/api/slack-oauth")).disconnectSlack(actor, id,
        here && typeof thread === "string" ? async sealed => {
          const { postSlackChannelMessage } = await import("./slack-external-review");
          const { channelId, threadTs } = slackThreadTarget(thread);
          await postSlackChannelMessage(openChannelSecret(sealed), channelId, copy[locale].done, AbortSignal.timeout(5000), threadTs);
        } : undefined)
        : app === "teams" ? await disconnectTeams(actor, id) === "removed"
        : app === "telegram" ? (await (await import("../../lib/api/telegram-binding")).unlinkOwnTelegram(actor, memberId)).wasLinked
        : app === "imessage" ? (await (await import("../../lib/api/imessage-binding")).unlinkOwnImessage(actor))?.wasLinked
        : (await (await import("../../lib/api/whatsapp-binding")).unlinkOwnWhatsapp(actor))?.wasLinked;
      if (!removed) throw new Error("Access or the connection changed. Request fresh approval.");
      if (here && !team) await sendReceipt(current, copy[locale].done).catch(() => {});
      return { app, connected: false };
    },
  };
}
