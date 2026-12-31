import { db } from "@waka/db";
import type { ToolContext } from "eve/tools";

import type { Actor, Change, Input } from "../tools/workspace_settings";
import { DICTIONARY } from "../../lib/i18n";
import { consoleUrl } from "../../lib/org-link";
import { memberLocale } from "./connector-sign-in";
import { movedToPrivate } from "./private-chat";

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

const names = { whatsapp: "WhatsApp", telegram: "Telegram", imessage: "iMessage" };
const hints = { telegram: "telegramDisconnectHint", whatsapp: "whatsappUnlinkHint", imessage: "imessageUnlinkHint" } as const;
const copy = {
  en: {
    here: "Setall stops answering here.", done: "Disconnected. Setall will stop answering here.",
  },
  zh: {
    here: "Setall 将不再在这里回复。", done: "已断开连接，Setall 将不再在这里回复。",
  },
  "pt-BR": {
    here: "A Setall deixará de responder aqui.", done: "Conexão encerrada. A Setall deixará de responder aqui.",
  },
  de: {
    here: "Setall antwortet hier nicht mehr.", done: "Verbindung getrennt. Setall antwortet hier nicht mehr.",
  },
};

/** Only a member's own account. Disconnecting the team's Slack or Teams deletes shared data and stays in the web console. */
export async function disconnectChatApp(actor: Actor, { app, language }: Input, current: Principal): Promise<Change> {
  if (!app) throw new Error("Specify the chat app.");
  if (actor.sharedRoom) throw new Error(movedToPrivate("People disconnect their own account in a direct chat with Setall or in Chat apps on the web.",
    actor.privateChatUrl, consoleUrl("/channels", actor.organizationId)));
  const { memberId } = actor;
  const binding = { where: { memberId }, columns: { boundAt: true } } as const;
  const link = app === "imessage" ? await db.query.imessageBinding.findFirst(binding)
    : app === "telegram" ? await db.query.telegramBinding.findFirst(binding)
    : await db.query.whatsappBinding.findFirst(binding);
  const id = link?.boundAt?.toISOString();
  if (!id) throw new Error("This is already disconnected. Nothing changed.");
  const here = current.authenticator === "waka-" + app;
  return {
    heading: "disconnectApp",
    lines: (labels, locale) => [{ label: names[app], from: labels.on, to: labels.off }, DICTIONARY[locale][hints[app]], ...(here ? [copy[locale].here] : [])],
    pin: [app, id, here],
    async apply() {
      const locale = language ?? await memberLocale(actor.userId);
      const removed = app === "telegram" ? (await (await import("../../lib/api/telegram-binding")).unlinkOwnTelegram(actor, memberId)).wasLinked
        : app === "imessage" ? (await (await import("../../lib/api/imessage-binding")).unlinkOwnImessage(actor))?.wasLinked
        : (await (await import("../../lib/api/whatsapp-binding")).unlinkOwnWhatsapp(actor))?.wasLinked;
      if (!removed) throw new Error("Access or the connection changed. Request fresh approval.");
      if (here) await sendReceipt(current, copy[locale].done).catch(() => {});
      return { app, connected: false };
    },
  };
}
