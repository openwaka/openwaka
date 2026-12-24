import { createHash } from "node:crypto";
import { EventHandlerConfigError } from "@waka/db";
import { requestPublicUrl } from "eve/tools/web_fetch";
import { Parser } from "htmlparser2";

type FeedItem = { id: string; title: string; link: string };
type Page = { title: string; lines: string[]; items?: FeedItem[] };
export type PageState = {
  lines: string[];
  ids?: string[];
  failures: number;
  ignored?: string[];
  pending?: { runId: string; patterns: string[] };
};

// Keep the rolling history bounded even for feeds whose IDs contain whole articles.
const identity = (item: FeedItem) => createHash("sha256").update(item.id).digest("base64url");
const normalize = (text: string) => text.replace(/\s+/g, " ").trim();
const blocks = /^(address|article|aside|blockquote|br|dd|div|dl|dt|footer|h[1-6]|header|hr|li|main|nav|p|pre|section|tr|ul)$/;
function html(text: string): Page {
  let title = "", body = "", hidden = 0, inTitle = false, login = false;
  new Parser({
    onopentag(tag, attrs) {
      if (hidden || /^(script|style|template|noscript|svg|iframe)$/.test(tag) || "hidden" in attrs || attrs["aria-hidden"] === "true") hidden++;
      else if (tag === "title") inTitle = true;
      else if (tag === "input" && attrs.type === "password") login = true;
      else if (blocks.test(tag)) body += "\n";
      else if (tag === "td" || tag === "th") body += " ";
    },
    ontext(value) {
      if (hidden) return;
      if (inTitle) title += value;
      else body += value.replace(/\s+/g, " ");
    },
    onclosetag(tag) {
      if (hidden) hidden--;
      else if (tag === "title") inTitle = false;
      else if (blocks.test(tag)) body += "\n";
    },
  }).end(text);
  const lines = body.split("\n").map(normalize).filter(Boolean);
  if (body.length < 4000 && (login || /just a moment\.\.\.|verify you are human|access denied|you have been blocked/i.test(title))) {
    throw new EventHandlerConfigError("This page requires sign-in or blocks automated access.");
  }
  if (!lines.length || /^(loading[. …]*|.*(?:enable|requires?) javascript.*)$/i.test(lines.join(" ").slice(0, 300))) {
    throw new EventHandlerConfigError("No readable text. This page may need JavaScript.");
  }
  return { title: normalize(title), lines };
}

function feed(text: string): Page {
  const items = new Map<string, FeedItem>();
  let title = "", field = "", entry: FeedItem | undefined;
  new Parser({
    onopentag(tag, attrs) {
      field = tag;
      if (tag === "item" || tag === "entry") entry = { id: "", title: "", link: "" };
      if (entry && tag === "link" && attrs.href && (!attrs.rel || attrs.rel === "alternate")) entry.link = attrs.href;
    },
    ontext(value) {
      if (field === "title" && !entry) title += value;
      if (!entry) return;
      if (field === "title") entry.title += value;
      if (field === "link") entry.link += value;
      if (field === "id" || field === "guid") entry.id += value;
    },
    onclosetag(tag) {
      field = "";
      if (!entry || (tag !== "entry" && tag !== "item")) return;
      const link = entry.link.trim(), id = entry.id.trim() || link;
      if (!id) throw new EventHandlerConfigError("Feed items need an ID or link.");
      items.set(id, { id, title: normalize(entry.title), link });
      entry = undefined;
    },
  }, { xmlMode: true }).end(text);
  if (!items.size && !normalize(title)) throw new EventHandlerConfigError("The feed has no readable content.");
  return { title: normalize(title), lines: [], items: [...items.values()] };
}

export async function readPage(url: string): Promise<Page> {
  if (!URL.canParse(url) || !/^https?:\/\//i.test(url) || new URL(url).username || new URL(url).password) {
    throw new EventHandlerConfigError("Choose a public HTTP or HTTPS address without credentials.");
  }
  const signal = AbortSignal.timeout(6000);
  const response = await requestPublicUrl(url, {
    headers: { Accept: "text/html, application/rss+xml, application/atom+xml, application/xml, text/plain" },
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
  const text = (await response.text()).trim();
  if (!text) throw new EventHandlerConfigError("The page is empty.");
  const type = response.headers.get("content-type") ?? "";
  const page = /^(?:<\?xml[^>]*>\s*)?<(?:rss|feed|rdf:RDF)\b/i.test(text.slice(0, 4096).replace(/<!--[\s\S]*?-->/g, "").trim()) ? feed(text)
    : /html/i.test(type) || (!type && text.startsWith("<")) ? html(text)
    : /^text\//i.test(type) || !type ? { title: "", lines: text.split("\n").map(normalize).filter(Boolean) }
    : null;
  if (!page) throw new EventHandlerConfigError("Choose an HTML page, a text page or an RSS or Atom feed.");
  page.title = (page.title || new URL(url).hostname).replace(/[\p{Cc}\p{Cf}]/gu, " ").slice(0, 150);
  return page;
}

export async function pageBaseline(url: string) {
  const { title, lines, items } = await readPage(url);
  const state: PageState = { lines, ids: items?.map(identity), failures: 0 };
  return { title, value: JSON.stringify(state), updatedAt: new Date() };
}

// Multiset subtraction is linear even for large rewrites and keeps duplicate lines.
function difference(lines: string[], other: string[]) {
  const counts = new Map<string, number>();
  for (const line of other) counts.set(line, (counts.get(line) ?? 0) + 1);
  return lines.filter(line => {
    const count = counts.get(line);
    if (!count) return true;
    counts.set(line, count - 1);
    return false;
  });
}

const pattern = (line: string) => line.replace(/\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\b/g, "#date").replace(/\p{N}+/gu, "#");
export function pageChanges(state: PageState, page: Page) {
  if (!!state.ids !== !!page.items) throw new EventHandlerConfigError("The page or feed format changed.");
  let truncated = false;
  function clip(value: string) {
    if (value.length > 1000) truncated = true;
    return value.slice(0, 1000);
  }
  function take<T, U>(values: T[], project: (value: T) => U) {
    const result: U[] = [];
    let bytes = 0;
    for (const value of values) {
      const item = project(value);
      bytes += Buffer.byteLength(JSON.stringify(item));
      if (result.length >= 40 || (bytes > 12_000 && result.length)) {
        truncated = true;
        break;
      }
      result.push(item);
    }
    return result;
  }
  const note = () => truncated ? "Only the first changes are shown. Long values were shortened." : undefined;
  if (page.items) {
    const seen = new Set(state.ids);
    const added = page.items.filter(item => !seen.has(identity(item)));
    // Remember recent items even if the publisher temporarily dropped them.
    state.ids = [...new Set([...page.items.map(identity), ...seen])].slice(0, Math.max(5000, page.items.length));
    if (!added.length) return;
    const items = take(added, ({ id, title, link }) => ({ id: clip(id), title: clip(title), link: clip(link) }));
    return { changes: { items }, note: note(), patterns: [] };
  }
  const ignored = new Set(state.ignored);
  const removed = difference(state.lines, page.lines);
  const added = difference(page.lines, state.lines);
  state.lines = page.lines;
  const before = new Set(removed.map(pattern));
  const after = new Set(added.map(pattern));
  // Only ignore replacements of a learned shape, never an entire new or missing line.
  const keep = (lines: string[], opposite: Set<string>) => take(lines.filter(line =>
    !ignored.has(pattern(line)) || !opposite.has(pattern(line))), clip);
  const changes = { removed: keep(removed, after), added: keep(added, before) };
  if (!changes.added.length && !changes.removed.length) return;
  const patterns = changes.added.map(pattern).filter(key => key.includes("#") && before.has(key));
  return { changes, note: note(), patterns };
}
