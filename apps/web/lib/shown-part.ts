import { offeredAlwaysApprove } from "./connector-always-approve";
import { LOCALES, type Locale } from "./locale";

/** What a shortened Slack approval says about the missing part, and the button that opens all of it. */
const copy: Record<Locale, { text: string; rows: (shown: number, total: number) => string; view: string; viewRows: (total: number) => string }> = {
  en: {
    text: "Only the beginning is shown.", rows: (shown, total) => `First ${shown} of ${total} rows.`,
    view: "View all", viewRows: total => `View all (${total} rows)`,
  },
  zh: {
    text: "仅显示开头部分。", rows: (shown, total) => `显示前 ${shown} 行，共 ${total} 行。`,
    view: "查看全部", viewRows: total => `查看全部（${total} 行）`,
  },
  "pt-BR": {
    text: "Só o início aparece aqui.", rows: (shown, total) => `Primeiras ${shown} de ${total} linhas.`,
    view: "Ver tudo", viewRows: total => `Ver tudo (${total} linhas)`,
  },
  de: {
    text: "Nur der Anfang wird angezeigt.", rows: (shown, total) => `Erste ${shown} von ${total} Zeilen.`,
    view: "Alles ansehen", viewRows: total => `Alles ansehen (${total} Zeilen)`,
  },
};

export function shownPartLine(locale: Locale, rows?: { shown: number; total: number }) {
  return rows ? copy[locale].rows(rows.shown, rows.total) : copy[locale].text;
}

/** Only the last line counts, before an "Always approve" offer. Callers quote content that could end a prompt with it. */
export function shownPart(prompt: string) {
  const lines = prompt.split("\n");
  if (offeredAlwaysApprove(prompt)) lines.pop();
  const last = lines.at(-1) ?? "";
  const [shown = 0, total = 0] = (last.match(/\d+/g) ?? []).map(Number);
  for (const locale of LOCALES) {
    if (last === copy[locale].text) return { locale, label: copy[locale].view };
    if (last === copy[locale].rows(shown, total)) return { locale, label: copy[locale].viewRows(total), rows: true };
  }
  return null;
}

/** One table row on its own prompt line. The Slack card turns these lines into a table; elsewhere they read as text. */
const BAR = "│";
export const rowLine = (cells: string[]) => cells.map(cell => `${BAR} ${cell.replaceAll(BAR, "|") || "—"}`).join(" ");
export const rowCells = (line: string) => line.startsWith(`${BAR} `) ? line.slice(2).split(` ${BAR} `) : null;
