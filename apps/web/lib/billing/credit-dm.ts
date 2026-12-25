import { readCreditUsd } from "@waka/db/credits";

import type { SpendSummary } from "../api/billing-usage";
import { authBaseURL } from "../auth/origin";
import { formatCredits } from "../credits";
import { localeTag, type Locale } from "../locale";
import { billingMessages } from "./billing-email";
import { spendLines } from "./spend-summary";

const copy = {
  en: {
    left: (n: string) => `${n} credits left.`,
    capped: "I’ve paused auto top-ups for this period because the next pack would exceed your limit.",
    pause: "At zero credits, I’ll pause replies and scheduled automations for the whole team.",
    paused: "I’ve paused replies and scheduled automations for the whole team until you add credits.",
    skipped: "If credits run out, I’ll skip these upcoming automations",
    charge: "You won’t be charged unless you choose to top up.",
    add: "Add credits", auto: "Auto top-up settings", raise: "Raise the limit", usage: "See usage",
    cheaper: "Ask me what could cost less.",
  },
  zh: {
    left: (n: string) => `余额还剩 ${n} 积分。`,
    capped: "再买一包就会超出上限，我已暂停本期自动充值。",
    pause: "积分用完后，我会暂停回复，全队按时间运行的自动任务也会暂停。",
    paused: "我已暂停回复，全队按时间运行的自动任务也已暂停。补充积分后即可恢复。",
    skipped: "如果积分用完，我会跳过这些即将运行的任务",
    charge: "只有你选择充值才会扣款。",
    add: "充值", auto: "自动充值设置", raise: "调高上限", usage: "查看用量",
    cheaper: "想省一点，可以直接问我哪些能更便宜。",
  },
  "pt-BR": {
    left: (n: string) => `Restam ${n} créditos.`,
    capped: "Pausei as recargas automáticas neste período porque o próximo pacote ultrapassaria o limite.",
    pause: "Quando os créditos acabarem, vou pausar as respostas e as automações por horário de toda a equipe.",
    paused: "Pausei as respostas e as automações por horário de toda a equipe até que haja créditos de novo.",
    skipped: "Se os créditos acabarem, vou pular estas próximas automações",
    charge: "Só haverá cobrança se você escolher recarregar.",
    add: "Adicionar créditos", auto: "Recarga automática", raise: "Aumentar o limite", usage: "Ver uso",
    cheaper: "Pergunte para mim o que pode custar menos.",
  },
  de: {
    left: (n: string) => `Noch ${n} Credits verfügbar.`,
    capped: "Ich habe das automatische Aufladen für diesen Zeitraum pausiert, da das nächste Paket das Limit überschreiten würde.",
    pause: "Bei null Credits pausiere ich Antworten und geplante Automatisierungen für das ganze Team.",
    paused: "Ich habe Antworten und geplante Automatisierungen für das ganze Team pausiert, bis wieder Guthaben da ist.",
    skipped: "Wenn das Guthaben ausgeht, überspringe ich diese nächsten Automatisierungen",
    charge: "Kosten entstehen nur, wenn Sie Guthaben aufladen.",
    add: "Guthaben aufladen", auto: "Automatisches Aufladen", raise: "Limit erhöhen", usage: "Verbrauch ansehen",
    cheaper: "Fragen Sie mich, was günstiger geht.",
  },
};

type Details = {
  remainingMicros: string;
  usedMicros: string;
  baselineMicros: string;
  runOutAt?: string | null;
  automatic: boolean;
  spend?: SpendSummary | null;
};

export function creditDm(team: string, locale: Locale, alert: Details & ({ level: 70 | 90 | 100 } | { limitLevel: 80 | 100 }), tasks: string[]) {
  const labels = copy[locale];
  const mail = billingMessages[locale];
  const budget = "limitLevel" in alert;
  const empty = !budget && alert.level === 100;
  const heading = budget ? mail.limitSubjects[alert.limitLevel] : mail.subjects[alert.level];
  const credits = (value: string, rounding?: "nearest") => formatCredits(value, locale, readCreditUsd(), { rounding });
  const { runOutAt } = alert;
  const detail = [
    budget && alert.limitLevel === 100 && labels.capped,
    BigInt(alert.usedMicros) > BigInt(0) && mail.used(team, credits(alert.usedMicros, "nearest"), credits(alert.baselineMicros)),
    !empty && labels.left(credits(alert.remainingMicros)),
    !empty && runOutAt && mail.runOut(new Intl.DateTimeFormat(localeTag(locale), { dateStyle: "long", timeZone: "UTC" }).format(new Date(runOutAt))),
  ].filter(Boolean).join(locale === "zh" ? "" : " ");
  const impact = [empty ? labels.paused : labels.pause, !alert.automatic && labels.charge].filter(Boolean).join(locale === "zh" ? "" : " ");
  const spend = !budget && alert.spend ? spendLines(alert.spend, locale) : null;
  const plain = (text: string) => ({ type: "plain_text", text });
  const section = (text: string) => ({ type: "section", text: plain(text) });
  // Task titles stay in plain-text blocks, out of notification previews and Slack mention parsing.
  return {
    text: [heading, detail, impact].filter(Boolean).join("\n"), mrkdwn: false, unfurl_links: false, unfurl_media: false,
    blocks: [
      { type: "header", text: plain(heading) },
      ...(detail ? [section(detail)] : []),
      // Text elements of a rich text block are shown as written, like plain text, so a title cannot mention anyone.
      ...(spend ? [{ type: "rich_text", elements: [
        { type: "rich_text_section", elements: [{ type: "text", text: spend.work }] },
        ...spend.groups.flatMap(({ heading, rows }) => [
          { type: "rich_text_section", elements: [{ type: "text", text: "\n" + heading, style: { bold: true } }] },
          { type: "rich_text_list", style: "bullet", elements: rows.map(text => ({ type: "rich_text_section", elements: [{ type: "text", text }] })) },
        ]),
        ...(empty ? [] : [{ type: "rich_text_section", elements: [{ type: "text", text: "\n" + labels.cheaper }] }]),
      ] }] : []),
      ...(!budget && alert.level === 90 && tasks.length ? [section([labels.skipped, ...tasks.map(title => "• " + title.replace(/\s+/g, " "))].join("\n"))] : []),
      section(impact),
      { type: "actions", elements: [
        { type: "button", text: plain(labels.add), style: "primary", url: new URL("/billing#billing-credits", authBaseURL()).href },
        ...(spend ? [{ type: "button", text: plain(labels.usage), url: new URL("/billing?tab=usage", authBaseURL()).href }] : []),
        { type: "button", text: plain(budget ? labels.raise : labels.auto), url: new URL("/billing#billing-auto", authBaseURL()).href },
      ] },
    ],
  };
}
