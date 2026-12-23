import { readCreditUsd } from "@waka/db/credits";

import { authBaseURL } from "../auth/origin";
import { formatCredits } from "../credits";
import { localeTag, type Locale } from "../locale";
import { billingMessages } from "./billing-email";

const copy = {
  en: {
    left: (n: string) => `${n} credits left.`,
    capped: "I’ve paused auto top-ups for this period because the next pack would exceed your limit.",
    pause: "At zero credits, I’ll pause replies and scheduled tasks for the whole team.",
    paused: "I’ve paused replies and scheduled tasks for the whole team until you add credits.",
    skipped: "If credits run out, I’ll skip these upcoming tasks",
    charge: "You won’t be charged unless you choose to top up.",
    add: "Add credits", auto: "Auto top-up settings", raise: "Raise the limit",
  },
  zh: {
    left: (n: string) => `余额还剩 ${n} 积分。`,
    capped: "再买一包就会超出上限，我已暂停本期自动充值。",
    pause: "积分用完后，我会暂停回复，全队的定时任务也会暂停。",
    paused: "我已暂停回复，全队的定时任务也已暂停。补充积分后即可恢复。",
    skipped: "如果积分用完，我会跳过这些即将运行的任务",
    charge: "只有你选择充值才会扣款。",
    add: "充值", auto: "自动充值设置", raise: "调高上限",
  },
  "pt-BR": {
    left: (n: string) => `Restam ${n} créditos.`,
    capped: "Pausei as recargas automáticas neste período porque o próximo pacote ultrapassaria o limite.",
    pause: "Quando os créditos acabarem, vou pausar as respostas e as tarefas agendadas de toda a equipe.",
    paused: "Pausei as respostas e as tarefas agendadas de toda a equipe até que haja créditos de novo.",
    skipped: "Se os créditos acabarem, vou pular estas próximas tarefas",
    charge: "Só haverá cobrança se você escolher recarregar.",
    add: "Adicionar créditos", auto: "Recarga automática", raise: "Aumentar o limite",
  },
  de: {
    left: (n: string) => `Noch ${n} Credits verfügbar.`,
    capped: "Ich habe das automatische Aufladen für diesen Zeitraum pausiert, da das nächste Paket das Limit überschreiten würde.",
    pause: "Bei null Credits pausiere ich Antworten und geplante Aufgaben für das ganze Team.",
    paused: "Ich habe Antworten und geplante Aufgaben für das ganze Team pausiert, bis wieder Guthaben da ist.",
    skipped: "Wenn das Guthaben ausgeht, überspringe ich diese nächsten Aufgaben",
    charge: "Kosten entstehen nur, wenn Sie Guthaben aufladen.",
    add: "Guthaben aufladen", auto: "Automatisches Aufladen", raise: "Limit erhöhen",
  },
};

type Details = {
  remainingMicros: string;
  usedMicros: string;
  allowanceMicros: string;
  periodEndsAt: string | null;
  runOutAt?: string | null;
  automatic: boolean;
};

export function creditDm(team: string, locale: Locale, alert: Details & ({ level: 70 | 90 | 100 } | { limitLevel: 80 | 100 }), tasks: string[]) {
  const labels = copy[locale];
  const mail = billingMessages[locale];
  const budget = "limitLevel" in alert;
  const empty = !budget && alert.level === 100;
  const heading = budget ? mail.limitSubjects[alert.limitLevel] : mail.subjects[alert.level];
  const credits = (value: string, rounding?: "nearest") => formatCredits(value, locale, readCreditUsd(), { rounding });
  const { runOutAt, periodEndsAt } = alert;
  const detail = [
    budget && alert.limitLevel === 100 && labels.capped,
    BigInt(alert.allowanceMicros) > BigInt(0) && mail.used(team, credits(alert.usedMicros, "nearest"), credits(alert.allowanceMicros)),
    !empty && labels.left(credits(alert.remainingMicros)),
    !empty && runOutAt && (!periodEndsAt || Date.parse(runOutAt) < Date.parse(periodEndsAt)) &&
      mail.runOut(new Intl.DateTimeFormat(localeTag(locale), { dateStyle: "long", timeZone: "UTC" }).format(new Date(runOutAt))),
  ].filter(Boolean).join(locale === "zh" ? "" : " ");
  const impact = [empty ? labels.paused : labels.pause, !alert.automatic && labels.charge].filter(Boolean).join(locale === "zh" ? "" : " ");
  const plain = (text: string) => ({ type: "plain_text", text });
  const section = (text: string) => ({ type: "section", text: plain(text) });
  // Task titles stay in plain-text blocks, out of notification previews and Slack mention parsing.
  return {
    text: [heading, detail, impact].filter(Boolean).join("\n"), mrkdwn: false, unfurl_links: false, unfurl_media: false,
    blocks: [
      { type: "header", text: plain(heading) },
      ...(detail ? [section(detail)] : []),
      ...(!budget && alert.level === 90 && tasks.length ? [section([labels.skipped, ...tasks.map(title => "• " + title.replace(/\s+/g, " "))].join("\n"))] : []),
      section(impact),
      { type: "actions", elements: [
        { type: "button", text: plain(labels.add), style: "primary", url: new URL("/billing#billing-credits", authBaseURL()).href },
        { type: "button", text: plain(budget ? labels.raise : labels.auto), url: new URL("/billing#billing-auto", authBaseURL()).href },
      ] },
    ],
  };
}
