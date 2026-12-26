import { aisaPrice, creditPricing } from "../../lib/aisa-price";
import { ReviewTooLong } from "../../lib/approval-copy";
import { localeTag, type Locale } from "../../lib/locale";
import { cardFieldLines, cardValue, type CardField } from "./approval-card-fields";
import { record } from "./tool-support";
import { socialCardFacts, type PostPlan, type PreparedSocialCall } from "./social-catalog";

type Words = Record<Locale, string>;

const PLATFORMS: Record<string, string> = {
  twitter: "X", x: "X", instagram: "Instagram", facebook: "Facebook", threads: "Threads", linkedin: "LinkedIn",
  tiktok: "TikTok", youtube: "YouTube", pinterest: "Pinterest", googlebusiness: "Google Business Profile",
  reddit: "Reddit", bluesky: "Bluesky", telegram: "Telegram", snapchat: "Snapchat",
};

export function socialPlatformName(platform: string) {
  return PLATFORMS[platform] ?? platform;
}

const labels = {
  action: { en: "Action", zh: "操作", "pt-BR": "Ação", de: "Aktion" },
  account: { en: "Account", zh: "账号", "pt-BR": "Conta", de: "Konto" },
  accounts: { en: "Accounts", zh: "账号", "pt-BR": "Contas", de: "Konten" },
  removed: { en: "Removed from this post", zh: "从这条帖子移除", "pt-BR": "Removidas desta postagem", de: "Aus diesem Beitrag entfernt" },
  text: { en: "Text", zh: "正文", "pt-BR": "Texto", de: "Text" },
  title: { en: "Title", zh: "标题", "pt-BR": "Título", de: "Titel" },
  post: { en: "Post", zh: "帖子", "pt-BR": "Postagem", de: "Beitrag" },
  media: { en: "Media", zh: "媒体", "pt-BR": "Mídia", de: "Medien" },
  when: { en: "When", zh: "时间", "pt-BR": "Quando", de: "Zeitpunkt" },
  price: { en: "Price", zh: "价格", "pt-BR": "Preço", de: "Preis" },
  details: { en: "Details", zh: "详情", "pt-BR": "Detalhes", de: "Details" },
} satisfies Record<string, Words>;

function on(label: keyof typeof labels, platform: string, locale: Locale) {
  if (locale === "zh") return `${platform} 上的${labels[label][locale]}`;
  if (locale === "pt-BR") return `${labels[label][locale]} no ${platform}`;
  if (locale === "de") return `${labels[label][locale]} auf ${platform}`;
  return `${labels[label][locale]} on ${platform}`;
}

function files(count: number, locale: Locale) {
  if (locale === "zh") return `${count} 个文件`;
  if (locale === "pt-BR") return `${count} ${count === 1 ? "arquivo" : "arquivos"}`;
  if (locale === "de") return `${count} ${count === 1 ? "Datei" : "Dateien"}`;
  return `${count} ${count === 1 ? "file" : "files"}`;
}

/** Every file with its link, so the member can open what goes out. */
function mediaText(items: unknown[], locale: Locale) {
  if (!items.length) return cardValue([], locale);
  const links = items.map((item) => {
    const { url, ...rest } = record(item) ?? { url: item };
    const other = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== null && value !== ""));
    const link = typeof url === "string" ? url : null;
    if (!Object.keys(other).length) return link ?? "?";
    return link ? `${link} (${cardValue(other, locale)})` : cardValue(other, locale);
  });
  return `${files(items.length, locale)}${colon(locale)}${links.length === 1 ? links[0] : links.map((link, index) => `${index + 1} ${link}`).join(", ")}`;
}

const TIME = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/i;

/** A time in words with its zone. With an offset it is a fixed moment, shown as the zone's own time when there is one. */
function socialTime(value: string, timezone: string | null, locale: Locale) {
  const match = value.trim().match(TIME);
  if (!match || (!match[3] && !timezone)) return timezone ? `${value} (${timezone})` : value;
  const [, minutes, seconds = "00", offset] = match;
  const format = (moment: Date, timeZone: string) =>
    new Intl.DateTimeFormat(localeTag(locale), { dateStyle: "full", timeStyle: seconds === "00" ? "short" : "medium", timeZone }).format(moment);
  try {
    if (offset && timezone) {
      const moment = new Date(`${minutes}:${seconds}${offset.toUpperCase()}`);
      const zoneOffset = new Intl.DateTimeFormat("en", { timeZone: timezone, timeZoneName: "longOffset" }).formatToParts(moment)
        .find((part) => part.type === "timeZoneName")?.value.replace("GMT", "UTC");
      return `${format(moment, timezone)} (${[timezone, zoneOffset].filter((part, index, all) => part && all.indexOf(part) === index).join(", ")})`;
    }
    const zone = timezone ?? (/^(?:Z|[+-]00:00)$/i.test(offset ?? "") ? "UTC" : `UTC${offset}`);
    return `${format(new Date(`${minutes}:${seconds}Z`), "UTC")} (${zone})`;
  } catch {
    return timezone ? `${value} (${timezone})` : value;
  }
}

const when = {
  now: { en: "now, as soon as you approve", zh: "批准后立即发布", "pt-BR": "agora, assim que você aprovar", de: "sofort nach der Freigabe" },
  draft: { en: "not scheduled, kept as a draft", zh: "不排期，保存为草稿", "pt-BR": "sem agendamento, fica como rascunho", de: "nicht geplant, bleibt ein Entwurf" },
  unset: { en: "no time set", zh: "未设置时间", "pt-BR": "sem horário definido", de: "keine Zeit festgelegt" },
} satisfies Record<string, Words>;

export type SocialPrice = { kind: "per_post" | "fixed" | "removal"; micros: number | null };

/** What a team with credits pays. The amount is AIsa's highest price, marked up and rounded up. */
const inCredits: Record<SocialPrice["kind"], Record<Locale, (price: string | null) => string>> = {
  per_post: {
    en: (price) => `${price ? `up to ${price}, ` : ""}taken from your team's credits per platform once published`,
    zh: (price) => `${price ? `最多 ${price}，` : ""}按平台在发布成功后从团队积分中扣除`,
    "pt-BR": (price) => `${price ? `até ${price}, ` : ""}descontado dos créditos da equipe por plataforma após a publicação`,
    de: (price) => `${price ? `bis zu ${price}, ` : ""}pro Plattform nach der Veröffentlichung vom Guthaben des Teams abgebucht`,
  },
  removal: {
    en: (price) => `${price ? `up to ${price}, ` : ""}taken from your team's credits to remove the X post`,
    zh: (price) => `${price ? `最多 ${price}，` : ""}删除 X 帖子时从团队积分中扣除`,
    "pt-BR": (price) => `${price ? `até ${price}, ` : ""}descontado dos créditos da equipe para remover a postagem do X`,
    de: (price) => `${price ? `bis zu ${price}, ` : ""}für das Entfernen des X-Beitrags vom Guthaben des Teams abgebucht`,
  },
  fixed: {
    en: (price) => `${price}, taken from your team's credits when it succeeds`,
    zh: (price) => `${price}，成功后从团队积分中扣除`,
    "pt-BR": (price) => `${price}, descontado dos créditos da equipe quando der certo`,
    de: (price) => `${price}, bei Erfolg vom Guthaben des Teams abgebucht`,
  },
};

function priceText(price: SocialPrice, locale: Locale) {
  const value = price.micros === null ? null : aisaPrice(price.micros, locale);
  if (creditPricing()) return inCredits[price.kind][locale](value);
  if (price.kind === "per_post") {
    if (locale === "zh") return value ? `最多 ${value}，由 AIsa 按平台在发布成功后收取` : "由 AIsa 按平台在发布成功后收取";
    if (locale === "pt-BR") return value ? `até ${value}, cobrado pela AIsa por plataforma após a publicação` : "cobrado pela AIsa por plataforma após a publicação";
    if (locale === "de") return value ? `bis zu ${value}, von AIsa pro Plattform nach der Veröffentlichung berechnet` : "von AIsa pro Plattform nach der Veröffentlichung berechnet";
    return value ? `up to ${value}, charged by AIsa per platform once published` : "charged by AIsa per platform once published";
  }
  if (price.kind === "removal") {
    if (locale === "zh") return value ? `最多 ${value}，由 AIsa 在删除 X 帖子时收取` : "AIsa 删除 X 帖子时会收费";
    if (locale === "pt-BR") return value ? `até ${value}, cobrado pela AIsa para remover a postagem do X` : "a AIsa cobra para remover a postagem do X";
    if (locale === "de") return value ? `bis zu ${value}, von AIsa für das Entfernen des X-Beitrags berechnet` : "AIsa berechnet das Entfernen des X-Beitrags";
    return value ? `up to ${value}, charged by AIsa to remove the X post` : "AIsa charges to remove the X post";
  }
  if (locale === "zh") return `${value}，由 AIsa 在成功后收取`;
  if (locale === "pt-BR") return `${value}, cobrado pela AIsa quando der certo`;
  if (locale === "de") return `${value}, von AIsa bei Erfolg berechnet`;
  return `${value}, charged by AIsa when it succeeds`;
}

const clearedLabels = { content: "text", title: "title", mediaItems: "media", platforms: "accounts" } as const;

type Heading = "publish" | "schedule" | "draft" | "updateDraft" | "updateScheduled" | "delete" | "change";

const headings: Record<Exclude<Heading, "change">, Words> = {
  publish: { en: "Publish this post now?", zh: "现在发布这条帖子？", "pt-BR": "Publicar esta postagem agora?", de: "Diesen Beitrag jetzt veröffentlichen?" },
  schedule: { en: "Schedule this post?", zh: "定时发布这条帖子？", "pt-BR": "Agendar esta postagem?", de: "Diesen Beitrag planen?" },
  draft: { en: "Save this post as a draft?", zh: "把这条帖子存为草稿？", "pt-BR": "Salvar esta postagem como rascunho?", de: "Diesen Beitrag als Entwurf speichern?" },
  updateDraft: { en: "Update this draft?", zh: "更新这份草稿？", "pt-BR": "Atualizar este rascunho?", de: "Diesen Entwurf aktualisieren?" },
  updateScheduled: { en: "Update this scheduled post?", zh: "更新这条定时帖子？", "pt-BR": "Atualizar esta postagem agendada?", de: "Diesen geplanten Beitrag aktualisieren?" },
  delete: { en: "Delete this post?", zh: "删除这条帖子？", "pt-BR": "Excluir esta postagem?", de: "Diesen Beitrag löschen?" },
};

function changeHeading(target: string, locale: Locale) {
  if (locale === "zh") return `在 ${target} 上执行这项更改？`;
  if (locale === "pt-BR") return `Executar esta alteração no ${target}?`;
  if (locale === "de") return `Diese Änderung in ${target} ausführen?`;
  return `Run this change on ${target}?`;
}

function colon(locale: Locale) {
  return locale === "zh" ? "：" : ": ";
}

const limits: Record<string, number> = { "waka-web": Infinity, "waka-telegram": 3900, "waka-slack": 2800, "waka-whatsapp": 1024, "waka-imessage": 3000 };

function fits(prompt: string, channel: string) {
  const length = channel === "waka-slack" ? prompt.replace(/[<>&]/g, "xxxxx").length : prompt.length;
  return length <= (limits[channel] ?? 1024);
}

export type CardAccount = { id: string; platform: string; name: string };

export type SocialPromptInput = {
  call: PreparedSocialCall;
  /** The accounts the call acts as, read back from the team's profile. */
  accounts: CardAccount[];
  /** Accounts an update takes off the stored post. */
  removed: CardAccount[];
  plan: PostPlan | null;
  /** The stored post's status, for an update. */
  postStatus: string | null;
  /** The team's posts the call names, read back. */
  posts: { id: string; text: string | null }[];
  price: SocialPrice | null;
  language: Locale;
};

function delivery(input: SocialPromptInput) {
  const planned = input.call.post?.delivery;
  if (planned) return planned;
  return input.postStatus === "scheduled" ? "schedule" : input.postStatus === "draft" || input.postStatus === "failed" ? "draft" : null;
}

function heading(input: SocialPromptInput, show: (value: string) => string): string {
  const post = input.call.post;
  const locale = input.language;
  const kind = delivery(input);
  let key: Heading = "change";
  if (post?.kind === "create") key = kind === "publish" ? "publish" : kind === "schedule" ? "schedule" : "draft";
  else if (post?.kind === "update") {
    key = kind === "publish" ? "publish" : kind === "schedule" ? (input.postStatus === "scheduled" ? "updateScheduled" : "schedule") : "updateDraft";
  } else if (post?.kind === "delete") key = "delete";
  if (key !== "change") return headings[key][locale];
  const [account] = input.accounts;
  return changeHeading(input.accounts.length === 1 ? `${show(socialPlatformName(account.platform))} (${show(account.name)})` : "AIsa Social", locale);
}

/** The approval card for one AIsa Social change. A card that cannot show the whole change in this chat is refused, never cut. */
export function socialApprovalPrompt(input: SocialPromptInput, channel = "waka-whatsapp") {
  const locale = input.language;
  const web = channel === "waka-web";
  const show = (value: string) => {
    const text = value.replace(/\s+/g, " ").trim();
    return web ? text.replace(/[\\\x60*_[\]<>~|]/g, "\\$&") : text;
  };
  const { call, plan } = input;
  const line = (label: string, value: string) => `${label}${colon(locale)}${value}`;
  const byId = new Map(input.accounts.map((account) => [account.id, account]));
  const accountName = (account: CardAccount) => [show(socialPlatformName(account.platform)), show(account.name)].filter(Boolean).join(" ");
  const targetPlatform = (target: { accountId: string | null; platform: string | null }) =>
    show(socialPlatformName((target.accountId && byId.get(target.accountId)?.platform) ?? target.platform ?? "?"));

  const post = call.post;
  const named = plan
    ? plan.targets.map((target) => (target.accountId && byId.get(target.accountId)) || null).filter((account): account is CardAccount => account !== null)
    : [];
  const shown = named.length ? named : input.accounts;
  const accounts = shown.length
    ? line(shown.length === 1 ? labels.account[locale] : labels.accounts[locale], [...new Set(shown.map(accountName))].join(", "))
    : null;
  const removed = input.removed.length ? line(labels.removed[locale], input.removed.map(accountName).join(", ")) : null;
  const action = !post || post.kind === "delete" || post.kind === "retry" ? line(labels.action[locale], show(call.operation.summary)) : null;
  const kind = delivery(input);
  const facts = post ? null : socialCardFacts(call);

  const quote = (value: string) => `"${show(value)}"`;
  const texts: string[] = [];
  if (facts) {
    texts.push(...input.posts.map((item) => line(labels.post[locale], item.text ? quote(item.text) : show(item.id))));
    texts.push(...facts.texts.map(({ key, value }) => line(key === "description" ? `${labels.text[locale]} (${key})` : labels.text[locale], quote(value))));
  } else if (plan) {
    if (plan.title) texts.push(line(labels.title[locale], quote(plan.title)));
    if (plan.text) texts.push(line(labels.text[locale], quote(plan.text)));
    else if (call.pathParams.postId) texts.push(line(labels.post[locale], show(call.pathParams.postId)));
    for (const key of plan.cleared) texts.push(line(labels[clearedLabels[key]][locale], cardValue(null, locale)));
    for (const target of plan.targets) {
      if (target.customText && target.text) texts.push(line(on("text", targetPlatform(target), locale), quote(target.text)));
      for (const extra of post?.kind === "delete" ? [] : target.extraTexts) texts.push(line(`${on("text", targetPlatform(target), locale)} (${show(extra.key)})`, quote(extra.value)));
    }
  }
  const media: string[] = [];
  const timing: string[] = [];
  const moments: CardField[] = [];
  if (plan && post?.kind !== "delete") {
    if (plan.media.length) media.push(line(labels.media[locale], show(mediaText(plan.media, locale))));
    for (const target of plan.targets) {
      if (target.customMedia) media.push(line(on("media", targetPlatform(target), locale), show(mediaText(target.customMedia, locale))));
    }
    const time = (value: string) => show(socialTime(value, plan.timezone, locale));
    if (kind === "publish") timing.push(line(labels.when[locale], when.now[locale]));
    else if (kind === "draft") timing.push(line(labels.when[locale], when.draft[locale]));
    else if (kind === "schedule") {
      timing.push(line(labels.when[locale], plan.scheduledFor ? time(plan.scheduledFor) : when.unset[locale]));
      for (const target of plan.targets) {
        if (target.scheduledFor && target.scheduledFor !== plan.scheduledFor) timing.push(line(on("when", targetPlatform(target), locale), time(target.scheduledFor)));
      }
    }
    // A time the request sets on a post that is not being scheduled, such as a draft that keeps one.
    if (kind !== "schedule") {
      if (typeof call.body?.scheduledFor === "string") moments.push({ key: "scheduledFor", value: socialTime(call.body.scheduledFor, plan.timezone, locale) });
      else if (typeof call.body?.timezone === "string") moments.push({ key: "timezone", value: call.body.timezone });
      if (call.body?.platforms) {
        for (const target of plan.targets) if (target.scheduledFor) moments.push({ key: `scheduledFor ${targetPlatform(target)}`, value: socialTime(target.scheduledFor, plan.timezone, locale) });
      }
    }
  }
  const price = input.price ? line(labels.price[locale], priceText(input.price, locale)) : null;
  const details = facts
    ? cardFieldLines(facts.details, labels.details[locale], locale, show)
    : plan && post?.kind !== "delete"
      ? [
        ...cardFieldLines([...moments, ...plan.other], labels.details[locale], locale, show),
        ...plan.targets.flatMap((target) => cardFieldLines(target.settings, on("details", targetPlatform(target), locale), locale, show)),
      ]
      : [];
  const prompt = [heading(input, show), action, accounts, removed, ...texts, ...media, ...timing, price, ...details].filter(Boolean).join(web ? "\n\n" : "\n");
  if (!fits(prompt, channel)) throw new ReviewTooLong("The approval details exceed this chat's limit.");
  return prompt;
}

export function socialDisconnectPrompt(platform: string, account: string, locale: Locale, channel = "waka-whatsapp") {
  const name = socialPlatformName(platform);
  const shown = channel === "waka-web" ? account.replace(/[\\\x60*_[\]<>~|]/g, "\\$&") : account;
  if (locale === "zh") return `为团队断开 ${name} 账号「${shown}」？\nWaka 将无法再使用它，也不能再用它发布新帖子。已发布的帖子会留在 ${name} 上。`;
  if (locale === "pt-BR") return `Desconectar a conta "${shown}" do ${name} da equipe?\nA Waka perde o acesso a ela, e ela não pode mais ser usada em novas postagens. As postagens publicadas continuam no ${name}.`;
  if (locale === "de") return `${name}-Konto „${shown}“ des Teams trennen?\nWaka verliert den Zugriff darauf, und es kann nicht mehr für neue Beiträge verwendet werden. Veröffentlichte Beiträge bleiben auf ${name}.`;
  return `Disconnect the team's ${name} account "${shown}"?\nWaka loses access to it, and it can no longer be used for new posts. Published posts stay on ${name}.`;
}
