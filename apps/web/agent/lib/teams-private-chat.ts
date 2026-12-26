import type { TeamsChannelContext } from "eve/channels/teams";
import { z } from "zod";

import type { Locale } from "../../lib/locale";
import { readTeamsSettings, teamsChatUrl } from "../../lib/teams-config";
import { teamsRetryCheck } from "./teams-directory";
import type { TeamsTurnState } from "./teams-feedback";
import { teamsChannelHost } from "./teams-history";

// Everyone in the room can read the first three, outsiders included. They never say what was sent or withheld, or why.
// "waiting" is for something stored that the next private message brings, "lost" for an answer that was not kept.
const copy = {
  en: { replied: "I replied to you privately.", waiting: "I have a private reply for you. Send me a message in our private chat to get it.", lost: "Please open our private chat and ask me again there.", open: "Open private chat", view: "View conversation" },
  zh: { replied: "我私下回复你了。", waiting: "我有一条私下的回复给你。请在和我的私聊里发一条消息来查看。", lost: "请打开和我的私聊，在那里再问我一次。", open: "打开私聊", view: "查看原会话" },
  "pt-BR": { replied: "Respondi a você em particular.", waiting: "Tenho uma resposta particular para você. Envie uma mensagem na nossa conversa privada para recebê-la.", lost: "Abra a nossa conversa privada e pergunte de novo por lá.", open: "Abrir conversa privada", view: "Ver conversa" },
  de: { replied: "Ich habe Ihnen privat geantwortet.", waiting: "Ich habe eine private Antwort für Sie. Senden Sie mir in unserem privaten Chat eine Nachricht, um sie zu erhalten.", lost: "Bitte öffnen Sie unseren privaten Chat und fragen Sie mich dort noch einmal.", open: "Privaten Chat öffnen", view: "Unterhaltung öffnen" },
} satisfies Record<Locale, Record<"replied" | "waiting" | "lost" | "open" | "view", string>>;

/** Text for a room that sends one person to their private chat with Waka. */
export function withPrivateChatLink(text: string, locale: Locale) {
  const appId = readTeamsSettings()?.appId;
  return { textFormat: "markdown" as const, text: appId ? `${text} [${copy[locale].open}](${teamsChatUrl(appId)})` : text };
}

/**
 * Without a word in the room, the request looks ignored. One neutral line covers everything the turn sent privately.
 * A later delivery that fails still gets its own line, once, because the person has to do something about it.
 */
export async function notePrivateReply(channel: TeamsChannelContext, locale: Locale, allowed: () => Promise<boolean>, kind: "replied" | "waiting" | "lost" = "replied") {
  const state: TeamsTurnState = channel.state;
  const noted = state.noted ??= {};
  if (noted[kind] || (kind === "replied" && (noted.waiting || noted.lost)) || !await allowed()) return;
  noted[kind] = true;
  await teamsRetryCheck.run(allowed, () => channel.thread.post(withPrivateChatLink(copy[locale][kind], locale)))
    .catch(() => console.warn("Could not tell a Teams room about a private reply"));
}

const place = z.object({
  orgId: z.string(), teamsConnectionId: z.string(), teamsTenantId: z.string(), teamsConversationId: z.string(),
  teamsConversationType: z.enum(["channel", "groupChat"]), teamsReplyToId: z.string().min(1),
});

/** Opens the message a private card or answer belongs to. Undefined in a private chat, and in a channel whose team is unknown. */
export async function conversationLink(attributes: unknown, locale: Locale) {
  const attrs = place.safeParse(attributes).data;
  if (!attrs) return;
  const { teamsConversationType: scope, teamsReplyToId: message } = attrs;
  const room = attrs.teamsConversationId.split(";messageid=")[0]!;
  const url = new URL("https://teams.microsoft.com/l/message/" + encodeURIComponent(room) + "/" + encodeURIComponent(message));
  if (scope === "channel") {
    const group = await teamsChannelHost({ orgId: attrs.orgId, connectionId: attrs.teamsConnectionId, room }).catch(() => null);
    if (!group) return;
    url.searchParams.set("tenantId", attrs.teamsTenantId);
    url.searchParams.set("groupId", group);
    url.searchParams.set("parentMessageId", message);
  } else {
    url.searchParams.set("context", JSON.stringify({ contextType: "chat" }));
  }
  return { title: copy[locale].view, url: url.href };
}
