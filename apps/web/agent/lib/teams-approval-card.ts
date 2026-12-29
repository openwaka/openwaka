import type { TeamsOutboundActivity } from "eve/channels/teams";

import { localizeApprovalOptionLabel } from "@waka/protocol/approval-copy";
import { splitDetails } from "@waka/protocol/approval-details";
import { batchCopy, batchRows, ROW_BREAK } from "@waka/protocol/batch-selection";
import { offeredAlwaysApprove } from "@waka/protocol/connector-always-approve";
import type { Locale } from "../../lib/locale";
import { SCRIPT_PROMPT_LIMITS, splitScript } from "@waka/protocol/script-approval";
import { browserLink } from "./browser-link";
import { recipientLabels } from "./connector-approval-copy";
import { teamsBudgetOffer, teamsPrompt } from "./teams-credits";

type Element = Record<string, unknown>;
type Style = { weight?: "Bolder"; size?: "Medium" | "Small"; isSubtle?: boolean; fontType?: "Monospace" };
type Row = { label?: string; lines: string[]; code?: boolean };

const PREVIEW_CHARS = 400;
const PREVIEW_LINES = 8;
const toggles = {
  en: ["Show full text", "Show less"], zh: ["展开全文", "收起"],
  "pt-BR": ["Mostrar texto completo", "Mostrar menos"], de: ["Ganzen Text anzeigen", "Weniger anzeigen"],
} satisfies Record<Locale, [string, string]>;

/** What a card of a goal says besides the request itself. Every answered question uses `given` or `sent`. */
export const goalCopy = {
  en: {
    approval: (goal: string) => `The goal ${goal} needs your approval.`, answer: (goal: string) => `The goal ${goal} needs your answer.`,
    view: "View goal", hint: "Type your answer", send: "Send answer", sent: "Answer sent.", given: "Answer: ",
    paused: "This goal is paused. Resume it on its page first.", ended: "This goal no longer waits for this.",
    long: "This script is too long to review here. Open the goal to read and approve it.",
  },
  zh: {
    approval: (goal: string) => `目标 ${goal} 需要你批准。`, answer: (goal: string) => `目标 ${goal} 需要你回答。`,
    view: "查看目标", hint: "输入你的回答", send: "发送回答", sent: "回答已发送。", given: "回答：",
    paused: "目标已暂停。请先在目标页面恢复。", ended: "这个目标已不再等待这项处理。",
    long: "脚本太长，无法在这里完整查看。请打开目标页面查看并批准。",
  },
  "pt-BR": {
    approval: (goal: string) => `A meta ${goal} precisa da sua aprovação.`, answer: (goal: string) => `A meta ${goal} precisa da sua resposta.`,
    view: "Ver meta", hint: "Digite sua resposta", send: "Enviar resposta", sent: "Resposta enviada.", given: "Resposta: ",
    paused: "Esta meta está pausada. Retome-a primeiro na página dela.", ended: "Esta meta não espera mais por isto.",
    long: "Este script é longo demais para revisar aqui. Abra a meta para ler e aprovar.",
  },
  de: {
    approval: (goal: string) => `Das Ziel ${goal} braucht deine Freigabe.`, answer: (goal: string) => `Das Ziel ${goal} braucht deine Antwort.`,
    view: "Ziel ansehen", hint: "Antwort eingeben", send: "Antwort senden", sent: "Antwort gesendet.", given: "Antwort: ",
    paused: "Dieses Ziel ist pausiert. Setze es zuerst auf seiner Seite fort.", ended: "Dieses Ziel wartet nicht mehr darauf.",
    long: "Dieses Skript ist zu lang, um es hier zu prüfen. Öffne das Ziel, um es zu lesen und freizugeben.",
  },
} satisfies Record<Locale, unknown>;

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

/** One message of a review that is too long for its card. */
export const detailsMessage = (text: string) => adaptiveCard({ body: rowBlocks({ lines: text.split("\n").map(spaced) }) });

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

/** Teams drops the spaces before a line and all but one inside it. In a script they are part of what the person approves. */
const spaced = (line: string) => line.replaceAll("\t", "    ").replace(/^ +| {2,}/g, spaces => "\u00a0".repeat(spaces.length));

function rowBlocks({ label, lines, code }: Row) {
  return lines.map((line, i) => ({
    ...runs(...(label && i === 0 ? [{ text: label + ": ", weight: "Bolder" as const }] : []),
      { text: (code ? spaced(line) : line) || "\u00a0", ...(code && { fontType: "Monospace" as const }) }),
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
  const always = offeredAlwaysApprove(prompt), script = splitScript(prompt);
  const [heading = "", ...lines] = (script?.text ?? prompt).split("\n").filter(line => line);
  const note = always && lines.pop();
  return [
    runs({ text: heading, weight: "Bolder", size: "Medium" }),
    ...promptRows(lines).flatMap((value, i) => row(value, "detail-" + i, locale)),
    ...(script ? row({ lines: script.source.split("\n"), code: true }, "script", locale) : []),
    ...(note ? [{ ...runs({ text: note, size: "Small", isSubtle: true }), separator: true }] : []),
  ];
}

const unescaped = (text: string) => text.replace(/\\([\\`*_[\]<>~|])/g, "$1");

function isEscaped(text: string, index: number) {
  let slashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i -= 1) slashes += 1;
  return slashes % 2 === 1;
}

/** Expand unescaped web `ROW_BREAK` tokens into lines before unescaping, keeping interior blank lines indented for `details()`. */
function decodeWebLine(line: string) {
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < line.length;) {
    const idx = line.indexOf(ROW_BREAK, i);
    if (idx === -1) break;
    if (!isEscaped(line, idx)) {
      parts.push(line.slice(start, idx));
      start = idx + ROW_BREAK.length;
      i = start;
    } else {
      i = idx + ROW_BREAK.length;
    }
  }
  parts.push(line.slice(start));
  if (parts.length === 1) return unescaped(parts[0]!);
  return parts.map((part, idx) => idx > 0 && part === "" ? "  " : unescaped(part)).join("\n");
}

function decodeWebText(text: string) {
  return text.split("\n").map(decodeWebLine).join("\n");
}

/** Web chat has no limit. In Teams nobody could read this script in full, so nobody can approve it there. */
const tooLong = (prompt: string) => !!splitScript(prompt) && prompt.length > SCRIPT_PROMPT_LIMITS["waka-teams"];

/** A prompt as people read it. One written for web chat escapes Markdown, except in a script, which is code. */
function shown(prompt: string, web: boolean) {
  const script = web && splitScript(prompt);
  return script ? decodeWebText(script.text) + (tooLong(prompt) ? "" : "\n" + script.block) : web ? decodeWebText(prompt) : prompt;
}

type Options = readonly { id: string; label: string }[];

/** The reviewed content and its choices. `data` identifies the card in every submission. `web`: the prompt was written for web chat. */
export function approvalCard(request: { prompt: string; options?: Options }, data: Record<string, string>, locale: Locale, web = false) {
  const { card: original } = splitDetails(request.prompt);
  const budget = teamsBudgetOffer(original);
  const card = teamsPrompt(original);
  const batch = batchRows(card);
  const always = offeredAlwaysApprove(card);
  const page = browserLink(card);
  const prompt = shown(page ? card.replace(page.markdown, page.label) : card, web);
  const copy = batch && batchCopy(batch.heading, locale);
  const choices = batch?.rows.map((row, i) => ({ title: web ? row.split(ROW_BREAK).map(unescaped).join("\n") : row, value: String(i + 1) }));
  const body: Element[] = batch && choices ? [runs({ text: shown(batch.heading, web), weight: "Bolder", size: "Medium" }), {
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

/** A question: its options, and a field for the person's own words. */
function questionCard({ prompt, options = [] }: { prompt: string; options?: Options }, data: Record<string, string>, locale: Locale) {
  const { hint, send } = goalCopy[locale];
  const page = browserLink(prompt);
  return {
    body: [...details(page ? prompt.replace(page.markdown, page.label) : prompt, locale),
      { type: "Input.Text", id: "answer", isMultiline: true, isRequired: true, placeholder: hint, errorMessage: hint }],
    actions: [
      ...linkAction(page ? { title: page.label, url: page.url } : undefined),
      // An option needs no words, so Teams must not ask for them.
      ...options.map(({ id, label }) => ({ type: "Action.Submit", title: label, associatedInputs: "none", data: { ...data, choice: id } })),
      { type: "Action.Submit", title: send, data },
    ],
  };
}

/** What a goal waits for, in its owner's private chat. An approval comes from the goal's web conversation. */
export function goalCard(goal: { title: string; url: string }, request: { kind?: string; prompt: string; options?: Options }, data: Record<string, string>, locale: Locale) {
  const approval = request.kind === "approval";
  const card = approval && tooLong(request.prompt)
    ? { body: [...details(shown(request.prompt, true), locale), { ...runs({ text: goalCopy[locale].long }), separator: true }], actions: [] }
    : approval ? approvalCard(request, data, locale, true) : questionCard(request, data, locale);
  const [before = "", after = ""] = goalCopy[locale][approval ? "approval" : "answer"]("\n").split("\n");
  return card && adaptiveCard({
    body: [runs({ text: before }, { text: goal.title, weight: "Bolder" }, { text: after }), ...card.body],
    actions: [...card.actions, ...linkAction({ title: goalCopy[locale].view, url: goal.url })],
  });
}

/** Keep what was reviewed readable after the decision. A batch omits its rows because some may be unselected. */
export function settledCard(full: string, outcome: string, locale: Locale, web = false) {
  const prompt = teamsPrompt(splitDetails(full).card);
  const batch = batchRows(prompt);
  const lines = prompt.split("\n");
  const page = browserLink(prompt);
  // The browser link is dead by now, so only what was asked stays.
  const reviewed = page ? prompt.slice(0, prompt.indexOf(page.markdown)).trim()
    : offeredAlwaysApprove(prompt) ? lines.slice(0, -1).join("\n") : prompt;
  return { body: [
    ...(batch ? [runs({ text: shown(batch.heading, web), weight: "Bolder", size: "Medium" })] : details(shown(reviewed, web), locale)),
    { ...runs({ text: outcome, weight: "Bolder" }), separator: true },
  ] };
}
