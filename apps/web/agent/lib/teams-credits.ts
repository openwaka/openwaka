import { billingEnabled } from "@waka/db/credits";

import { budgetLabel, offeredBudget } from "../../lib/aisa-choices";
import { aisaCredits, aisaPrice, creditPricing } from "../../lib/aisa-price";
import { LOCALES, type Locale } from "../../lib/locale";

/**
 * Cards are written in credits, except for social posts. This is for those, and for cards from before that, which say US$
 * and can still be open or change later: Microsoft allows no prices in Teams apps on phones. It rewrites the lines that Waka itself wrote, matched whole.
 * What a person reviews, such as the text of a post, can name prices too and stays as it is.
 */
const PRICE = String.raw`(?:US\$\d+(?:\.\d+)?|\d+,\d+ US\$)`;
/** In these lines, @ stands for a price. */
const lines = (...patterns: string[]) => patterns.map(pattern => new RegExp("^" + pattern.split("@").join(PRICE) + "$"));

const ownLines: Record<Locale, RegExp[]> = {
  en: lines(
    String.raw`AIsa data budget: (?:up to )?@ per run(?: \(paid calls blocked\))?`,
    String.raw`AIsa data budget: default automatic limit \(up to @/run\)`,
    String.raw`Latest AIsa quote: ~?@(?: \(actual cost may be higher\))?`,
    String.raw`Price: (?:up to )?@, charged by AIsa (?:per platform once published|to remove the X post|when it succeeds)`,
  ),
  zh: lines(
    "AIsa 数据预算：每次(?:最多)? @(?:（禁止付费调用）)?",
    "AIsa 数据预算：默认自动上限（每次运行最多 @）",
    "本次询价：(?:约 )?@(?:（实扣可能更高）)?",
    "价格：(?:最多 )?@，由 AIsa (?:按平台在发布成功后|在删除 X 帖子时|在成功后)收取",
  ),
  "pt-BR": lines(
    String.raw`Orçamento de dados AIsa: (?:até )?@ por execução(?: \(chamadas pagas bloqueadas\))?`,
    String.raw`Orçamento de dados AIsa: limite automático padrão \(até @/execução\)`,
    String.raw`Cotação AIsa atual: ~?@(?: \(o custo real pode ser maior\))?`,
    "Preço: (?:até )?@, cobrado pela AIsa (?:por plataforma após a publicação|para remover a postagem do X|quando der certo)",
  ),
  de: lines(
    String.raw`AIsa-Datenbudget: (?:bis zu )?@ pro Ausführung(?: \(kostenpflichtige Aufrufe gesperrt\))?`,
    String.raw`AIsa-Datenbudget: automatisches Standardlimit \(bis zu @ pro Ausführung\)`,
    String.raw`Aktuelle AIsa-Kostenschätzung: (?:ca\. )?@(?: \(die tatsächlichen Kosten können höher sein\))?`,
    "Preis: (?:bis zu )?@, von AIsa (?:pro Plattform nach der Veröffentlichung|für das Entfernen des X-Beitrags|bei Erfolg) berechnet",
  ),
};

/** The heading of a card for paid lookups or their budget, and the line on what this conversation has used. */
const paidHeadings: Record<Locale, RegExp[]> = {
  en: lines(String.raw`Run (?:this paid request|\d+ paid requests) for an estimated @\?`, String.raw`Set a @ AIsa data budget for this conversation\?`),
  zh: lines(String.raw`执行 \d+ 项付费调用，预计花费 @？`, "为本对话设置 @ 的 AIsa 数据预算？"),
  "pt-BR": lines(String.raw`Executar (?:esta chamada paga|\d+ chamadas pagas) por cerca de @\?`, String.raw`Definir um orçamento de dados AIsa de @ para esta conversa\?`),
  de: lines(String.raw`(?:Diesen kostenpflichtigen Aufruf|\d+ kostenpflichtige Aufrufe) für voraussichtlich @ ausführen\?`, String.raw`Ein AIsa-Datenbudget von @ für diese Unterhaltung festlegen\?`),
};
const spentLines = lines("Conversation budget: @ / @ used", "本话题预算已用 @ / @", "Orçamento da conversa: @ / @ usados", "Budget der Unterhaltung: @ / @ verbraucht");
/** Each of several lookups ends in its price. The rest, and the whole row of a single lookup, says what it asks for. */
const pricedRow = new RegExp("^(• .* · )(" + PRICE + ")$");

function convert(line: string, locale: Locale) {
  const text = line.replace(new RegExp(PRICE, "g"), price => aisaPrice(Math.round(Number(price.replace(/US\$| /g, "").replace(",", ".")) * 1_000_000), locale));
  return text.replace(/^Set a (.+) AIsa data budget for/, "Set an AIsa data budget of $1 for");
}

/** What a card says in Teams. The original stays what is approved and what its terms are read from. */
export function teamsPrompt(prompt: string) {
  // Without billing there are no credits, and such a deployment has its own Teams app.
  if (!billingEnabled()) return prompt;
  const rows = prompt.split("\n");
  const paid = LOCALES.find(locale => paidHeadings[locale].some(heading => heading.test(rows[0]!)));
  const several = rows.filter(row => row.startsWith("• ")).length > 1;
  const offer = offeredBudget(prompt);
  return rows.map((row, i) => {
    if (offer && i === rows.length - 1) return convert(row, offer.locale);
    if (paid && (i === 0 || spentLines.some(line => line.test(row)))) return convert(row, paid);
    const priced = paid && several && pricedRow.exec(row);
    if (priced) return priced[1]! + convert(priced[2]!, paid);
    const locale = LOCALES.find(locale => ownLines[locale].some(line => line.test(row)));
    return locale ? convert(row, locale) : row;
  }).join("\n");
}

/** The button that approves up to a budget. */
export function teamsBudgetOffer(prompt: string) {
  const offer = offeredBudget(prompt);
  return offer && { ...offer, label: budgetLabel(offer.locale, offer.micros) };
}

/**
 * Makes the model speak of credits, like the cards, with the rate it needs to read a tool's US$ and to pass a budget on.
 * Microsoft allows no prices in Teams. Elsewhere people can ask what an amount is in US$.
 */
export function creditsGuidance(inTeams: boolean) {
  const pricing = creditPricing();
  if (!pricing) return;
  return [inTeams
    ? "In Microsoft Teams, give what Waka charges, such as AIsa prices, costs and budgets, only in credits, never in US$ or another currency, and never give the rate."
    : "Give what Waka charges, such as AIsa prices, costs and budgets, in credits, not in US$. Give US$ only when someone asks for it.",
  "Prices in the person's own content or in data you found stay as they are.",
  `Tools use US$: US$1 is ${aisaCredits(1_000_000, "en", pricing, false)} credits. Round credits up. When someone names a budget in credits, convert it to US$ for the tool${inTeams ? "" : " and round that down"}.`].join(" ");
}

/** A goal that was started in Teams works in web chat, so its model does not get the rules for Teams by itself. */
export function teamsGoalGuidance() {
  return ["This goal was started in Microsoft Teams. Its questions, waitingFor and result are shown there too, so the rules for Teams apply to them.",
    "Microsoft forbids payment requests there. Never ask anyone to pay, buy, top up or upgrade Waka, and never give Waka's prices or a link to Billing, pricing or checkout.",
    creditsGuidance(true)].filter(Boolean).join(" ");
}
