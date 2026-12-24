import { readCreditUsd } from "@waka/db/credits";

import type { SpendSummary } from "../api/billing-usage";
import { formatCredits } from "../credits";
import { localeTag, type Locale } from "../locale";

const count = (n: string, one: string, other: string) => (n === "1" ? one : `${n} ${other}`);

const copy = {
  en: {
    work: (requests: string | null, runs: string | null) => `Since credits were last added, I ${[
      requests && `handled ${count(requests, "1 request", "requests")}`, runs && `ran ${count(runs, "1 scheduled task", "scheduled tasks")}`,
    ].filter(Boolean).join(" and ")}.`,
    tasks: "Scheduled tasks that used the most", members: "Members who used the most", personal: "Personal scheduled tasks",
    row: (title: string, n: string, credits: string) => `${title}: ${credits} credits (${count(n, "1 time", "times")})`,
  },
  zh: {
    work: (requests: string | null, runs: string | null) => `上次补充积分后，我${[
      requests && `处理了 ${requests} 次请求`, runs && `跑了 ${runs} 次定时任务`,
    ].filter(Boolean).join("，")}。`,
    tasks: "最费积分的定时任务", members: "用得最多的成员", personal: "个人定时任务",
    row: (title: string, n: string, credits: string) => `${title}：${credits} 积分（${n} 次）`,
  },
  "pt-BR": {
    work: (requests: string | null, runs: string | null) => `Desde a última adição de créditos, ${[
      requests && `atendi ${count(requests, "1 solicitação", "solicitações")}`, runs && `executei ${count(runs, "1 tarefa agendada", "tarefas agendadas")}`,
    ].filter(Boolean).join(" e ")}.`,
    tasks: "Tarefas agendadas que mais gastaram", members: "Membros que mais gastaram", personal: "Tarefas agendadas pessoais",
    row: (title: string, n: string, credits: string) => `${title}: ${credits} créditos (${count(n, "1 vez", "vezes")})`,
  },
  de: {
    work: (requests: string | null, runs: string | null) => `Seit dem letzten Aufladen habe ich ${[
      requests && `${count(requests, "1 Anfrage", "Anfragen")} bearbeitet`, runs && `${count(runs, "1 geplante Aufgabe", "geplante Aufgaben")} ausgeführt`,
    ].filter(Boolean).join(" und ")}.`,
    tasks: "Geplante Aufgaben mit dem höchsten Verbrauch", members: "Mitglieder mit dem höchsten Verbrauch", personal: "Persönliche geplante Aufgaben",
    row: (title: string, n: string, credits: string) => `${title}: ${credits} Credits (${n}-mal)`,
  },
};

/** What used the credits, in words: one sentence, then a short list per group. */
export function spendLines({ requests, scheduledRuns, tasks, members }: SpendSummary, locale: Locale) {
  const labels = copy[locale];
  const number = (value: number) => new Intl.NumberFormat(localeTag(locale)).format(value);
  const rows = (items: SpendSummary["tasks"]) => items.map(item => labels.row(
    (item.title ?? labels.personal).replace(/\s+/g, " ").trim(), number(item.count), formatCredits(item.totalMicros, locale, readCreditUsd(), { rounding: "nearest" }),
  ));
  return {
    work: labels.work(requests ? number(requests) : null, scheduledRuns ? number(scheduledRuns) : null),
    groups: [{ heading: labels.tasks, rows: rows(tasks) }, { heading: labels.members, rows: rows(members) }].filter(group => group.rows.length),
  };
}
