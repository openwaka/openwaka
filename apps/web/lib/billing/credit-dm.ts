import type { WorkSummary } from "../api/billing-usage";
import { authBaseURL } from "../auth/origin";
import type { Locale } from "../locale";
import { withOrg } from "../org-link";
import { billingMessages } from "./billing-email";
import { balanceLine, leftHeading, workLine } from "./usage-alert-copy";

const copy = {
  en: {
    capped: "I’ve paused auto top-ups for this period because the next pack would exceed your limit.",
    paused: "I’ve paused replies and scheduled automations for the whole team until you add credits.",
    add: "Add credits", auto: "Auto top-up settings", raise: "Raise the limit", usage: "See usage",
  },
  zh: {
    capped: "再买一包就会超出上限，我已暂停本期自动充值。",
    paused: "我已暂停回复，全队按时间运行的自动任务也已暂停。补充积分后即可恢复。",
    add: "充值", auto: "自动充值设置", raise: "调高上限", usage: "查看用量",
  },
  "pt-BR": {
    capped: "Pausei as recargas automáticas neste período porque o próximo pacote ultrapassaria o limite.",
    paused: "Pausei as respostas e as automações por horário de toda a equipe até que haja créditos de novo.",
    add: "Adicionar créditos", auto: "Recarga automática", raise: "Aumentar o limite", usage: "Ver uso",
  },
  de: {
    capped: "Ich habe das automatische Aufladen für diesen Zeitraum pausiert, da das nächste Paket das Limit überschreiten würde.",
    paused: "Ich habe Antworten und geplante Automatisierungen für das ganze Team pausiert, bis wieder Guthaben da ist.",
    add: "Guthaben aufladen", auto: "Automatisches Aufladen", raise: "Limit erhöhen", usage: "Verbrauch ansehen",
  },
};

type Alert = { remainingMicros: string; runOutAt?: string | null }
  & ({ level: 70 | 90; baselineMicros: string; work?: WorkSummary | null } | { level: 100; work?: WorkSummary | null } | { limitLevel: 80 | 100 });

export function creditDm(locale: Locale, organizationId: string, alert: Alert) {
  const labels = copy[locale];
  const mail = billingMessages[locale];
  const budget = "limitLevel" in alert;
  const heading = budget ? mail.limitSubjects[alert.limitLevel] : alert.level === 100 ? mail.emptySubject : leftHeading(alert, locale);
  const lines = [
    budget ? alert.limitLevel === 100 && labels.capped : alert.work && workLine(alert.work, locale),
    // The balance can be empty when auto top-up stops at its limit too.
    BigInt(alert.remainingMicros) > BigInt(0) ? balanceLine(alert.remainingMicros, alert.runOutAt, locale) : labels.paused,
  ].filter(line => typeof line === "string");
  const plain = (text: string) => ({ type: "plain_text", text });
  const page = (path: string) => new URL(withOrg(path, organizationId), authBaseURL()).href;
  return {
    text: [heading, ...lines].join("\n"), mrkdwn: false, unfurl_links: false, unfurl_media: false,
    blocks: [
      { type: "header", text: plain(heading) },
      ...lines.map(line => ({ type: "section", text: plain(line) })),
      { type: "actions", elements: [
        { type: "button", text: plain(labels.add), style: "primary", url: page("/billing#billing-credits") },
        ...(budget ? [] : [{ type: "button", text: plain(labels.usage), url: page("/billing?tab=usage") }]),
        { type: "button", text: plain(budget ? labels.raise : labels.auto), url: page("/billing#billing-auto") },
      ] },
    ],
  };
}
