import { createReminder, db, editReminder, ensureChat, memberTimeZone, onceInstant } from "@waka/db";
import { assertLockedReminderUpdateAllowed } from "@waka/db/reminder-management";
import { isIanaTimeZone, onceAtInZone, type Schedule } from "@waka/db/reminder-schedule";

import type { ToolsLink } from "../../lib/connect-link";
import type { Locale } from "../../lib/locale";
import { captureReminderCreated, editTrackedReminder } from "../../lib/reminder-analytics";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { SLACK_VERIFICATION_MS } from "./slack-channel-meta";
import { ownSlackDm } from "./slack-dm";
import type { SlackUser } from "./slack-member";
import { requestSlack } from "./slack-webhook";

/**
 * The morning update of a colleague who connected tools on the page of their Slack invitation. The first one comes to their
 * own DM by itself. It is a one-off task, and the button under its result has the same task run every weekday.
 */

export const WEEKDAYS_ACTION = "waka_first_update:weekdays";
const WEEKDAYS: Schedule = { kind: "weekly", minuteOfDay: 8 * 60 + 30, weekdays: [1, 2, 3, 4, 5] };
/** Long enough to connect a second tool, so that one message covers both. */
const DELAY_MS = 2 * 60_000;

const copy: Record<Locale, { title: string; instruction: string; soon: string; lead: string; button: string; repeats: string; change: string; gone: string }> = {
  en: {
    title: "Morning update",
    instruction: [
      "Write my morning update from my personal accounts, the ones that only I can use. Look at what is new in each since the last working day and what needs me today. Do not change anything there.",
      "Write it as one short chat message with one bullet point for each tool, the one that needs me most first. Begin each with its main result in bold, such as **2,140 people visited yesterday**, then put it in context, such as 8% more than last Wednesday. Leave out a tool that has nothing new. If none has, say so in one sentence. No heading and no table. If you cannot read a tool, say in one sentence what is missing.",
    ].join("\n\n"),
    soon: "Your first update will be here in a few minutes.",
    lead: "All set. Here's your first update.",
    button: "Send every weekday at 8:30",
    repeats: "Every weekday at 8:30",
    change: "To change that, reply here.",
    gone: "This update was deleted. If you want it back, tell me here.",
  },
  zh: {
    title: "每日晨报",
    instruction: [
      "用我的个人账号（只有我能用的那些）写我的晨报。看看每个账号里从上个工作日到现在有什么新情况、今天有什么要我处理。不要改动里面的任何内容。",
      "写成一条简短的聊天消息，每个工具一个要点，最需要我处理的放在最前面。每个要点先用粗体写主要结果，例如 **昨天有 2,140 人访问**，再说明背景，例如比上周三多 8%。没有新情况的工具不用写。如果都没有，用一句话说明。不要标题，不要表格。如果有工具读不到，用一句话说明缺什么。",
    ].join("\n\n"),
    soon: "几分钟后，你会在这里收到第一份晨报。",
    lead: "都好了，这是你的第一份晨报。",
    button: "每个工作日 8:30 发给我",
    repeats: "每个工作日 8:30",
    change: "想改的话，直接在这里回复。",
    gone: "这份晨报已经删掉了。想要回来的话，直接在这里告诉我。",
  },
  "pt-BR": {
    title: "Resumo da manhã",
    instruction: [
      "Escreva meu resumo da manhã com as minhas contas pessoais, as que só eu posso usar. Veja em cada uma o que há de novo desde o último dia útil e o que precisa de mim hoje. Não altere nada nelas.",
      "Escreva uma única mensagem curta de chat, com um tópico para cada ferramenta, começando pela que mais precisa de mim. Comece cada tópico com o resultado principal em negrito, por exemplo **2.140 pessoas visitaram o site ontem**, e depois dê o contexto, por exemplo 8% a mais que na quarta passada. Deixe de fora as ferramentas sem novidades. Se nenhuma tiver, diga isso em uma frase. Sem título e sem tabela. Se não conseguir ler uma ferramenta, diga em uma frase o que falta.",
    ].join("\n\n"),
    soon: "Seu primeiro resumo chega aqui em alguns minutos.",
    lead: "Tudo pronto. Aqui está o seu primeiro resumo.",
    button: "Enviar de segunda a sexta às 8h30",
    repeats: "De segunda a sexta às 8h30",
    change: "Para mudar isso, responda aqui.",
    gone: "Este resumo foi excluído. Se quiser de volta, me diga aqui.",
  },
  de: {
    title: "Morgen-Update",
    instruction: [
      "Schreib mein Morgen-Update aus meinen persönlichen Konten, also denen, die nur ich nutzen kann. Sieh in jedem nach, was seit dem letzten Arbeitstag neu ist und was mich heute braucht. Ändere dort nichts.",
      "Schreib es als eine kurze Chat-Nachricht mit einem Aufzählungspunkt für jedes Tool, das dringendste zuerst. Beginne jeden Punkt mit dem wichtigsten Ergebnis in Fettschrift, zum Beispiel **2.140 Personen haben gestern die Website besucht**, und ordne es dann ein, zum Beispiel 8 % mehr als letzten Mittwoch. Lass Tools ohne Neuigkeiten weg. Wenn es nirgends etwas Neues gibt, sag das in einem Satz. Keine Überschrift und keine Tabelle. Wenn du ein Tool nicht lesen kannst, sag in einem Satz, was fehlt.",
    ].join("\n\n"),
    soon: "Ihr erstes Update kommt in ein paar Minuten hier an.",
    lead: "Alles bereit. Hier ist Ihr erstes Update.",
    button: "Montag bis Freitag um 8:30 Uhr senden",
    repeats: "Montag bis Freitag um 8:30 Uhr",
    change: "Wenn Sie das ändern möchten, antworten Sie hier.",
    gone: "Dieses Update wurde gelöscht. Wenn Sie es zurückhaben möchten, sagen Sie es mir hier.",
  },
};

type Member = { organizationId: string; userId: string };

/** The language of a morning update, which its instruction tells. Null for any other task, and for one that its owner reworded. */
const languageOf = ({ instruction }: { instruction: string }) =>
  (Object.keys(copy) as Locale[]).find((locale) => copy[locale].instruction === instruction) ?? null;

const tasksOf = ({ organizationId, userId }: Member) => db.query.reminder.findMany({
  where: { organizationId, createdByUserId: userId },
});

/** Soon, on the clock of a one-off task. */
const soonFor = ({ timeZone }: { timeZone: string }): Schedule => ({ kind: "once", at: onceAtInZone(new Date(Date.now() + DELAY_MS), timeZone).at });

/** Whether the first update is on its way. */
export async function firstUpdateComing(member: Member): Promise<boolean> {
  return (await tasksOf(member)).some((task) => languageOf(task) && task.kind === "once" && task.status === "active");
}

/**
 * Plans the first update of someone who has just connected a tool. Another tool moves it back, or brings a new one when it was
 * already sent. Whoever chose to have it every weekday, or has automations of their own, needs none.
 */
export async function planFirstUpdate({ orgId: organizationId, slackTeamId, slackUserId }: ToolsLink, { userId, memberId }: { userId: string; memberId: string }, locale: Locale) {
  const tasks = await tasksOf({ organizationId, userId });
  const planned = tasks.find((task) => languageOf(task) && task.kind === "once");
  if (planned) {
    // One that they deleted stays deleted.
    await editReminder(planned.id, { schedule: soonFor(planned) });
    return;
  }
  const connection = tasks.length ? null : await slackConnectionForTeam(slackTeamId);
  if (!connection) return;
  const { botToken } = connection;
  const signal = AbortSignal.timeout(SLACK_VERIFICATION_MS);
  const [known, info] = await Promise.all([
    ownSlackDm({ botToken, slackUserId, organizationId, memberId }, signal),
    requestSlack({ botToken, signal }, "users.info", { user: slackUserId }).catch(() => null),
  ]);
  // Waka does not ask for `im:write`, so only a message opens the DM of someone who has never written to it.
  const channelId = known ?? (await requestSlack({ botToken }, "chat.postMessage", { channel: slackUserId, markdown_text: copy[locale].soon })).channel;
  if (typeof channelId !== "string") throw new Error("slack_dm_unavailable");
  const zone = (info?.user as SlackUser | undefined)?.tz;
  const { at, timeZone } = onceAtInZone(new Date(Date.now() + DELAY_MS), isIanaTimeZone(zone) ? zone : await memberTimeZone(organizationId, userId));
  const chat = await ensureChat({ organizationId, platform: "slack", channelId, chatType: "p2p", threadRootId: memberId });
  const { title, instruction } = copy[locale];
  const task = await createReminder({
    organizationId, createdByUserId: userId, chatId: chat.id, visibility: "personal", contextMode: "task",
    title, instruction, timeZone, schedule: { kind: "once", at },
  });
  captureReminderCreated(task, "slack", "web", "tools_page");
}

/** What Waka adds to the result of a first update: a line above it, and the button under it. Null for any other task. */
export async function aroundFirstUpdate(reminderId: unknown) {
  const task = typeof reminderId === "string" && await db.query.reminder.findFirst({ where: { id: reminderId }, columns: { kind: true, instruction: true } });
  const locale = task && task.kind === "once" && languageOf(task);
  if (!locale) return null;
  const { lead, button } = copy[locale];
  return {
    lead,
    actions: { type: "actions", elements: [{
      type: "button", action_id: WEEKDAYS_ACTION, style: "primary", text: { type: "plain_text", text: button }, value: JSON.stringify({ id: reminderId, locale }),
    }] },
  };
}

/** The button under a first update: the message then says when the next ones come. Null for anyone else. */
export async function repeatFirstUpdate(member: { orgId: string; userId: string }, value: string, blocks: Record<string, unknown>[] = []) {
  const { id, locale } = JSON.parse(value) as { id: string; locale: Locale };
  const actor = { organizationId: member.orgId, userId: member.userId };
  if (!await db.query.reminder.findFirst({ where: { id, organizationId: actor.organizationId, createdByUserId: actor.userId }, columns: { id: true } })) return null;
  const { repeats, change, gone } = copy[locale];
  const patch = { schedule: WEEKDAYS, status: "active" as const };
  const task = await editTrackedReminder(actor, "agent", "slack", id, patch, new Date(), (locked, tx) => assertLockedReminderUpdateAllowed(tx, actor, locked, patch));
  if (!task) return { notice: gone };
  return { card: {
    text: repeats,
    blocks: [...blocks.filter(({ type }) => type !== "actions"), { type: "section", text: { type: "mrkdwn", text: `:white_check_mark: *${repeats}*\n${change}` } }],
  } };
}

/**
 * Pauses someone's morning update with everything else that Waka writes to them by itself, or lets it go on. A first update
 * whose time went by in the meantime still comes.
 */
export async function pauseMorningUpdate(member: Member, pause: boolean) {
  const task = (await tasksOf(member)).find((task) => languageOf(task) && task.status === (pause ? "active" : "paused"));
  if (!task) return;
  const at = pause ? null : onceInstant(task);
  const late = at !== null && at.getTime() <= Date.now();
  await editTrackedReminder(member, "web", "slack", task.id, { status: pause ? "paused" : "active", ...(late && { schedule: soonFor(task) }) });
}
