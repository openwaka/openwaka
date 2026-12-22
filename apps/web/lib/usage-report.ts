import { readCreditUsd } from "@waka/db/credits";
import type { UsageBreakdown } from "./api/billing-usage";
import { formatCredits } from "./credits";
import type { Locale } from "./locale";

const MINUTES_SAVED_PER_SCHEDULED_RUN = 5;

export const CHANNEL_NAMES: Record<string, string> = {
  web: "Web", slack: "Slack", teams: "Microsoft Teams", telegram: "Telegram", whatsapp: "WhatsApp", imessage: "iMessage",
};

const COPY = {
  en: {
    title: "Workspace impact", run: ["run", "runs"], credit: ["credit", "credits"],
    channels: "Top channels", tasks: "Recurring work", highlights: "Highlights", time: "Estimated time saved",
    basis: (minutes: string) => `${minutes} min, assuming 5 minutes per scheduled run. Actual savings may vary.`,
    repeated: (title: string, count: string) => `Waka ran “${title}” ${count} times for the team.`,
    leading: (channel: string, share: string) => `Most active channel: ${channel} (${share}).`,
    empty: "No recorded activity.", noTasks: "No scheduled runs.", personal: "Private tasks", scheduled: "Scheduled tasks", other: "Other",
  },
  zh: {
    title: "团队使用概览", run: ["次运行", "次运行"], credit: ["积分", "积分"],
    channels: "常用渠道", tasks: "重复工作", highlights: "使用亮点", time: "预计节省时间",
    basis: (minutes: string) => `${minutes} 分钟，按每次定时运行节省 5 分钟估算。实际节省时间可能不同。`,
    repeated: (title: string, count: string) => `Waka 为团队运行了 ${count} 次「${title}」。`,
    leading: (channel: string, share: string) => `最活跃的渠道：${channel}（${share}）。`,
    empty: "暂无使用记录。", noTasks: "暂无定时任务运行记录。", personal: "私人任务", scheduled: "定时任务", other: "其他",
  },
  "pt-BR": {
    title: "Impacto na equipe", run: ["execução", "execuções"], credit: ["crédito", "créditos"],
    channels: "Principais canais", tasks: "Trabalho recorrente", highlights: "Destaques", time: "Tempo estimado economizado",
    basis: (minutes: string) => `${minutes} min, considerando 5 minutos por execução agendada. A economia real pode variar.`,
    repeated: (title: string, count: string) => `O Waka executou “${title}” ${count} vezes para a equipe.`,
    leading: (channel: string, share: string) => `Canal mais ativo: ${channel} (${share}).`,
    empty: "Nenhuma atividade registrada.", noTasks: "Nenhuma execução agendada.", personal: "Tarefas privadas", scheduled: "Tarefas agendadas", other: "Outros",
  },
  de: {
    title: "Nutzung im Team", run: ["Lauf", "Läufe"], credit: ["Credit", "Credits"],
    channels: "Häufigste Kanäle", tasks: "Wiederkehrende Arbeit", highlights: "Highlights", time: "Geschätzte Zeitersparnis",
    basis: (minutes: string) => `${minutes} Min. bei angenommenen 5 Minuten pro geplantem Lauf. Die tatsächliche Ersparnis kann abweichen.`,
    repeated: (title: string, count: string) => `Waka hat „${title}“ ${count} Mal für das Team ausgeführt.`,
    leading: (channel: string, share: string) => `Aktivster Kanal: ${channel} (${share}).`,
    empty: "Keine Aktivität erfasst.", noTasks: "Keine geplanten Läufe.", personal: "Private Aufgaben", scheduled: "Geplante Aufgaben", other: "Sonstige",
  },
} as const;

/** A task title as plain Markdown text on one line, without currency: the report counts credits only. */
function plainTitle(title: string) {
  return title.replace(/\bR\$|\p{Sc}|\b(?:USD|EUR|BRL)\b/giu, "").replace(/\s+/g, " ").trim().replace(/[!-/:-@[-`{-~]/g, "\\$&");
}

type Unit = readonly [string, string];

/** "3 runs". `figure` is the number as shown, so "<1 credits" stays in the plural. */
const counted = (figure: string, unit: Unit) => `${figure} ${unit[figure === "1" ? 0 : 1]}`;

/** The team's usage as Markdown. `insight` is an optional sentence that replaces the most active channel. */
export function buildUsageReportMarkdown(usage: UsageBreakdown, locale: Locale, insight?: string) {
  const copy = COPY[locale];
  const number = (value: number) => value.toLocaleString(locale);
  const stats = (runs: number, micros: string) => {
    const credits = formatCredits(micros, locale, readCreditUsd(), { rounding: "nearest" });
    return `${counted(number(runs), copy.run)} · ${counted(credits, copy.credit)}`;
  };
  const list = (rows: string[], empty: string) => rows.map(row => `- ${row}`).join("\n") || empty;
  const channelName = (channel: string) => channel === "scheduled" ? copy.scheduled : CHANNEL_NAMES[channel] ?? copy.other;

  const channels = usage.byChannel.toSorted((a, b) => b.turnCount - a.turnCount);
  const tasks = usage.byTask.toSorted((a, b) => b.runCount - a.runCount);
  const scheduledRuns = tasks.reduce((total, task) => total + task.runCount, 0);
  const repeated = tasks.find(task => task.visibility === "team" && task.runCount > 1);
  const share = new Intl.NumberFormat(locale, { style: "percent" }).format(channels.length ? channels[0].turnCount / usage.totals.turnCount : 0);
  const highlights = [
    repeated && copy.repeated(plainTitle(repeated.title), number(repeated.runCount)),
    insight || (channels.length ? copy.leading(channelName(channels[0].channel), share) : copy.empty),
  ];
  return [
    `## ${copy.title}`,
    `${usage.from.slice(0, 10)} – ${usage.to.slice(0, 10)} UTC`,
    stats(usage.totals.turnCount, usage.totals.totalMicros),
    `### ${copy.channels}`,
    list(channels.slice(0, 3).map(row => `${channelName(row.channel)} · ${stats(row.turnCount, row.totalMicros)}`), copy.empty),
    `### ${copy.tasks}`,
    list(tasks.slice(0, 3).map(task =>
      `${task.visibility === "personal" ? copy.personal : plainTitle(task.title)} · ${stats(task.runCount, task.totalMicros)}`), copy.noTasks),
    `### ${copy.highlights}`,
    highlights.filter(Boolean).join(locale === "zh" ? "" : " "),
    `### ${copy.time}`,
    copy.basis(number(scheduledRuns * MINUTES_SAVED_PER_SCHEDULED_RUN)),
  ].join("\n\n");
}

/** The texts keep the report's own formatting, such as "1,123 runs". A value of "<1" credits counts as 0. */
type ReportStats = { runsText: string; creditsText: string; runsCount: number; creditsValue: number };
type ReportRow = ReportStats & { name: string };

export type ParsedUsageReport = {
  /** The language the report was generated in, which may differ from the reader's. */
  locale: Locale;
  title: string;
  period: string;
  totals: ReportStats;
  channelsHeading: string;
  channels: ReportRow[];
  /** The runs outside the listed channels, or null when the list covers them all. */
  otherChannels: ReportRow | null;
  /** The sentence shown instead of the rows. Null when there are rows. */
  channelsEmpty: string | null;
  tasksHeading: string;
  tasks: (ReportRow & { isPrivate: boolean })[];
  tasksEmpty: string | null;
  highlightsHeading: string;
  /** Null when the period had no activity to highlight. */
  highlights: string | null;
  timeHeading: string;
  timeValue: string;
  timeNote: string;
};

const plainText = (markdown: string) => markdown.replace(/\\([!-/:-@[-`{-~])/g, "$1");
const digits = (figure: string) => figure.startsWith("<") ? 0 : Number(figure.replace(/\D/g, ""));

/** Reads a stored report back into its fields. Null when it is not in the format of {@link buildUsageReportMarkdown}. */
export function parseUsageReportMarkdown(markdown: string): ParsedUsageReport | null {
  const blocks = markdown.trim().split(/\n{2,}/);
  const locale = (Object.keys(COPY) as Locale[]).find(key => blocks[0] === `## ${COPY[key].title}`);
  if (!locale || blocks.length !== 11) return null;
  const copy = COPY[locale];
  const [, period, totalsLine, channelsHeading, channelList, tasksHeading, taskList, highlightsHeading, highlights, timeHeading, basis] = blocks;
  const headings = [[channelsHeading, copy.channels], [tasksHeading, copy.tasks], [highlightsHeading, copy.highlights], [timeHeading, copy.time]];
  if (headings.some(([line, heading]) => line !== `### ${heading}`)) return null;

  const stats = `([\\d.,]+) (?:${copy.run.join("|")}) · (<?[\\d.,]+) (?:${copy.credit.join("|")})`;
  const toStats = (runs: string, credits: string): ReportStats => ({
    runsText: counted(runs, copy.run), creditsText: counted(credits, copy.credit), runsCount: digits(runs), creditsValue: digits(credits),
  });
  // A title may itself contain " · ", so the figures are matched from the end of the line.
  const row = new RegExp(`^- (.*) · ${stats}$`);
  const list = (block: string, empty: string) => {
    if (block === empty) return [];
    const rows = block.split("\n").map(line => row.exec(line));
    return rows.every(match => match !== null) ? rows.map(([, name, runs, credits]) => ({ name: plainText(name), ...toStats(runs, credits) })) : null;
  };

  const total = new RegExp(`^${stats}$`).exec(totalsLine);
  const channels = list(channelList, copy.empty);
  const tasks = list(taskList, copy.noTasks);
  const time = /^([\d.,]+ (?:min|分钟|Min\.))[,，]? ?(.+)$/.exec(basis);
  if (!total || !channels || !tasks || !time) return null;

  const totals = toStats(total[1], total[2]);
  const rest = (key: "runsCount" | "creditsValue") => Math.max(0, channels.reduce((left, channel) => left - channel[key], totals[key]));
  const number = (value: number) => value.toLocaleString(locale);
  return {
    locale, title: copy.title, period, totals,
    channelsHeading: copy.channels, channels, channelsEmpty: channels.length ? null : copy.empty,
    otherChannels: channels.length && rest("runsCount")
      ? { name: copy.other, ...toStats(number(rest("runsCount")), number(rest("creditsValue"))) } : null,
    tasksHeading: copy.tasks, tasksEmpty: tasks.length ? null : copy.noTasks,
    // A title made only of currency symbols is stored empty.
    tasks: tasks.map(task => ({ ...task, name: task.name || copy.scheduled, isPrivate: task.name === copy.personal })),
    highlightsHeading: copy.highlights, highlights: highlights === copy.empty ? null : plainText(highlights),
    timeHeading: copy.time, timeValue: time[1], timeNote: time[2],
  };
}
