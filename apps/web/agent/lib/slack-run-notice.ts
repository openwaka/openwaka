import { db, goalFailures, readParts, refusedResultOf, scheduledTriggerOf } from "@waka/db";

import { isSlackPlaceholderEmail } from "../../lib/auth/placeholder-email";
import { emailLocale, type Locale } from "../../lib/locale";
import { consoleUrl } from "../../lib/org-link";
import { runPath } from "../../lib/run-link";
import { resolveSlackBotToken } from "../../lib/slack-connection";
import { escapeSlackTextChunk } from "./approval-ux";
import { oneLine } from "./quiet-question";
import { readSlackRoom } from "./slack-channel-meta";
import { postMemberDm } from "./slack-dm";

type Cause = "archived" | "absent" | "paused" | "outside" | "unverified" | "preview" | "refused";

const copy: Record<Locale, Record<Cause, (channel: string) => string> & {
  notRun: (task: string, cause: string) => string; notSent: (task: string, cause: string) => string; saved: string; move: (task: string) => string; view: string;
}> = {
  en: {
    archived: channel => `${channel} is archived`,
    absent: channel => `Waka is not in ${channel} any more`,
    paused: () => "an admin paused Waka in channels with people from outside",
    outside: channel => `${channel} now includes people from outside your company`,
    unverified: channel => `I couldn’t confirm that only your team can read ${channel}. Check it for guests, and that you and Waka are both still in it`,
    preview: channel => `I couldn’t send you the draft for ${channel} to approve`,
    refused: channel => `Slack didn’t accept the message in ${channel}`,
    notRun: (task, cause) => `“${task}” couldn’t run because ${cause}.`,
    notSent: (task, cause) => `“${task}” ran, but I couldn’t post the result because ${cause}.`,
    saved: "The result is saved.",
    move: task => `To get the results here from now on, reply “Send ${task} here”.`,
    view: "View this run",
  },
  zh: {
    archived: channel => `${channel} 已归档`,
    absent: channel => `Waka 已经不在 ${channel} 里`,
    paused: () => "管理员已暂停 Waka 在有外部人员的频道里工作",
    outside: channel => `${channel} 里现在有公司外部的人`,
    unverified: channel => `我没法确认 ${channel} 里只有你们团队的人。请检查里面有没有外部访客，以及你和 Waka 是否都还在`,
    preview: channel => `我没能把发往 ${channel} 的草稿发给你确认`,
    refused: channel => `Slack 没有接受发到 ${channel} 的消息`,
    notRun: (task, cause) => `「${task}」没能运行，因为${cause}。`,
    notSent: (task, cause) => `「${task}」已跑完，但结果没能发出，因为${cause}。`,
    saved: "结果已保存。",
    move: task => `想以后把结果发到这里，回复「把 ${task} 改发到这里」。`,
    view: "查看这次运行",
  },
  "pt-BR": {
    archived: channel => `${channel} está arquivado`,
    absent: channel => `a Waka não está mais em ${channel}`,
    paused: () => "um administrador pausou a Waka em canais com pessoas de fora",
    outside: channel => `${channel} agora inclui pessoas de fora da sua empresa`,
    unverified: channel => `não consegui confirmar que só a sua equipe lê ${channel}. Verifique se há convidados e se você e a Waka ainda estão no canal`,
    preview: channel => `não consegui enviar a você o rascunho para ${channel} para aprovação`,
    refused: channel => `o Slack não aceitou a mensagem em ${channel}`,
    notRun: (task, cause) => `“${task}” não pôde ser executada porque ${cause}.`,
    notSent: (task, cause) => `“${task}” foi executada, mas não consegui enviar o resultado porque ${cause}.`,
    saved: "O resultado está salvo.",
    move: task => `Para receber os resultados aqui a partir de agora, responda “Envie ${task} aqui”.`,
    view: "Ver esta execução",
  },
  de: {
    archived: channel => `${channel} ist archiviert`,
    absent: channel => `Waka ist nicht mehr in ${channel}`,
    paused: () => "Ein Admin hat Waka in Kanälen mit externen Personen pausiert",
    outside: channel => `In ${channel} sind jetzt auch externe Personen`,
    unverified: channel => `Ich konnte nicht bestätigen, dass nur Ihr Team ${channel} lesen kann. Prüfen Sie, ob dort Gäste sind und ob Sie und Waka noch dabei sind`,
    preview: channel => `Ich konnte Ihnen den Entwurf für ${channel} nicht zur Freigabe senden`,
    refused: channel => `Slack hat die Nachricht in ${channel} nicht angenommen`,
    notRun: (task, cause) => `„${task}“ konnte nicht laufen: ${cause}.`,
    notSent: (task, cause) => `„${task}“ ist gelaufen, aber ich konnte das Ergebnis nicht senden: ${cause}.`,
    saved: "Das Ergebnis ist gespeichert.",
    move: task => `Wenn Sie die Ergebnisse künftig hier erhalten möchten, antworten Sie „Sende ${task} hierher“.`,
    view: "Diesen Durchlauf ansehen",
  },
};

async function causeOf(reason: string, organizationId: string, channelId: string): Promise<Cause> {
  if (reason === "slack_external_paused") return "paused";
  if (reason.startsWith("slack_preview_")) return "preview";
  const connection = await db.query.slackConnection.findFirst({ where: { organizationId }, columns: { slackTeamId: true } });
  const room = await readSlackRoom(await resolveSlackBotToken({ teamId: connection?.slackTeamId }), channelId);
  if (room.archived) return "archived";
  if (room.isMember === false) return "absent";
  if (reason !== "slack_task_audience_unavailable") return "refused";
  return room.audience === "external" ? "outside" : "unverified";
}

/**
 * Tell the creator in their own Slack DM that a task could not run, or `ran` and could not deliver, when its channel cannot
 * say so. Runs that keep failing for one reason are told once. Goals and event handlers pause and report on their own.
 * `message` is what the channel would have said about a failure that has nothing to do with Slack.
 */
export async function tellRunCreator(segmentId: string, { ran, message }: { ran: boolean; message?: string }) {
  try {
    const run = await db.query.message.findFirst({
      where: { id: segmentId, status: "failed" }, columns: { organizationId: true, parts: true, error: true },
      with: {
        chat: { columns: { platform: true, channelId: true, threadRootId: true } },
        turn: { columns: { parts: true }, with: {
          createdBy: { columns: { id: true, email: true, locale: true } },
          occurrence: { columns: { id: true, reminderId: true }, with: { reminder: { columns: { capMicros: true } } } },
        } },
      },
    });
    const { createdBy: creator, occurrence } = run?.turn ?? {};
    const reason = run?.error;
    if (!reason || run.chat.platform !== "slack" || run.chat.channelId.startsWith("D") || !creator || !occurrence || occurrence.reminder.capMicros != null) return;
    if ((await goalFailures(occurrence.reminderId, segmentId)).includes(reason)) return;
    const { organizationId } = run;
    const to = { organizationId, memberId: run.chat.threadRootId, userId: creator.id };
    const labels = copy[emailLocale(creator.locale)];
    let about = message && escapeSlackTextChunk(message);
    if (reason.startsWith("slack_")) {
      const [channelId] = run.chat.channelId.split(":");
      // Slack shows the channel's name only to people who may see it.
      const cause = labels[await causeOf(reason, organizationId, channelId)](`<#${channelId}>`);
      const task = escapeSlackTextChunk(oneLine(scheduledTriggerOf(readParts(run.turn.parts))?.title ?? ""));
      about = [ran ? labels.notSent(task, cause) : labels.notRun(task, cause),
        ...(refusedResultOf(run.parts) === undefined ? [] : [labels.saved]), labels.move(task)].join(" ");
    }
    if (!about) return;
    // Somebody Waka knows only from Slack cannot open the run's page.
    const link = isSlackPlaceholderEmail(creator.email) ? "" :
      `\n\n<${consoleUrl(runPath(occurrence.reminderId, occurrence.id), organizationId)}|${labels.view}>`;
    const notice = about + link;
    await postMemberDm(to, { text: notice, blocks: [{ type: "section", text: { type: "mrkdwn", text: notice, verbatim: true } }] });
  } catch {
    console.warn("Could not tell a task's creator about a failed run", { segmentId });
  }
}
