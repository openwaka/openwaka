import { alwaysApproved, offeredAlwaysApprove } from "./connector-always-approve";
import { APPROVAL_COPY, inferApprovalLocale, isApprovalOptionPair, localizeApprovalOptionLabel } from "./approval-copy";
import { ROW_BREAK, webBatchCard } from "./batch-selection";
import { goalPlan, type GoalPlan } from "./goal-plan";
import { LOCALES, type Locale } from "./locale";

/**
 * The hidden first message the chat page sends when a member's web conversation is empty. The web channel
 * (agent/channels/web.ts) answers it once with Setall's self-introduction; the page and the history never show it.
 */
export const WEB_CHAT_INTRO = "[waka:intro]";

/** How long after a message the chat keeps saying Setall is working on it. A turn asks to continue after 25 minutes by default. */
export const MAX_REPLY_WAIT_MS = 30 * 60_000;

/**
 * The message a click on a card sends: which request, and the words on the button. The web channel answers that request by
 * its ID and ignores the words. The page never shows them as something the person wrote, and reads the choice from them after a reload.
 */
export function clickMessage(interactionId: string, label: string) {
  return `[waka:answer:${encodeURIComponent(interactionId)}] ${label}`;
}

export function parseClickMessage(text: string) {
  const match = /^\[waka:answer:([^\]\s]+)\] /.exec(text);
  return match && { interactionId: match[1]!, label: text.slice(match[0].length) };
}

/**
 * The request and option IDs behind a prompt's numbered options, in order, so a click can answer that exact request.
 * A comment's card is stored as `comment-card`. History shows it as `comment-waiting` while its run waits for the answer.
 */
export function promptAnswers(interactionId: string, optionIds: readonly string[], kind: "answers" | "comment-card" = "answers") {
  return `<!--waka-${kind}:${encodeURIComponent(JSON.stringify([interactionId, ...optionIds]))}-->`;
}

/**
 * Opens a question whose options say more than their name: a text for each, in their order. It is a paragraph of its own above
 * the question, where a page or client that does not know it shows nothing.
 */
export const choiceDetails = (texts: readonly string[]) => `<!--waka-choices:${encodeURIComponent(JSON.stringify(texts))}-->`;
const CHOICE_DETAILS = /<!--waka-choices:([^>]*)-->\s*/;
function readChoiceDetails(body: string, count: number): string[] {
  try {
    const texts: unknown = JSON.parse(decodeURIComponent(CHOICE_DETAILS.exec(body)?.[1] ?? "[]"));
    return Array.isArray(texts) && texts.length === count && texts.every(text => typeof text === "string") ? texts : [];
  } catch {
    return [];
  }
}

const PROMPT_ANSWERS = /\n\s*<!--waka-(answers|comment-card|comment-waiting):([^>]*)-->$/;
const COMMENT_CARD = /<!--waka-comment-card:([^>]*)-->$/;

/** True for the card of a request in a file comment, as stored. */
export const isCommentCard = (text: string) => COMMENT_CARD.test(text);

/** Prompts whose exact text the page needs after a reload. */
export const isVerbatim = (text: string) => text.startsWith("<!--waka-batch:") || text.startsWith("<!--waka-aisa:") || text.startsWith("<!--waka-goal:") || isCommentCard(text);

/** A comment's card for the page. It is open exactly while its run waits, whatever is written in the chat after it. */
export function commentCardForPage(text: string, waiting: (interactionId: string) => boolean) {
  const [interactionId] = isCommentCard(text) ? readPromptAnswers(text) : [];
  return interactionId && waiting(interactionId) ? text.replace(COMMENT_CARD, "<!--waka-comment-waiting:$1-->") : text;
}

/** A reply without that marker, for a prompt shown as plain text. */
export const withoutPromptAnswers = (text: string) => text.trimEnd().replace(PROMPT_ANSWERS, "").trimEnd();

/** What a prompt's marker names. The model can write a marker too, so anything unexpected counts as none. */
export function readPromptAnswers(text: string): string[] {
  try {
    const ids: unknown = JSON.parse(decodeURIComponent(PROMPT_ANSWERS.exec(text)?.[2] ?? "[]"));
    return Array.isArray(ids) && ids.every(id => typeof id === "string") ? ids : [];
  } catch {
    return [];
  }
}

/**
 * Hidden markers around streamed text (agent/channels/web.ts replyText). Each text part opens with narrationStart. Eve
 * reports whether a part is narration (what Setall writes before it calls a tool) or reply only once the part is
 * complete, so a narration part is then closed with narrationEnd and the page drops it (withoutNarration), as
 * history, which keeps the reply only, does.
 */
export function narrationStart(partId: string) {
  return `<!--waka-text:${encodeURIComponent(partId)}-->`;
}

export function narrationEnd(partId: string) {
  return `<!--waka-narration:${encodeURIComponent(partId)}-->`;
}

/** Ends a streamed reply while the cloud browser works. The page links to that browser until more text follows. */
export function browserMarker(sessionId: string) {
  return `\n\n<!--waka-browser:${encodeURIComponent(sessionId)}-->`;
}

/** Opens the card that starts a goal. The page reads the plan from the card's own lines (goalPlan). */
export const goalPlanMarker = (card: string) => `<!--waka-goal:${card}-->`;
const GOAL_PLAN = /<!--waka-goal:[\w-]+\.([\w-]+)--> *\n/;

/** Opens the message that holds a skill waiting for this admin. The page shows the live draft in its place. */
export const skillReviewMarker = (submissionId: string) => `<!--waka-skill-review:${submissionId}-->`;
export const skillReviewId = (text: string) => /^<!--waka-skill-review:([\w-]+)-->/.exec(text.trimStart())?.[1];

/** The AIsa product a shared team account belongs to. */
export type AccountKind = "ads" | "social";

/** Opens the message that tells an admin about an ad or social account someone connected. The page adds the Disconnect button. */
export const connectedAccountMarker = (kind: AccountKind, id: string) => `<!--waka-connected-account:${kind}:${id}-->`;
export function connectedAccountOf(text: string): { kind: AccountKind; id: string } | undefined {
  const [, kind, id] = /^<!--waka-connected-account:(ads|social):(\w+)-->/.exec(text.trimStart()) ?? [];
  return id ? { kind: kind as AccountKind, id } : undefined;
}

/** A member who asked to open a Doc. */
export type DocAccessRequest = { docId: string; memberId: string };
const DOC_ACCESS = /^\s*<!--waka-doc-access(?::([\w-]+):([\w-]+))?-->\s*/;

/** Opens the card of a request to open a Doc, or without one the message that tells the requester they can. */
export const docAccessMarker = (request?: DocAccessRequest) => `<!--waka-doc-access${request ? `:${request.docId}:${request.memberId}` : ""}-->`;

/** A message about access to a Doc without its marker, and the request if it is a card. Null for any other message. */
export function docAccessMessage(text: string): { body: string; request?: DocAccessRequest } | null {
  const found = DOC_ACCESS.exec(text);
  if (!found) return null;
  const [marker, docId, memberId] = found;
  return { body: text.slice(marker.length), ...(docId && memberId && { request: { docId, memberId } }) };
}

/** A card or note that Setall puts into the chat by itself, not as a reply. It does not count as the start of a conversation. */
export const isPostedCard = (text: string) => skillReviewId(text) !== undefined || connectedAccountOf(text) !== undefined || docAccessMessage(text) !== null;

/** The session of the browser that works right now, from a reply as it streams. */
export const workingBrowser = (text: string) => /<!--waka-browser:([^>]*)-->$/.exec(text)?.[1];

const BROWSER = /\n\n<!--waka-browser:[^>]*-->/g;
const NARRATION_END = /<!--waka-narration:([^>]*?)-->/g;
const TEXT_START = /<!--waka-text:[^>]*?-->(?:\n\n)?/g;

/** A rejected send can return automatically only if it cannot displace a newer draft. */
export function canRestoreDraft(text: string, attachments: number, skipped: number) {
  return !text && attachments === 0 && skipped === 0;
}

/** A 409 can precede delivery consumption. Never retry an uncertain transport outcome. */
export async function stopWebSend(messageId: string, isCurrent: () => boolean, send = fetch, conversation?: string) {
  const url = `/eve/v1/web?${new URLSearchParams({ messageId, ...(conversation && { conversation }) })}`;
  for (const delay of [0, 150, 300, 500, 750, 1000]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    if (!isCurrent()) return false;
    const response = await send(url, { method: "DELETE" });
    if (response.ok) return true;
    if (response.status !== 409) throw new Error(String(response.status));
  }
  throw new Error("Stop unavailable");
}

/**
 * The run a message is about to continue, or null when this member cannot continue it. After any other error the run is
 * still attached, only without its title: the server checks it again when the message arrives.
 */
export async function loadContinuedRun(orgId: string, runId: string, signal: AbortSignal, request = fetch): Promise<{ title?: string; continuedAt?: string | null } | null> {
  try {
    const response = await request(`/api/orgs/${encodeURIComponent(orgId)}/runs/${encodeURIComponent(runId)}`, { cache: "no-store", signal });
    if (response.status === 404) return null;
    if (response.ok) return await response.json() as { title?: string; continuedAt?: string | null };
  } catch { /* As for any other error. */ }
  return {};
}

/** Keep comments in ordinary text separate from the markers emitted by the web channel.
 * Inserting before the last dash also works when a stream splits the opener across chunks. */
export function webLiteral(text: string, previous = "") {
  const prefix = previous.slice(-3);
  return (prefix + text).replaceAll("<!--", "<!- -").slice(prefix.length);
}

/** A script must display exactly as written. Only decode our marked fence after parsing the card. */
export function webScriptBlock(block: string) {
  if (!block.includes("<!--")) return block;
  return block.replace("python\n", "python quoted-comments\n").replaceAll("&", "&amp;").replaceAll("<!--", "&lt;!--");
}

function displayScript(intro: string) {
  // withScript chooses a fence longer than any run in the source. Read the closing
  // fence first so nested Markdown examples stay literal, including their entities.
  const fence = intro.slice(intro.lastIndexOf("\n") + 1);
  if (!/^`{3,}$/.test(fence)) return intro;
  const open = fence + "python quoted-comments\n";
  const start = intro.lastIndexOf(open);
  if (start < 0 || (start > 0 && intro[start - 1] !== "\n")) return intro;
  const block = intro.slice(start + open.length).replaceAll("&lt;!--", "<!--").replaceAll("&amp;", "&");
  return intro.slice(0, start) + fence + "python\n" + block;
}

// Historical approvals can contain literal markers inside the script. Pair the final
// fence with its opener, ignoring Python examples in earlier progress updates.
function approvalScriptStart(text: string) {
  if (!PROMPT_ANSWERS.test(text)) return -1;
  const close = Array.from(text.matchAll(/^(`{3,})\r?$/gm)).at(-1);
  if (!close || /<!--waka-(?:text|narration|browser):/.test(text.slice(close.index + close[0].length))) return -1;
  const opener = close[1] + "python";
  const start = text.lastIndexOf(opener, close.index);
  if (start < 0 || (start > 0 && text[start - 1] !== "\n")) return -1;
  return /^(?: quoted-comments)?\r?\n/.test(text.slice(start + opener.length)) ? start : -1;
}

/** A streamed reply without its narration parts and markers. Text without markers comes back unchanged. */
export function withoutNarration(streamed: string): string {
  const script = approvalScriptStart(streamed);
  const tail = script < 0 ? "" : streamed.slice(script);
  const text = (script < 0 ? streamed : streamed.slice(0, script)).replace(BROWSER, "");
  if (!text.includes("<!--waka-text:")) return text + tail;
  let out = text;
  for (const [end, id] of text.matchAll(NARRATION_END)) {
    const at = out.indexOf(end);
    let start = out.lastIndexOf(`<!--waka-text:${id}-->`, at);
    if (start === -1) start = at;
    // Take the blank line that separated the part from the one before, so the reply keeps single blank lines.
    if (out.slice(start - 2, start) === "\n\n") start -= 2;
    out = out.slice(0, start) + out.slice(at + end.length);
  }
  return [out.replace(TEXT_START, "").trim(), tail].filter(Boolean).join("\n\n");
}

/** Matches a durable assistant reply to the browser message that requested it. */
export function webReplyPrefix(messageId: string) {
  return `reply:${encodeURIComponent(messageId)}:`;
}

/**
 * The line above an automation's result in web chat and in a Slack DM, in the member's language, whatever started the
 * run. It also keeps text in a script's output from becoming buttons. The chat page finds it again with scheduledReply.
 */
export const AUTOMATION_HEADING = {
  en: (title: string) => `Automation “${title}”`,
  zh: (title: string) => `自动任务「${title}」`,
  "pt-BR": (title: string) => `Automação “${title}”`,
  de: (title: string) => `Automatisierung „${title}“`,
} as const;

/** What comes before and after the title in headings saved before scheduled tasks and event handlers had one name. */
const EARLIER_HEADINGS = [
  ["Scheduled task “", "”"], ["定时任务「", "」"], ["Tarefa agendada “", "”"], ["Geplante Aufgabe „", "“"],
  ["Event handler “", "”"], ["事件处理器「", "」"], ["Resposta a evento “", "”"], ["Ereignisaktion „", "“"],
] as const;

/** Above what Setall writes in web chat about a request in a file comment. */
export const COMMENT_HEADING = {
  en: (file: string) => `Comment in “${file}”`,
  zh: (file: string) => `「${file}」里的评论`,
  "pt-BR": (file: string) => `Comentário em “${file}”`,
  de: (file: string) => `Kommentar in „${file}“`,
} as const;

/** A history reply split into its automation or comment heading and the reply under it; null for any other reply. */
export function scheduledReply(text: string): { heading: string; body: string } | null {
  const end = text.indexOf("\n");
  const line = end === -1 ? text : text.slice(0, end);
  const headings = [...Object.values(AUTOMATION_HEADING), ...Object.values(COMMENT_HEADING)].map((heading) => heading("\0").split("\0"));
  const scheduled = [...headings, ...EARLIER_HEADINGS].some(([before, after]) =>
    line.length > before.length + after.length && line.startsWith(before) && line.endsWith(after));
  if (!scheduled) return null;
  // The heading went through markdown, which escapes punctuation in the title.
  return { heading: line.replace(/\\([!-/:-@[-`{-~])/g, "$1"), body: end === -1 ? "" : text.slice(end + 1).trimStart() };
}

const SKILL_NAME_MAX = 64;
// Only installed plugin commands may carry the optional prefix. Still require an exact catalog match.
const SKILL_NAME_PATTERN = /^(?:(?!.*(?:__|--.*--))[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?--)?[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type SkillCommandParts = {
  /** Leading slash token, e.g. `"/ad-library-spy"`. */
  command: string;
  /** Matched skill name without the leading slash, e.g. `"ad-library-spy"`. */
  name: string;
  /** Remaining message text including any whitespace right after the command. */
  rest: string;
};

/**
 * Split a chat message into a leading `/<skill>` command and the remaining text when `<skill>` is one of the
 * team's available skill names. Matches the agent's dispatch rule (`agent/lib/skill-command.ts`): message start only,
 * exact lowercase name, bounded by whitespace or end-of-string.
 */
export function splitLeadingSkillCommand(
  text: string,
  knownSkills: ReadonlySet<string> | readonly string[],
): SkillCommandParts | null {
  const match = /^\/([^\s]+)(?=\s|$)/.exec(text);
  if (!match) return null;
  const name = match[1]!;
  if (name.length > SKILL_NAME_MAX || !SKILL_NAME_PATTERN.test(name)) return null;
  const known = "has" in knownSkills ? knownSkills.has(name) : knownSkills.includes(name);
  if (!known) return null;
  const command = match[0];
  return { command, name, rest: text.slice(command.length) };
}

type ChatPromptOptionTone = "primary" | "recommended" | "default";

export type ChatPromptOption = {
  /** 1-based option index as rendered in the numbered list. */
  index: number;
  /** Option label shown on the button. */
  label: string;
  /** What choosing it means, in one sentence. */
  description?: string;
  /** What a click answers. Missing on prompts written before cards carried their IDs: a click then sends the label. */
  answer?: { interactionId: string; optionId: string };
  always?: { alwaysApprove: string };
  budget?: { budgetInteraction: string; budgetMicros: string };
  batch?: { interactionId: string; selection: string; preview: string };
  /** The credit cap on a goal's plan card when the person changed it. */
  goalCap?: string;
  /** Visual emphasis for known confirmation pairs or recommended choices. */
  tone: ChatPromptOptionTone;
};

export type ChatPromptParts = {
  /** Whether this prompt is an approval confirmation (rendered as a card) or a general choice question. */
  kind: "approval" | "choice";
  /** Prompt markdown preceding the numbered option list. */
  body: string;
  /** Clickable choices parsed from the trailing numbered list. */
  options: ChatPromptOption[];
  /** The option a message already chose on a scheduled card. */
  settledLabel?: string;
  /** What the card starts, when it starts a goal. */
  goal?: GoalPlan;
  /** Set on the card of a request in a file comment. Only a click answers it. */
  comment?: "waiting" | "closed";
};

export type ApprovalCardContent = {
  /** Optional assistant narration preceding the approval prompt block. */
  intro: string;
  /** Main approval question or heading (first non-empty line of the approval block). */
  heading: string;
  /** Remaining detail lines inside the approval block, unescaped for plain-text display. */
  details: string[];
};

const MAX_PROMPT_OPTIONS = 5;
const MAX_OPTION_LABEL_LENGTH = 100;
const NUMBERED_OPTION_LINE = /^(\d+)\.\s+(.+)$/;
const FENCE_LINE = /^\s*(`{3,}|~{3,})/;
/** The button of a budget in whole US$, from before cards named it in credits. */
const OLD_BUDGET = /^(?:Approve up to US|本话题 |Aprovar até US|Bis US)\$([1-9]\d*)(?: 内放行| freigeben)?$/;
const QUESTION_ENDING = /[?？]["'”’）)\]]*$/;
const RECOMMENDED_MARKER = /(?:\((?:recommended|recomendado|推荐)\)|（(?:推荐|recommended)）)\s*$/i;
const DISALLOWED_OPTION_MARKDOWN = /\]\(|`{3}|~~|\*\*|__|^#+\s/;

function isEscaped(text: string, index: number) {
  let slashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i -= 1) slashes += 1;
  return slashes % 2 === 1;
}

function splitRowBreaks(line: string) {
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
  return parts;
}

function stripAutolinks(value: string) {
  return value
    .replace(/<((?:https?:\/\/|mailto:)[^\s<>]+|[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)>/gi, (match, inner: string, offset: number) =>
      isEscaped(value, offset) ? match : inner,
    )
    .replace(/(?<!!)\[(www\.[^[\]\s]+)\]\(http:\/\/\1\)/g, (match, inner: string, offset: number, source: string) =>
      isEscaped(source, offset) ? match : inner,
    );
}

function unescapeMarkdownPunctuation(value: string) {
  return value.replace(/\\([!-/:-@[-`{-~])/g, "$1");
}

function stripMarkdownHardBreak(line: string) {
  if (/ {2,}$/.test(line)) return line.replace(/ {2,}$/, "").trimEnd();
  return (isEscaped(line, line.length) ? line.slice(0, -1) : line).trimEnd();
}

function decodeApprovalCardLine(line: string) {
  return splitRowBreaks(stripMarkdownHardBreak(line))
    .map((part) => unescapeMarkdownPunctuation(stripAutolinks(part)))
    .join("\n");
}

/**
 * Split an approval prompt body into optional leading narration (`intro`), card `heading`, and stacked `details`.
 * Single-newline and hard-break (`  \n` / `\\\n`) lines stay together inside the card block, while earlier
 * paragraphs separated by a blank line (`\n\n`) render above the card as normal assistant prose.
 */
export function parseApprovalCardContent(body: string): ApprovalCardContent {
  const normalized = body.replace(/\r\n/g, "\n").trim();
  // The card has no blank lines. Keep the intro as it is: it can hold a script whose indentation matters.
  const split = normalized.lastIndexOf("\n\n");
  const cardBlock = normalized.slice(split + 1).trim();
  const intro = split === -1 ? "" : normalized.slice(0, split).trim();
  const lines = cardBlock
    .split("\n")
    .map((line) => decodeApprovalCardLine(line))
    .filter((line) => line.trim().length > 0);
  const [first = decodeApprovalCardLine(cardBlock), ...details] = lines;
  return { intro: displayScript(intro), heading: first.trim(), details };
}

/** Keep live and reloaded continuation prompts in the same numbered format as other binary approvals. */
export function usageLimitText(options: readonly { id: string; label: string }[], locale: Locale, prompt = APPROVAL_COPY[locale].usageLimitPrompt) {
  return [
    prompt,
    ...options.map((option, i) => `${i + 1}. ${localizeApprovalOptionLabel(option, locale, "budget")}`),
  ].join("\n");
}

function isConfirmationPair(labels: readonly string[]): boolean {
  return isApprovalOptionPair(labels);
}

/**
 * Parse a trailing "prompt + numbered options" block from an assistant reply (the format `agent/channels/web.ts`
 * emits for Eve approvals, usage-limit prompts, and questions because `@chat-adapter/web` has no interactive card
 * protocol). Returns null for ordinary prose numbered lists, fenced code blocks, or non-trailing lists.
 */
export function parseChatPromptOptions(text: string): ChatPromptParts | null {
  const marked = text.replace(/\r\n/g, "\n").trimEnd();
  const normalized = marked.replace(PROMPT_ANSWERS, "").trimEnd();
  if (!normalized) return null;
  const [interactionId, ...optionIds] = readPromptAnswers(marked);
  const written = interactionId && PROMPT_ANSWERS.exec(marked)![1];
  const comment = written === "comment-waiting" ? "waiting" : written === "comment-card" ? "closed" : undefined;

  const lines = normalized.split("\n");
  // Track which lines sit inside fenced code blocks so code examples never become buttons.
  const insideFence = new Array<boolean>(lines.length).fill(false);
  let activeFence: { char: string; length: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const fence = FENCE_LINE.exec(lines[i]!);
    if (activeFence) {
      insideFence[i] = true;
      if (
        fence &&
        fence[1]![0] === activeFence.char &&
        fence[1]!.length >= activeFence.length &&
        lines[i]!.trim().length === fence[1]!.length
      ) {
        activeFence = null;
      }
    } else if (fence) {
      insideFence[i] = true;
      activeFence = { char: fence[1]![0]!, length: fence[1]!.length };
    }
  }
  if (insideFence[lines.length - 1]) return null;

  const reversed: { index: number; label: string }[] = [];
  let splitAt = lines.length;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (insideFence[i]) break;
    const match = NUMBERED_OPTION_LINE.exec(lines[i]!);
    if (!match) break;
    const index = Number(match[1]);
    const rawLabel = match[2]!.trim();
    if (!Number.isInteger(index) || !rawLabel || DISALLOWED_OPTION_MARKDOWN.test(rawLabel)) return null;
    const label = unescapeMarkdownPunctuation(rawLabel);
    if (!label || label.length > MAX_OPTION_LABEL_LENGTH) return null;
    reversed.push({ index, label });
    splitAt = i;
  }

  if (reversed.length < 2 || reversed.length > MAX_PROMPT_OPTIONS) return null;
  const items = reversed.reverse();
  if (items.some((item, i) => item.index !== i + 1)) return null;

  let bodyEnd = splitAt;
  while (bodyEnd > 0 && lines[bodyEnd - 1]!.trim() === "") bodyEnd--;
  if (bodyEnd === 0) return null;

  const body = lines.slice(0, bodyEnd).join("\n").trimEnd();
  if (!body) return null;

  const labels = items.map((item) => item.label);
  // A scheduled card someone answered by message repeats the chosen option's ID at the end.
  const chosen = interactionId?.startsWith("run-") && optionIds.length === items.length + 1 ? optionIds.pop() : undefined;
  const settledLabel = chosen && items[optionIds.indexOf(chosen)]?.label;
  const answer = (i: number) => interactionId && optionIds.length === items.length ? { answer: { interactionId, optionId: optionIds[i]! } } : null;
  // The page does not know what a credit is worth, so the marker names the amount. Cards from before that have US$ in the text.
  const marker = /<!--waka-aisa:([\w-]+\.[\w-]+)(?:=([1-9]\d*))?--> *\n/.exec(body);
  const dollars = marker && !marker[2] ? OLD_BUDGET.exec(labels[1] ?? "")?.[1] : undefined;
  const micros = marker?.[2] ?? (dollars && body.endsWith(` · US$${dollars}`) ? dollars + "000000" : undefined);
  const budget = marker && micros && labels.length === 3 && isConfirmationPair([labels[0]!, labels[2]!])
    ? { budgetInteraction: marker[1]!, budgetMicros: micros } : null;
  const alwaysMarker = /<!--waka-always:([\w-]+\.[\w-]+)--> *\n/.exec(body);
  const always = alwaysMarker && labels.length === 3 && labels[1] === offeredAlwaysApprove(body)?.label && isConfirmationPair([labels[0]!, labels[2]!])
    ? { alwaysApprove: alwaysMarker[1]! } : null;
  const goalMarker = GOAL_PLAN.exec(body);
  const plan = goalMarker && goalMarker[1] === interactionId && isConfirmationPair(labels) && goalPlan(body.slice(goalMarker.index + goalMarker[0].length));
  if (budget || always || comment || interactionId?.startsWith("run-") || isConfirmationPair(labels)) {
    return {
      kind: "approval",
      ...(settledLabel && { settledLabel }),
      ...(comment && { comment }),
      ...(plan && { goal: plan }),
      body: goalMarker ? body.replace(goalMarker[0], "") : budget ? body.replace(marker![0], "") : always ? body.replace(alwaysMarker![0], "") : body,
      options: items.map((item, i) => ({
        index: item.index,
        label: item.label,
        tone: i === 0 ? "primary" : "default",
        ...answer(i),
        ...(budget && i === 1 && { budget }),
        ...(always && i === 1 && { always }),
      })),
    };
  }

  if (insideFence[bodyEnd - 1]) return null;

  let paragraphStart = bodyEnd - 1;
  while (paragraphStart > 0 && lines[paragraphStart - 1]!.trim() !== "") paragraphStart--;
  const lastParagraph = lines.slice(paragraphStart, bodyEnd).join("\n").trim();
  // Its marker says that Setall is asking. Without one, only the text can.
  const asksQuestion = !!answer(0) || QUESTION_ENDING.test(lastParagraph);
  const hasRecommended = items.some((item) => RECOMMENDED_MARKER.test(item.label));
  if (!asksQuestion && !hasRecommended) return null;

  const described = readChoiceDetails(body, items.length);
  return {
    kind: "choice",
    body: body.replace(CHOICE_DETAILS, ""),
    options: items.map((item, i) => ({
      index: item.index,
      label: item.label,
      ...(described[i] && { description: described[i] }),
      ...answer(i),
      tone: RECOMMENDED_MARKER.test(item.label) ? "recommended" : "default",
    })),
  };
}

/** Match a typed user reply (option number or label) against parsed prompt options. */
export function matchTypedPromptOption(text: string, options: readonly ChatPromptOption[]): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  const byLabel = options.find((option) => option.label.toLowerCase() === lower);
  if (byLabel) return byLabel.label;
  if (/^\d+$/.test(trimmed)) {
    const byIndex = options.find((option) => String(option.index) === trimmed);
    if (byIndex) return byIndex.label;
  }
  return null;
}

/** Whether this text picks an option of the open prompt, read as Eve reads it: "1." and "01" are numbers too. */
export function answersPrompt(text: string, options: readonly ChatPromptOption[]): boolean {
  const reply = text.trim().toLowerCase();
  return options.some(({ index, label, answer }) => label.toLowerCase() === reply || answer?.optionId.toLowerCase() === reply || index === Number(reply));
}

export type PromptHistoryEntry = {
  /** Option label clicked by the user, or null if shown without a button click. */
  selectedLabel: string | null;
};

export type ResolvedMessagePrompt = {
  superseded?: boolean;
  prompt: ChatPromptParts;
  /** True once clicked or once the conversation moves past this message. */
  disabled: boolean;
  /** Option label chosen by button click or matching typed follow-up reply, if any. */
  selectedLabel: string | null;
  /** Still open, but the page cannot send an answer until the current reply ends. */
  paused?: boolean;
  /** Shows what it asks and nothing to decide it with. */
  readOnly?: boolean;
  /** The name of whoever decides it, if not the reader. */
  owner?: string;
};

/** The request that words written under a prompt answer, as the server names it. A batch card carries it only in its own marker. */
export function promptInteraction({ body, options }: ChatPromptParts) {
  const batch = webBatchCard(body)?.id;
  return options[0]?.answer?.interactionId ?? batch?.slice(batch.indexOf(".") + 1);
}

/** Setall reads anyone in a goal's conversation at once while a question is open there. Approvals are the owner's. */
export const asksEveryone = ({ text }: { text: string }) => parseChatPromptOptions(text)?.kind === "choice";

/** `aside`: written by a colleague who cannot answer what is open, so it leaves that as it is. */
type PromptMessage = { superseded?: boolean; role: string; text: string; aside?: boolean };

/** Finds what colleagues wrote under something that is not theirs to answer. */
export function withAsides<T extends { id: string; text: string; colleague: boolean }>(messages: readonly T[]): (T & { aside: boolean })[] {
  let before: T | undefined;
  return messages.map((message) => {
    if (!message.colleague) before = message;
    return { ...message, aside: message.colleague && !(before && asksEveryone(before)) };
  });
}

/** A result or card that Setall posts in the chat without being asked there. */
export const arrivesOnItsOwn = (text: string) => scheduledReply(text) !== null || isPostedCard(text);

/**
 * The last message of the conversation itself, which an open prompt waits under. A result or card that arrives on its own
 * does not move the conversation on, nor does a click on a scheduled run's or a comment's card with the reply to it.
 */
export function conversationEnd(messages: readonly PromptMessage[]) {
  const answersOwnCard = (at: number) => {
    const click = messages[at]?.role === "user" ? parseClickMessage(messages[at].text) : null;
    return click !== null && (click.interactionId.startsWith("run-") || messages.some(({ role, text }) => role === "assistant" &&
      /<!--waka-comment-(?:card|waiting):/.test(text) && encodeURIComponent(readPromptAnswers(text)[0] ?? "") === click.interactionId));
  };
  return messages.findLastIndex((message, at) => !message.aside && !(message.role === "assistant"
    ? arrivesOnItsOwn(message.text) || answersOwnCard(at - 1) : answersOwnCard(at)));
}

/**
 * Resolve clickable prompt buttons or settled approval cards for a visible message in web chat.
 * Only the latest assistant message while idle (`!busy && !waiting`) is interactive. A scheduled run's card and a
 * comment's card wait for their own answer, so they stay open under later messages.
 * Binary approval cards remain rendered in their settled state even after history refresh or page reload
 * (inferring the outcome from the following user reply) so they never collapse back into a raw numbered list;
 * a choice someone clicked keeps its buttons too. Typed choices keep session-only locking while older loaded history
 * stays markdown.
 */
export function resolveChatMessagePrompt(input: {
  messages: readonly (PromptMessage & { id: string })[];
  index: number;
  busy: boolean;
  waiting: boolean;
  promptHistory: Readonly<Record<string, PromptHistoryEntry>>;
}): ResolvedMessagePrompt | null {
  const { messages, index, busy, waiting, promptHistory } = input;
  const message = messages[index];
  if (!message || message.role !== "assistant") return null;
  const headed = scheduledReply(message.text);
  const prompt = parseChatPromptOptions(headed?.body ?? message.text);
  if (!prompt || (headed && !prompt.comment)) return null;

  const record = promptHistory[message.id];
  const later = messages.slice(index + 1);
  const card = promptInteraction(prompt);
  // A click Eve never got can come before the one that counted.
  const clicked = card && later.map((candidate) => candidate.role === "user" ? parseClickMessage(candidate.text) : null)
    .findLast((click) => click?.interactionId === encodeURIComponent(card));
  const ownAnswer = prompt.comment === "waiting" || card?.startsWith("run-");
  const isOpen = (ownAnswer ? !clicked : !prompt.comment && index >= conversationEnd(messages)) && !prompt.settledLabel && !record?.selectedLabel;
  const isAwaiting = isOpen && !busy && !waiting;
  const paused = isOpen && !isAwaiting && (ownAnswer || later.length > 0);
  if (!isAwaiting && !record && !paused && !prompt.comment) {
    // Keep settled approval cards and clicked choices rendered after history refresh / reload, but never flash a
    // settled card on the last message while it is still streaming or waiting.
    if (!later.length || (prompt.kind !== "approval" && !clicked)) return null;
  }

  const next = later.find((candidate) => !candidate.aside && (candidate.role === "user" || !arrivesOnItsOwn(candidate.text)));
  const inferredSelected = isOpen || record?.selectedLabel ? null
    : prompt.settledLabel ? prompt.settledLabel
    : clicked ? clicked.label
      : next?.role === "user" && !prompt.comment ? matchTypedPromptOption(next.text, prompt.options) : null;

  return {
    prompt,
    disabled: !isAwaiting,
    ...(message.superseded && { superseded: true }),
    selectedLabel: isAwaiting ? null : (record?.selectedLabel ?? inferredSelected),
    ...(paused && { paused }),
  };
}

/** The language of an approval card: its Approve button's, else that of its text. */
export function approvalCardLocale(options: readonly ChatPromptOption[], text: string): Locale {
  const first = options[0]?.label.trim().toLowerCase();
  return LOCALES.find((locale) => APPROVAL_COPY[locale].approve.toLowerCase() === first) ?? inferApprovalLocale(text);
}

/** How an approval card that no longer waits ended, and the words for it in the card's language. */
export function settledApproval(options: readonly ChatPromptOption[], selectedLabel: string | null, text: string) {
  const locale = approvalCardLocale(options, text);
  const copy = APPROVAL_COPY[locale];
  const chosen = options.filter((option) => option.label === selectedLabel);
  const scheduled = options[0]?.answer?.interactionId.startsWith("run-");
  // The middle button of an automation's step approves it as well.
  const outcome = chosen.some((option) => option.index === 1 || option.budget || option.always || (scheduled && option !== options.at(-1))) ? "approved" as const
    : selectedLabel === options.at(-1)?.label ? "declined" as const : "expired" as const;
  const stops = scheduled || options.at(-1)?.label.trim().toLowerCase() === copy.stop.toLowerCase();
  const label = scheduled && selectedLabel ? selectedLabel
    : outcome === "approved" ? chosen.some((option) => option.always) ? alwaysApproved(locale) : copy.approved
      : outcome === "declined" ? stops ? copy.stopped : copy.denied : copy.expired;
  return { outcome, label };
}

type OriginConstructor = {
  from(value: URL | string): { isSameOrigin(other: unknown): boolean };
};

const SYNTHETIC_ORIGIN = "https://same-origin.invalid";

/** The page's origin in a browser. The native client shares this file, and has no `window`. */
export const pageOrigin = () => (globalThis as { window?: { location?: { origin?: string } } }).window?.location?.origin || undefined;

function compareSameOrigin(resolved: URL, base: URL): boolean {
  const OriginApi = (globalThis as { Origin?: OriginConstructor }).Origin;
  if (OriginApi && typeof OriginApi.from === "function") {
    try {
      return OriginApi.from(resolved).isSameOrigin(OriginApi.from(base));
    } catch {
      return false;
    }
  }
  return resolved.origin !== "null" && resolved.origin === base.origin;
}

/**
 * Whether a link href points to the current site's exact origin (including relative paths such as `/billing` or
 * `/api/orgs/.../files/...`), rejecting external origins, protocol-relative URLs, scheme mismatches, and non-HTTP(S)
 * schemes. Uses the `Origin` API when available with a `URL` origin comparison fallback.
 */
export function isSameOriginUrl(href: string, currentOrigin?: string): boolean {
  const trimmed = href.trim();
  if (!trimmed || trimmed === "streamdown:incomplete-link") return false;

  const browserOrigin = currentOrigin ?? pageOrigin();

  if (!browserOrigin) {
    // Without a runtime origin (SSR/Node), only strictly relative path/fragment URLs can be verified same-origin.
    if (!trimmed.startsWith("/") && !trimmed.startsWith("#")) return false;
    try {
      const base = new URL(SYNTHETIC_ORIGIN);
      const resolved = new URL(trimmed, base);
      return (resolved.protocol === "http:" || resolved.protocol === "https:") && compareSameOrigin(resolved, base);
    } catch {
      return false;
    }
  }

  try {
    const base = new URL(browserOrigin);
    if (base.protocol !== "http:" && base.protocol !== "https:") return false;
    const resolved = new URL(trimmed, base);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return false;
    return compareSameOrigin(resolved, base);
  } catch {
    return false;
  }
}

/** The path of a chat sign-in link (`/connect/<token>`, see lib/connect-link.ts). */
const CONNECT_LINK_PATH = /^\/connect\/[A-Za-z0-9_-]+$/;
const SIGN_IN_LINK_LINE = /^\[((?:\\.|[^\\\]\n])+)\]\((\S+)\)$/;
const SIGN_IN_SETTLED_MARKER = /\n<!--waka-sign-in-settled:(\{[^\n]*\})-->$/;

/** The ID of a service in the connector catalog. */
export const SERVICE_ID_RE = /^[a-z0-9][a-z0-9_]{0,63}$/;

export type ChatSignInEnding = "connected" | "cancelled" | "expired" | "failed";

export type ChatSignInSettled = {
  ending: ChatSignInEnding;
  account?: string;
  scope?: "personal" | "team";
  /** The connector to try again, for a sign-in that ended without an account. */
  service?: string;
};

function parseChatSignInSettled(raw: string): ChatSignInSettled | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const ending = parsed.ending;
    if (ending !== "connected" && ending !== "cancelled" && ending !== "expired" && ending !== "failed") return null;
    const account = typeof parsed.account === "string" && parsed.account.trim() ? parsed.account.trim() : undefined;
    const scope = parsed.scope === "personal" || parsed.scope === "team" ? parsed.scope : undefined;
    const service = typeof parsed.service === "string" && SERVICE_ID_RE.test(parsed.service) ? parsed.service : undefined;
    return { ending, ...(account ? { account } : {}), ...(scope ? { scope } : {}), ...(service ? { service } : {}) };
  } catch {
    return null;
  }
}

/**
 * How the web channel writes a connect request: its instructions, then one line linking the service's name to the
 * sign-in page. The chat page finds that line again with parseChatSignIn and shows it as a card.
 */
export function chatSignInMarkdown(instructions: string, service: string, url: string): string {
  const label = service.replace(/[\\[\]]/g, "\\$&");
  return [instructions.trim(), `[${label}](${url})`].filter(Boolean).join("\n\n");
}

/** Mark a stored web chat sign-in card as settled so history renders its final state instead of an active button. */
export function chatSignInSettledMarkdown(markdown: string, settled: ChatSignInSettled): string {
  const clean = markdown.replace(/\r\n/g, "\n").trimEnd().replace(SIGN_IN_SETTLED_MARKER, "");
  return `${clean}\n<!--waka-sign-in-settled:${JSON.stringify(settled)}-->`;
}

export type ChatSignIn = {
  /** The instructions shown above the card. */
  body: string;
  /** The service's display name. */
  service: string;
  /** The sign-in page. */
  url: string;
  /** Settled state once the sign-in finished, cancelled, expired, or failed; null while still open. */
  settled: ChatSignInSettled | null;
};

/**
 * A reply that ends with a chat sign-in link (plus an optional settled marker), split into its text, link, and state;
 * null for any other reply. Only a link to this site becomes a card: a card hides the domain and skips the external-link prompt.
 */
export function parseChatSignIn(text: string, currentOrigin?: string): ChatSignIn | null {
  let normalized = text.replace(/\r\n/g, "\n").trimEnd();
  let settled: ChatSignInSettled | null = null;
  const settledMatch = SIGN_IN_SETTLED_MARKER.exec(normalized);
  if (settledMatch) {
    settled = parseChatSignInSettled(settledMatch[1]!);
    normalized = normalized.slice(0, settledMatch.index).trimEnd();
  }
  const start = normalized.lastIndexOf("\n") + 1;
  const match = SIGN_IN_LINK_LINE.exec(normalized.slice(start));
  if (!match) return null;
  let url: URL;
  try {
    url = new URL(match[2]!);
  } catch {
    return null;
  }
  if (!["https:", "http:"].includes(url.protocol) || !CONNECT_LINK_PATH.test(url.pathname) || url.search || url.hash) return null;
  if (!isSameOriginUrl(url.toString(), currentOrigin)) return null;
  const service = unescapeMarkdownPunctuation(match[1]!).trim();
  if (!service) return null;
  return { body: normalized.slice(0, start).trimEnd(), service, url: url.toString(), settled };
}

/**
 * Whether the person answers this reply on another page: a sign-in, or a step in the cloud browser. What Setall does next
 * then reaches the chat through its history, not as a stream.
 */
export function answeredElsewhere(text: string, currentOrigin?: string): boolean {
  const signIn = parseChatSignIn(text, currentOrigin);
  if (signIn) return !signIn.settled;
  return /\]\([^)\s]+\/browser\/[^)\s]+\)/.test(text) && parseChatPromptOptions(text) !== null;
}

/** Whether Setall still has something to say after this reply. It also does once the sign-in is settled. */
export function continuesElsewhere(text: string, currentOrigin?: string): boolean {
  return parseChatSignIn(text, currentOrigin) !== null || answeredElsewhere(text, currentOrigin);
}
