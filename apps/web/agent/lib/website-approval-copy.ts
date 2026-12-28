import type { Locale } from "../../lib/locale";
import type { FilledField } from "./page-elements";
import { settingsPrompt } from "./settings-approval-copy";

const COPY = {
  en: {
    target: "The website calls this", filled: "Filled in on the website:", hidden: "filled in, not shown", unnamed: "no name",
    button: "button", link: "link", field: "field", choice: "choice",
    more: (n: number) => n === 1 ? "1 more filled-in field is not listed here." : `${n} more filled-in fields are not listed here.`,
    cut: (n: number) => `(${n} more characters)`,
  },
  zh: {
    target: "网站上的名称", filled: "网站上已填写的内容：", hidden: "已填写，不显示", unnamed: "没有名称",
    button: "按钮", link: "链接", field: "输入框", choice: "选项",
    more: (n: number) => `还有 ${n} 个已填写的字段没有列在这里。`,
    cut: (n: number) => `（还有 ${n} 个字符）`,
  },
  "pt-BR": {
    target: "No site, isto se chama", filled: "Preenchido no site:", hidden: "preenchido, não exibido", unnamed: "sem nome",
    button: "botão", link: "link", field: "campo", choice: "opção",
    more: (n: number) => n === 1 ? "Mais 1 campo preenchido não aparece aqui." : `Mais ${n} campos preenchidos não aparecem aqui.`,
    cut: (n: number) => `(mais ${n} caracteres)`,
  },
  de: {
    target: "Auf der Website heißt das", filled: "Auf der Website ausgefüllt:", hidden: "ausgefüllt, nicht angezeigt", unnamed: "ohne Namen",
    button: "Schaltfläche", link: "Link", field: "Feld", choice: "Auswahl",
    more: (n: number) => n === 1 ? "1 weiteres ausgefülltes Feld ist hier nicht aufgeführt." : `${n} weitere ausgefüllte Felder sind hier nicht aufgeführt.`,
    cut: (n: number) => `(${n} weitere Zeichen)`,
  },
} satisfies Record<Locale, Record<string, unknown>>;

const ROLES: Record<string, "button" | "link" | "field" | "choice"> = {
  button: "button", link: "link", textbox: "field", searchbox: "field", combobox: "field", spinbutton: "field", slider: "field",
  checkbox: "choice", radio: "choice", switch: "choice", option: "choice", menuitem: "choice", tab: "choice",
};
const MAX_FIELDS = 20;

type Step = {
  site: string; description: string; entered: string[];
  target?: { role: string; name: string }; filled: FilledField[];
};

/**
 * The card for one website step: the site, Waka's description, what Waka enters, and then the website's own words, so a
 * description that does not fit them shows. What does not fit on the card is counted, never dropped silently.
 */
export function websitePrompt({ site, description, entered, target, filled }: Step, locale: Locale, channel: string) {
  const copy = COPY[locale];
  const named = ({ role, name }: { role: string; name: string }) => `${ROLES[role] ? copy[ROLES[role]] : role} "${name.trim() || copy.unnamed}"`;
  const prompt = (fields: number, chars: number) => settingsPrompt("website", [
    { to: site }, { to: description }, ...entered.map(item => ({ item })),
    ...(target ? [{ label: copy.target, to: named(target) }] : []),
    ...(filled.length ? [copy.filled] : []),
    ...filled.slice(0, fields).map(({ name, value }) => {
      const cut = value !== null && value.length > chars ? value.length - chars : 0;
      return { item: `${name.trim() || copy.unnamed}: ${value === null ? copy.hidden : cut ? `${value.slice(0, chars)}… ${copy.cut(cut)}` : value}` };
    }),
    ...(filled.length > fields ? [copy.more(filled.length - fields)] : []),
  ], locale, channel);
  let fields = Math.min(filled.length, MAX_FIELDS), chars = 2_000;
  for (;;) {
    try {
      return prompt(fields, chars);
    } catch (error) {
      if (chars > 100) chars = Math.floor(chars / 2);
      else if (fields > 0) fields -= 1;
      else throw error;
    }
  }
}
