import { boundRow, db, goalFailures, readParts, scheduledTriggerOf, tables, type MessagePart, type ScheduledTaskOutcome, whereSql } from "@waka/db";
import { sql } from "drizzle-orm";
import { emailLocale } from "../../lib/locale";
import { consoleUrl } from "../../lib/org-link";
import { runPath } from "../../lib/run-link";
import { pushFailure } from "../../lib/push";
import { ranWeekly } from "../../lib/quiet-tasks";
import { adminsForCredits, teamsCreditsContact } from "./credit-notice";
import { keepStoppedRun } from "./stopped-run";

export const failureCopy = {
  en: {
    page: (title: string) => `Setall couldn’t read the page for “${title}” three times in a row. I’ll keep checking. If the page was redesigned, pause the watch and resume it to start from the new version.`,
    paused: (title: string) => `“${title}” failed three times in a row, so I paused it. New events won’t start it. You can see the last error in Automations. Once it’s fixed, resume it there or ask me to.`,
    silent: (title: string) => `The page for “${title}” keeps changing, but the last 10 changes had nothing you asked for. Reviewing each change costs credits. You can ask me to check less often or to stop the watch.`,
    approval: (title: string) => `“${title}” stopped because it needs your approval.`,
    approvalShared: (title: string) => `“${title}” stopped because a step needs approval.`,
    turnLimit: (title: string) => `“${title}” reached the usage limit for this run. Split the automation into smaller steps or ask an admin to raise the limit.`,
    credits: (title: string, admins: string) => `“${title}” couldn’t run because your team is out of credits. ${admins}`,
    lowBalanceBusy: (title: string) => `“${title}” couldn’t run because your team’s credit balance is low and another request was already running. Retry later or add credits.`,
    lowBalanceBusyTeams: (title: string) => `“${title}” couldn’t run because your team’s credit balance is low and another request was already running. Retry later.`,
    other: (title: string) => `“${title}” hit an error and couldn’t finish. Try again or check the automation.`,
    saved: (title: string) => `Setall saved the result of “${title}”. Fix the delivery issue, then choose Send again on the run page.`,
    delivery: (title: string) => `Setall couldn’t deliver the result of “${title}”. Try again or check the automation.`,
    resume: "You can continue it from the run page.",
    resumeShared: "The person who created the automation can continue it from the run page.",
    reply: "Reply in this thread to continue it.",
    replyShared: "The person who created the automation can continue it by replying in this thread.",
    replyHere: "Reply here to continue it.",
    replyHereShared: "The person who created the automation can continue it by replying here.",
    replyMention: "The person who created the automation can continue it by replying to this message and mentioning @Setall.",
    viewRun: "View this run",
    weekly: "I didn’t hear back, so this now runs once a week.",
    changeBack: "Change it back",
  },
  zh: {
    page: (title: string) => `「${title}」已连续三次无法读取网页。我会继续检查。如果网页改版了，先暂停监控再继续，我会从新版本开始。`,
    paused: (title: string) => `「${title}」连续三次运行失败，我已将它暂停，有新事件也不会再运行。你可以在「自动任务」里查看最近一次的错误，解决后在那里恢复，或者让我来恢复。`,
    silent: (title: string) => `「${title}」关注的网页经常变化，但最近连续 10 次变化都没有你要的内容。每次查看变化都会消耗积分。你可以让我降低检查频率，或停止监控。`,
    approval: (title: string) => `「${title}」已停止，因为有一步需要你批准。`,
    approvalShared: (title: string) => `「${title}」已停止，因为有一步需要批准。`,
    turnLimit: (title: string) => `「${title}」已达到本次运行的用量上限。请将任务拆成几个小步骤，或联系管理员提高上限。`,
    credits: (title: string, admins: string) => `「${title}」未能运行，因为团队积分已用完。${admins}`,
    lowBalanceBusy: (title: string) => `「${title}」未能运行，因为团队余额较低且当时已有其他请求正在运行。请稍后重试或补充积分。`,
    lowBalanceBusyTeams: (title: string) => `「${title}」未能运行，因为团队余额较低且当时已有其他请求正在运行。请稍后重试。`,
    other: (title: string) => `「${title}」运行时出错，未能完成。请重试或查看任务。`,
    saved: (title: string) => `Setall 已保存「${title}」的结果。解决发送问题后，可在运行页面点「重新发送」。`,
    delivery: (title: string) => `Setall 未能发送「${title}」的结果。请重试或查看任务。`,
    resume: "你可以在运行页面继续。",
    resumeShared: "创建这个任务的人可以在运行页面继续。",
    reply: "在这个话题里回复即可继续。",
    replyShared: "创建这个任务的人在这个话题里回复即可继续。",
    replyHere: "直接回复即可继续。",
    replyHereShared: "创建这个任务的人直接回复即可继续。",
    replyMention: "创建这个任务的人回复这条消息并 @Setall 即可继续。",
    viewRun: "查看这次运行",
    weekly: "我没有收到答复，所以现在每周运行一次。",
    changeBack: "改回原来的时间",
  },
  "pt-BR": {
    page: (title: string) => `Não consegui ler a página de “${title}” em três verificações seguidas. Vou continuar verificando. Se a página foi reformulada, pause e retome o monitoramento para começar pela nova versão.`,
    paused: (title: string) => `A automação “${title}” falhou três vezes seguidas, então eu a pausei. Novos eventos não vão iniciá-la. Você pode ver o último erro em Automações. Depois de corrigir, retome por lá ou me peça para retomar.`,
    silent: (title: string) => `A página de “${title}” muda com frequência, mas as últimas 10 mudanças não tinham nada do que você pediu. Analisar cada mudança consome créditos. Você pode me pedir para verificar com menos frequência ou parar o monitoramento.`,
    approval: (title: string) => `A automação “${title}” parou porque precisa da sua aprovação.`,
    approvalShared: (title: string) => `A automação “${title}” parou porque uma etapa precisa de aprovação.`,
    turnLimit: (title: string) => `A automação “${title}” atingiu o limite de uso desta execução. Divida a automação em etapas menores ou peça a um administrador para aumentar o limite.`,
    credits: (title: string, admins: string) => `A automação “${title}” não pôde ser executada porque sua equipe está sem créditos. ${admins}`,
    lowBalanceBusy: (title: string) => `A automação “${title}” não pôde ser executada porque o saldo de créditos da sua equipe está baixo e outro pedido já estava em andamento. Tente novamente mais tarde ou adicione créditos.`,
    lowBalanceBusyTeams: (title: string) => `A automação “${title}” não pôde ser executada porque o saldo de créditos da sua equipe está baixo e outro pedido já estava em andamento. Tente novamente mais tarde.`,
    other: (title: string) => `A automação “${title}” encontrou um erro e não pôde ser concluída. Tente novamente ou verifique a automação.`,
    saved: (title: string) => `A Setall salvou o resultado de “${title}”. Resolva o problema de envio e selecione Enviar novamente na página da execução.`,
    delivery: (title: string) => `A Setall não conseguiu enviar o resultado da automação “${title}”. Tente novamente ou verifique a automação.`,
    resume: "Você pode continuá-la na página da execução.",
    resumeShared: "Quem criou a automação pode continuá-la na página da execução.",
    reply: "Responda nesta conversa para continuá-la.",
    replyShared: "Quem criou a automação pode continuá-la respondendo nesta conversa.",
    replyHere: "Responda aqui para continuá-la.",
    replyHereShared: "Quem criou a automação pode continuá-la respondendo aqui.",
    replyMention: "Quem criou a automação pode continuá-la respondendo a esta mensagem e mencionando @Setall.",
    viewRun: "Ver esta execução",
    weekly: "Não tive resposta, então agora executo isto uma vez por semana.",
    changeBack: "Voltar à programação de antes",
  },
  de: {
    page: (title: string) => `Ich konnte die Seite für „${title}“ dreimal in Folge nicht lesen. Ich prüfe sie weiter. Wenn die Seite neu gestaltet wurde, pausieren Sie die Überwachung und setzen Sie sie fort, damit ich mit der neuen Version beginne.`,
    paused: (title: string) => `„${title}“ ist dreimal in Folge fehlgeschlagen, deshalb habe ich die Automatisierung pausiert. Neue Ereignisse starten sie nicht mehr. Den letzten Fehler sehen Sie unter Automatisierungen. Wenn er behoben ist, setzen Sie sie dort fort oder bitten Sie mich darum.`,
    silent: (title: string) => `Die Seite für „${title}“ ändert sich oft, aber die letzten 10 Änderungen enthielten nichts, wonach Sie gefragt haben. Jede geprüfte Änderung kostet Guthaben. Sie können mich bitten, seltener zu prüfen oder die Überwachung zu beenden.`,
    approval: (title: string) => `„${title}“ wurde angehalten, weil Ihre Freigabe nötig ist.`,
    approvalShared: (title: string) => `„${title}“ wurde angehalten, weil ein Schritt eine Freigabe braucht.`,
    turnLimit: (title: string) => `„${title}“ hat das Nutzungslimit für diesen Durchlauf erreicht. Teilen Sie die Automatisierung in kleinere Schritte auf oder bitten Sie einen Admin, das Limit zu erhöhen.`,
    credits: (title: string, admins: string) => `„${title}“ konnte nicht ausgeführt werden, weil dem Team das Guthaben ausgegangen ist. ${admins}`,
    lowBalanceBusy: (title: string) => `„${title}“ konnte nicht ausgeführt werden, weil das Guthaben des Teams niedrig ist und bereits eine andere Anfrage lief. Versuchen Sie es später erneut oder laden Sie Guthaben auf.`,
    lowBalanceBusyTeams: (title: string) => `„${title}“ konnte nicht ausgeführt werden, weil das Guthaben des Teams niedrig ist und bereits eine andere Anfrage lief. Versuchen Sie es später erneut.`,
    other: (title: string) => `„${title}“ ist auf einen Fehler gestoßen und konnte nicht abgeschlossen werden. Versuchen Sie es erneut oder prüfen Sie die Automatisierung.`,
    saved: (title: string) => `Setall hat das Ergebnis von „${title}“ gespeichert. Beheben Sie das Zustellproblem und wählen Sie auf der Seite des Durchlaufs „Erneut senden“.`,
    delivery: (title: string) => `Setall konnte das Ergebnis von „${title}“ nicht zustellen. Versuchen Sie es erneut oder prüfen Sie die Automatisierung.`,
    resume: "Auf der Seite des Durchlaufs können Sie die Automatisierung fortsetzen.",
    resumeShared: "Wer die Automatisierung erstellt hat, kann sie auf der Seite des Durchlaufs fortsetzen.",
    reply: "Antworten Sie in diesem Thread, um die Automatisierung fortzusetzen.",
    replyShared: "Wer die Automatisierung erstellt hat, kann sie mit einer Antwort in diesem Thread fortsetzen.",
    replyHere: "Antworten Sie hier, um die Automatisierung fortzusetzen.",
    replyHereShared: "Wer die Automatisierung erstellt hat, kann sie mit einer Antwort hier fortsetzen.",
    replyMention: "Wer die Automatisierung erstellt hat, kann sie mit einer Antwort auf diese Nachricht fortsetzen, die @Setall erwähnt.",
    viewRun: "Diesen Durchlauf ansehen",
    weekly: "Ich habe nichts gehört, deshalb läuft das jetzt einmal pro Woche.",
    changeBack: "Zurück zum bisherigen Zeitplan",
  },
};

/** A run that wraps up at its limit finished only part of the task. */
export async function recordScheduledWrapUp(segmentId: string) {
  await db.execute(sql`
    UPDATE message AS trigger SET parts = jsonb_set(trigger.parts, '{0,data,taskOutcome}', to_jsonb('partial'::text))
    FROM message AS segment
    WHERE segment.id = ${segmentId} AND segment.role = 'assistant' AND segment.status = 'unknown' AND trigger.id = segment."turnId"
      AND trigger.role = 'user' AND trigger.parts->0->>'type' = 'data-scheduled-trigger'
      AND (trigger.parts->0->'data'->>'executionMode') IS DISTINCT FROM 'memory'
      AND (trigger.parts->0->'data'->>'taskOutcome') IS DISTINCT FROM 'partial'
  `);
}

/** An action that needs approval was refused. Kept on the trigger, because the run goes on. A refusal after `completed` is a new gap. */
export async function recordApprovalRefused(segmentId: string) {
  await db.execute(sql`
    UPDATE message AS trigger SET parts = jsonb_set(trigger.parts, '{0,data}', '{"approvalRefused":true}'::jsonb || CASE
      WHEN trigger.parts->0->'data'->>'taskOutcome' = 'completed' THEN (trigger.parts->0->'data') - 'taskOutcome' ELSE trigger.parts->0->'data' END)
    FROM message AS segment
    WHERE segment.id = ${segmentId} AND segment.role = 'assistant' AND segment.status = 'unknown' AND trigger.id = segment."turnId"
      AND trigger.role = 'user' AND trigger.parts->0->>'type' = 'data-scheduled-trigger'
  `);
}

/** Kept on the trigger like the outcome. The result can be delivered before this is written. */
export async function recordToolUse(segmentId: string) {
  await db.execute(sql`
    UPDATE message AS trigger SET parts = jsonb_set(trigger.parts, '{0,data,usedTool}', 'true'::jsonb)
    FROM message AS segment
    WHERE segment.id = ${segmentId} AND segment.role = 'assistant' AND trigger.id = segment."turnId"
      AND trigger.role = 'user' AND trigger.parts->0->>'type' = 'data-scheduled-trigger'
  `);
}

/**
 * Store the assessment on the trigger, separate from delivery receipts on the assistant segment.
 * Settlement fills an unassessed run; only an explicit new assessment can replace a reported gap.
 * An unassessed run that was refused an approval is unfinished if it `replied`. One that ends silently found nothing to
 * tell after a successful check, so it got there another way.
 * jsonb_set also preserves an audience snapshot concurrently written by memory recall.
 */
export async function recordScheduledOutcome(segmentId: string, assessment?: ScheduledTaskOutcome, replied = false) {
  await db.execute(sql`
    UPDATE message AS trigger SET parts = jsonb_set(trigger.parts, '{0,data,taskOutcome}', to_jsonb(${assessment ?? (replied
      ? sql`CASE WHEN (trigger.parts->0->'data') ? 'approvalRefused' THEN 'partial' ELSE 'completed' END` : "completed")}::text))
    FROM message AS segment
    WHERE segment.id = ${segmentId} AND segment.role = 'assistant' AND trigger.id = segment."turnId"
      AND trigger.role = 'user' AND trigger.parts->0->>'type' = 'data-scheduled-trigger'
      AND (trigger.parts->0->'data'->>'executionMode') IS DISTINCT FROM 'memory'
      AND ${assessment ? sql`segment.status = 'unknown'` : sql`NOT ((trigger.parts->0->'data') ? 'taskOutcome')`}
  `);
}

export type DeliveredFile = { callId: string; filename: string };

export function scheduledDeliveryParts(id: string, text: string, files: readonly DeliveredFile[]): MessagePart[] {
  return [
    { type: "tool-post_message", toolCallId: id, state: "output-available", input: { text }, output: { ok: true } },
    ...files.map(({ callId, filename }): MessagePart => ({
      type: "tool-send_file", toolCallId: callId, state: "output-available", input: {}, output: { filename },
    })),
  ];
}

export async function finishScheduledRun(id: string, error: string | null, parts: MessagePart[] = []) {
  const finished = await db
    .update(tables.message)
    .set({
      // A late recipient check can still fail before a manual post. Keep its saved result for a later request.
      parts: error && !parts.length
        ? sql`CASE WHEN ${tables.message.parts} @> '[{"type":"data-refused-result"}]'::jsonb THEN ${tables.message.parts} ELSE '[]'::jsonb END`
        : JSON.parse(JSON.stringify(boundRow(parts))),
      status: error ? "failed" : "done",
      error,
      finishedAt: new Date(),
    })
    .where(whereSql("message", { id, status: "unknown", ...(error === null && { error: { isNull: true } }),
      // A late quiet-turn settlement must not consume a manual delivery in progress.
      ...(!error && !parts.length && { RAW: message => sql`NOT (${message.parts} @> '[{"type":"data-refused-result"}]'::jsonb)` }),
    }))
    .returning({ turnId: tables.message.turnId });
  if (error) for (const { turnId } of finished) if (turnId) pushFailure({ turnId }, error);
  return { count: finished.length };
}

/** A lost receipt (including any accepted prefix) must survive the normal turn settlement hook. */
export async function markDeliveryUnknown(id: string, channel: string, parts: MessagePart[] = []) {
  await db.update(tables.message).set({ error: channel + "_delivery_unknown", parts: boundRow(parts) })
    .where(whereSql("message", { id, status: "unknown", error: { isNull: true } }));
}

/** `hint` says why to open it, for example that the creator can continue the run there. `stopped`: it leads to an unfinished run. `path` is for web chat, which already has the team open. */
export type RunLink = { organizationId: string; label: string; path: string; hint?: string; stopped?: boolean };

/** How the creator can continue the run from the message about it. `mention`: a room where only a mention surely reaches Waka. */
type ReplyWay = "thread" | "chat" | "mention";

function resumeHint(copy: (typeof failureCopy)["en"], shared: boolean, way?: ReplyWay) {
  if (way === "mention") return copy.replyMention;
  if (way === "thread") return shared ? copy.replyShared : copy.reply;
  if (way === "chat") return shared ? copy.replyHereShared : copy.replyHere;
  return shared ? copy.resumeShared : copy.resume;
}

/** The result itself could not be delivered, so the notice is not about work that stopped. */
export const undelivered = (reason: string) => /_send_failed\b/.test(reason);

/** The link as the last lines of a chat message. */
function linkLine({ label, path, hint, organizationId }: RunLink, markdown: boolean) {
  const url = consoleUrl(path, organizationId);
  return "\n\n" + (hint ? hint + " " : "") + (markdown ? `[${label}](${url})` : `${label}: ${url}`);
}

/**
 * The link for the end of the message that delivers a result: to a run that reported unfinished work, or to a task that
 * runs once a week because nobody reacted. Goals have no run page.
 * `way`: the channel lets the creator continue by replying to that message.
 */
export async function unfinishedRunLink(segmentId: string, way?: ReplyWay): Promise<RunLink | null> {
  try {
    await recordScheduledOutcome(segmentId, undefined, true);
    const run = await db.query.message.findFirst({
      where: { id: segmentId, role: "assistant" }, columns: { organizationId: true },
      with: { turn: { columns: { parts: true }, with: {
        createdBy: { columns: { locale: true } },
        occurrence: { columns: { id: true, reminderId: true, scheduledAt: true, trigger: true }, with: { reminder: { columns: { capMicros: true, visibility: true } } } },
      } } },
    });
    const outcome = run && scheduledTriggerOf(readParts(run.turn.parts))?.taskOutcome;
    const occurrence = run?.turn.occurrence;
    if (!occurrence || occurrence.reminder.capMicros != null) return null;
    const { organizationId } = run;
    const copy = failureCopy[emailLocale(run.turn.createdBy?.locale)];
    // Somebody who runs it by hand reacted.
    const weekly = occurrence.trigger === "schedule" && await ranWeekly(occurrence.reminderId, occurrence.scheduledAt) ? copy.weekly : null;
    if (outcome !== "partial" && outcome !== "blocked") return weekly ? { organizationId, hint: weekly, label: copy.changeBack, path: `/reminders/${occurrence.reminderId}` } : null;
    const resumable = await keepStoppedRun(segmentId, null) ? resumeHint(copy, occurrence.reminder.visibility === "org", way) : null;
    // The run's page also has the button that brings the usual schedule back.
    const hint = [weekly, resumable].filter(Boolean).join(" ");
    return { organizationId, label: copy.viewRun, path: runPath(occurrence.reminderId, occurrence.id), stopped: true, ...(hint && { hint }) };
  } catch {
    // The result matters more than its link.
    return null;
  }
}

/** The same link as text to add to the message, empty when there is nothing to say, and whether the run stopped part-way. */
export async function unfinishedRunLine(segmentId: string, markdown = false, way?: ReplyWay) {
  const link = await unfinishedRunLink(segmentId, way);
  return { line: link ? linkLine(link, markdown) : "", stopped: !!link?.stopped };
}

const openRun = (id: string) => db.query.message.findFirst({
  where: { id, status: "unknown" },
  columns: { error: true, organizationId: true },
  with: { chat: { columns: { platform: true } }, turn: { columns: { parts: true }, with: {
    createdBy: { columns: { locale: true } },
    occurrence: { columns: { id: true, reminderId: true }, with: { reminder: { columns: { capMicros: true, visibility: true } } } },
  } } },
});

/** The result a person can send again. Goals and event runs have no run page to send it from. */
function resultParts(run: Awaited<ReturnType<typeof openRun>>, text?: string): MessagePart[] {
  return text && run && !run.error && run.turn.occurrence && run.turn.occurrence.reminder.capMicros == null
    ? [{ type: "data-refused-result", data: { text } }] : [];
}

/** The destination failed its check, so nothing was sent and no notice can go there either. */
export async function withholdScheduledRun(id: string, error: string, text: string) {
  return finishScheduledRun(id, error, resultParts(await openRun(id), text));
}

/** `deliver` gets the whole notice as text, and as Markdown or in parts for channels that show a link as its label. `outside`: the Markdown without the names of admins. `stopped`: it is about a run that was kept. */
export async function failScheduledRun(
  id: string,
  error: string,
  deliver: (text: string, notice: { markdown: string; outside: string; message: string; link: RunLink | null; stopped: boolean }) => Promise<unknown>,
  refusedText?: string,
  way?: ReplyWay,
) {
  const run = await openRun(id);
  if (!run || run.error?.endsWith("_delivery_unknown")) return;
  // Eve can also fail directly when a session cannot ask for a continuation.
  const reason = run.error ?? (error === "SESSION_USAGE_LIMIT_REACHED" ? "turn_limit_reached" : error);
  // Only the handler that records the failure can attempt the notice.
  const parts = resultParts(run, refusedText);
  if (!(await finishScheduledRun(id, reason, parts)).count) return;
  const trigger = scheduledTriggerOf(readParts(run.turn.parts));
  if (!trigger || trigger.executionMode === "memory" || !run.turn.createdBy) return;
  // A goal keeps waking up. Report a failure that repeats once, until a wake succeeds or fails for another reason.
  if (run.turn.occurrence?.reminder.capMicros != null &&
      (await goalFailures(run.turn.occurrence.reminderId, id))[0] === reason) return;
  const locale = emailLocale(run.turn.createdBy.locale);
  const copy = failureCopy[locale];
  const admins = async (named: boolean) => reason !== "credits_exhausted" ? ""
    : run.chat.platform === "teams" ? teamsCreditsContact(locale) : adminsForCredits(run.organizationId, locale, named);
  const title = trigger.title.trim().replace(/\s+/g, " ");
  const format = reason === "credits_exhausted" ? copy.credits
    : reason === "low_balance_busy" ? run.chat.platform === "teams" ? copy.lowBalanceBusyTeams : copy.lowBalanceBusy
    : reason === "turn_limit_reached" ? copy.turnLimit
    // Other members read a team task's notice too.
    : reason === "approval_required" ? run.turn.occurrence?.reminder.visibility === "org" ? copy.approvalShared : copy.approval
    : parts.length ? copy.saved : undelivered(reason) ? copy.delivery : copy.other;
  const occurrence = run.turn.occurrence;
  const stopped = !undelivered(reason) && await keepStoppedRun(id, reason);
  // Without credits a new message cannot run either.
  const resumable = stopped && reason !== "credits_exhausted" && reason !== "low_balance_busy";
  const link = occurrence && occurrence.reminder.capMicros == null
    ? { organizationId: run.organizationId, label: copy.viewRun, path: runPath(occurrence.reminderId, occurrence.id), ...(resumable && { hint: resumeHint(copy, occurrence.reminder.visibility === "org", way) }) } : null;
  const message = format(title, await admins(true));
  const linked = (text: string) => text + (link ? linkLine(link, true) : "");
  try {
    await deliver(message + (link ? linkLine(link, false) : ""), { markdown: linked(message), outside: linked(format(title, await admins(false))), message, link, stopped });
  } catch {
    console.warn("Could not deliver scheduled task failure notice", { segmentId: id });
  }
}
