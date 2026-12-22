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

/** The team's usage as Markdown. `insight` is an optional sentence that replaces the most active channel. */
export function buildUsageReportMarkdown(usage: UsageBreakdown, locale: Locale, insight?: string) {
  const copy = COPY[locale];
  const number = (value: number) => value.toLocaleString(locale);
  const stats = (runs: number, micros: string) => {
    const credits = formatCredits(micros, locale, readCreditUsd(), { rounding: "nearest" });
    return `${number(runs)} ${copy.run[runs === 1 ? 0 : 1]} · ${credits} ${copy.credit[credits === "1" ? 0 : 1]}`;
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
