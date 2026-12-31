import { webBatchCard } from "./batch-selection";
import { plainText, readReport } from "./morning-updates";
import { docAccessMessage, parseApprovalCardContent, parseChatPromptOptions, scheduledReply } from "./web-chat";

/** The words of a notification, as plain text. `body` may be empty. */
export type News = { title: string; body: string };

/** What a title may hold to stay on one line of a phone. A Chinese character takes the room of two Latin ones. */
const TITLE_ROOM = 42;
const BODY_CHARS = 180;

const room = (text: string) => Array.from(text).reduce((sum, char) => sum + (char >= "\u2e80" ? 2 : 1), 0);
/** Markdown writes an address that is its own link in angle brackets. */
const bareLinks = (text: string) => text.replace(/<([^\s<>]*[@:][^\s<>]*)>/g, "$1");

/** Where a first sentence ends and another one begins. An abbreviation such as "z. B." ends none. */
const NEXT_SENTENCE = /(?<=[\p{L}\p{N}%)\]"'”’»]{2}[.!?…]["'”’»)]*)\s+(?=[^\s\p{Ll}])|(?<=[。！？][”」』）]*)(?=\S)/u;

function sentences(line: string): string[] {
  const next = NEXT_SENTENCE.exec(line);
  return next ? [line.slice(0, next.index), line.slice(next.index).trimStart()] : [line];
}

/**
 * The paragraphs and list items of a message as plain text, without its tables, its code and the link to a run's page at its
 * end. The first sentence is a line of its own.
 */
function linesOf(markdown: string): string[] {
  const [first, ...rest] = markdown
    .replace(/<!--[^]*?-->/g, "")
    .replace(/\[[^\]]*\]\(\/reminders\/[^)\s]*\)\s*$/, "")
    .replace(/^ {0,3}(`{3,}|~{3,})[^]*?(?:^ {0,3}\1.*$|$(?![^]))/gm, "")
    .split(/\n\s*\n|(?:\\| {2,})\n|\n(?=\s*(?:[-*+]|\d{1,9}[.)])\s)/)
    .filter((block) => !/^\s*(?:\||(?:[-*_] *){3,}$)/.test(block))
    .map((block) => bareLinks(plainText(block.replace(/^\s*(?:#{1,6}\s+|(?:>\s?)+|(?:[-*+]|\d{1,9}[.)])\s+)/, "").replace(/\s*\n\s*/g, " "))))
    .filter(Boolean);
  return first === undefined ? [] : [...sentences(first), ...rest];
}

/** What a message says, and what it asks if it asks something. Its answers are not here. */
function partsOf(message: string): { says: string[]; asks: string[] } {
  const text = scheduledReply(message)?.body ?? docAccessMessage(message)?.body ?? message;
  const report = readReport(text);
  if (report) return { says: [`${report.lead} ${report.headline}`, report.note].filter(Boolean), asks: [] };
  const prompt = parseChatPromptOptions(text);
  if (!prompt) return { says: linesOf(text), asks: [] };
  const batch = webBatchCard(prompt.body);
  if (batch || prompt.kind === "approval") {
    const { intro, heading, details } = parseApprovalCardContent(batch?.heading ?? prompt.body);
    return { says: linesOf(batch?.intro ?? intro), asks: [heading, ...details].map(bareLinks) };
  }
  const lines = linesOf(prompt.body);
  return { says: lines.slice(0, -1), asks: lines.slice(-1) };
}

/**
 * What a notification says about a message of Setall's: its point, and under it what Setall asks or adds. When neither the point
 * nor the question fits into one line, both go under `name`, which is the job's title or Setall's own name. Null when the
 * message has no words.
 */
export function newsOf(message: string, name: string): News | null {
  const { says, asks } = partsOf(message);
  const [point] = says, [question] = asks;
  const fits = (line: string | undefined): line is string => line !== undefined && room(line) <= TITLE_ROOM;
  const [title, under] = fits(point) ? [point, asks.length ? asks : says.slice(1)]
    : fits(question) ? [question, [...asks.slice(1), ...says]]
    : [name, [...asks, ...says]];
  if (!says.length && !asks.length) return null;
  const body = Array.from(under.join("\n"));
  return {
    title: title.replace(/(?<!\.)[.。:：]$/, ""),
    body: body.length > BODY_CHARS ? `${body.slice(0, BODY_CHARS - 1).join("").trimEnd()}…` : body.join(""),
  };
}
