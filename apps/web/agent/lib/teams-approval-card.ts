import type { TeamsOutboundActivity } from "eve/channels/teams";

import { offeredBudget } from "@waka/protocol/aisa-choices";
import { localizeApprovalOptionLabel } from "@waka/protocol/approval-copy";
import { batchCopy, batchRows } from "@waka/protocol/batch-selection";
import { offeredAlwaysApprove } from "@waka/protocol/connector-always-approve";
import type { Locale } from "../../lib/locale";
import { browserLink } from "./browser-link";
import { recipientLabels } from "./connector-approval-copy";

type Element = Record<string, unknown>;
type Style = { weight?: "Bolder"; size?: "Medium" | "Small"; isSubtle?: boolean };
type Row = { label?: string; lines: string[] };

const PREVIEW_CHARS = 400;
const PREVIEW_LINES = 8;
const toggles = {
  en: ["Show full text", "Show less"], zh: ["展开全文", "收起"],
  "pt-BR": ["Mostrar texto completo", "Mostrar menos"], de: ["Ganzen Text anzeigen", "Weniger anzeigen"],
} satisfies Record<Locale, [string, string]>;

/** Teams rewrites a run that is only an ISO time and drops its offset, so such a value spans two runs. */
function pieces(text: string) {
  return /^\d{4}-\d{2}-\d{2}T\S+$/.test(text) ? [text.slice(0, 10), text.slice(10)] : [text];
}

// TextRun is literal. TextBlock and FactSet would render Markdown links from the reviewed content.
export function runs(...inlines: ({ text: string } & Style)[]) {
  return { type: "RichTextBlock", inlines: inlines.flatMap(run => pieces(run.text).map(text => ({ type: "TextRun", ...run, text }))) };
}

export function adaptiveCard(content: { body: object[]; actions?: object[] }): TeamsOutboundActivity {
  return { type: "message", attachments: [{ contentType: "application/vnd.microsoft.card.adaptive",
    content: { type: "AdaptiveCard", version: "1.5", ...JSON.parse(JSON.stringify(content)) } }] };
}

type CardLink = { title: string; url: string };
/** No button without a link: the card itself must still arrive. */
export const linkAction = (link?: CardLink) => link ? [{ type: "Action.OpenUrl", ...link }] : [];

/** Replaces a card that was answered or ended. A private one links back to where it came from. */
export function outcomeMessage(text: string, link?: CardLink): TeamsOutboundActivity {
  return link ? adaptiveCard({ body: [runs({ text })], actions: linkAction(link) }) : { type: "message", textFormat: "plain", text, attachments: [] };
}

/** Indented lines continue the value above them, so message text can never pose as a labelled field. */
function promptRows(lines: string[]) {
  const rows: Row[] = [];
  for (const line of lines) {
    const last = rows.at(-1);
    if (/^\s/.test(line) && last) {
      last.lines.push(line.trim());
      continue;
    }
    const match = /^([^:：\n]{1,40})(?:: |：)(.*)$/.exec(line);
    rows.push(match ? { label: match[1]!, lines: [match[2]!.trim()] } : { lines: [line] });
  }
  return rows;
}

function rowBlocks({ label, lines }: Row) {
  return lines.map((line, i) => ({
    ...runs(...(label && i === 0 ? [{ text: label + ": ", weight: "Bolder" as const }] : []), { text: line || "\u00a0" }),
    ...(i > 0 && { spacing: "None" }),
  }));
}

function preview(lines: string[]) {
  const short = lines.slice(0, PREVIEW_LINES);
  let left = PREVIEW_CHARS;
  const shown: string[] = [];
  for (const line of short) {
    const chars = Array.from(line);
    shown.push(chars.slice(0, left).join(""));
    left -= chars.length;
    if (left <= 0) break;
  }
  return shown.join("\n") === lines.join("\n") ? null : [...shown.slice(0, -1), shown.at(-1) + "…"];
}

function row(value: Row, id: string, locale: Locale): Element[] {
  // People decide by who receives it, so a long recipient list is never folded away.
  const short = value.label && recipientLabels.has(value.label) ? null : preview(value.lines);
  if (!short) return rowBlocks(value);
  const ids = [id, id + "-full", id + "-more", id + "-less"];
  const toggle = (key: string, title: string, isVisible: boolean) => ({
    type: "ActionSet", id: key, isVisible, actions: [{ type: "Action.ToggleVisibility", title, targetElements: ids }],
  });
  return [
    { type: "Container", id: ids[0], items: rowBlocks({ ...value, lines: short }) },
    { type: "Container", id: ids[1], isVisible: false, items: rowBlocks(value) },
    toggle(ids[2]!, toggles[locale][0], true),
    toggle(ids[3]!, toggles[locale][1], false),
  ];
}

function details(prompt: string, locale: Locale): Element[] {
  const always = offeredAlwaysApprove(prompt);
  const [heading = "", ...lines] = prompt.split("\n").filter(line => line);
  const note = always && lines.pop();
  return [
    runs({ text: heading, weight: "Bolder", size: "Medium" }),
    ...promptRows(lines).flatMap((value, i) => row(value, "detail-" + i, locale)),
    ...(note ? [{ ...runs({ text: note, size: "Small", isSubtle: true }), separator: true }] : []),
  ];
}

/** The reviewed content and its choices. `data` identifies the card in every submission. */
export function approvalCard(
  request: { prompt: string; options?: readonly { id: string; label: string }[] },
  data: Record<string, string>, locale: Locale,
) {
  const batch = batchRows(request.prompt);
  const budget = offeredBudget(request.prompt);
  const always = offeredAlwaysApprove(request.prompt);
  const page = browserLink(request.prompt);
  const prompt = page ? request.prompt.replace(page.markdown, page.label) : request.prompt;
  const copy = batch && batchCopy(batch.heading, locale);
  const choices = batch?.rows.map((title, i) => ({ title, value: String(i + 1) }));
  const body: Element[] = batch && choices ? [runs({ text: batch.heading, weight: "Bolder", size: "Medium" }), {
    type: "Input.ChoiceSet", id: "selection", isMultiSelect: true, style: "expanded", wrap: true,
    choices, value: choices.map(choice => choice.value).join(","),
  }] : details(prompt, locale);
  const actions: Element[] = page ? [{ type: "Action.OpenUrl", title: page.label, url: page.url }] : [];
  for (const option of request.options ?? []) {
    const submit = (title: string, extra?: Record<string, string>) =>
      actions.push({ type: "Action.Submit", title, data: { ...data, choice: option.id, ...extra } });
    submit(copy && option.id === "approve" ? copy.send :
      copy && option.id === "deny" ? copy.deny : localizeApprovalOptionLabel(option, locale));
    if (option.id !== "approve") continue;
    if (budget) submit(budget.label, { budget: String(budget.micros) });
    if (always) submit(always.label, { always: "true" });
  }
  return actions.length ? { body, actions } : undefined;
}

/** Keep what was reviewed readable after the decision. A batch omits its rows because some may be unselected. */
export function settledCard(prompt: string, outcome: string, locale: Locale) {
  const batch = batchRows(prompt);
  const lines = prompt.split("\n");
  const page = browserLink(prompt);
  // The browser link is dead by now, so only what was asked stays.
  const reviewed = page ? prompt.slice(0, prompt.indexOf(page.markdown)).trim()
    : offeredAlwaysApprove(prompt) ? lines.slice(0, -1).join("\n") : prompt;
  return { body: [
    ...(batch ? [runs({ text: batch.heading, weight: "Bolder", size: "Medium" })] : details(reviewed, locale)),
    { ...runs({ text: outcome, weight: "Bolder" }), separator: true },
  ] };
}
