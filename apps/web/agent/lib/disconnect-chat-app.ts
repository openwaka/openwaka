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
    slack: "Waka will be removed from this Slack workspace and stop replying there. An admin can add it again. Channel settings, the bot token, cached messages and pending reviews are deleted immediately. Unless an admin reconnects the same workspace, Slack chats, channel triggers, channel memory and Slack-only memberships are deleted within 14 business days.",
    teams: "This removes the link for the entire team and clears its access lists and channel models. Remove any installed app separately in Teams. Waka also clears channel triggers, cached messages and pending drafts immediately.",
    telegram: "Unlinking immediately removes this Telegram link for the team and the session ends.",
    whatsapp: "Unlinking stops this WhatsApp from accessing Waka in this team. Waka immediately deletes the stored history of this WhatsApp chat.",
    imessage: "Waka stops answering this number in this team, and this chat's history with Waka is deleted too. You can link again later.",
    here: "Waka stops answering here.", done: "Disconnected. Waka will stop answering here.",
  },
  zh: {
    slack: "Waka 会从这个 Slack 工作区移除，不再在那里回复。管理员可以重新添加。频道设置、机器人令牌、消息缓存和待审核的草稿会立即删除。除非管理员重新接入同一工作区，Waka 将在 14 个工作日内删除 Slack 对话、频道触发器、频道记忆和仅通过 Slack 加入的成员记录。",
    teams: "这会删除整个团队的绑定，并清除允许和禁止名单以及频道模型。已安装的应用需另行在 Teams 中移除。Waka 还会立即删除频道触发器、消息缓存和待审核的草稿。",
    telegram: "本团队的 Telegram 绑定会立即删除，当前会话随即结束。",
    whatsapp: "解除后，这个 WhatsApp 将无法再访问当前团队的 Waka。Waka 会立即删除它保存的这段 WhatsApp 聊天记录。",
    imessage: "Waka 将不再在当前团队回复这个号码，这个对话中与 Waka 的聊天记录也会一并删除。之后可以重新关联。",
    here: "Waka 将不再在这里回复。", done: "已断开连接，Waka 将不再在这里回复。",
  },
  "pt-BR": {
    slack: "A Waka será removida deste workspace do Slack e deixará de responder lá. Um administrador pode adicioná-la de novo. As configurações dos canais, o token do bot, o cache de mensagens e os rascunhos pendentes são apagados imediatamente. A menos que um admin reconecte o mesmo workspace, conversas, gatilhos e memória dos canais e vínculos de membros exclusivos do Slack são apagados em até 14 dias úteis.",
    teams: "O vínculo será removido para toda a equipe, e as listas de acesso e os modelos dos canais serão apagados. Remova o aplicativo instalado separadamente no Teams. A Waka também apaga imediatamente os gatilhos dos canais, o cache de mensagens e os rascunhos pendentes.",
    telegram: "O vínculo do Telegram com esta equipe é removido imediatamente e a sessão termina.",
    whatsapp: "Ao desvincular, este WhatsApp perderá o acesso à Waka nesta equipe. A Waka apaga imediatamente o histórico desta conversa do WhatsApp que ela armazenou.",
    imessage: "A Waka deixa de responder a este número nesta equipe, e o histórico desta conversa com a Waka também é apagado. Você pode vincular de novo depois.",
    here: "A Waka deixará de responder aqui.", done: "Conexão encerrada. A Waka deixará de responder aqui.",
  },
  de: {
    slack: "Waka wird aus diesem Slack-Workspace entfernt und antwortet dort nicht mehr. Ein Admin kann ihn wieder hinzufügen. Kanaleinstellungen, Bot-Token, zwischengespeicherte Nachrichten und offene Entwürfe werden sofort gelöscht. Verbindet ein Admin denselben Workspace nicht erneut, löscht Waka Slack-Chats, Kanalauslöser, Kanalgedächtnis und reine Slack-Mitgliedschaften innerhalb von 14 Werktagen.",
    teams: "Die Verknüpfung wird für das gesamte Team aufgehoben. Zugriffslisten und Kanalmodelle werden gelöscht. Entfernen Sie die installierte App separat in Teams. Waka löscht auch Kanalauslöser, zwischengespeicherte Nachrichten und offene Entwürfe sofort.",
    telegram: "Die Telegram-Verknüpfung mit diesem Team wird sofort entfernt und die Sitzung endet.",
    whatsapp: "Wenn Sie die Verknüpfung aufheben, kann dieses WhatsApp in diesem Team nicht mehr auf Waka zugreifen. Waka löscht den gespeicherten Verlauf dieses WhatsApp-Chats sofort.",
    imessage: "Waka antwortet dieser Nummer in diesem Team nicht mehr, und der Verlauf dieses Chats mit Waka wird ebenfalls gelöscht. Sie können die Nummer später erneut verknüpfen.",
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
    lines: (labels, locale) => [{ label: names[app], from: labels.on, to: labels.off }, copy[locale][app], ...(here ? [copy[locale].here] : [])],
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
