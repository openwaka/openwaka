import { db, readParts, refusedResultOf, RUN_NOTICE_PREFIX, scheduledTriggerOf } from "@waka/db";
import { sql } from "drizzle-orm";

import { isSlackPlaceholderEmail } from "../../lib/auth/placeholder-email";
import { emailLocale, type Locale } from "../../lib/locale";
import { consoleUrl } from "../../lib/org-link";
import { runPath } from "../../lib/run-link";
import { resolveSlackBotToken } from "../../lib/slack-connection";
import { escapeSlackTextChunk } from "./approval-ux";
import { oneLine } from "./quiet-question";
import { readSlackRoom } from "./slack-channel-meta";
import { postMemberDm } from "./slack-dm";
import { ATTACHMENTS_LOST } from "./slack-external-review";

type Cause = "archived" | "absent" | "paused" | "outside" | "unanswered" | "unverified" | "preview" | "thread" | "refused";

const copy: Record<Locale, Record<Cause, (channel: string) => string> & {
  notRun: (task: string, cause: string) => string; notSent: (task: string, cause: string) => string; saved: string; textSaved: string; move: (task: string) => string;
  retry: string; again: string; view: string;
}> = {
  en: {
    archived: channel => `${channel} is archived`,
    absent: channel => `Setall is not in ${channel} any more`,
    paused: () => "an admin paused Setall in channels with people from outside",
    outside: channel => `${channel} now includes people from outside your company`,
    unanswered: channel => `Slack didn’t answer when I checked who can read ${channel}`,
    unverified: channel => `I couldn’t confirm that only your team can read ${channel}. Check it for guests, and that you and Setall are both still in it`,
    preview: channel => `I couldn’t send you the draft for ${channel} to approve`,
    thread: channel => `the thread it replies to in ${channel} was deleted`,
    refused: channel => `Slack didn’t accept the message in ${channel}`,
    notRun: (task, cause) => `“${task}” couldn’t run because ${cause}.`,
    notSent: (task, cause) => `“${task}” ran, but I couldn’t post the result because ${cause}.`,
    saved: "The result is saved.",
    textSaved: "The text is saved, but the attachments aren’t. To get them, run the task again.",
    move: task => `To get the results here from now on, reply “Send ${task} here”.`,
    retry: "I’ll try again at the next run.",
    again: "It won’t run again. If you still need it, ask me here.",
    view: "View this run",
  },
  zh: {
    archived: channel => `${channel} 已归档`,
    absent: channel => `Setall 已经不在 ${channel} 里`,
    paused: () => "管理员已暂停 Setall 在有外部人员的频道里工作",
    outside: channel => `${channel} 里现在有公司外部的人`,
    unanswered: channel => `我检查谁能看到 ${channel} 时，Slack 没有响应`,
    unverified: channel => `我没法确认 ${channel} 里只有你们团队的人。请检查里面有没有外部访客，以及你和 Setall 是否都还在`,
    preview: channel => `我没能把发往 ${channel} 的草稿发给你确认`,
    thread: channel => `它在 ${channel} 里回复的话题已被删除`,
    refused: channel => `Slack 没有接受发到 ${channel} 的消息`,
    notRun: (task, cause) => `「${task}」没能运行，因为${cause}。`,
    notSent: (task, cause) => `「${task}」已跑完，但结果没能发出，因为${cause}。`,
    saved: "结果已保存。",
    textSaved: "文字已保存，附件没有保存，需要的话请重新运行任务。",
    move: task => `想以后把结果发到这里，回复「把 ${task} 改发到这里」。`,
    retry: "下次运行时我会再试。",
    again: "它不会再运行。如果还需要，请在这里重新告诉我。",
    view: "查看这次运行",
  },
  "pt-BR": {
    archived: channel => `${channel} está arquivado`,
    absent: channel => `a Setall não está mais em ${channel}`,
    paused: () => "um administrador pausou a Setall em canais com pessoas de fora",
    outside: channel => `${channel} agora inclui pessoas de fora da sua empresa`,
    unanswered: channel => `o Slack não respondeu quando verifiquei quem lê ${channel}`,
    unverified: channel => `não consegui confirmar que só a sua equipe lê ${channel}. Verifique se há convidados e se você e a Setall ainda estão no canal`,
    preview: channel => `não consegui enviar a você o rascunho para ${channel} para aprovação`,
    thread: channel => `a conversa em ${channel} onde ela responde foi excluída`,
    refused: channel => `o Slack não aceitou a mensagem em ${channel}`,
    notRun: (task, cause) => `“${task}” não pôde ser executada porque ${cause}.`,
    notSent: (task, cause) => `“${task}” foi executada, mas não consegui enviar o resultado porque ${cause}.`,
    saved: "O resultado está salvo.",
    textSaved: "O texto está salvo, mas os anexos não. Para obtê-los, execute a tarefa de novo.",
    move: task => `Para receber os resultados aqui a partir de agora, responda “Envie ${task} aqui”.`,
    retry: "Vou tentar de novo na próxima execução.",
    again: "Ela não será executada de novo. Se ainda precisar, peça aqui.",
    view: "Ver esta execução",
  },
  de: {
    archived: channel => `${channel} ist archiviert`,
    absent: channel => `Setall ist nicht mehr in ${channel}`,
    paused: () => "Ein Admin hat Setall in Kanälen mit externen Personen pausiert",
    outside: channel => `In ${channel} sind jetzt auch externe Personen`,
    unanswered: channel => `Slack hat nicht geantwortet, als ich prüfen wollte, wer ${channel} lesen kann`,
    unverified: channel => `Ich konnte nicht bestätigen, dass nur Ihr Team ${channel} lesen kann. Prüfen Sie, ob dort Gäste sind und ob Sie und Setall noch dabei sind`,
    preview: channel => `Ich konnte Ihnen den Entwurf für ${channel} nicht zur Freigabe senden`,
    thread: channel => `Der Thread in ${channel}, in dem sie antwortet, wurde gelöscht`,
    refused: channel => `Slack hat die Nachricht in ${channel} nicht angenommen`,
    notRun: (task, cause) => `„${task}“ konnte nicht laufen: ${cause}.`,
    notSent: (task, cause) => `„${task}“ ist gelaufen, aber ich konnte das Ergebnis nicht senden: ${cause}.`,
    saved: "Das Ergebnis ist gespeichert.",
    textSaved: "Der Text ist gespeichert, die Anhänge sind es nicht. Um sie zu erhalten, führen Sie die Aufgabe erneut aus.",
    move: task => `Wenn Sie die Ergebnisse künftig hier erhalten möchten, antworten Sie „Sende ${task} hierher“.`,
    retry: "Beim nächsten Durchlauf versuche ich es wieder.",
    again: "Sie läuft nicht noch einmal. Wenn Sie das Ergebnis noch brauchen, bitten Sie mich hier darum.",
    view: "Diesen Durchlauf ansehen",
  },
};

async function causeOf(reason: string, organizationId: string, channelId: string): Promise<Cause> {
  if (reason === "slack_external_paused") return "paused";
  if (reason.startsWith("slack_preview_")) return "preview";
  if (reason === "slack_unavailable") return "unanswered";
  if (reason.endsWith(" thread_deleted")) return "thread";
  const connection = await db.query.slackConnection.findFirst({ where: { organizationId }, columns: { slackTeamId: true } });
  const room = await readSlackRoom(await resolveSlackBotToken({ teamId: connection?.slackTeamId }), channelId);
  if (room.archived) return "archived";
  if (room.isMember === false) return "absent";
  if (reason !== "slack_task_audience_unavailable") return "refused";
  return room.audience === "external" ? "outside" : "unverified";
}

const noticeKey = (reminderId: string, cause: string) => reminderId + ":" + cause;

/** Whether the creator was told this cause and no run has succeeded since. An earlier failure alone does not count: its notice may never have arrived. */
async function alreadyTold(reminderId: string, cause: string) {
  const rows = await db.execute(sql`
    UPDATE chat_state_cache c SET expires_at = now() + interval '90 days' FROM message told
    WHERE c.key_prefix = ${RUN_NOTICE_PREFIX} AND c.cache_key = ${noticeKey(reminderId, cause)} AND c.expires_at > now() AND told.id = c.value
      AND NOT EXISTS (SELECT 1 FROM reminder_occurrence o JOIN message m ON m."turnId" = o."messageId" AND m.role = 'assistant'
        WHERE o."reminderId" = ${reminderId} AND m.status = 'done' AND m."createdAt" >= told."createdAt")
    RETURNING 1
  `, "objects");
  return rows.length > 0;
}

async function rememberTold(reminderId: string, cause: string, segmentId: string) {
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${RUN_NOTICE_PREFIX} AND expires_at <= now()`);
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    SELECT ${RUN_NOTICE_PREFIX}, ${noticeKey(reminderId, cause)}, ${segmentId}, now() + interval '90 days' FROM reminder WHERE id = ${reminderId} FOR KEY SHARE
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at, updated_at = now()
  `);
}

/**
 * Tell the creator in their own Slack DM that a task could not run, or `ran` and could not deliver, when its channel cannot
 * say so. A cause that arrived once is not repeated until a run succeeds, except for a run somebody asked for. Goals and event
 * handlers pause and report on their own.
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
          occurrence: { columns: { id: true, reminderId: true, trigger: true }, with: { reminder: { columns: { capMicros: true, status: true } } } },
        } },
      },
    });
    const { createdBy: creator, occurrence } = run?.turn ?? {};
    const reason = run?.error;
    if (!reason || run.chat.platform !== "slack" || run.chat.channelId.startsWith("D") || !creator || !occurrence || occurrence.reminder.capMicros != null) return;
    const { organizationId } = run;
    const [channelId] = run.chat.channelId.split(":");
    const cause = reason.startsWith("slack_") ? await causeOf(reason, organizationId, channelId!) : null;
    // Whoever asked for this run waits for its result.
    if (occurrence.trigger !== "manual" && await alreadyTold(occurrence.reminderId, cause ?? reason)) return;
    const to = { organizationId, memberId: run.chat.threadRootId, userId: creator.id };
    const labels = copy[emailLocale(creator.locale)];
    let about = message && escapeSlackTextChunk(message);
    if (cause) {
      // Slack shows the channel's name only to people who may see it.
      const why = labels[cause](`<#${channelId}>`);
      const task = escapeSlackTextChunk(oneLine(scheduledTriggerOf(readParts(run.turn.parts))?.title ?? ""));
      // A one-time task is completed once its run starts, so there are no later results to move.
      const next = occurrence.reminder.status === "completed" ? !ran && labels.again
        : cause !== "unanswered" ? labels.move(task) : !ran && labels.retry;
      about = [ran ? labels.notSent(task, why) : labels.notRun(task, why),
        refusedResultOf(run.parts) !== undefined && (reason.endsWith(ATTACHMENTS_LOST) ? labels.textSaved : labels.saved), next].filter(Boolean).join(" ");
    }
    if (!about) return;
    // Somebody Waka knows only from Slack cannot open the run's page.
    const link = isSlackPlaceholderEmail(creator.email) ? "" :
      `\n\n<${consoleUrl(runPath(occurrence.reminderId, occurrence.id), organizationId)}|${labels.view}>`;
    const notice = about + link;
    await postMemberDm(to, { text: notice, blocks: [{ type: "section", text: { type: "mrkdwn", text: notice, verbatim: true } }] });
    await rememberTold(occurrence.reminderId, cause ?? reason, segmentId);
  } catch {
    console.warn("Could not tell a task's creator about a failed run", { segmentId });
  }
}
