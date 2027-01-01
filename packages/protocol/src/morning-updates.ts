import type { Locale } from "./locale";

/**
 * The updates that a member can have every morning: what each needs, how Setall is asked for it, and how its report is read.
 * The native client and the web pages share this. Each names and draws them in its own way.
 */
export type MorningUpdate = {
  id: "sales" | "visitors" | "ads" | "shipped" | "signups" | "prices" | "emails" | "meetings";
  /** The services that know the number. Any one of them does, and without any Setall needs no tool. */
  services: string[];
  /** Offered only once one of the services is connected. */
  connected?: boolean;
  /** For one that comes once a week, the day: 1 is Monday. */
  weekday?: number;
};
export const MORNING_UPDATES: MorningUpdate[] = [
  // A shop needs an app of its own before it can connect here, so only a team that has done that sees this one.
  { id: "sales", services: ["shopify"], connected: true },
  { id: "visitors", services: ["google_analytics"] },
  { id: "ads", services: ["googleads"] },
  { id: "shipped", services: ["github"], weekday: 1 },
  { id: "signups", services: ["posthog"] },
  { id: "prices", services: [], weekday: 1 },
  { id: "emails", services: ["gmail", "outlook"] },
  { id: "meetings", services: ["googlecalendar", "outlook_calendar"] },
];
/** When one comes, until the member chooses another time. */
export const MORNING = "08:30";

const REQUESTS: Record<Locale, Record<MorningUpdate["id"], string>> = {
  en: {
    sales: "Look up yesterday's sales in {service}: the total, how many orders it came from and what they averaged, next to the same weekday a week before. Also check which products are about to sell out.",
    visitors: "Look up in {service} how many visitors our website had yesterday, next to the same weekday a week before. Also find where they came from and which pages they viewed most.",
    ads: "Look up in {service} what we spent on ads yesterday, next to the same weekday a week before. Also find what each result cost and which ad costs the most.",
    shipped: "Look up on {service} what our team finished last week, Monday to Sunday: how many changes were merged, next to the week before. Also name the most important ones with who made them, and what still waits for a review.",
    signups: "Look up in {service} how many people signed up yesterday, next to the same weekday a week before. Also find how many moved to a paid plan and which errors people ran into most.",
    prices: "Compare our prices with those of our closest competitors on their websites, with shipping included. If you do not know what we sell or who we compete with, ask me that first.",
    emails: "Read the emails I got in {service} since yesterday, without changing anything there. Count the ones that need my reply, and list those with who wrote and what they want from me.",
    meetings: "Look up today's meetings in {service}, without changing anything there. Count them, and for each one say when it starts, who is in it and what I should prepare.",
  },
  zh: {
    sales: "在 {service} 里查昨天的销售额：总额、订单数和平均每单金额，并和上周同一天比较。再看看哪些商品快卖完了。",
    visitors: "在 {service} 里查昨天有多少人访问我们的网站，并和上周同一天比较。再看看他们从哪里来、看得最多的是哪些页面。",
    ads: "在 {service} 里查昨天花了多少广告费，并和上周同一天比较。再看看每个转化花了多少钱、哪条广告最贵。",
    shipped: "在 {service} 上查我们团队上周（周一到周日）完成了什么：合并了多少个改动，并和前一周比较。再列出最重要的几个和是谁做的，以及还有什么在等审查。",
    signups: "在 {service} 里查昨天有多少人注册，并和上周同一天比较。再看看有多少人升级成付费用户、大家遇到最多的是什么报错。",
    prices: "去对手的网站上，把我们的价格和他们的比一比，要算上运费。如果你还不知道我们卖什么、对手是谁，先问我。",
    emails: "看看从昨天到现在我在 {service} 里收到的邮件，不要改动任何内容。数一数有几封要我回复，再列出是谁写的、想要我做什么。",
    meetings: "在 {service} 里看看今天有哪些会议，不要改动任何内容。数一数有几场，再说明每场几点开始、有谁参加、我要准备什么。",
  },
  "pt-BR": {
    sales: "Consulte as vendas de ontem no {service}: o total, o número de pedidos e o valor médio, comparados com o mesmo dia da semana anterior. Veja também quais produtos estão quase acabando.",
    visitors: "Consulte no {service} quantos visitantes nosso site teve ontem, comparados com o mesmo dia da semana anterior. Veja também de onde vieram e quais páginas mais viram.",
    ads: "Consulte no {service} quanto gastamos com anúncios ontem, comparado com o mesmo dia da semana anterior. Veja também quanto custou cada resultado e qual anúncio custa mais.",
    shipped: "Consulte no {service} o que nossa equipe concluiu na semana passada, de segunda a domingo: quantas mudanças entraram, comparadas com a semana anterior. Cite também as mais importantes, quem as fez e o que ainda espera revisão.",
    signups: "Consulte no {service} quantas pessoas se cadastraram ontem, comparadas com o mesmo dia da semana anterior. Veja também quantas passaram para um plano pago e quais erros mais apareceram.",
    prices: "Compare nossos preços com os dos concorrentes mais próximos nos sites deles, já com o frete. Se você não souber o que vendemos ou quem são os concorrentes, pergunte primeiro.",
    emails: "Leia os e-mails que recebi no {service} desde ontem, sem alterar nada. Conte os que precisam da minha resposta e liste quem escreveu e o que quer de mim.",
    meetings: "Consulte as reuniões de hoje no {service}, sem alterar nada. Conte quantas são e diga, para cada uma, a que horas começa, quem participa e o que devo preparar.",
  },
  de: {
    sales: "Sieh dir in {service} den Umsatz von gestern an: die Summe, die Zahl der Bestellungen und ihren Durchschnitt, verglichen mit demselben Wochentag der Vorwoche. Prüfe auch, welche Produkte bald ausverkauft sind.",
    visitors: "Sieh in {service} nach, wie viele Besucher unsere Website gestern hatte, verglichen mit demselben Wochentag der Vorwoche. Finde auch heraus, woher sie kamen und welche Seiten sie am meisten ansahen.",
    ads: "Sieh in {service} nach, was wir gestern für Werbung ausgegeben haben, verglichen mit demselben Wochentag der Vorwoche. Finde auch heraus, was jedes Ergebnis gekostet hat und welche Anzeige am teuersten ist.",
    shipped: "Sieh auf {service} nach, was unser Team letzte Woche von Montag bis Sonntag fertiggestellt hat: wie viele Änderungen übernommen wurden, verglichen mit der Woche davor. Nenne auch die wichtigsten, von wem sie sind und was noch auf eine Prüfung wartet.",
    signups: "Sieh in {service} nach, wie viele Personen sich gestern angemeldet haben, verglichen mit demselben Wochentag der Vorwoche. Finde auch heraus, wie viele in einen bezahlten Tarif gewechselt sind und welche Fehler am häufigsten auftraten.",
    prices: "Vergleiche unsere Preise mit denen der engsten Konkurrenz auf deren Websites, einschließlich Versand. Wenn du nicht weißt, was wir verkaufen oder wer unsere Konkurrenz ist, frag mich das zuerst.",
    emails: "Lies die E-Mails, die ich seit gestern in {service} bekommen habe, ohne dort etwas zu ändern. Zähle die, auf die ich antworten muss, und liste auf, wer geschrieben hat und was die Person von mir möchte.",
    meetings: "Sieh dir die heutigen Termine in {service} an, ohne dort etwas zu ändern. Zähle sie und nenne für jeden, wann er beginnt, wer dabei ist und was ich vorbereiten sollte.",
  },
};

/** The shape that `readReport` reads. */
const AS_REPORT: Record<Locale, string> = {
  en: [
    "Answer with the report and nothing else, in this order:",
    "1. A short line that leads up to the result, such as: Yesterday your site had",
    "2. The result alone as a level-1 heading of at most 32 characters, such as: # 2,140 visitors",
    "3. A short line that puts it in context, such as: 8% more than last Wednesday",
    "4. Only when there is a number for every day: a table with the date (YYYY-MM-DD) and the plain number, for the last eight days, the latest at the bottom.",
    "5. A bulleted list of two to four things worth knowing. Start each with the point in bold, then a short sentence about it.",
    "If you cannot get the data, say in one sentence what is missing and how I can fix it.",
  ].join("\n"),
  zh: [
    "只回复报告本身，按这个顺序写：",
    "1. 一句引出结果的短句，例如：昨天你的网站有",
    "2. 单独一行一级标题写结果，最多 32 个字符，例如：# 2,140 位访客",
    "3. 一句说明背景的短句，例如：比上周三多 8%",
    "4. 只有每天都有数字时才写：一个两列表格，日期（YYYY-MM-DD）和纯数字，最近八天，最新的在最下面。",
    "5. 一个无序列表，写两到四件值得知道的事。每条先用粗体写要点，再用一句短话说明。",
    "如果拿不到数据，用一句话说明缺什么、我该怎么解决。",
  ].join("\n"),
  "pt-BR": [
    "Responda só com o relatório, nesta ordem:",
    "1. Uma linha curta que leva ao resultado, por exemplo: Ontem seu site teve",
    "2. Só o resultado, como título de nível 1 com no máximo 32 caracteres, por exemplo: # 2.140 visitantes",
    "3. Uma linha curta de contexto, por exemplo: 8% a mais que na quarta passada",
    "4. Só quando houver um número para cada dia: uma tabela com a data (YYYY-MM-DD) e o número simples, dos últimos oito dias, com o mais recente embaixo.",
    "5. Uma lista com marcadores de duas a quatro coisas que vale saber. Comece cada uma com o ponto em negrito e siga com uma frase curta.",
    "Se não conseguir os dados, diga em uma frase o que falta e como posso resolver.",
  ].join("\n"),
  de: [
    "Antworte nur mit dem Bericht, in dieser Reihenfolge:",
    "1. Eine kurze Zeile, die zum Ergebnis führt, zum Beispiel: Gestern hatte Ihre Website",
    "2. Nur das Ergebnis als Überschrift der Ebene 1 mit höchstens 32 Zeichen, zum Beispiel: # 2.140 Besucher",
    "3. Eine kurze Zeile, die es einordnet, zum Beispiel: 8 % mehr als letzten Mittwoch",
    "4. Nur wenn es für jeden Tag eine Zahl gibt: eine Tabelle mit dem Datum (YYYY-MM-DD) und der reinen Zahl, für die letzten acht Tage, den neuesten Tag unten.",
    "5. Eine Aufzählung mit zwei bis vier wissenswerten Punkten. Beginne jeden mit dem Punkt in Fettschrift, danach ein kurzer Satz dazu.",
    "Wenn du die Daten nicht bekommst, sag in einem Satz, was fehlt und wie ich es beheben kann.",
  ].join("\n"),
};

/** The same for a chat app, which draws no charts. */
const AS_MESSAGE: Record<Locale, string> = {
  en: "Write it as one short chat message: the result first, then what puts it in context, then two or three things worth knowing as bullet points. No heading and no table. If you cannot get the data, say in one sentence what is missing.",
  zh: "写成一条简短的聊天消息：先写结果，再说明背景，最后用列表写两三件值得知道的事。不要标题，不要表格。如果拿不到数据，用一句话说明缺什么。",
  "pt-BR": "Escreva uma única mensagem curta de chat: primeiro o resultado, depois o contexto e, por fim, duas ou três coisas que vale saber, em tópicos. Sem título e sem tabela. Se não conseguir os dados, diga em uma frase o que falta.",
  de: "Schreib es als eine kurze Chat-Nachricht: zuerst das Ergebnis, dann die Einordnung, danach zwei oder drei wissenswerte Punkte als Aufzählung. Keine Überschrift und keine Tabelle. Wenn du die Daten nicht bekommst, sag in einem Satz, was fehlt.",
};

/** What Setall is asked to do for an update: a `report` for a page of ours to draw, or a `message` for a chat app. */
export const updateRequest = (id: MorningUpdate["id"], service: string, form: "report" | "message", locale: Locale) =>
  `${REQUESTS[locale][id].replace("{service}", service)}\n\n${(form === "report" ? AS_REPORT : AS_MESSAGE)[locale]}`;

/** Which update a task brings and from which service, read from what Setall is asked to do. Null for a task that asks for something else. */
export function updateOf(instruction: string): { id: MorningUpdate["id"]; service: string | null } | null {
  for (const requests of Object.values(REQUESTS)) {
    for (const { id } of MORNING_UPDATES) {
      const [before = "", after] = requests[id].split("{service}");
      if (!instruction.startsWith(before)) continue;
      if (after === undefined) return { id, service: null };
      const end = instruction.indexOf(after, before.length);
      if (end > before.length) return { id, service: instruction.slice(before.length, end) };
    }
  }
  return null;
}

/**
 * A report with one number at its head. `lead`, `headline` and `note` are plain text, and `rest` is the Markdown after them.
 * `days` are the numbers of its table, oldest first, and are empty when it had none.
 */
export type Report = { lead: string; headline: string; note: string; days: { day: string; value: number }[]; rest: string };

/** A longer heading is a title, and not a number. */
const HEADLINE_CHARS = 32;
const MIN_DAYS = 5;
/** A line that begins something other than a paragraph. */
const BLOCK = /^ {0,3}(?:#{1,6}(?:\s|$)|[-*+]\s|\d{1,9}[.)]\s|>|\||```|~~~)/;

/** One line of Markdown as plain text. */
export const plainText = (markdown: string) => markdown
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
  .replace(/(?<!\\)(?:\*+(?=\S)|(?<=\S)\*+|`+|~~)|(?<![\w\\])_+(?=\S)|(?<=\S)(?<!\\)_+(?!\w)/g, "")
  .replace(/&#x20;/g, " ").replace(/\\([!-/:-@[-`{-~])/g, "$1").trim();

/** The days of a table that has one number for each. */
function readDays(rows: string[]): Report["days"] {
  const days = rows.map((row) => row.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map(plainText))
    .map(([day = "", value = "", ...more]) => ({ day, value: value && !more.length ? Number(value.replace(/,/g, "")) : NaN }));
  return days.length >= MIN_DAYS && days.every(({ day, value }) => /^\d{4}-\d{2}-\d{2}$/.test(day) && value >= 0) ? days : [];
}

/** Null when a reply is not a report: Setall asks something first, or says why there is no number. */
export function readReport(markdown: string): Report | null {
  const lines = markdown.split(/\r?\n/);
  const skipBlank = () => { while (lines.length && !lines[0]!.trim()) lines.shift(); };
  const paragraph = () => {
    skipBlank();
    const own: string[] = [];
    while (lines[0]?.trim() && !BLOCK.test(lines[0])) own.push(lines.shift()!.trim());
    return plainText(own.join(" "));
  };
  const lead = paragraph();
  skipBlank();
  const headline = plainText(/^ {0,3}#\s+(.*?)(?:\s+#+)?\s*$/.exec(lines.shift() ?? "")?.[1] ?? "");
  if (!lead || !headline || headline.length > HEADLINE_CHARS) return null;
  const note = paragraph();
  let days: Report["days"] = [];
  const head = lines.findIndex((line, index) => /^\s*\|/.test(line) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[index + 1] ?? ""));
  if (head >= 0) {
    let end = head + 2;
    while (/^\s*\|/.test(lines[end] ?? "")) end++;
    days = readDays(lines.slice(head + 2, end));
    if (days.length) lines.splice(head, end - head);
  }
  return { lead, headline, note, days, rest: lines.join("\n").trim() };
}

const FIRST_MESSAGE: Record<Locale, { hello: (name: string) => string; foot: (when: string) => string }> = {
  en: { hello: (name) => `Hi${name && ` ${name}`}, here's your first update.`, foot: (when) => `${when}, only for you. To change that, reply here.` },
  zh: { hello: (name) => `${name && `${name}，`}这是你的第一份更新。`, foot: (when) => `${when}，只发给你。想改的话，直接在这里回复。` },
  "pt-BR": { hello: (name) => `Oi${name && `, ${name}`}. Aqui está a sua primeira atualização.`, foot: (when) => `${when}, só para você. Para mudar isso, responda aqui.` },
  de: { hello: (name) => `Hallo${name && ` ${name}`}, hier ist Ihr erstes Update.`, foot: (when) => `${when}, nur für Sie. Wenn Sie das ändern möchten, antworten Sie hier.` },
};
const escaped = (text: string) => text.replace(/[\\`*_~[\]<>]/g, "\\$&");

/** How long the message may be. */
export const FIRST_UPDATE_MAX = 4000;

/**
 * What Setall writes to the member in a chat app about a report they have just seen here. `when` says when the next ones come,
 * and `name` may be empty. A report too long for one message loses its last lines.
 */
export function firstUpdateMessage({ lead, headline, note, rest }: Report, { name, when, locale }: { name: string; when: string; locale: Locale }) {
  const { hello, foot } = FIRST_MESSAGE[locale];
  const lines = rest.slice(0, FIRST_UPDATE_MAX).split("\n");
  const message = () => [hello(escaped(name)), `**${escaped(`${lead} ${headline}`)}**`, escaped(note), lines.join("\n").trim(), foot(when)].filter(Boolean).join("\n\n");
  while (lines.length && message().length > FIRST_UPDATE_MAX) lines.pop();
  return message();
}
