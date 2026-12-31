import { readCreditUsd } from "@waka/db/credits";

import type { WorkSummary } from "../api/billing-usage";
import { creditUsagePercent, formatCredits } from "../credits";
import { localeTag, type Locale } from "../locale";

const HOUR_MS = 3_600_000;
const plural = (n: string, one: string, other: string) => `${n} ${n === "1" ? one : other}`;
type Time = { n: string; unit: "hour" | "day" };

const copy = {
  en: {
    heading: (percent: string) => `Setall credits: ${percent} left`,
    work: (done: string) => `Since credits were last added, I’ve ${done}.`,
    requests: (n: string, people: string | null) => `handled ${plural(n, "request", "requests")}${people ? ` for ${people} people` : ""}`,
    docs: (n: string) => `written ${plural(n, "doc", "docs")}`,
    runs: (n: string) => `run ${plural(n, "automation", "automations")}`,
    left: (n: string, time: Time | null) => `${n} credits left${time ? `, enough for about ${plural(time.n, `more ${time.unit}`, `more ${time.unit}s`)} at the last 7 days’ pace` : ""}.`,
    pause: "At zero credits, I’ll pause replies and scheduled automations for the whole team.",
  },
  zh: {
    heading: (percent: string) => `Setall 积分还剩 ${percent}`,
    work: (done: string) => `上次补充积分后，我${done}。`,
    requests: (n: string, people: string | null) => `${people ? `为 ${people} 位同事` : ""}处理了 ${n} 次请求`,
    docs: (n: string) => `写了 ${n} 份文档`,
    runs: (n: string) => `跑了 ${n} 次自动任务`,
    left: (n: string, time: Time | null) => `还剩 ${n} 积分${time ? `，按最近 7 天的用量大约还能用 ${time.n} ${time.unit === "hour" ? "小时" : "天"}` : ""}。`,
    pause: "积分用完后，我会暂停回复，全队按时间运行的自动任务也会暂停。",
  },
  "pt-BR": {
    heading: (percent: string) => `Créditos Setall: restam ${percent}`,
    work: (done: string) => `Desde a última adição de créditos, ${done}.`,
    requests: (n: string, people: string | null) => `atendi ${plural(n, "solicitação", "solicitações")}${people ? ` de ${people} pessoas` : ""}`,
    docs: (n: string) => `escrevi ${plural(n, "documento", "documentos")}`,
    runs: (n: string) => `executei ${plural(n, "automação", "automações")}`,
    left: (n: string, time: Time | null) => `Restam ${n} créditos${time ? `, suficientes para cerca de mais ${time.unit === "hour" ? plural(time.n, "hora", "horas") : plural(time.n, "dia", "dias")} no ritmo dos últimos 7 dias` : ""}.`,
    pause: "Quando os créditos acabarem, vou pausar as respostas e as automações por horário de toda a equipe.",
  },
  de: {
    heading: (percent: string) => `Setall-Guthaben: noch ${percent}`,
    work: (done: string) => `Seit dem letzten Aufladen habe ich ${done}.`,
    requests: (n: string, people: string | null) => `${plural(n, "Anfrage", "Anfragen")}${people ? ` von ${people} Personen` : ""} bearbeitet`,
    docs: (n: string) => `${plural(n, "Dokument", "Dokumente")} geschrieben`,
    runs: (n: string) => `${plural(n, "Automatisierung", "Automatisierungen")} ausgeführt`,
    left: (n: string, time: Time | null) => `Noch ${n} Credits verfügbar.${time ? ` Beim Verbrauch der letzten 7 Tage reicht das noch für etwa ${time.unit === "hour" ? plural(time.n, "Stunde", "Stunden") : plural(time.n, "Tag", "Tage")}.` : ""}`,
    pause: "Bei null Credits pausiere ich Antworten und geplante Automatisierungen für das ganze Team.",
  },
};

/** The share of the balance that is left, as the heading of a 70% or 90% alert. One charge can pass a level by far, so it is not the level. */
export function leftHeading({ remainingMicros, baselineMicros }: { remainingMicros: string; baselineMicros: string }, locale: Locale) {
  const left = Math.max(1, Math.round(100 - creditUsagePercent(remainingMicros, baselineMicros))) / 100;
  return copy[locale].heading(new Intl.NumberFormat(localeTag(locale), { style: "percent" }).format(left));
}

/** What Waka did, in one sentence. Counts only: no names, titles or credits. */
export function workLine({ requests, people, docs, automationRuns }: WorkSummary, locale: Locale) {
  const labels = copy[locale];
  const number = (value: number) => new Intl.NumberFormat(localeTag(locale)).format(value);
  const done = [
    requests && labels.requests(number(requests), people > 1 ? number(people) : null),
    docs && labels.docs(number(docs)),
    automationRuns && labels.runs(number(automationRuns)),
  ].filter(part => typeof part === "string");
  return labels.work(locale === "zh" ? done.join("，") : new Intl.ListFormat(localeTag(locale)).format(done));
}

/** Credits left, how long they last at the current pace, and what happens then. */
export function balanceLine(remainingMicros: string, runOutAt: string | null | undefined, locale: Locale, now = Date.now()) {
  const labels = copy[locale];
  const hours = runOutAt ? Math.max(1, Math.round((Date.parse(runOutAt) - now) / HOUR_MS)) : 0;
  const number = (value: number) => new Intl.NumberFormat(localeTag(locale)).format(value);
  const time: Time | null = !hours ? null : hours < 24 ? { n: number(hours), unit: "hour" } : { n: number(Math.round(hours / 24)), unit: "day" };
  return labels.left(formatCredits(remainingMicros, locale, readCreditUsd()), time) + (locale === "zh" ? "" : " ") + labels.pause;
}
