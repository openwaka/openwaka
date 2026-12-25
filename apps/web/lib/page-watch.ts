import { createHash } from "node:crypto";
import { EventHandlerConfigError } from "@waka/db";
import { requestPublicUrl } from "eve/tools/web_fetch";
import { Parser } from "htmlparser2";
import { BLOCKED_PAGE_MAX_CHARS, EMPTY_PAGE_CHARS, isBotWall } from "./blocked-page";

type FeedItem = { id: string; title: string; link: string };
type Page = { title: string; lines: string[]; items?: FeedItem[] };
type Version = { lines: string[]; ids?: string[] };
export type PageState = Version & {
  failures: number;
  /** Agent runs in a row that sent nothing. */
  silent?: number;
  /** The version a run is reporting. It becomes the saved version unless that run fails. */
  pending?: { runId: string; version: Version };
};

// Keep the rolling history bounded even for feeds whose IDs contain whole articles.
const identity = (item: FeedItem) => createHash("sha256").update(item.id).digest("base64url");
const normalize = (text: string) => text.replace(/\s+/g, " ").trim();
/** Readable lines. A long one is split at sentence ends, so a change shows the words that changed. */
function readable(text: string) {
  return text.split("\n").map(normalize).filter(Boolean).flatMap(line => line.length <= 300 ? line
    : line.split(/(?<=[.!?]) (?!\p{Ll})|(?<=[。！？])/u).flatMap(part => part.match(/.{1,1000}/gu) ?? []));
}

const blocks = /^(address|article|aside|blockquote|br|dd|div|dl|dt|footer|h[1-6]|header|hr|li|main|nav|p|pre|section|tr|ul)$/;
function html(text: string): Page {
  let title = "", body = "", hidden = 0, pre = 0, inTitle = false, login = false, script = false;
  new Parser({
    onopentag(tag, attrs) {
      if (tag === "script") script = true;
      // React streams a visible part of the page into a hidden element "S:0" and moves it into place with a script.
      if (hidden || /^(script|style|template|noscript|svg|iframe)$/.test(tag) || ("hidden" in attrs && !attrs.id?.startsWith("S:"))) hidden++;
      else if (tag === "title") inTitle = true;
      else if (tag === "input" && attrs.type === "password") login = true;
      else if (blocks.test(tag)) body += "\n";
      else if (tag === "td" || tag === "th") body += " ";
      if (tag === "pre") pre++;
    },
    ontext(value) {
      if (hidden) return;
      if (inTitle) title += value;
      else body += pre ? value : value.replace(/\s+/g, " ");
    },
    onclosetag(tag) {
      if (tag === "pre") pre--;
      if (hidden) hidden--;
      else if (tag === "title") inTitle = false;
      else if (blocks.test(tag)) body += "\n";
    },
  }).end(text);
  const lines = readable(body);
  const content = lines.join("\n");
  // Only a short page can be a login or a bot check. A long one may have a login box or mention JavaScript.
  if ((login && content.length < 500) || isBotWall(title + "\n" + content)) {
    throw new EventHandlerConfigError("This page requires sign-in or blocks automated access.");
  }
  if (!content || (script && content.length < EMPTY_PAGE_CHARS)) {
    throw new EventHandlerConfigError("No readable text. This page may need JavaScript.");
  }
  return { title: normalize(title), lines };
}

function feed(text: string): Page {
  const items = new Map<string, FeedItem>();
  let title = "", field = "", other = "", entry: FeedItem | undefined;
  new Parser({
    onopentag(tag, attrs) {
      // A logo, a search box and the feed a post was copied from have a title, link or ID of their own.
      if (/^(image|textinput|source)$/i.test(tag)) other ||= tag;
      if (other) return;
      field = tag;
      if (tag === "item" || tag === "entry") entry = { id: "", title: "", link: "" };
      if (entry && tag === "link" && attrs.href && (!attrs.rel || attrs.rel === "alternate")) entry.link = attrs.href;
    },
    ontext(value) {
      if (other) return;
      if (field === "title" && !entry) title += value;
      if (!entry) return;
      if (field === "title") entry.title += value;
      if (field === "link") entry.link += value;
      if (field === "id" || field === "guid") entry.id += value;
    },
    onclosetag(tag) {
      field = "";
      if (tag === other) other = "";
      if (!entry || (tag !== "entry" && tag !== "item")) return;
      const link = entry.link.trim(), title = normalize(entry.title), id = entry.id.trim() || link || title;
      if (id) items.set(id, { id, title, link });
      entry = undefined;
    },
  }, { xmlMode: true }).end(text);
  if (!items.size && !normalize(title)) throw new EventHandlerConfigError("The feed has no readable content.");
  return { title: normalize(title), lines: [], items: [...items.values()] };
}

/** The character set comes from the header, a meta tag or the XML declaration. Anything unknown is read as UTF-8. */
function decode(bytes: ArrayBuffer, type: string) {
  const head = new TextDecoder("latin1").decode(bytes.slice(0, 4096));
  // A document that names UTF-16 in readable ASCII is not UTF-16.
  const label = type.match(/charset\s*=\s*["']?([\w-]+)/i)?.[1]
    ?? head.match(/(?:<meta\b[^>]*\bcharset|^\s*<\?xml\b[^>]*\bencoding)\s*=\s*["']?\s*(?!utf-16)([\w-]+)/i)?.[1];
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

export async function readPage(url: string): Promise<Page> {
  if (!URL.canParse(url) || !/^https?:\/\//i.test(url) || new URL(url).username || new URL(url).password) {
    throw new EventHandlerConfigError("Choose a public HTTP or HTTPS address without credentials.");
  }
  const signal = AbortSignal.timeout(6000);
  const response = await requestPublicUrl(url, {
    headers: {
      Accept: "text/html, application/rss+xml, application/atom+xml, application/xml, text/plain",
      // The same as Eve's web_fetch, so a page Waka can open in chat can also be watched.
      "Accept-Language": "en-US,en;q=0.9",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
    },
    signal, maxResponseSize: 5 * 1024 * 1024,
  }).catch(error => {
    if (signal.aborted) throw new EventHandlerConfigError("The page timed out.");
    if (error.name === "UnsafeDestinationError") throw new EventHandlerConfigError("The address or a redirect is not public.");
    if (error.name === "ResponseTooLargeError") throw new EventHandlerConfigError("The page exceeds 5 MB.");
    throw new EventHandlerConfigError("Could not reach this page.");
  });
  if (!response.ok) {
    const reason = [401, 403].includes(response.status) ? "Sign-in required or access blocked" :
      response.status === 404 ? "Page not found" : "Could not read the page";
    throw new EventHandlerConfigError(reason + " (HTTP " + response.status + ").");
  }
  const type = response.headers.get("content-type") ?? "";
  const text = decode(await response.arrayBuffer(), type).trim();
  if (!text) throw new EventHandlerConfigError("The page is empty.");
  // An XML declaration, a stylesheet, comments and a document type may come before the first element.
  const root = text.slice(0, 4096).replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!doctype[^>]*>/gi, "").trim();
  const page = /^<(?:rss|feed|rdf:RDF)\b/i.test(root) ? feed(text)
    : /html/i.test(type) || (!type && text.startsWith("<")) ? html(text)
    : /^text\//i.test(type) || !type ? { title: "", lines: readable(text) }
    : null;
  if (!page) throw new EventHandlerConfigError("Choose an HTML page, a text page or an RSS or Atom feed.");
  page.title = (page.title || new URL(url).hostname).replace(/[\p{Cc}\p{Cf}]/gu, " ").slice(0, 150);
  return page;
}

export async function pageBaseline(url: string) {
  const { title, lines, items } = await readPage(url);
  const state: PageState = { lines, ids: items?.map(identity), failures: 0 };
  const text = (items?.map(item => item.title || item.link) ?? lines).join("\n");
  const extract = text.length <= 3000 ? text : text.slice(0, 3000).toWellFormed() + "…";
  return { title, extract, value: JSON.stringify(state), updatedAt: new Date() };
}

const inPortuguese = String.raw`(?:(?:cerca de|quase|mais de|menos de) )?(?:\d{1,3}|uma?|pouc[ao]s|algu(?:n|ma)s) ?(?:segundos?|min(?:utos?)?|h(?:oras?)?|dias?|semanas?|m[eê]s(?:es)?|anos?)\b`;
// How long ago something happened moves on by itself. Dates, prices, counts and versions are content.
const relativeTime = new RegExp([
  String.raw`\b(?:just now|yesterday|(?:a )?moments? ago|(?:(?:about|almost|over|less than) )?(?:(?:\d{1,3}|an?|one|a few|half a) ?(?:sec(?:ond)?s?|min(?:ute)?s?|hrs?|hours?|days?|weeks?|months?|mo|years?|[smhdwy])\b\.?,? ?(?:and )?){1,3}ago)\b`,
  String.raw`\b(?:gerade eben|gestern|vor (?:(?:etwa|ca\.|über|fast|weniger als) )?(?:\d{1,3}|eine[mr]?|ein paar|wenigen|einigen) ?(?:sek(?:unden?)?|min(?:uten?)?|std|stunden?|tag(?:en)?|wochen?|monat(?:en)?|jahr(?:en)?)\b\.?)`,
  String.raw`\b(?:agora mesmo|ontem|há ${inPortuguese}(?: atrás)?|${inPortuguese} atrás)`,
  // "7天前可免费取消" is a deadline: free cancellation until 7 days before.
  String.raw`刚刚|昨天|(?:(?:大约|约|不到) ?)?(?<!\d)(?:\d{1,3}|[半几一]) ?个?(?:秒钟?|分钟|小时|天|周|星期|月|年)前(?=更新|发布|发表|回复|编辑|[^\u4e00-\u9fff]|$)`,
].join("|"), "gi");

type Line = { text: string; key: string };
function count(keys: string[]) {
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
}

/**
 * Compare two versions part by part. A part starts at a line that occurs once in both versions and follows the same
 * such line, for example a product name. Prices that swap are therefore found, inserted or moved lines do not make the
 * rest look changed, and the work stays linear for a full rewrite. `start` and `end` are the place in the new version.
 */
function difference(before: string[], now: string[]) {
  const versions = [before, now].map(lines => lines.map((text): Line => ({ text, key: text.replace(relativeTime, "~") })));
  const counts = versions.map(lines => count(lines.map(line => line.key)));
  const previous = versions.map(lines => {
    const once = lines.filter(line => counts.every(all => all.get(line.key) === 1));
    return new Map(once.map((line, i) => [line.key, once[i - 1]?.key]));
  });
  const [old, current] = versions.map(lines => {
    let part: Line[] = [];
    const parts = new Map([["", part]]);
    for (const line of lines) {
      if (previous[0].has(line.key) && previous[0].get(line.key) === previous[1].get(line.key)) parts.set(line.key, part = []);
      part.push(line);
    }
    return parts;
  });
  let next = 0;
  return [...current].flatMap(([key, added]) => {
    const removed = old.get(key)!, first = next;
    next += added.length;
    const same = Math.min(added.length, removed.length);
    let head = 0, tail = 0;
    while (head < same && removed[head].key === added[head].key) head++;
    while (tail < same - head && removed.at(-1 - tail)!.key === added.at(-1 - tail)!.key) tail++;
    if (removed.length === added.length && head + tail === same) return [];
    return [{ start: first + head, end: next - tail,
      removed: removed.slice(head, removed.length - tail), added: added.slice(head, added.length - tail) }];
  });
}

/** Compare a page with the saved version. `event` is what a run receives, or undefined if nothing changed. */
export function pageChanges(saved: Version, page: Page) {
  if (!!saved.ids !== !!page.items) throw new EventHandlerConfigError("The page or feed format changed.");
  let cut = false;
  function clip(value: string) {
    if (value.length > 1000) cut = true;
    return value.slice(0, 1000);
  }
  function take<T>(values: T[], text: (value: T) => string = JSON.stringify) {
    let bytes = 0;
    const shown = values.filter((value, i) => i < 40 && ((bytes += Buffer.byteLength(text(value))) <= 12_000 || !i));
    if (shown.length < values.length) cut = true;
    return shown;
  }
  const note = () => cut ? "Some changes were left out or shortened." : undefined;
  if (page.items) {
    const seen = new Set(saved.ids);
    const items = take(page.items.filter(item => !seen.has(identity(item)))
      .map(({ id, title, link }) => ({ id: clip(id), title: clip(title), link: clip(link) })));
    // Remember recent items even if the publisher temporarily dropped them.
    const ids = [...new Set([...page.items.map(identity), ...seen])].slice(0, Math.max(5000, page.items.length));
    return { version: { lines: [], ids }, event: items.length ? { items, note: note() } : undefined };
  }
  const shape = (text: string) => text.replace(/\p{N}[\p{N}.,]*/gu, "#");
  // A bot check or maintenance page nobody has listed is short and keeps almost no line of the saved page. Taking it
  // as the new version would lose the old values. A page of a few lines can really change all of them.
  const now = new Set(page.lines.map(shape));
  if (saved.lines.length >= 5 && page.lines.join("\n").length <= BLOCKED_PAGE_MAX_CHARS
    && saved.lines.filter(line => now.has(shape(line))).length < saved.lines.length / 20) {
    throw new EventHandlerConfigError("The page shows almost nothing of its saved version.");
  }
  const parts = difference(saved.lines, page.lines);
  /** Lines of a shape that repeats come last, so many counters cannot push out the one price. */
  function pick(lines: Line[]) {
    const shapes = count(lines.map(line => shape(line.key)));
    return new Set(take(lines.toSorted((a, b) => shapes.get(shape(a.key))! - shapes.get(shape(b.key))!), line => line.text));
  }
  const removed = pick(parts.flatMap(part => part.removed)), added = pick(parts.flatMap(part => part.added));
  const text = (lines: Line[], shown: Set<Line>) => lines.filter(line => shown.has(line)).map(line => line.text);
  const changes = parts.map(part => ({
    part, change: { linesAbove: [] as string[], removed: text(part.removed, removed), added: text(part.added, added), linesBelow: [] as string[] },
  })).filter(({ change }) => change.removed.length || change.added.length);
  // The name of an item can stand above or below its price. The nearest lines go first, so every change gets a share of the 12 KB.
  let bytes = 0;
  function nearby(line = "") {
    const shown = line.slice(0, 200);
    return shown && (bytes += Buffer.byteLength(shown)) <= 12_000 ? [shown] : [];
  }
  for (let i = 1; i <= 4; i++) for (const { part, change } of changes) {
    change.linesAbove.unshift(...nearby(page.lines[part.start - i]));
    change.linesBelow.push(...nearby(page.lines[part.end + i - 1]));
  }
  return { version: { lines: page.lines }, event: changes.length ? { changes: changes.map(({ change }) => change), note: note() } : undefined };
}
