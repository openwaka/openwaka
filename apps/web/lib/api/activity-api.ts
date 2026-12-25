import { readImessageSettings, readWhatsappSettings } from "@waka/db";

import type { Activity, ActivityChannel } from "../activity";
import { telegramBotUsername } from "../telegram-bot";
import { listWaitingApprovals } from "../waiting-approvals";
import { listGoalQuestions } from "./goals-api";
import type { OrgActor } from "./org-context";
import { listRunProblems } from "./reminders-api";

/** These apps cannot link to one message, so the link opens the chat with Waka. */
export async function chatUrl(channel: ActivityChannel) {
  if (channel === "whatsapp") {
    const number = readWhatsappSettings()?.displayNumber;
    return number ? `https://wa.me/${number}` : null;
  }
  if (channel === "imessage") {
    const number = readImessageSettings()?.phoneNumber;
    return number ? `sms:${number}` : null;
  }
  if (channel !== "telegram") return null;
  const name = await telegramBotUsername().catch(() => null);
  return name ? `https://t.me/${name}` : null;
}

/** What waits for this member and nobody else, also not for an admin. */
export async function getActivity(actor: OrgActor): Promise<Activity> {
  const [cards, goals, runs] = await Promise.all([
    listWaitingApprovals(actor.organizationId, actor.userId), listGoalQuestions(actor), listRunProblems(actor),
  ]);
  const chats = new Map(await Promise.all([...new Set(cards.map((card) => card.channel))].map(async (channel) => [channel, await chatUrl(channel)] as const)));
  return {
    approvals: cards.map(({ sessionId, interactionId, title, channel, at, url, direct, room }) =>
      ({ id: sessionId + "/" + interactionId, title, channel, at, url: url ?? chats.get(channel) ?? null, direct, room })),
    goals, runs,
  };
}
