import type { Locale } from "../../lib/locale";
import type { AdsCardFacts, PreparedAdsCall } from "./ads-catalog";

type Words = Record<Locale, string>;

const PLATFORMS: Record<string, string> = {
  meta: "Meta Ads", instagram: "Meta Ads", tiktok: "TikTok Ads", google: "Google Ads", linkedin: "LinkedIn Ads",
  pinterest: "Pinterest Ads", x: "X Ads", reddit: "Reddit Ads", microsoft: "Microsoft Advertising",
};

export function adsPlatformName(platform: string) {
  return PLATFORMS[platform] ?? platform;
}

const labels = {
  action: { en: "Action", zh: "操作", "pt-BR": "Ação", de: "Aktion" },
  budget: { en: "Budget", zh: "预算", "pt-BR": "Orçamento", de: "Budget" },
  bid: { en: "Bid", zh: "出价", "pt-BR": "Lance", de: "Gebot" },
  schedule: { en: "Schedule", zh: "排期", "pt-BR": "Período", de: "Zeitraum" },
  status: { en: "Status", zh: "状态", "pt-BR": "Status", de: "Status" },
  details: { en: "Details", zh: "详情", "pt-BR": "Detalhes", de: "Details" },
  adAccount: { en: "Ad account", zh: "广告账户", "pt-BR": "Conta de anúncios", de: "Werbekonto" },
} satisfies Record<string, Words>;

const accountCurrency: Words = { en: "in the ad account's currency", zh: "（广告账户币种）", "pt-BR": "na moeda da conta de anúncios", de: "in der Währung des Werbekontos" };
const budgetTypes: Record<"daily" | "lifetime", Words> = {
  daily: { en: "per day", zh: "每天", "pt-BR": "por dia", de: "pro Tag" },
  lifetime: { en: "in total", zh: "总计", "pt-BR": "no total", de: "insgesamt" },
};

const delivery = {
  starts: {
    en: "Delivery starts after approval, and the ad account is charged.",
    zh: "批准后开始投放，广告账户会产生费用。",
    "pt-BR": "A veiculação começa após a aprovação, e a conta de anúncios é cobrada.",
    de: "Die Auslieferung startet nach der Freigabe, und das Werbekonto wird belastet.",
  },
  createdPaused: {
    en: "Created paused: nothing is delivered or charged until it is turned on.",
    zh: "以暂停状态创建：开启前不会投放，也不会产生费用。",
    "pt-BR": "Criado pausado: nada é veiculado nem cobrado até ser ativado.",
    de: "Wird pausiert angelegt: Bis zur Aktivierung wird nichts ausgeliefert oder berechnet.",
  },
  pauses: {
    en: "Pauses delivery.",
    zh: "暂停投放。",
    "pt-BR": "Pausa a veiculação.",
    de: "Pausiert die Auslieferung.",
  },
  spend: {
    en: "This can change what the ad account spends.",
    zh: "这可能改变广告账户的花费。",
    "pt-BR": "Isso pode alterar quanto a conta de anúncios gasta.",
    de: "Das kann die Ausgaben des Werbekontos ändern.",
  },
} satisfies Record<string, Words>;

function heading(platform: string, account: string, locale: Locale) {
  if (locale === "zh") return `在 ${platform}（${account}）上执行这项更改？`;
  if (locale === "pt-BR") return `Executar esta alteração no ${platform} (${account})?`;
  if (locale === "de") return `Diese Änderung in ${platform} (${account}) ausführen?`;
  return `Run this change on ${platform} (${account})?`;
}

function timeZoneNote(zone: string | null, locale: Locale) {
  if (locale === "zh") return zone ? `（广告账户时区：${zone}）` : "（广告账户时区）";
  if (locale === "pt-BR") return zone ? ` (fuso horário da conta de anúncios: ${zone})` : " (fuso horário da conta de anúncios)";
  if (locale === "de") return zone ? ` (Zeitzone des Werbekontos: ${zone})` : " (Zeitzone des Werbekontos)";
  return zone ? ` (ad account time zone: ${zone})` : " (ad account time zone)";
}

function colon(locale: Locale) {
  return locale === "zh" ? "：" : ": ";
}

const limits: Record<string, number> = { "waka-web": Infinity, "waka-telegram": 3900, "waka-slack": 2800, "waka-whatsapp": 1024, "waka-imessage": 3000 };

function fits(prompt: string, channel: string) {
  const length = channel === "waka-slack" ? prompt.replace(/[<>&]/g, "xxxxx").length : prompt.length;
  return length <= (limits[channel] ?? 1024);
}

export type AdsPromptInput = {
  call: PreparedAdsCall;
  facts: AdsCardFacts;
  platform: string;
  connection: string;
  account?: { id: string; name: string | null; currency: string | null; timeZone: string | null } | null;
  language: Locale;
};

function money(facts: AdsCardFacts, currency: string | null, locale: Locale, show: (value: string) => string) {
  const unit = currency ?? accountCurrency[locale];
  const type = facts.budgetType === "daily" || facts.budgetType === "lifetime" ? facts.budgetType : null;
  return facts.money.map(({ key, value }) => {
    const leaf = key.split(".").at(-1)!;
    const budget = /budget/i.test(leaf);
    const label = budget ? labels.budget[locale] : /bid/i.test(leaf) ? labels.bid[locale] : show(key);
    const period = budget ? (type ?? (/daily/i.test(leaf) ? "daily" : /lifetime|total/i.test(leaf) ? "lifetime" : null)) : null;
    const amount = currency ? `${value} ${unit}` : locale === "zh" ? `${value}${unit}` : `${value} ${unit}`;
    if (!period) return `${label}${colon(locale)}${amount}`;
    return locale === "zh" ? `${label}${colon(locale)}${budgetTypes[period][locale]} ${amount}` : `${label}${colon(locale)}${amount} ${budgetTypes[period][locale]}`;
  });
}

function deliveryLine(call: PreparedAdsCall, locale: Locale) {
  if (call.startsDelivery === true) return delivery.starts[locale];
  if (call.startsDelivery === false) {
    const creates = Object.keys(call.defaults).length > 0 || (call.operation.method === "POST" && call.operation.scope === "ads:spend");
    return creates ? delivery.createdPaused[locale] : delivery.pauses[locale];
  }
  return call.effect === "spend" ? delivery.spend[locale] : null;
}

/** The approval card for one AIsa Ads change. Money, status and delivery always show; other details go first when it is too long. */
export function adsApprovalPrompt(input: AdsPromptInput, channel = "waka-whatsapp") {
  const locale = input.language;
  const web = channel === "waka-web";
  const show = (value: string) => {
    const text = value.replace(/\s+/g, " ").trim();
    return web ? text.replace(/[\\\x60*_[\]<>~|]/g, "\\$&") : text;
  };
  const { call, facts } = input;
  const currency = facts.currency ?? input.account?.currency ?? null;
  const fixed = [
    heading(show(adsPlatformName(input.platform)), show(input.connection), locale),
    `${labels.action[locale]}${colon(locale)}${show(call.operation.summary)}`,
    ...money(facts, currency, locale, show),
    facts.status.length
      ? `${labels.status[locale]}${colon(locale)}${facts.status.map(({ key, value }) => key === "status" ? show(value) : `${show(key)} ${show(value)}`).join(", ")}`
      : null,
    deliveryLine(call, locale),
  ];
  const account = input.account
    ? `${labels.adAccount[locale]}${colon(locale)}${show(input.account.name ? `${input.account.name} (${input.account.id})` : input.account.id)}`
    : null;
  const schedule = facts.schedule.length
    ? `${labels.schedule[locale]}${colon(locale)}${facts.schedule.map(({ key, value }) => `${show(key)} ${show(value)}`).join(", ")}${timeZoneNote(input.account?.timeZone ? show(input.account.timeZone) : null, locale)}`
    : null;
  const details = facts.details.length
    ? `${labels.details[locale]}${colon(locale)}${facts.details.map(({ key, value }) => `${show(key)} ${show(value)}`).join("; ")}`
    : null;
  const separator = web ? "\n\n" : "\n";
  for (const optional of [[account, schedule, details], [account, schedule], [schedule], []]) {
    const prompt = [...fixed, ...optional].filter(Boolean).join(separator);
    if (fits(prompt, channel)) return prompt;
  }
  throw new Error("The approval details exceed this chat's limit. Ask the member to review it in Waka web chat.");
}

export function adsDisconnectPrompt(platform: string, connection: string, locale: Locale, channel = "waka-whatsapp") {
  const name = adsPlatformName(platform);
  const account = channel === "waka-web" ? connection.replace(/[\\\x60*_[\]<>~|]/g, "\\$&") : connection;
  if (locale === "zh") return `为团队断开 ${name} 连接「${account}」？\nWaka 将无法再访问它。已有的广告系列会继续在平台上运行。`;
  if (locale === "pt-BR") return `Desconectar a conexão "${account}" do ${name} da equipe?\nA Waka perde o acesso a ela. As campanhas continuam rodando na plataforma.`;
  if (locale === "de") return `${name}-Verbindung „${account}“ des Teams trennen?\nWaka verliert den Zugriff darauf. Kampagnen laufen auf der Plattform weiter.`;
  return `Disconnect the team's ${name} connection "${account}"?\nWaka loses access to it. Campaigns keep running on the platform.`;
}
