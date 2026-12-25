import type { Locale } from "../../lib/locale";
import { cardFieldLines } from "./approval-card-fields";
import type { AdsCardFacts, PreparedAdsCall } from "./ads-catalog";
import { ReviewTooLong } from "./review-limit";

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

function money(facts: AdsCardFacts, accountUnit: string | null, locale: Locale, show: (value: string) => string) {
  const type = facts.budgetType === "daily" || facts.budgetType === "lifetime" ? facts.budgetType : null;
  return facts.money.map(({ key, value, currency: own }) => {
    const currency = own ?? accountUnit;
    const unit = currency ?? accountCurrency[locale];
    const leaf = key.split(".").at(-1)!;
    const budget = /budget/i.test(leaf);
    const name = budget ? labels.budget[locale] : /bid/i.test(leaf) ? labels.bid[locale] : null;
    const label = !name ? show(key) : /^(?:budget|bid)Amount$/.test(key) ? name : `${name} (${show(key)})`;
    const period = budget ? (/daily/i.test(leaf) ? "daily" : /lifetime|total/i.test(leaf) ? "lifetime" : type) : null;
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

/** The approval card for one AIsa Ads change. A card that cannot show the whole change in this chat is refused, never cut. */
export function adsApprovalPrompt(input: AdsPromptInput, channel = "waka-whatsapp") {
  const locale = input.language;
  const web = channel === "waka-web";
  const show = (value: string) => {
    const text = value.replace(/\s+/g, " ").trim();
    return web ? text.replace(/[\\\x60*_[\]<>~|]/g, "\\$&") : text;
  };
  const { call, facts } = input;
  const account = input.account;
  const lines = [
    heading(show(adsPlatformName(input.platform)), show(input.connection), locale),
    `${labels.action[locale]}${colon(locale)}${show(call.operation.summary)}`,
    ...money(facts, account?.currency ?? null, locale, show),
    facts.status.length
      ? `${labels.status[locale]}${colon(locale)}${facts.status.map(({ key, value }) => key === "status" ? show(value) : `${show(key)} ${show(value)}`).join(", ")}`
      : null,
    deliveryLine(call, locale),
    account ? `${labels.adAccount[locale]}${colon(locale)}${show(account.name ? `${account.name} (${account.id})` : account.id)}` : null,
    facts.schedule.length
      ? `${labels.schedule[locale]}${colon(locale)}${facts.schedule.map(({ key, value }) => `${show(key)} ${show(value)}`).join(", ")}${timeZoneNote(account?.timeZone ? show(account.timeZone) : null, locale)}`
      : null,
    ...cardFieldLines(facts.details.filter(({ key, value }) => key !== "adAccountId" || value !== account?.id), labels.details[locale], locale, show),
  ];
  const prompt = lines.filter(Boolean).join(web ? "\n\n" : "\n");
  if (!fits(prompt, channel)) throw new ReviewTooLong("The approval details exceed this chat's limit.");
  return prompt;
}

export function adsDisconnectPrompt(platform: string, connection: string, locale: Locale, channel = "waka-whatsapp") {
  const name = adsPlatformName(platform);
  const account = channel === "waka-web" ? connection.replace(/[\\\x60*_[\]<>~|]/g, "\\$&") : connection;
  if (locale === "zh") return `为团队断开 ${name} 连接「${account}」？\nWaka 将无法再访问它。已有的广告系列会继续在平台上运行。`;
  if (locale === "pt-BR") return `Desconectar a conexão "${account}" do ${name} da equipe?\nA Waka perde o acesso a ela. As campanhas continuam rodando na plataforma.`;
  if (locale === "de") return `${name}-Verbindung „${account}“ des Teams trennen?\nWaka verliert den Zugriff darauf. Kampagnen laufen auf der Plattform weiter.`;
  return `Disconnect the team's ${name} connection "${account}"?\nWaka loses access to it. Campaigns keep running on the platform.`;
}

const SIGN_IN_DM: Record<Locale, (platform: string, url: string) => string> = {
  en: (platform, url) => `[Connect ${platform} for the team](${url})\n\nBefore you approve access, check which ${platform} account this browser is signed in to: that is the one that gets connected. Everyone on the team can then use its ad accounts in Waka, which asks before every change.\n\nThe link works only for a short time, so don't forward it. When you're done, tell me in the chat where you asked.`,
  zh: (platform, url) => `[为团队连接 ${platform}](${url})\n\n授权前，请先看清这个浏览器当前登录的是哪个 ${platform} 账号：连上的就是它。连接后，团队里的每个人都可以在 Waka 里使用它的广告账户，每次改动前 Waka 都会先问。\n\n链接很快会失效，请不要转发。完成后，回到刚才的聊天里告诉我一声。`,
  "pt-BR": (platform, url) => `[Conectar ${platform} para a equipe](${url})\n\nAntes de autorizar, confira em qual conta do ${platform} este navegador está conectado: é essa que será vinculada. Depois disso, todos da equipe poderão usar as contas de anúncios dela na Waka, que pede confirmação antes de cada alteração.\n\nO link vale por pouco tempo, então não o encaminhe. Quando terminar, me avise na conversa em que você pediu.`,
  de: (platform, url) => `[${platform} für das Team verbinden](${url})\n\nPrüfen Sie vor der Freigabe, mit welchem ${platform}-Konto dieser Browser angemeldet ist: Genau dieses wird verbunden. Danach kann jeder im Team die zugehörigen Werbekonten in Waka verwenden. Vor jeder Änderung fragt Waka nach.\n\nDer Link gilt nur kurze Zeit, leiten Sie ihn also nicht weiter. Sagen Sie mir danach in dem Chat Bescheid, in dem Sie gefragt haben.`,
};

/** The private message that carries a sign-in link an admin asked for in a shared chat. */
export function adsSignInDm(platform: string, url: string, locale: Locale) {
  return SIGN_IN_DM[locale](adsPlatformName(platform), url.replace(/\(/g, "%28").replace(/\)/g, "%29"));
}
