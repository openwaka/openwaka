import { db } from "@waka/db";
import type { TeamsOutboundActivity } from "eve/channels/teams";

import type { Locale } from "../../lib/locale";
import { readTeamsSettings } from "../../lib/teams-config";
import { interactionLocale } from "./approval-ux";
import { cardText } from "./connector-approval-copy";
import { goalCardLocale, goalUrl, type OpenRequest, type WebGoal } from "./goals";
import { goalCard } from "./teams-approval-card";
import { teamsPrompt } from "./teams-credits";
import { installedTeamsHandle, teamsRetryCheck, validService, verifiedTeamsConversation } from "./teams-directory";
import { noteTeamsReply } from "./teams-follow";
import { postGoalCard, privateTeamsChat, questionHash } from "./teams-interactions";
import { connectorFetch } from "./teams-messaging";
import { readTeamsDestination } from "./teams-scheduled";

const SEND_MS = 20_000;

type News = "answer" | "approval" | "cap" | "credits" | "paused" | "finished";

const copy: Record<Locale, Record<News, (goal: string) => string> & { waiting: (goal: string, name: string) => string; withheld: string; open: string }> = {
  en: {
    answer: goal => `The goal ${goal} needs your answer on its page.`,
    approval: goal => `The goal ${goal} needs your approval on its page.`,
    cap: goal => `The goal ${goal} reached its credit cap and is paused. You can raise the cap on its page.`,
    credits: goal => `The goal ${goal} is paused because your team is out of credits. Once it has credits, resume it on its page.`,
    paused: goal => `The goal ${goal} is paused. You can resume it on its page.`,
    finished: goal => `The goal ${goal} is done.`,
    waiting: (goal, name) => `The goal ${goal} is waiting for ${name}.`,
    withheld: "I did not post this where the goal started, because I could not confirm that only your team can read there.",
    open: "Open goal",
  },
  zh: {
    answer: goal => `目标 ${goal} 需要你在目标页面回答。`,
    approval: goal => `目标 ${goal} 需要你在目标页面批准。`,
    cap: goal => `目标 ${goal} 已达到积分上限，已暂停。你可以在目标页面调高上限。`,
    credits: goal => `团队积分已用完，目标 ${goal} 已暂停。有积分后，请在目标页面继续。`,
    paused: goal => `目标 ${goal} 已暂停。你可以在目标页面继续。`,
    finished: goal => `目标 ${goal} 已完成。`,
    waiting: (goal, name) => `目标 ${goal} 正在等待 ${name} 处理。`,
    withheld: "结果没有发到发起目标的地方，因为无法确认那里只有你们团队的人能看到。",
    open: "查看目标",
  },
  "pt-BR": {
    answer: goal => `A meta ${goal} precisa da sua resposta na página dela.`,
    approval: goal => `A meta ${goal} precisa da sua aprovação na página dela.`,
    cap: goal => `A meta ${goal} atingiu o limite de créditos e foi pausada. Você pode aumentar o limite na página dela.`,
    credits: goal => `A meta ${goal} foi pausada porque sua equipe está sem créditos. Quando houver créditos, retome-a na página dela.`,
    paused: goal => `A meta ${goal} foi pausada. Você pode retomá-la na página dela.`,
    finished: goal => `A meta ${goal} foi concluída.`,
    waiting: (goal, name) => `A meta ${goal} está aguardando ${name}.`,
    withheld: "Não publiquei isto onde a meta começou, porque não consegui confirmar que só a sua equipe pode ler lá.",
    open: "Ver meta",
  },
  de: {
    answer: goal => `Das Ziel ${goal} braucht deine Antwort auf seiner Seite.`,
    approval: goal => `Das Ziel ${goal} braucht deine Freigabe auf seiner Seite.`,
    cap: goal => `Das Ziel ${goal} hat sein Kreditlimit erreicht und ist pausiert. Auf seiner Seite kannst du das Limit erhöhen.`,
    credits: goal => `Das Ziel ${goal} ist pausiert, weil dein Team keine Credits mehr hat. Sobald wieder Credits da sind, kannst du es auf seiner Seite fortsetzen.`,
    paused: goal => `Das Ziel ${goal} ist pausiert. Auf seiner Seite kannst du es fortsetzen.`,
    finished: goal => `Das Ziel ${goal} ist erreicht.`,
    waiting: (goal, name) => `Das Ziel ${goal} wartet auf ${name}.`,
    withheld: "Ich habe das nicht dort gepostet, wo das Ziel gestartet wurde, weil ich nicht bestätigen konnte, dass dort nur dein Team mitliest.",
    open: "Ziel öffnen",
  },
};

/** The places where a goal that was started in Teams may write. Undefined while Teams is not connected. */
async function goalPlaces({ board, owner: { organizationId, userId } }: WebGoal) {
  const signal = AbortSignal.timeout(SEND_MS);
  const settings = readTeamsSettings(), start = readTeamsDestination(board?.postTo ?? "")?.fields;
  if (!settings || !start) return;
  const { teamsConnectionId: id, teamsTenantId: tenantId, teamsUserId } = start;
  const link = await db.query.teamsConnection.findFirst({ where: { id, organizationId, teamsTenantId: tenantId }, columns: { botId: true, serviceUrl: true } });
  if (!link?.botId) return;
  const { botId, serviceUrl } = link;

  /** Undefined when the place is no longer allowed or the owner is not in it. The address comes from this check, never from the goal. */
  async function open(fields: typeof start & object) {
    const verify = () => verifiedTeamsConversation(organizationId, userId, fields, signal);
    const place = await verify();
    if (!place) return;
    const target = installedTeamsHandle(settings!, {
      tenantId: place.tenant, serviceUrl: place.serviceUrl, bot: { id: place.botId }, conversationType: place.scope,
      conversationId: fields.teamsConversationId, replyToActivityId: fields.teamsReplyToId || null,
    }, signal, connectorFetch);
    return { place, target, send: <T>(post: () => Promise<T>) => teamsRetryCheck.run(async () => !!await verify(), post) };
  }

  /** The owner's own chat with Waka. They may never have written there, so Teams is asked for it. */
  async function privateChat() {
    if (start!.teamsConversationType === "personal") return open(start!);
    if (!validService(serviceUrl)) return;
    const target = installedTeamsHandle(settings!, {
      tenantId, serviceUrl, bot: { id: botId }, conversationId: start!.teamsConversationId,
    }, signal, connectorFetch);
    const chat = await privateTeamsChat(target, { tenantId, botId, userId: teamsUserId });
    return chat ? open({ ...start!, teamsConversationType: "personal", teamsConversationId: chat, teamsReplyToId: "" }) : undefined;
  }
  return { start, botId, open, privateChat };
}

type Chat = NonNullable<Awaited<ReturnType<NonNullable<Awaited<ReturnType<typeof goalPlaces>>>["open"]>>>;
const post = ({ target, send }: Chat, text: string) => send(() => target.sendActivity(text));

async function messageCopy({ id, title, board, owner }: WebGoal) {
  const locale = await goalCardLocale(owner.userId, title), words = copy[locale];
  const name = `**${cardText(title, "waka-teams")}**`, link = `[${words.open}](${goalUrl(owner.organizationId, id)})`;
  return { words, name, message(news: News, note = "") {
    const detail = news === "finished" ? board?.result
      : news === "approval" || news === "answer" ? cardText(board?.approval ? teamsPrompt(board.approval) : board?.waitingFor ?? "", "waka-teams") : "";
    return [words[news](name), note, detail, link].filter(Boolean).join("\n\n");
  } };
}

/**
 * Tell the owner of a goal that was started in Teams why it is paused, or post its result where it was started. While it
 * waits for them, the room only learns that: what it asks is on their private card. Sent once. The caller has checked that
 * the owner is still in the team, and logs a failure: the goal does not depend on it.
 */
export async function postTeamsGoal(goal: WebGoal, news: Exclude<News, "answer" | "approval"> | "waiting") {
  const places = await goalPlaces(goal);
  if (!places) return;
  const { start, open, privateChat } = places;
  const { words, name, message } = await messageCopy(goal);
  const room = start.teamsConversationType !== "personal";
  if (news === "waiting") {
    const chat = room && await open(start);
    if (chat) await post(chat, words.waiting(name, cardText(goal.user.name, "waka-teams")));
    return;
  }
  async function tell(chat: Chat | undefined, text: string) {
    if (!chat) return false;
    const { id } = await post(chat, text);
    await noteTeamsReply({ orgId: goal.owner.organizationId, teamsConnectionId: chat.place.installation }, chat.target, { id, text });
    return true;
  }
  const inRoom = room && news === "finished";
  if (inRoom && await tell(await open(start), message(news))) return;
  if (!await tell(await privateChat(), message(news, inRoom ? words.withheld : ""))) console.warn("Goal message in Teams not sent: no allowed chat.");
}

/**
 * Ask the owner in their private Teams chat, where they can answer. Each request and each wait of the board gets one card,
 * so rewording a question sends no second one.
 */
export async function sendTeamsGoalCard(goal: WebGoal, open?: OpenRequest) {
  const { id, title, board, threadId, owner: { organizationId, userId, memberId } } = goal;
  const question = open ? undefined : board?.waitingFor;
  const sessionId = open?.sessionId ?? id, interactionId = open?.interactionId ?? board?.waitingSince;
  const request = open?.request ?? (question ? { kind: "question", prompt: question } : undefined);
  const places = request && interactionId ? await goalPlaces(goal) : undefined;
  if (!request || !interactionId || !places) return;
  const approval = request.kind === "approval";
  // The page takes the language of an approval from the same place. Its button labels are how it recognizes the answer.
  const locale = approval ? await interactionLocale(request, { userId }) : await goalCardLocale(userId, title);
  await postGoalCard({
    owner: { ...places.start, orgId: organizationId, userId, memberId, teamsAddress: "" },
    botId: places.botId, sessionId, interactionId, locale, login: false, goal: { id, threadId, ...(question && { asked: questionHash(question) }) },
  }, async card => {
    /** Undefined when the chat could not be confirmed, so nothing was sent. */
    const send = async (payload: TeamsOutboundActivity) => {
      const chat = await places.privateChat().catch(() => undefined);
      if (!chat) return;
      const { target, target: { conversationId: dm } } = chat;
      return { ...await chat.send(() => target.request("/v3/conversations/" + encodeURIComponent(dm) + "/activities", payload)), target, dm };
    };
    const payload = goalCard({ title: cardText(title, "waka-teams"), url: goalUrl(organizationId, id) }, request, card, locale);
    const sent = payload && await send(payload);
    if (sent?.ok || (payload && !sent)) return sent;
    // Teams may refuse the card, for example because it is too large. Nothing shortened may carry its buttons.
    const told = await send({ type: "message", textFormat: "markdown", text: (await messageCopy(goal)).message(approval ? "approval" : "answer") });
    // After an error on its side Teams may still have posted one of them.
    return told?.ok || [sent, told].some(answer => answer && answer.status >= 500) ? "told" : undefined;
  });
}
