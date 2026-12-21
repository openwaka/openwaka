import { readCreditUsd } from "@waka/db/credits";
import { nextSlotAfter, resolveTimeZone, wallClock } from "@waka/db/reminder-schedule";
import type { UsageBreakdown } from "./api/billing-usage";
import { formatCredits } from "./credits";
import type { Locale } from "./locale";

export const SYSTEM_ROUTINES = [
  {
    kind: "heartbeat", editable: false, deletable: false,
    en: { title: "Heartbeat", description: "Checks recent activity for blockers and useful follow-ups. Skips checks when there are no new messages.", cadence: "Twice daily · 09:00 & 15:00" },
    zh: { title: "心跳检查", description: "查看近期动态，找出卡点和需要跟进的事。没有新消息时自动跳过。", cadence: "每天两次 · 09:00 和 15:00" },
    "pt-BR": { title: "Pulso da equipe", description: "Verifica a atividade recente em busca de obstáculos e pendências. Pula a verificação se não houver mensagens novas.", cadence: "Duas vezes ao dia · 09:00 e 15:00" },
    de: { title: "Statuscheck", description: "Prüft die letzten Aktivitäten auf Hindernisse und offene Fragen. Ohne neue Nachrichten entfällt der Check.", cadence: "Zweimal täglich · 09:00 und 15:00" },
  },
  {
    kind: "workflow_discovery", editable: false, deletable: false,
    en: { title: "Workflow Discovery", description: "Finds recurring work and suggests ways to automate it. Asks you about the details before building anything.", cadence: "Periodic" },
    zh: { title: "发现工作流", description: "找出团队反复做的事，提出自动化建议。开始搭建前会先向你确认细节。", cadence: "定期检查" },
    "pt-BR": { title: "Descoberta de fluxos", description: "Encontra trabalhos repetitivos e sugere automações. Confirma os detalhes antes de criar algo.", cadence: "Periodicamente" },
    de: { title: "Abläufe erkennen", description: "Erkennt wiederkehrende Aufgaben und schlägt Automatisierungen vor. Klärt vor der Einrichtung die Details mit dir.", cadence: "Regelmäßig" },
  },
] as const;
export type RoutineKind = typeof SYSTEM_ROUTINES[number]["kind"];
type Status = "active" | "paused" | "auto_paused";
type PauseReason = "manual" | "small_workspace_quiet" | "free_84d_quiet" | null;

export type RoutineItem = {
  kind: RoutineKind; status: Status; pauseReason: PauseReason; canManage: boolean;
  lastRunAt: string | null; lastSkippedAt: string | null; nextRunAt: string | null;
  lastSkipReason: string | null; timeZone: string;
};

const DAY = 86_400_000;
export function evaluateQuietBackoff(input: {
  isPaidPlan: boolean; memberCount: number; installedAt: Date; lastHumanActivityAt: Date | null;
  currentStatus: Status; pauseReason: PauseReason; now: Date; isSlack?: boolean;
}) {
  const { currentStatus, pauseReason, installedAt, now, lastHumanActivityAt, isPaidPlan } = input;
  const age = now.getTime() - installedAt.getTime();
  const quiet = now.getTime() - (lastHumanActivityAt ?? installedAt).getTime();
  if (currentStatus === "paused") return { status: "paused", pauseReason: "manual", skip: true } as const;
  if (currentStatus === "auto_paused" && pauseReason === "small_workspace_quiet") {
    return { status: currentStatus, pauseReason, skip: true } as const;
  }
  if (!isPaidPlan && quiet >= 84 * DAY) return { status: "auto_paused", pauseReason: "free_84d_quiet", skip: true } as const;
  if (input.isSlack !== false && input.memberCount <= 2 && age >= 4 * DAY && quiet >= 3 * DAY) {
    return { status: "auto_paused", pauseReason: "small_workspace_quiet", skip: true } as const;
  }
  return { status: "active", pauseReason: null, skip: !isPaidPlan && quiet >= 21 * DAY } as const;
}

export function shouldSkipHeartbeat({ lastRunAt, lastVisibleMessageAt }: { lastRunAt: Date | null; lastVisibleMessageAt: Date | null }) {
  return !lastVisibleMessageAt || (!!lastRunAt && lastVisibleMessageAt <= lastRunAt);
}

export function nextRoutineSlot(kind: RoutineKind, after: Date, zone: string | null, proposals = 0) {
  const timeZone = resolveTimeZone(null, zone);
  const next = (hour: number, from: Date, weekdays = [1, 2, 3, 4, 5, 6, 7]) =>
    nextSlotAfter({ kind: "weekly", weekdays, minuteOfDay: hour * 60 }, timeZone, from)!;
  if (kind === "heartbeat") {
    const morning = next(9, after), afternoon = next(15, after);
    return morning < afternoon ? morning : afternoon;
  }
  // Count business dates after setup, even when the installation was before 09:00.
  let cursor = after;
  const days = Math.min(20, 2 * 2 ** proposals);
  for (let i = 0; i < days; i++) {
    let slot = next(9, cursor, [1, 2, 3, 4, 5]);
    if (slot.getTime() - cursor.getTime() < DAY && wallClock(slot, timeZone).day === wallClock(cursor, timeZone).day) {
      slot = next(9, slot, [1, 2, 3, 4, 5]);
    }
    cursor = slot;
  }
  return cursor;
}

export function detectOutOfOfficeStatus(profile: {
  status_text?: string; status_emoji?: string; status_expiration?: number;
}, now = new Date()) {
  if (profile.status_expiration && profile.status_expiration * 1000 <= now.getTime()) return false;
  if (/\b(?:back from|not away|not ooo|returned from)\b/i.test(profile.status_text ?? "")) return false;
  return /\b(?:ooo|out[ -]of[ -](?:the[ -])?office|vacation|pto|on leave|away|urlaub)\b|férias|休假|度假|不在办公室/iu.test(profile.status_text ?? "")
    || /^:(?:ooo|out_of_office|vacation|pto|away|palm_tree|beach_with_umbrella|desert_island):$/i.test(profile.status_emoji ?? "");
}

export const COVER_LABEL = "Covering while they're out";

const reportCopy = {
  en: ["Workspace impact", "runs", "credits", "Top channels", "Recurring work", "Highlights", "Estimated time saved", "min, assuming 5 minutes per scheduled run. Actual savings may vary.", "No recorded activity.", "Private tasks", "No scheduled runs."],
  zh: ["团队使用概览", "次运行", "积分", "常用渠道", "重复工作", "使用亮点", "预计节省时间", "分钟，按每次定时执行节省 5 分钟估算。实际节省时间可能不同。", "暂无使用记录。", "个人任务", "暂无定时任务运行记录。"],
  "pt-BR": ["Impacto na equipe", "execuções", "créditos", "Principais canais", "Trabalho recorrente", "Destaques", "Tempo estimado economizado", "min, considerando 5 minutos por execução agendada. O tempo real pode variar.", "Nenhuma atividade registrada.", "Tarefas privadas", "Nenhuma execução agendada."],
  de: ["Nutzung im Team", "Ausführungen", "Credits", "Häufigste Kanäle", "Wiederkehrende Arbeit", "Highlights", "Geschätzte Zeitersparnis", "Min. bei angenommenen 5 Minuten pro geplanter Ausführung. Die tatsächliche Ersparnis kann abweichen.", "Keine Aktivität erfasst.", "Private Aufgaben", "Keine geplanten Ausführungen."],
} as const;

export function buildUsageReportMarkdown(usage: UsageBreakdown, locale: Locale, insight?: string) {
  const [title, runs, credits, channels, tasks, win, time, basis, empty, personal, noTasks] = reportCopy[locale];
  const number = (n: number) => n.toLocaleString(locale);
  const stats = (count: number, amount: string) => number(count) + " " + runs + " · " + formatCredits(amount, locale, readCreditUsd()) + " " + credits;
  const label = (text: string) => text.replace(/[^\p{L}\p{N} .()-]/gu, " ").replace(/\bUSD\b/gi, "").trim();
  const channelNames: Record<string, string> = {
    web: "Web", slack: "Slack", telegram: "Telegram", whatsapp: "WhatsApp", imessage: "iMessage",
    scheduled: { en: "Scheduled tasks", zh: "定时任务", de: "Geplante Aufgaben", "pt-BR": "Tarefas agendadas" }[locale],
  };
  const channelName = (channel: string) => Object.hasOwn(channelNames, channel) ? channelNames[channel]
    : { en: "Other", zh: "其他", de: "Sonstige", "pt-BR": "Outros" }[locale];
  const top = [...usage.byChannel].sort((a, b) => b.turnCount - a.turnCount).slice(0, 3);
  const channelRows = top.map(row => channelName(row.channel) + " · " + stats(row.turnCount, row.totalMicros));
  const ranked = [...usage.byTask].sort((a, b) => b.runCount - a.runCount);
  const taskRows = ranked.slice(0, 3)
    .map(row => (row.visibility === "personal" ? personal : label(row.title)) + " · " + stats(row.runCount, row.totalMicros));
  const scheduled = usage.byTask.reduce((total, row) => total + row.runCount, 0);
  const repeated = ranked.find(row => row.visibility === "team" && row.runCount > 1 && label(row.title));
  const automation = repeated && {
    en: `Waka ran “${label(repeated.title)}” ${number(repeated.runCount)} times for the team.`,
    zh: `Waka 为团队执行了 ${number(repeated.runCount)} 次「${label(repeated.title)}」。`,
    "pt-BR": `O Waka executou “${label(repeated.title)}” ${number(repeated.runCount)} vezes para a equipe.`,
    de: `Waka hat „${label(repeated.title)}“ ${number(repeated.runCount)} Mal für das Team ausgeführt.`,
  }[locale];
  const leading = top[0] && channelName(top[0].channel);
  const share = new Intl.NumberFormat(locale, { style: "percent" }).format((top[0]?.turnCount ?? 0) / (usage.totals.turnCount || 1));
  const highlight = leading ? {
    en: `${leading} accounted for ${share} of recorded runs. Look here first for repeated requests.`,
    zh: `${leading} 占记录运行次数的 ${share}。可以先从这里找出反复出现的请求。`,
    "pt-BR": `${leading} concentrou ${share} das execuções registradas. Procure solicitações repetidas nesse canal.`,
    de: `Auf ${leading} entfielen ${share} der erfassten Ausführungen. Suchen Sie hier zuerst nach wiederkehrenden Anfragen.`,
  }[locale] : empty;
  const list = (rows: string[], fallback: string) => rows.length ? rows.map(row => "- " + row).join("\n") : fallback;
  return [
    "## " + title, usage.from.slice(0, 10) + " – " + usage.to.slice(0, 10) + " UTC",
    stats(usage.totals.turnCount, usage.totals.totalMicros),
    "### " + channels, list(channelRows, empty), "### " + tasks, list(taskRows, noTasks),
    "### " + win, [automation, insight || highlight].filter(Boolean).join(" "),
    "### " + time, number(scheduled * 5) + " " + basis,
  ].join("\n\n");
}
