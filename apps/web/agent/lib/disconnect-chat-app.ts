import { db, openChannelSecret } from "@waka/db";
import type { ToolContext } from "eve/tools";

import { isOrgAdminRole } from "../../lib/api/org-role";
import { disconnectTeams } from "../../lib/api/teams-connection";
import type { Actor, Change, Input } from "../tools/workspace_settings";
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
const copy = {
  en: {
    slack: "Waka will leave this Slack workspace and stop replying for the whole team. Channel settings and pending reviews are cleared.",
    teams: "The team loses the connection, access lists and channel models. Remove the installed app separately in Teams.",
    telegram: "This account loses access to Waka for this team and the session ends.",
    personal: "This account loses access to Waka for this team. Its chat history with Waka is deleted.",
    here: "Waka stops answering here.", done: "Disconnected. Waka will stop answering here.",
  },
  zh: {
    slack: "Waka 将退出这个 Slack 工作区，停止为整个团队回复，并清除频道设置和待审核的回复。",
    teams: "整个团队将断开连接，访问名单和频道模型设置将被清除。请另行在 Teams 中卸载应用。",
    telegram: "此账号将无法再使用本团队的 Waka，当前会话也会结束。",
    personal: "此账号将无法再通过该应用使用本团队的 Waka。与 Waka 的聊天记录也会删除。",
    here: "Waka 将不再在这里回复。", done: "已断开连接，Waka 将不再在这里回复。",
  },
  "pt-BR": {
    slack: "A Waka sairá deste espaço do Slack para toda a equipe. As configurações dos canais e revisões pendentes serão apagadas.",
    teams: "A equipe perderá a conexão, as listas de acesso e os modelos dos canais. Remova o aplicativo separadamente no Teams.",
    telegram: "Esta conta perderá o acesso à Waka nesta equipe e a sessão terminará.",
    personal: "Esta conta perderá o acesso à Waka nesta equipe. O histórico desta conversa com a Waka será apagado.",
    here: "A Waka deixará de responder aqui.", done: "Conexão encerrada. A Waka deixará de responder aqui.",
  },
  de: {
    slack: "Waka verlässt diesen Slack-Workspace für das gesamte Team. Kanaleinstellungen und offene Prüfungen werden gelöscht.",
    teams: "Das Team verliert die Verbindung, Zugriffslisten und Kanalmodelle. Entferne die App separat in Teams.",
    telegram: "Dieses Konto verliert den Zugriff auf Waka in diesem Team und die Sitzung endet.",
    personal: "Dieses Konto verliert den Zugriff auf Waka in diesem Team. Der Chatverlauf mit Waka wird gelöscht.",
    here: "Waka antwortet hier nicht mehr.", done: "Verbindung getrennt. Waka antwortet hier nicht mehr.",
  },
};

export async function disconnectChatApp(actor: Actor, { app, language }: Input, current: Principal): Promise<Change> {
  if (!app) throw new Error("Specify the chat app.");
  const { organizationId, memberId } = actor;
  const team = app === "slack" || app === "teams";
  if (team && !isOrgAdminRole(actor.role)) throw new Error("Only a team admin can disconnect this app.");
  if (!team && actor.sharedRoom) throw new Error("Unlink your own account in a direct chat.");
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
    heading: "team",
    lines: (labels, locale) => [{ label: names[app], from: labels.on, to: labels.off }, copy[locale][team || app === "telegram" ? app : "personal"], ...(here ? [copy[locale].here] : [])],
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
