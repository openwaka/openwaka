import { db, type GoalRow } from "@waka/db";

import type { Locale } from "../../lib/locale";
import { readTeamsSettings } from "../../lib/teams-config";
import { cardText } from "./connector-approval-copy";
import { installedTeamsHandle, teamsRetryCheck, validService, verifiedTeamsConversation } from "./teams-directory";
import { noteTeamsReply } from "./teams-follow";
import { privateTeamsChat } from "./teams-interactions";
import { connectorFetch } from "./teams-messaging";
import { readTeamsDestination } from "./teams-scheduled";

const SEND_MS = 20_000;

type News = "answer" | "approval" | "cap" | "credits" | "paused" | "finished";
type Goal = { title: string; board: NonNullable<GoalRow["board"]>; url: string; locale: Locale };
type Owner = { organizationId: string; userId: string };

const copy: Record<Locale, Record<News, (goal: string) => string> & { withheld: string; open: string }> = {
  en: {
    answer: goal => `The goal ${goal} needs your answer on its page.`,
    approval: goal => `The goal ${goal} needs your approval on its page.`,
    cap: goal => `The goal ${goal} reached its credit cap and is paused. You can raise the cap on its page.`,
    credits: goal => `The goal ${goal} is paused because your team is out of credits. After an admin adds credits, resume it on its page.`,
    paused: goal => `The goal ${goal} is paused. You can resume it on its page.`,
    finished: goal => `The goal ${goal} is done.`,
    withheld: "I did not post this where the goal started, because I could not confirm that only your team can read there.",
    open: "Open goal",
  },
  zh: {
    answer: goal => `目标 ${goal} 需要你在目标页面回答。`,
    approval: goal => `目标 ${goal} 需要你在目标页面批准。`,
    cap: goal => `目标 ${goal} 已达到积分上限，已暂停。你可以在目标页面调高上限。`,
    credits: goal => `团队积分已用完，目标 ${goal} 已暂停。管理员充值后，请在目标页面继续。`,
    paused: goal => `目标 ${goal} 已暂停。你可以在目标页面继续。`,
    finished: goal => `目标 ${goal} 已完成。`,
    withheld: "结果没有发到发起目标的地方，因为无法确认那里只有你们团队的人能看到。",
    open: "查看目标",
  },
  "pt-BR": {
    answer: goal => `A meta ${goal} precisa da sua resposta na página dela.`,
    approval: goal => `A meta ${goal} precisa da sua aprovação na página dela.`,
    cap: goal => `A meta ${goal} atingiu o limite de créditos e foi pausada. Você pode aumentar o limite na página dela.`,
    credits: goal => `A meta ${goal} foi pausada porque sua equipe está sem créditos. Depois que um administrador adicionar créditos, retome-a na página dela.`,
    paused: goal => `A meta ${goal} foi pausada. Você pode retomá-la na página dela.`,
    finished: goal => `A meta ${goal} foi concluída.`,
    withheld: "Não publiquei isto onde a meta começou, porque não consegui confirmar que só a sua equipe pode ler lá.",
    open: "Ver meta",
  },
  de: {
    answer: goal => `Das Ziel ${goal} braucht deine Antwort auf seiner Seite.`,
    approval: goal => `Das Ziel ${goal} braucht deine Freigabe auf seiner Seite.`,
    cap: goal => `Das Ziel ${goal} hat sein Kreditlimit erreicht und ist pausiert. Auf seiner Seite kannst du das Limit erhöhen.`,
    credits: goal => `Das Ziel ${goal} ist pausiert, weil dein Team keine Credits mehr hat. Sobald ein Admin Credits aufgeladen hat, kannst du es auf seiner Seite fortsetzen.`,
    paused: goal => `Das Ziel ${goal} ist pausiert. Auf seiner Seite kannst du es fortsetzen.`,
    finished: goal => `Das Ziel ${goal} ist erreicht.`,
    withheld: "Ich habe das nicht dort gepostet, wo das Ziel gestartet wurde, weil ich nicht bestätigen konnte, dass dort nur dein Team mitliest.",
    open: "Ziel öffnen",
  },
};

/**
 * Tell the owner of a goal that was started in Teams what it needs, or post its result where it was started. Sent once.
 * The caller has checked that the owner is still in the team, and logs a failure: the goal does not depend on it.
 */
export async function postTeamsGoal(owner: Owner, postTo: string, news: News, { title, board, url, locale }: Goal) {
  const { organizationId, userId } = owner;
  const signal = AbortSignal.timeout(SEND_MS);
  const settings = readTeamsSettings(), start = readTeamsDestination(postTo)?.fields;
  if (!settings || !start) return;
  const detail = news === "finished" ? board.result
    : news === "approval" || news === "answer" ? cardText(board.approval ?? board.waitingFor ?? "", "waka-teams") : "";
  const text = (note = "") => [copy[locale][news](`**${cardText(title, "waka-teams")}**`), note, detail, `[${copy[locale].open}](${url})`].filter(Boolean).join("\n\n");

  /** False when the place is no longer allowed or the owner is not in it. The address comes from this check, never from the goal. */
  async function post(fields: typeof start & object, message = text()) {
    const verify = () => verifiedTeamsConversation(organizationId, userId, fields, signal);
    const place = await verify();
    if (!place) return false;
    const target = installedTeamsHandle(settings!, {
      tenantId: place.tenant, serviceUrl: place.serviceUrl, bot: { id: place.botId }, conversationType: place.scope,
      conversationId: fields.teamsConversationId, replyToActivityId: fields.teamsReplyToId || null,
    }, signal, connectorFetch);
    const { id } = await teamsRetryCheck.run(async () => !!await verify(), () => target.sendActivity(message));
    await noteTeamsReply({ orgId: organizationId, teamsConnectionId: place.installation }, target, { id, text: message });
    return true;
  }

  /** The owner's own chat with Waka. They may never have written there, so Teams is asked for it. */
  async function privateChat() {
    if (start!.teamsConversationType === "personal") return start;
    const { teamsConnectionId: id, teamsTenantId: tenantId, teamsUserId } = start!;
    const link = await db.query.teamsConnection.findFirst({ where: { id, organizationId, teamsTenantId: tenantId }, columns: { botId: true, serviceUrl: true } });
    if (!link?.botId || !validService(link.serviceUrl)) return;
    const target = installedTeamsHandle(settings!, {
      tenantId, serviceUrl: link.serviceUrl, bot: { id: link.botId }, conversationId: start!.teamsConversationId,
    }, signal, connectorFetch);
    const chat = await privateTeamsChat(target, { tenantId, botId: link.botId, userId: teamsUserId });
    return chat && { ...start!, teamsConversationType: "personal" as const, teamsConversationId: chat, teamsReplyToId: "" };
  }

  const inRoom = news === "finished" && start.teamsConversationType !== "personal";
  if (inRoom && await post(start)) return;
  const own = await privateChat();
  if (!own || !await post(own, text(inRoom ? copy[locale].withheld : ""))) console.warn("Goal message in Teams not sent: no allowed chat.");
}
