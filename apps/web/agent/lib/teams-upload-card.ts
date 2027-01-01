import { db } from "@waka/db";
import type { TeamsAttachment, TeamsHandle } from "eve/channels/teams";

import { isLocale, type Locale } from "../../lib/locale";
import { teamsRetryCheck, verifiedTeamsConversation } from "./teams-directory";
import { isTeamsFile } from "./teams-files";

import { requireMember, type MemberAuth } from "./tool-support";

const copy = {
  en: ["Resend the file in a private chat with Setall, or sign in and upload it to continue in this thread.", "Upload to Setall"],
  zh: ["请在与 Setall 的私聊中重新发送文件，或登录 Setall 上传文件，在此对话中继续。", "上传到 Setall"],
  "pt-BR": ["Reenvie o arquivo em uma conversa privada com a Setall ou entre na Setall e envie o arquivo para continuar nesta conversa.", "Enviar para a Setall"],
  de: ["Sende die Datei in einem privaten Chat mit Setall erneut oder melde dich bei Setall an und lade sie hoch, um hier fortzufahren.", "Bei Setall hochladen"],
} satisfies Record<Locale, [string, string]>;

export function isTeamsRoomFile(file: TeamsAttachment) {
  const type = file.contentType.split(";", 1)[0].trim().toLowerCase();
  if (type === "text/html") return false;
  return isTeamsFile(file) || type === "reference" || type === "application/vnd.microsoft.teams.card.file.info" ||
    (!type.startsWith("application/vnd.microsoft.card.") && !!(file.name || file.contentUrl));
}

export function teamsUploadCard(locale: unknown, url: string): TeamsAttachment {
  const [text, title] = copy[isLocale(locale) ? locale : "en"];
  return {
    contentType: "application/vnd.microsoft.card.hero",
    content: { text, buttons: [{ type: "openUrl", title, value: url }] },
  };
}

export async function offerTeamsUpload(target: TeamsHandle, auth: NonNullable<MemberAuth["current"]>,
  botId: string, url: string) {
  const attrs = auth.attributes;
  if (typeof attrs.orgId !== "string") return;
  const org = await db.query.organization.findFirst({ where: { id: attrs.orgId }, columns: { replyLanguage: true } });
  if (!org) return;
  const allowed = async () => {
    const member = await requireMember({ current: auth }).catch(() => null);
    const current = member?.userId && await verifiedTeamsConversation(member.orgId, member.userId, attrs, new AbortController().signal)
      .catch(() => undefined);
    return !!current && current.botId === botId && current.tenant === target.tenantId && current.scope === target.conversationType &&
      current.serviceUrl === target.serviceUrl && current.room === target.conversationId.split(";messageid=")[0] &&
      attrs.teamsReplyToId === target.replyToActivityId;
  };
  if (await allowed()) {
    await teamsRetryCheck.run(allowed, () => target.sendActivity({ attachments: [teamsUploadCard(org.replyLanguage, url)] }));
  }
}
