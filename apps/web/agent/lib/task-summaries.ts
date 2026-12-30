import {
  billingEnabled,
  db,
  memberTimeZone,
  resolveTimeZone,
  TASK_SUMMARY_STATE_PREFIX,
  TASK_SUMMARY_OPT_OUT_PREFIX,
  pauseDepartedCreatorReminders,
  readCreditUsd,
  scheduleFromColumns,
  tables,
  TASK_SUMMARY_LEFT_NOTICE_PREFIX,
  type DepartedCreatorPausedTask,
} from "@waka/db";
import { assertLockedReminderUpdateAllowed } from "@waka/db/reminder-management";
import { formatClock, wallClock } from "@waka/db/reminder-schedule";
import { inArray, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";

import { isPlaceholderEmail, isSlackPlaceholderEmail } from "../../lib/auth/placeholder-email";
import { isTaskSummaryEnabled } from "../../lib/feature-flags";
import { formatCredits } from "../../lib/credits";
import { emailLocale, shortDay, type Locale } from "../../lib/locale";
import { bestEffortNotice, sendNotice } from "../../lib/notification-emails";
import { consoleUrl } from "../../lib/org-link";
import {
  captureQuiet,
  closeQuestion,
  openDeliveredQuestion,
  readQuietTask,
  weeklyFrom,
} from "../../lib/quiet-tasks";
import { editTrackedReminder } from "../../lib/reminder-analytics";
import {
  claimSummaryCheckSlot,
  clearFailureNoticeState,
  DETERMINISTIC_FAIL_STREAK,
  highWeeklySpend,
  failureInterrupted,
  staggerWeekday,
  isKeepSnoozed,
  isSummaryOptedOut,
  readFailureNoticeState,
  readReminderWindowSpends,
  readReminderWindowStats,
  recordFailureNoticeDelivered,
  recordKeepSnooze,
  recordSummarySent,
  shouldAutoPauseFailing,
  SUMMARY_INTERVAL_MS,
  weeklySuggestionFor,
  type ReminderWindowStats,
} from "../../lib/task-summaries";
import { escapeSlackTextChunk } from "./approval-ux";
import { hasEmoji, oneLine } from "./quiet-question";
import { deliverPrivately } from "./skill-review";
import { postMemberDm } from "./slack-dm";
import {
  generateSummaryRecommendations,
  type SummaryFlagKind,
  type SummaryModelCaller,
  type SummaryRecommendationTask,
} from "./task-summary-ai";

export const SUMMARY_ACTIONS = {
  weekly: "waka_summary_weekly",
  pause: "waka_summary_pause",
  keep: "waka_summary_keep",
  open: "waka_summary_open",
} as const;

const MAX_FLAGGED_IN_DIGEST = 5;
const LEFT_NOTICE_TTL_MS = 90 * 24 * 3_600_000;

const WEEKDAY_NAMES: Record<Locale, readonly string[]> = {
  en: ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
  zh: ["", "每周一", "每周二", "每周三", "每周四", "每周五", "每周六", "每周日"],
  "pt-BR": ["", "seg", "ter", "qua", "qui", "sex", "sáb", "dom"],
  de: ["", "Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"],
};

function formatWeeklySlot(locale: Locale, weekday: number, minuteOfDay: number): string {
  const day = WEEKDAY_NAMES[locale][weekday] ?? WEEKDAY_NAMES[locale][1]!;
  const time = formatClock(minuteOfDay);
  switch (locale) {
    case "zh": return `${day} ${time}`;
    case "pt-BR": return `${day} às ${time}`;
    case "de": return `${day} ${time}`;
    case "en":
    default: return `${day} ${time}`;
  }
}

type Copy = {
  header: (from: string, to: string) => string;
  overview: (tasks: number, runs: number, credits: string | null, flagged: number) => string;
  statsLine: (runs: number, delivered: number, failed: number, reason: string | null, credits: string | null) => string;
  unreadNote: (by: string) => string;
  failingWarn: string;
  recommendation: (text: string) => string;
  more: (count: number) => string;
  otherNormal: (count: number) => string;
  btnWeekly: (slot: string) => string;
  btnPause: string;
  btnKeep: string;
  btnConsole: string;
  viewAll: string;
  turnOff: string;
  confirmedWeekly: (title: string, slot: string) => string;
  confirmedPause: (title: string) => string;
  confirmedKeep: (title: string) => string;
  alreadyDone: string;
  autoPaused: (title: string, reason: string) => string;
  creatorLeftAdmin: (title: string, team: string) => string;
  creatorsLeftAdmin: (count: number, team: string, titles: string) => string;
};

const copy: Record<Locale, Copy> = {
  en: {
    header: (from, to) => `Weekly automation summary (${from} – ${to})`,
    overview: (tasks, runs, credits, flagged) =>
      `${tasks} recurring automation${tasks === 1 ? "" : "s"} ran ${runs} time${runs === 1 ? "" : "s"}${credits ? ` and used ${credits} credits` : ""}. ${flagged} need${flagged === 1 ? "s" : ""} your attention:`,
    statsLine: (runs, delivered, failed, reason, credits) => [
      `${runs} run${runs === 1 ? "" : "s"} (${delivered} delivered${failed ? `, ${failed} failed${reason ? `: ${reason}` : ""}` : ""})`,
      credits ? `${credits} credits` : null,
    ].filter(Boolean).join(" · "),
    unreadNote: (by) => `No recent signs anyone reads this. If I don’t hear back by ${by}, I’ll run it once a week.`,
    failingWarn: "Repeated target or permission failures. After two unanswered summaries over two weeks, it will pause automatically.",
    recommendation: (text) => `Suggestion: ${text}`,
    more: (count) => `${count} more ${count === 1 ? "needs" : "need"} attention. See all automations.`,
    otherNormal: (count) => `${count} other recurring automation${count === 1 ? "" : "s"} did not need a suggestion.`,
    btnWeekly: (slot) => `Switch to ${slot}`,
    btnPause: "Pause",
    btnKeep: "Keep (90d)",
    btnConsole: "Edit in console",
    viewAll: "View all automations",
    turnOff: "Turn off weekly summaries",
    confirmedWeekly: (title, slot) => `“${title}” now runs weekly (${slot}).`,
    confirmedPause: (title) => `“${title}” is paused.`,
    confirmedKeep: (title) => `“${title}” stays as it is. I won’t ask again for 90 days.`,
    alreadyDone: "This automation is no longer available to update.",
    autoPaused: (title, reason) => `“${title}” was paused automatically after repeated failures (${reason}) with no response for two weeks. Fix the issue and resume it in Automations whenever you’re ready.`,
    creatorLeftAdmin: (title, team) => `Team automation “${title}” in ${team} was paused automatically because its creator left the team. If your team still needs it, please create a new automation.`,
    creatorsLeftAdmin: (count, team, titles) => `In ${team}, ${count} team automations were paused because their creators left. Please create new automations for any you still need. Paused tasks include ${titles}.`,
  },
  zh: {
    header: (from, to) => `上周定时任务小结（${from} – ${to}）`,
    overview: (tasks, runs, credits, flagged) =>
      `${tasks} 个重复任务共运行 ${runs} 次${credits ? `，消耗 ${credits} 积分` : ""}，其中 ${flagged} 个建议你看看：`,
    statsLine: (runs, delivered, failed, reason, credits) => [
      `运行 ${runs} 次（送达 ${delivered} 次${failed ? `，失败 ${failed} 次${reason ? `：${reason}` : ""}` : ""}）`,
      credits ? `花费 ${credits} 积分` : null,
    ].filter(Boolean).join(" · "),
    unreadNote: (by) => `近期未检测到有人查看或互动。如果到 ${by} 未收到答复，我会临时降为每周运行一次。`,
    failingWarn: "任务目标或权限持续失效；经两次送达小结且满两周未处理后将自动暂停。",
    recommendation: (text) => `建议：${text}`,
    more: (count) => `另有 ${count} 个任务需要处理，请到控制台查看。`,
    otherNormal: (count) => `其余 ${count} 个重复任务本周没有建议。`,
    btnWeekly: (slot) => `改为${slot}`,
    btnPause: "暂停",
    btnKeep: "保持不变（90 天）",
    btnConsole: "去控制台修改",
    viewAll: "查看全部任务",
    turnOff: "关闭每周小结",
    confirmedWeekly: (title, slot) => `「${title}」已改为${slot}运行。`,
    confirmedPause: (title) => `「${title}」已暂停。`,
    confirmedKeep: (title) => `「${title}」保持不变，90 天内不再提醒。`,
    alreadyDone: "这个任务已无法修改或已删除。",
    autoPaused: (title, reason) => `「${title}」因持续失败（${reason}）且经两周提醒未处理，已自动暂停。问题解决后可在「自动任务」中随时恢复。`,
    creatorLeftAdmin: (title, team) => `团队定时任务「${title}」（${team}）因创建人已离开团队，已自动暂停。如果团队还需要这个任务，请重新建一个。`,
    creatorsLeftAdmin: (count, team, titles) => `「${team}」有 ${count} 个团队定时任务因创建人离队而自动暂停，包括「${titles}」。仍需运行的任务请重新创建。`,
  },
  "pt-BR": {
    header: (from, to) => `Resumo semanal de automações (${from} – ${to})`,
    overview: (tasks, runs, credits, flagged) =>
      `${tasks} automaç${tasks === 1 ? "ão recorrente foi executada" : "ões recorrentes foram executadas"} ${runs} vez${runs === 1 ? "" : "es"}${credits ? ` e usaram ${credits} créditos` : ""}. ${flagged} precisa${flagged === 1 ? "" : "m"} da sua atenção:`,
    statsLine: (runs, delivered, failed, reason, credits) => [
      `${runs} execuç${runs === 1 ? "ão" : "ões"} (${delivered} entregue${delivered === 1 ? "" : "s"}${failed ? `, ${failed} falha${failed === 1 ? "" : "s"}${reason ? `: ${reason}` : ""}` : ""})`,
      credits ? `${credits} créditos` : null,
    ].filter(Boolean).join(" · "),
    unreadNote: (by) => `Sem sinais recentes de leitura. Se eu não tiver resposta até ${by}, vou executá-la uma vez por semana.`,
    failingWarn: "Falhas repetidas de destino ou permissão. Após dois resumos sem resposta em duas semanas, ela será pausada automaticamente.",
    recommendation: (text) => `Sugestão: ${text}`,
    more: (count) => `Há mais ${count} para revisar. Veja todas as automações.`,
    otherNormal: (count) => `${count} outra${count === 1 ? "" : "s"} automaç${count === 1 ? "ão recorrente ficou" : "ões recorrentes ficaram"} sem sugestões.`,
    btnWeekly: (slot) => `Mudar para ${slot}`,
    btnPause: "Pausar",
    btnKeep: "Manter (90d)",
    btnConsole: "Editar no console",
    viewAll: "Ver todas as automações",
    turnOff: "Desativar resumos semanais",
    confirmedWeekly: (title, slot) => `“${title}” agora roda semanalmente (${slot}).`,
    confirmedPause: (title) => `“${title}” está pausada.`,
    confirmedKeep: (title) => `“${title}” continua como está. Não vou perguntar de novo por 90 dias.`,
    alreadyDone: "Esta automação não está mais disponível para alteração.",
    autoPaused: (title, reason) => `“${title}” foi pausada automaticamente após falhas repetidas (${reason}) sem resposta por duas semanas. Corrija o problema e retome em Automações quando quiser.`,
    creatorLeftAdmin: (title, team) => `A automação da equipe “${title}” em ${team} foi pausada automaticamente porque quem a criou saiu da equipe. Se ainda precisarem dela, criem uma nova automação.`,
    creatorsLeftAdmin: (count, team, titles) => `Em ${team}, ${count} automações da equipe foram pausadas porque seus criadores saíram. Recrie as que ainda forem necessárias. Entre elas estão ${titles}.`,
  },
  de: {
    header: (from, to) => `Wöchentliche Aufgaben-Zusammenfassung (${from} – ${to})`,
    overview: (tasks, runs, credits, flagged) =>
      `${tasks} wiederkehrende Automatisierung${tasks === 1 ? "" : "en"} lief${tasks === 1 ? "" : "en"} ${runs}-mal${credits ? ` und verbrauchte${tasks === 1 ? "" : "n"} ${credits} Credits` : ""}. ${flagged} sollte${flagged === 1 ? "" : "n"} geprüft werden:`,
    statsLine: (runs, delivered, failed, reason, credits) => [
      `${runs} Durchläufe (${delivered} zugestellt${failed ? `, ${failed} fehlgeschlagen${reason ? `: ${reason}` : ""}` : ""})`,
      credits ? `${credits} Credits` : null,
    ].filter(Boolean).join(" · "),
    unreadNote: (by) => `Keine Hinweise darauf, dass jemand die Ergebnisse liest. Wenn ich bis zum ${by} nichts höre, führe ich sie einmal pro Woche aus.`,
    failingWarn: "Wiederholte Ziel- oder Berechtigungsfehler. Nach zwei unbeantworteten Zusammenfassungen innerhalb von zwei Wochen wird sie automatisch pausiert.",
    recommendation: (text) => `Empfehlung: ${text}`,
    more: (count) => `Weitere ${count} erfordern Ihre Aufmerksamkeit. Öffnen Sie die Übersicht der Automatisierungen.`,
    otherNormal: (count) => `${count} weitere wiederkehrende Automatisierung${count === 1 ? "" : "en"} ohne Empfehlung.`,
    btnWeekly: (slot) => `Auf ${slot} umstellen`,
    btnPause: "Pausieren",
    btnKeep: "Beibehalten (90 T.)",
    btnConsole: "In Konsole bearbeiten",
    viewAll: "Alle Automatisierungen ansehen",
    turnOff: "Wöchentliche Zusammenfassungen ausschalten",
    confirmedWeekly: (title, slot) => `„${title}“ läuft jetzt wöchentlich (${slot}).`,
    confirmedPause: (title) => `„${title}“ ist pausiert.`,
    confirmedKeep: (title) => `„${title}“ bleibt, wie sie ist. Ich frage 90 Tage lang nicht erneut.`,
    alreadyDone: "Diese Automatisierung kann nicht mehr geändert werden.",
    autoPaused: (title, reason) => `„${title}“ wurde nach wiederholten Fehlern (${reason}) ohne Rückmeldung über zwei Wochen automatisch pausiert. Beheben Sie das Problem und setzen Sie sie unter Automatisierungen fort.`,
    creatorLeftAdmin: (title, team) => `Die Team-Automatisierung „${title}“ in ${team} wurde automatisch pausiert, weil der Ersteller das Team verlassen hat. Erstellen Sie bei Bedarf eine neue Automatisierung.`,
    creatorsLeftAdmin: (count, team, titles) => `In ${team} wurden ${count} Team-Automatisierungen pausiert, weil ihre Ersteller das Team verlassen haben. Erstellen Sie benötigte Aufgaben neu. Dazu gehören ${titles}.`,
  },
};

type ReminderRow = typeof tables.reminder.$inferSelect;
type ChatRow = { id: string; platform: string; chatType: string; channelId: string };

type FlaggedItem = {
  reminder: ReminderRow;
  chat: ChatRow | null;
  stats: ReminderWindowStats;
  spendMicros: bigint;
  flags: SummaryFlagKind[];
  weeklyOption: { weekday: number; minuteOfDay: number; label: string } | null;
  unreadEligible: boolean;
  failingEligible: boolean;
};

type DeliveryChannel = "slack" | "teams" | "telegram" | "imessage" | "web";

async function chooseDeliveryChannel(
  organizationId: string,
  flagged: readonly FlaggedItem[],
): Promise<DeliveryChannel> {
  const hasSlackTeam = Boolean(await db.query.slackConnection.findFirst({
    where: { organizationId },
    columns: { id: true },
  }));
  if (hasSlackTeam && flagged.some((item) => item.chat?.platform === "slack")) {
    return "slack";
  }
  const firstDirect = flagged.find((item) =>
    item.chat && (item.chat.platform === "teams" || item.chat.platform === "telegram" || item.chat.platform === "imessage"),
  );
  if (firstDirect?.chat && !firstDirect.stats.latestFailureReason?.endsWith("_not_linked")) {
    return firstDirect.chat.platform as "teams" | "telegram" | "imessage";
  }
  return "web";
}

function reasonLabel(reason: string | null, locale: Locale) {
  if (!reason) return null;
  const archived = reason.includes("is_archived");
  const unlinked = reason.endsWith("_not_linked");
  const labels = {
    en: ["channel archived", "account disconnected", "destination or access unavailable"],
    zh: ["频道已归档", "账号已解绑", "发送目标或权限失效"],
    de: ["Kanal archiviert", "Konto getrennt", "Ziel oder Zugriff nicht verfügbar"],
    "pt-BR": ["canal arquivado", "conta desconectada", "destino ou acesso indisponível"],
  };
  return labels[locale][archived ? 0 : unlinked ? 1 : 2]!;
}

function buildSlackDigest(input: {
  organizationId: string;
  locale: Locale;
  linked: boolean;
  fromLabel: string;
  toLabel: string;
  totalTasks: number;
  totalRuns: number;
  totalCredits: string | null;
  flagged: readonly FlaggedItem[];
  recommendations: ReadonlyMap<string, string>;
  now: Date;
  timeZone: string;
}): { text: string; blocks: Record<string, unknown>[] } {
  const labels = copy[input.locale];
  const metered = billingEnabled();
  const creditUsd = readCreditUsd();
  const header = labels.header(input.fromLabel, input.toLabel);
  const overview = labels.overview(input.totalTasks, input.totalRuns, input.totalCredits, input.flagged.length);
  const shown = input.flagged.slice(0, MAX_FLAGGED_IN_DIGEST);
  const normalCount = Math.max(0, input.totalTasks - input.flagged.length);
  const byDay = (tz: string) => shortDay(weeklyFrom(input.now), tz, input.locale);

  const blocks: Record<string, unknown>[] = [
    {
      type: "section",
      text: { type: "mrkdwn", text: `*${escapeSlackTextChunk(header)}*\n${escapeSlackTextChunk(overview)}`, verbatim: true },
    },
  ];
  const plainLines: string[] = [header, overview];

  for (const item of shown) {
    const title = oneLine(item.reminder.title);
    const taskUrl = consoleUrl(`/reminders/${item.reminder.id}`, input.organizationId);
    const titleLink = input.linked ? `<${taskUrl}|${escapeSlackTextChunk(title)}>` : escapeSlackTextChunk(title);
    const credits = metered ? formatCredits(item.spendMicros, input.locale, creditUsd, { rounding: "nearest" }) : null;
    const stats = labels.statsLine(
      item.stats.windowRuns,
      item.stats.deliveredRuns,
      item.stats.failedRuns,
      item.failingEligible ? reasonLabel(item.stats.latestFailureReason, input.locale) : null,
      credits,
    );
    const notes: string[] = [];
    if (item.unreadEligible) notes.push(labels.unreadNote(byDay(item.reminder.timeZone)));
    if (item.failingEligible) notes.push(labels.failingWarn);
    const rec = input.recommendations.get(item.reminder.id) ?? "";
    const sectionText = [
      `*${titleLink}*`,
      escapeSlackTextChunk(stats),
      ...notes.map((line) => escapeSlackTextChunk(line)),
      escapeSlackTextChunk(labels.recommendation(rec)),
    ].join("\n");

    blocks.push({ type: "section", text: { type: "mrkdwn", text: sectionText, verbatim: true } });

    const elements: Record<string, unknown>[] = [];
    if (item.weeklyOption) {
      elements.push({
        type: "button",
        action_id: SUMMARY_ACTIONS.weekly,
        text: { type: "plain_text", text: labels.btnWeekly(item.weeklyOption.label) },
        value: JSON.stringify({ id: item.reminder.id, version: item.reminder.updatedAt.toISOString(), sent: input.now.toISOString(), w: item.weeklyOption.weekday, m: item.weeklyOption.minuteOfDay }),
      });
    }
    elements.push({
      type: "button",
      action_id: SUMMARY_ACTIONS.pause,
      text: { type: "plain_text", text: labels.btnPause },
      value: JSON.stringify({ id: item.reminder.id, version: item.reminder.updatedAt.toISOString(), sent: input.now.toISOString() }),
    });
    elements.push({
      type: "button",
      action_id: SUMMARY_ACTIONS.keep,
      text: { type: "plain_text", text: labels.btnKeep },
      value: JSON.stringify({ id: item.reminder.id, version: item.reminder.updatedAt.toISOString(), sent: input.now.toISOString() }),
    });
    if (input.linked) {
      elements.push({
        type: "button",
        action_id: SUMMARY_ACTIONS.open,
        text: { type: "plain_text", text: labels.btnConsole },
        url: taskUrl,
      });
    }
    blocks.push({
      type: "actions",
      block_id: `summary_actions:${item.reminder.id}`,
      elements,
    });

    plainLines.push([`${title}: ${stats}`, ...notes, labels.recommendation(rec)].join(" "));
  }

  const footerParts: string[] = [];
  if (input.flagged.length > shown.length) {
    const more = labels.more(input.flagged.length - shown.length);
    footerParts.push(escapeSlackTextChunk(more));
    plainLines.push(more);
  }
  if (normalCount > 0) footerParts.push(escapeSlackTextChunk(labels.otherNormal(normalCount)));
  if (input.linked) {
    const allUrl = consoleUrl("/reminders", input.organizationId);
    const settingsUrl = consoleUrl("/account#task-summaries", input.organizationId);
    footerParts.push(`<${allUrl}|${escapeSlackTextChunk(labels.viewAll)}> · <${settingsUrl}|${escapeSlackTextChunk(labels.turnOff)}>`);
  }
  if (footerParts.length) {
    blocks.push({
      type: "context",
      elements: [{ type: "mrkdwn", text: footerParts.join("\n"), verbatim: true }],
    });
  }

  return { text: plainLines.join("\n"), blocks };
}

function buildMarkdownDigest(input: {
  organizationId: string;
  locale: Locale;
  fromLabel: string;
  toLabel: string;
  totalTasks: number;
  totalRuns: number;
  totalCredits: string | null;
  flagged: readonly FlaggedItem[];
  recommendations: ReadonlyMap<string, string>;
  now: Date;
}): { subject: string; markdown: string; paragraphs: string[] } {
  const labels = copy[input.locale];
  const metered = billingEnabled();
  const creditUsd = readCreditUsd();
  const header = labels.header(input.fromLabel, input.toLabel);
  const overview = labels.overview(input.totalTasks, input.totalRuns, input.totalCredits, input.flagged.length);
  const shown = input.flagged.slice(0, MAX_FLAGGED_IN_DIGEST);
  const normalCount = Math.max(0, input.totalTasks - input.flagged.length);
  const byDay = (tz: string) => shortDay(weeklyFrom(input.now), tz, input.locale);

  const mdLines: string[] = [`**${header}**`, "", overview];
  const paragraphs: string[] = [overview];

  for (const item of shown) {
    const title = oneLine(item.reminder.title);
    const taskUrl = consoleUrl(`/reminders/${item.reminder.id}`, input.organizationId);
    const credits = metered ? formatCredits(item.spendMicros, input.locale, creditUsd, { rounding: "nearest" }) : null;
    const stats = labels.statsLine(
      item.stats.windowRuns,
      item.stats.deliveredRuns,
      item.stats.failedRuns,
      item.failingEligible ? reasonLabel(item.stats.latestFailureReason, input.locale) : null,
      credits,
    );
    const rec = input.recommendations.get(item.reminder.id) ?? "";
    const notes: string[] = [];
    if (item.unreadEligible) notes.push(labels.unreadNote(byDay(item.reminder.timeZone)));
    if (item.failingEligible) notes.push(labels.failingWarn);

    mdLines.push("", `**${title}**`, stats, ...notes, labels.recommendation(rec), `[${labels.btnConsole}](${taskUrl})`);
    paragraphs.push([`${title} — ${stats}`, ...notes, labels.recommendation(rec)].join(" "));
  }

  if (input.flagged.length > shown.length) {
    const more = labels.more(input.flagged.length - shown.length);
    mdLines.push("", more);
    paragraphs.push(more);
  }
  if (normalCount > 0) {
    mdLines.push("", labels.otherNormal(normalCount));
    paragraphs.push(labels.otherNormal(normalCount));
  }
  const allUrl = consoleUrl("/reminders", input.organizationId);
  const settingsUrl = consoleUrl("/account#task-summaries", input.organizationId);
  mdLines.push("", `[${labels.viewAll}](${allUrl}) · [${labels.turnOff}](${settingsUrl})`);

  return { subject: header, markdown: mdLines.join("\n"), paragraphs };
}

// Fall back only for a missing destination or an explicit refusal. A timeout
// or transport error can mean the first message already reached the creator.
const PRIVATE_DELIVERY_REFUSALS = new Set([
  "slack_not_configured", "slack_member_unavailable", "slack_dm_unavailable", "slack_send_failed",
  "teams_recipient_unavailable", "telegram_not_linked", "imessage_not_linked", "imessage_not_configured",
]);
const ADAPTER_REFUSALS = new Set(["AuthenticationError", "ResourceNotFoundError", "PermissionError", "ValidationError", "AdapterRateLimitError"]);

async function deliverToCreator(
  channel: DeliveryChannel,
  user: { email: string; emailVerified: boolean },
  sendDirect: (channel: Exclude<DeliveryChannel, "web">) => Promise<unknown>,
  sendWeb: () => Promise<void>,
): Promise<DeliveryChannel> {
  if (channel !== "web") {
    try {
      await sendDirect(channel);
      return channel;
    } catch (error) {
      if (!(error instanceof Error) || !(PRIVATE_DELIVERY_REFUSALS.has(error.message) || ADAPTER_REFUSALS.has(error.name))) throw error;
      // A channel-only identity cannot open the web inbox.
      if (isPlaceholderEmail(user.email)) throw error;
    }
  }
  await sendWeb();
  return "web";
}

async function deliverAutoPausedNotice(input: {
  reminder: ReminderRow;
  chat: ChatRow | null;
  member: { id: string; userId: string };
  user: { email: string; emailVerified: boolean; locale: string | null };
  reason: string;
  now: Date;
}) {
  const locale = emailLocale(input.user.locale);
  const title = oneLine(input.reminder.title);
  const text = copy[locale].autoPaused(title, input.reason);
  const path = `/reminders/${input.reminder.id}`;
  const url = consoleUrl(path, input.reminder.organizationId);
  const to = { organizationId: input.reminder.organizationId, memberId: input.member.id, userId: input.member.userId };

  const platform = input.chat?.platform;
  const channel = platform === "slack" || platform === "teams" || platform === "telegram" || platform === "imessage" ? platform : "web";
  const markdown = `${text}\n\n[${copy[locale].btnConsole}](${url})`;
  await deliverToCreator(channel, input.user, async direct => {
    if (direct !== "slack") return deliverPrivately(direct, to, markdown);
    const linked = !isSlackPlaceholderEmail(input.user.email);
    const body = linked ? `${escapeSlackTextChunk(text)}\n\n<${url}|${escapeSlackTextChunk(copy[locale].btnConsole)}>` : escapeSlackTextChunk(text);
    await postMemberDm(to, { text, blocks: [{ type: "section", text: { type: "mrkdwn", text: body, verbatim: true } }] });
  }, async () => {
    const { deliverNotice } = await import("../channels/web");
    await deliverNotice(input.member.id, `task-auto-paused:${input.reminder.id}:${input.now.toISOString()}`, markdown);
    if (input.user.emailVerified) await bestEffortNotice(() => sendNotice(input.user, {
      kind: "task_auto_paused", organizationId: input.reminder.organizationId, task: title, detail: text, path,
    }));
  });
}

/** Combine due-slot pauses with the proactive sweep. Never include private tasks in admin messages. */
async function notifyDepartures(swept: DepartedCreatorPausedTask[], dueIds: readonly string[], now: Date) {
  const due = dueIds.length ? await db.query.reminder.findMany({
    where: { id: { in: [...dueIds] }, status: "paused", visibility: "org" },
    columns: { id: true, organizationId: true, visibility: true, title: true, scheduleVersion: true },
  }) : [];
  const shared = [...due, ...swept].filter(task => task.visibility === "org");
  if (!shared.length) return;
  const expiresAt = new Date(now.getTime() + LEFT_NOTICE_TTL_MS);
  const key = (task: Pick<DepartedCreatorPausedTask, "id" | "scheduleVersion">) => `${task.id}:${task.scheduleVersion}`;
  const claimed = await db.insert(tables.chatStateCache).values(shared.map(task => ({
    keyPrefix: TASK_SUMMARY_LEFT_NOTICE_PREFIX, cacheKey: key(task), value: now.toISOString(), expiresAt, updatedAt: now,
  }))).onConflictDoNothing().returning({ key: tables.chatStateCache.cacheKey });
  const keys = new Set(claimed.map(row => row.key));
  const batches = Map.groupBy(shared.filter(task => keys.has(key(task))), task => task.organizationId);
  for (const [organizationId, tasks] of batches) {
    await notifyTeamAdminsCreatorLeft(organizationId, tasks).catch(() => console.warn("Could not notify admins about paused tasks"));
  }
}

async function notifyTeamAdminsCreatorLeft(organizationId: string, tasks: readonly { title: string }[]) {
  const [org, admins, hasSlack] = await Promise.all([
    db.query.organization.findFirst({ where: { id: organizationId }, columns: { name: true } }),
    db.query.member.findMany({
      where: { organizationId, role: "admin" },
      columns: { id: true, userId: true },
      with: { user: { columns: { id: true, email: true, emailVerified: true, locale: true } } },
    }),
    db.query.slackConnection.findFirst({ where: { organizationId }, columns: { id: true } }),
  ]);
  const team = org?.name ?? "your team";
  const titles = tasks.slice(0, MAX_FLAGGED_IN_DIGEST).map(task => oneLine(task.title).slice(0, 100));
  const title = titles[0]!;
  const path = "/reminders";
  const url = consoleUrl(path, organizationId);

  for (const admin of admins) {
    const locale = emailLocale(admin.user.locale);
    const text = tasks.length === 1 ? copy[locale].creatorLeftAdmin(title, team)
      : copy[locale].creatorsLeftAdmin(tasks.length, team, titles.join(" · ") + (tasks.length > titles.length ? " …" : ""));
    if (hasSlack) {
      const linked = !isSlackPlaceholderEmail(admin.user.email);
      const body = linked ? `${escapeSlackTextChunk(text)}\n\n<${url}|${escapeSlackTextChunk(copy[locale].viewAll)}>` : escapeSlackTextChunk(text);
      await postMemberDm(
        { organizationId, memberId: admin.id, userId: admin.userId },
        { text, blocks: [{ type: "section", text: { type: "mrkdwn", text: body, verbatim: true } }] },
      ).catch(() => {});
    }
    if (admin.user.emailVerified) {
      await bestEffortNotice(() => sendNotice(admin.user, {
        kind: "task_creator_left",
        organizationId,
        team,
        task: title, count: tasks.length,
        detail: text,
        path,
      }));
    }
  }
}

/** Snapshot team decisions once per tick. Flag lookup failures use the same default as Account and private chat. */
export async function summaryTeamsForTick(
  check: (id: string) => Promise<boolean> = isTaskSummaryEnabled,
): Promise<ReadonlySet<string>> {
  const enabled = new Set<string>();
  try {
    const teams = await db.execute<{ id: string }>(sql`
      SELECT DISTINCT r."organizationId" AS id FROM reminder r
      WHERE r.status = 'active' AND r."executionMode" = 'turn'
        AND r."capMicros" IS NULL AND r."createdByUserId" IS NOT NULL
        AND (r.kind <> 'once' OR NOT EXISTS (
          SELECT 1 FROM member m
          WHERE m."organizationId" = r."organizationId" AND m."userId" = r."createdByUserId"
        ))
    `, "objects");
    await Promise.all(teams.map(async ({ id }) => {
      try {
        if (await check(id)) enabled.add(id);
      } catch {
        enabled.add(id);
        console.warn("Could not evaluate weekly automation rollout, using default");
      }
    }));
  } catch {
    console.warn("Could not list teams for weekly automation summaries");
  }
  return enabled;
}

export type RunSummariesOptions = {
  summaryTeams?: ReadonlySet<string>;
  departedIds?: readonly string[];
  now?: Date;
  /** Bypass 7-day cadence & Mon-Fri stagger (for targeted tests). */
  force?: boolean;
  /** Limit to a specific organization/user pair (for targeted tests). */
  scope?: { organizationId: string; userId: string };
  callModel?: SummaryModelCaller;
};

export type RunSummariesResult = {
  departedPaused: number;
  autoPausedFailing: number;
  digestsSent: number;
  aiCalls: number;
};

/**
 * Periodic sweep for scheduled-task hygiene and weekly creator summaries:
 * 1. Auto-pause active ordinary tasks whose creator left the team (silent for personal, notify admins for team).
 * 2. Every 7 days per creator (staggered Mon–Fri on first rollout), evaluate active recurring tasks with 0 model calls.
 * 3. Auto-pause tasks with ≥5 consecutive deterministic failures after 2 delivered notices over ≥14 days.
 * 4. If at least 1 task needs attention (failing, strict unread, or high spend), generate AI recommendations
 *    (team-billed, with deterministic fallback) and send ONE bundled digest per creator per team.
 */
export async function runScheduledTaskSummaries(options: RunSummariesOptions = {}): Promise<RunSummariesResult> {
  const now = options.now ?? new Date();
  const result: RunSummariesResult = { departedPaused: 0, autoPausedFailing: 0, digestsSent: 0, aiCalls: 0 };

  // An explicit scope is used only by isolated tests. Missing or empty rollout sets never enable a global sweep.
  const organizationIds = options.scope ? [options.scope.organizationId] : [...(options.summaryTeams ?? [])];
  if (!organizationIds.length || (options.scope && options.summaryTeams && !options.summaryTeams.has(options.scope.organizationId))) return result;

  // 1. Creator-left auto-pause sweep (unless scoped to a single active creator in tests).
  if (!options.scope) {
    const departed = await pauseDepartedCreatorReminders(organizationIds, 50).catch(() => [] as DepartedCreatorPausedTask[]);
    result.departedPaused = departed.length;
    await notifyDepartures(departed, options.departedIds ?? [], now)
      .catch(() => console.warn("Could not collect notices for paused tasks"));
  }

  // 2. Find creators with active recurring non-goal turn tasks.
  const candidates = options.scope
    ? [{ ...options.scope, zone: await memberTimeZone(options.scope.organizationId, options.scope.userId), checked: false }]
    : await db.execute<{ organizationId: string; userId: string; memberZone: string | null; teamZone: string | null; checked: boolean }>(sql`
        SELECT DISTINCT r."organizationId", r."createdByUserId" AS "userId", u."timeZone" AS "memberZone",
               o."timeZone" AS "teamZone", (c.cache_key IS NOT NULL) AS checked
        FROM reminder r
        JOIN member m ON m."organizationId" = r."organizationId" AND m."userId" = r."createdByUserId"
        JOIN "user" u ON u.id = m."userId"
        JOIN organization o ON o.id = m."organizationId"
        LEFT JOIN chat_state_cache c ON c.key_prefix = ${TASK_SUMMARY_STATE_PREFIX}
          AND c.cache_key = o.id || ':' || u.id
        WHERE ${inArray(sql`r."organizationId"`, organizationIds)}
          AND (c.updated_at IS NULL OR c.updated_at <= ${new Date(now.getTime() - SUMMARY_INTERVAL_MS)})
          AND NOT EXISTS (SELECT 1 FROM chat_state_cache pref WHERE pref.key_prefix = ${TASK_SUMMARY_OPT_OUT_PREFIX} AND pref.cache_key = u.id)
          AND r.status = 'active'
          AND r.kind <> 'once'
          AND r."executionMode" = 'turn'
          AND r."capMicros" IS NULL
          AND r."createdByUserId" IS NOT NULL
        ORDER BY "organizationId", "userId"
      `, "objects");

  // Filter by local day before limiting the expensive checks. A fixed first
  // page of creators (including those already checked) could starve the rest.
  const targets = candidates.flatMap(row => {
    const zone = "zone" in row ? row.zone : resolveTimeZone(row.memberZone, row.teamZone);
    const local = wallClock(now, zone);
    if (!options.force && (local.hour < 9 || (!row.checked && local.weekday !== staggerWeekday(row.organizationId, row.userId)))) return [];
    return [{ organizationId: row.organizationId, userId: row.userId, timeZone: zone }];
  }).slice(0, 5);

  const from = new Date(now.getTime() - SUMMARY_INTERVAL_MS);

  for (const { organizationId, userId, timeZone } of targets) {
    try {
      if (await isSummaryOptedOut(userId)) continue;
      const member = await db.query.member.findFirst({
        where: { organizationId, userId },
        columns: { id: true, userId: true },
        with: { user: { columns: { id: true, email: true, emailVerified: true, locale: true, timeZone: true } } },
      });
      if (!member) continue;
      if (!await claimSummaryCheckSlot(organizationId, userId, timeZone, now, { force: options.force })) continue;

      const reminders = await db.query.reminder.findMany({
        where: {
          organizationId,
          createdByUserId: userId,
          status: "active",
          kind: { ne: "once" },
          executionMode: "turn",
          capMicros: { isNull: true },
        },
        orderBy: { createdAt: "asc" },
      });
      if (!reminders.length) continue;

      const reminderIds = reminders.map((r) => r.id);
      const chatIds = [...new Set(reminders.flatMap((r) => (r.chatId ? [r.chatId] : [])))];
      const [statsMap, spendMap, chats] = await Promise.all([
        readReminderWindowStats(reminderIds, from, now),
        readReminderWindowSpends(organizationId, reminderIds, from, now),
        chatIds.length
          ? db.query.chat.findMany({
              where: { id: { in: chatIds }, organizationId },
              columns: { id: true, platform: true, chatType: true, channelId: true },
            })
          : Promise.resolve([] as ChatRow[]),
      ]);
      const chatById = new Map(chats.map((c) => [c.id, c]));
      const locale = emailLocale(member.user.locale);

      const flagged: FlaggedItem[] = [];
      let totalRuns = 0;
      let totalMicros = BigInt(0);

      for (const reminder of reminders) {
        const stats = statsMap.get(reminder.id)!;
        const spendMicros = spendMap.get(reminder.id) ?? BigInt(0);
        const chat = reminder.chatId ? (chatById.get(reminder.chatId) ?? null) : null;
        totalRuns += stats.windowRuns;
        totalMicros += spendMicros;

        // Clear stale failure tracking once a task runs cleanly again.
        const snoozed = await isKeepSnoozed(reminder.id, now);
        if (snoozed) continue;
        const failState = await readFailureNoticeState(reminder.id, now);
        if (failState && (stats.deterministicFailStreak < DETERMINISTIC_FAIL_STREAK || failureInterrupted(reminder, stats, failState))) {
          await clearFailureNoticeState(reminder.id).catch(() => {});
        }

        // Check deterministic-failure auto-pause (≥5 consecutive deterministic failures + ≥2 delivered notices + ≥14 days).
        if (stats.deterministicFailStreak >= DETERMINISTIC_FAIL_STREAK) {
          if (shouldAutoPauseFailing(reminder, stats, failState, now)) {
            const actor = { organizationId, userId };
            const paused = await editTrackedReminder(
              actor, "agent", chat?.platform, reminder.id, { status: "paused" }, now,
              async (locked, tx) => {
                if (locked.status !== "active" || locked.updatedAt.getTime() !== reminder.updatedAt.getTime() ||
                    locked.createdByUserId !== userId || locked.capMicros !== null) throw new Error("automation_changed");
                await assertLockedReminderUpdateAllowed(tx, actor, locked, { status: "paused" });
              },
              "delivery_failed",
            );
            if (paused) {
              await clearFailureNoticeState(reminder.id).catch(() => {});
              result.autoPausedFailing += 1;
              await deliverAutoPausedNotice({
                reminder,
                chat,
                member: { id: member.id, userId },
                user: member.user,
                reason: reasonLabel(stats.latestFailureReason, locale)!,
                now,
              }).catch(() => console.warn("Could not deliver auto-pause notice", { reminderId: reminder.id }));
              continue;
            }
          }
        }

        const flags: SummaryFlagKind[] = [];
        let unreadEligible = false;
        let failingEligible = false;

        if (stats.deterministicFailStreak >= DETERMINISTIC_FAIL_STREAK) {
          flags.push("failing");
          failingEligible = true;
        }

        // Strict unread check reusing quiet-tasks.ts (excludes WhatsApp & non-Slack group rooms, requires 5 delivered tool runs).
        try {
          const quiet = await readQuietTask(reminder, now);
          if (quiet && !quiet.askedAt) {
            const reacted = await hasEmoji(quiet);
            if (!reacted) {
              flags.push("unread");
              unreadEligible = true;
            }
          }
        } catch {
          // If Slack cannot confirm reactions, never label as unread.
        }

        if (billingEnabled() && highWeeklySpend(spendMicros)) {
          flags.push("high_spend");
        }

        if (!flags.length) continue;

        const schedule = scheduleFromColumns(reminder);
        const suggestion = schedule ? weeklySuggestionFor(schedule, reminder.timeZone) : null;
        flagged.push({
          reminder,
          chat,
          stats,
          spendMicros,
          flags,
          weeklyOption: suggestion ? { ...suggestion, label: formatWeeklySlot(locale, suggestion.weekday, suggestion.minuteOfDay) } : null,
          unreadEligible,
          failingEligible,
        });
      }

      // Only send when at least one task needs attention (0 model calls otherwise).
      if (!flagged.length) continue;

      // Sort priority: failing first, then unread, then high spend.
      const rank = (item: FlaggedItem) => (item.failingEligible ? 0 : item.unreadEligible ? 1 : 2);
      flagged.sort((a, b) => rank(a) - rank(b) || Number(b.spendMicros - a.spendMicros));

      const shown = flagged.slice(0, MAX_FLAGGED_IN_DIGEST);
      const digestId = randomUUID();
      const aiTasks: SummaryRecommendationTask[] = shown.map((item) => ({
        id: item.reminder.id,
        title: item.reminder.title,
        instruction: item.reminder.instruction,
        flags: item.flags,
        windowRuns: item.stats.windowRuns,
        deliveredRuns: item.stats.deliveredRuns,
        failedRuns: item.stats.failedRuns,
        deterministicFailStreak: item.stats.deterministicFailStreak,
        latestFailureReason: item.failingEligible ? reasonLabel(item.stats.latestFailureReason, locale) : null,
        spendMicros: item.spendMicros,
        weeklyLabel: item.weeklyOption?.label ?? null,
      }));

      const { recommendations, usedAi } = await generateSummaryRecommendations({
        organizationId,
        userId,
        digestId,
        locale,
        tasks: aiTasks,
        callModel: options.callModel,
      });
      if (usedAi) result.aiCalls += 1;

      const fromLabel = shortDay(from, timeZone, locale);
      const toLabel = shortDay(now, timeZone, locale);
      const totalCredits = billingEnabled() ? formatCredits(totalMicros, locale, readCreditUsd(), { rounding: "nearest" }) : null;
      const preferred = await chooseDeliveryChannel(organizationId, shown);
      const to = { organizationId, memberId: member.id, userId };
      const digest = { organizationId, locale, fromLabel, toLabel, totalTasks: reminders.length, totalRuns, totalCredits, flagged, recommendations, now };
      const channel = await deliverToCreator(preferred, member.user, async direct => {
        if (direct === "slack") {
          const linked = !isSlackPlaceholderEmail(member.user.email);
          const card = buildSlackDigest({ ...digest, linked, timeZone });
          const links = linked ? [consoleUrl("/reminders", organizationId), consoleUrl("/account#task-summaries", organizationId)] : [];
          return postMemberDm(to, card, [card.text, ...links].join("\n"));
        }
        return deliverPrivately(direct, to, buildMarkdownDigest(digest).markdown);
      }, async () => {
        const { subject, markdown, paragraphs } = buildMarkdownDigest(digest);
        const { deliverNotice } = await import("../channels/web");
        await deliverNotice(member.id, `task-summary:${digestId}`, markdown);
        if (member.user.emailVerified) await bestEffortNotice(() => sendNotice(member.user, {
          kind: "task_summary", organizationId, subject, paragraphs, path: "/reminders",
        }));
      });

      // Confirmed delivery: open quiet-task timers & record failure notices ONLY for tasks shown in this digest.
      await recordSummarySent(organizationId, userId, now);
      for (const item of shown) {
        if (item.unreadEligible) {
          await openDeliveredQuestion(item.reminder.id, now);
          captureQuiet(item.reminder, channel, "asked");
        }
        if (item.failingEligible) {
          await recordFailureNoticeDelivered(item.reminder.id, now);
        }
      }
      result.digestsSent += 1;
    } catch (error) {
      console.warn("Could not process scheduled task summary", { organizationId, userId, error: error instanceof Error ? error.name : "unknown" });
    }
  }

  return result;
}

type SummaryActionPayload = { id?: string; version?: string; sent?: string; w?: number; m?: number };

/**
 * Handle a Slack button click on a weekly summary card.
 * Verifies the clicker is the task's creator, performs the real action (real schedule edit, pause, or 90-day keep),
 * and replaces only that task's button block so other tasks in the same digest stay interactive.
 */
export async function answerSummaryAction(
  member: { orgId: string; userId: string },
  actionId: string,
  value: string,
  blocks: Record<string, unknown>[] = [],
): Promise<{ card?: { text: string; blocks: Record<string, unknown>[] }; notice?: string } | null> {
  let payload: SummaryActionPayload;
  try {
    payload = JSON.parse(value) as SummaryActionPayload;
  } catch {
    return null;
  }
  const id = typeof payload?.id === "string" ? payload.id : "";
  if (!id) return null;

  const reminder = await db.query.reminder.findFirst({
    where: { id, organizationId: member.orgId, createdByUserId: member.userId },
    with: { createdBy: { columns: { locale: true } } },
  });
  if (!reminder) return null;

  const locale = emailLocale(reminder.createdBy?.locale);
  const labels = copy[locale];
  const title = oneLine(reminder.title);
  const actor = { organizationId: member.orgId, userId: member.userId };
  const now = new Date();
  const valid = (row: ReminderRow) => row.updatedAt.toISOString() === payload.version && row.status === "active"
    && row.createdByUserId === member.userId && row.executionMode === "turn" && row.kind !== "once" && row.capMicros === null;
  const [state, currentMember] = await Promise.all([
    db.query.chatStateCache.findFirst({
      where: { keyPrefix: TASK_SUMMARY_STATE_PREFIX, cacheKey: member.orgId + ":" + member.userId },
      columns: { value: true },
    }),
    db.query.member.findFirst({ where: actor, columns: { id: true } }),
  ]);
  if (!currentMember) return null;
  if (!valid(reminder) || !payload.sent || !state || JSON.parse(state.value).lastSentAt !== payload.sent ||
      await isKeepSnoozed(id, now)) return { notice: labels.alreadyDone };
  let confirmation: string;

  if (actionId === SUMMARY_ACTIONS.weekly) {
    const weekday = payload.w;
    const minuteOfDay = payload.m;
    if (
      typeof weekday !== "number" || !Number.isInteger(weekday) || weekday < 1 || weekday > 7 ||
      typeof minuteOfDay !== "number" || !Number.isInteger(minuteOfDay) || minuteOfDay < 0 || minuteOfDay > 1439
    ) {
      return { notice: labels.alreadyDone };
    }
    const schedule = scheduleFromColumns(reminder);
    const slot = schedule && weeklySuggestionFor(schedule, reminder.timeZone);
    if (!slot || slot.weekday !== weekday || slot.minuteOfDay !== minuteOfDay) return { notice: labels.alreadyDone };
    const patch = { schedule: { kind: "weekly" as const, weekdays: [weekday], minuteOfDay } };
    const updated = await editTrackedReminder(
      actor, "agent", "slack", id, patch, now,
      (locked, tx) => {
        if (!valid(locked)) throw new Error("automation_changed");
        return assertLockedReminderUpdateAllowed(tx, actor, locked, patch);
      },
    );
    if (!updated) return { notice: labels.alreadyDone };
    await clearFailureNoticeState(id).catch(() => {});
    confirmation = labels.confirmedWeekly(title, formatWeeklySlot(locale, weekday, minuteOfDay));
  } else if (actionId === SUMMARY_ACTIONS.pause) {
    const patch = { status: "paused" as const };
    const updated = await editTrackedReminder(
      actor, "agent", "slack", id, patch, now,
      (locked, tx) => {
        if (!valid(locked)) throw new Error("automation_changed");
        return assertLockedReminderUpdateAllowed(tx, actor, locked, patch);
      },
    );
    if (!updated) return { notice: labels.alreadyDone };
    await clearFailureNoticeState(id).catch(() => {});
    confirmation = labels.confirmedPause(title);
  } else if (actionId === SUMMARY_ACTIONS.keep) {
    const closedQuiet = await closeQuestion(id, now);
    if (closedQuiet) captureQuiet(reminder, "slack", "kept", "button");
    await recordKeepSnooze(id, now);
    await clearFailureNoticeState(id).catch(() => {});
    confirmation = labels.confirmedKeep(title);
  } else {
    return null;
  }

  const targetBlockId = `summary_actions:${id}`;
  const replaced = blocks.some((block) => block.block_id === targetBlockId)
    ? blocks.map((block) =>
        block.block_id === targetBlockId
          ? { type: "context", elements: [{ type: "mrkdwn", text: `:white_check_mark: ${escapeSlackTextChunk(confirmation)}`, verbatim: true }] }
          : block,
      )
    : [{ type: "section", text: { type: "plain_text", text: confirmation, emoji: false } }];

  return { card: { text: confirmation, blocks: replaced } };
}
