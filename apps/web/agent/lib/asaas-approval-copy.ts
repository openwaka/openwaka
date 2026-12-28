import { ReviewTooLong, SETTINGS_APPROVAL_HEADINGS } from "@waka/protocol/approval-copy";
import type { AsaasEnvironment } from "../../lib/asaas/client";
import { maskDocument } from "../../lib/asaas/document";
import { formatBrl } from "../../lib/asaas/money";
import { localeTag, type Locale } from "../../lib/locale";

type Words = Record<Locale, string>;

const labels = {
  account: { en: "Receiving account", zh: "收款账户", "pt-BR": "Conta que recebe", de: "Empfängerkonto" },
  asaas: { en: "Asaas account", zh: "Asaas 账户", "pt-BR": "Conta Asaas", de: "Asaas-Konto" },
  payer: { en: "Payer", zh: "付款人", "pt-BR": "Pagador", de: "Zahler" },
  amount: { en: "Amount", zh: "金额", "pt-BR": "Valor", de: "Betrag" },
  due: { en: "Due date", zh: "到期日", "pt-BR": "Vencimento", de: "Fälligkeit" },
  purpose: { en: "Purpose", zh: "用途", "pt-BR": "Finalidade", de: "Verwendungszweck" },
} satisfies Record<string, Words>;

const environments: Record<AsaasEnvironment, Words> = {
  sandbox: { en: "test environment, no real money", zh: "测试环境，不涉及真实资金", "pt-BR": "ambiente de testes, sem dinheiro real", de: "Testumgebung, kein echtes Geld" },
  production: { en: "real money", zh: "真实资金", "pt-BR": "dinheiro real", de: "echtes Geld" },
};

const notes = {
  payer: {
    en: "Asaas will not message this payer by itself.", zh: "Asaas 不会自动给这位付款人发消息。",
    "pt-BR": "O Asaas não enviará mensagens a este pagador por conta própria.", de: "Asaas schreibt diesem Zahler nicht von selbst.",
  },
  notifies: {
    en: "Asaas may message this payer about the charge by email, SMS or WhatsApp, and may bill you for it. You can turn this off for the payer in Asaas.",
    zh: "Asaas 可能会就这笔收款给付款人发邮件、短信或 WhatsApp，并可能向你收费。你可以在 Asaas 里为这位付款人关闭通知。",
    "pt-BR": "O Asaas pode avisar este pagador sobre a cobrança por e-mail, SMS ou WhatsApp e cobrar por isso. Você pode desativar os avisos deste pagador no Asaas.",
    de: "Asaas kann diesem Zahler per E-Mail, SMS oder WhatsApp dazu schreiben und Ihnen das berechnen. In Asaas können Sie das für diesen Zahler ausschalten.",
  },
  cancel: {
    en: "The payer can no longer pay it. This does not return any money.", zh: "取消后付款人无法再付这笔款。这不会退回任何款项。",
    "pt-BR": "O pagador não poderá mais pagá-la. Isso não devolve nenhum valor.", de: "Der Zahler kann sie danach nicht mehr bezahlen. Es wird kein Geld erstattet.",
  },
} satisfies Record<string, Words>;

const similar: Record<Locale, (count: number) => string> = {
  en: count => `Check first: this payer already has ${count} unpaid Pix ${count === 1 ? "charge" : "charges"} for the same amount.`,
  zh: count => `请先核对：这位付款人已有 ${count} 笔同样金额、尚未支付的 Pix 收款。`,
  "pt-BR": count => `Confira antes: este pagador já tem ${count} ${count === 1 ? "cobrança Pix não paga" : "cobranças Pix não pagas"} com o mesmo valor.`,
  de: count => `Bitte prüfen: Für diesen Zahler ${count === 1 ? "gibt es bereits 1 unbezahlte Pix-Zahlungsanforderung" : `gibt es bereits ${count} unbezahlte Pix-Zahlungsanforderungen`} über denselben Betrag.`,
};

export type AsaasCard = {
  account: { name: string; document: string | null };
  environment: AsaasEnvironment;
  payer: { name: string; document: string | null };
} & (
  | { kind: "payer" }
  | { kind: "charge"; cents: number; dueDate: string; purpose: string; similar: number; notifies: boolean }
  | { kind: "cancel"; amount: string; dueDate: string; purpose: string | null }
);

const limits: Record<string, number> = { "waka-web": Infinity, "waka-telegram": 3900, "waka-slack": 2800, "waka-whatsapp": 1024, "waka-imessage": 3000 };
const headings = { payer: "asaasPayer", charge: "pixCharge", cancel: "cancelPixCharge" } as const;

/** One line without control or direction characters. A name from outside cannot add a line that looks like Waka's. */
export const oneLine = (value: string) => value.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ").replace(/\s+/g, " ").trim();

function day(date: string, locale: Locale) {
  const at = new Date(date + "T00:00:00Z");
  return Number.isNaN(at.getTime()) ? date : new Intl.DateTimeFormat(localeTag(locale), { dateStyle: "long", timeZone: "UTC" }).format(at);
}

export function asaasPrompt(card: AsaasCard, locale: Locale, channel = "waka-whatsapp"): string {
  const web = channel === "waka-web";
  const show = (value: string) => web ? oneLine(value).replace(/[\\\x60*_[\]<>~|#]/g, "\\$&") : oneLine(value);
  // Quotes mark where text from outside begins and ends.
  const quote = (value: string) => `"${show(value.replaceAll('"', "'"))}"`;
  const line = (label: keyof typeof labels, value: string) => `${labels[label][locale]}${locale === "zh" ? "：" : ": "}${value}`;
  const person = ({ name, document }: { name: string; document: string | null }) =>
    [quote(name), show(maskDocument(document) ?? "")].filter(Boolean).join(", ");
  const lines = [
    SETTINGS_APPROVAL_HEADINGS[locale][headings[card.kind]],
    line(card.kind === "payer" ? "asaas" : "account", `${person(card.account)} (${environments[card.environment][locale]})`),
    line("payer", person(card.payer)),
  ];
  if (card.kind === "payer") lines.push(notes.payer[locale]);
  else {
    lines.push(line("amount", card.kind === "charge" ? formatBrl(card.cents, locale) : show(card.amount)), line("due", show(day(card.dueDate, locale))));
    if (card.purpose) lines.push(line("purpose", quote(card.purpose)));
    if (card.kind === "cancel") lines.push(notes.cancel[locale]);
    else {
      if (card.similar) lines.push(similar[locale](card.similar));
      if (card.notifies) lines.push(notes.notifies[locale]);
    }
  }
  const prompt = lines.join(web ? "\n\n" : "\n");
  const length = channel === "waka-slack" ? prompt.replace(/[<>&]/g, "xxxxx").length : prompt.length;
  if (length > (limits[channel] ?? 1024)) throw new ReviewTooLong("The approval details exceed this chat's limit.");
  return prompt;
}
