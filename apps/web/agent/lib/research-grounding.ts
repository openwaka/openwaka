import { inflateRawSync } from "node:zlib";

import { defineState } from "eve/context";
import { calls, type CallObservation, type SessionView } from "eve/events";
import { defineHarness } from "eve/experimental/harness";

const MAX_SEEN_URLS = 2_000;
const MAX_SEEN_IDS = 4_000;
const MAX_WRITTEN_PATHS = 500;
const MAX_REPORTED_URLS = 10;
const MAX_XLSX_ENTRIES = 128;
const MAX_XLSX_UNCOMPRESSED_BYTES = 16 * 1024 * 1024;
const MAX_TEXT_SCAN_BYTES = 2 * 1024 * 1024;

const CHALLENGE_MARKER = "did not appear in any search result, opened page, or user message in this session";

// Stop URL matching at whitespace, ASCII delimiters, smart quotes, CJK characters, and full-width punctuation.
const URL_REGEX = /https?:\/\/[^\s<>()\[\]"'`|\u2018-\u201f\u2026\u2014\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uff00-\uffef]+/g;
const TRAILING_PUNCT_REGEX = /[)\].,;:!?'"*>，。、；：！？）】》」』“”‘’…—]+$/;

// JSON field values that skill scripts turn into canonical links (e.g. Xiaohongshu note IDs, Meta/TikTok ad IDs, ASINs, handles).
const EVIDENCE_ID_REGEX = /"(?:id|userid|user_id|sec_uid|note_id|ad_id|ad_archive_id|library_id|aweme_id|item_id|video_id|channel_id|channelid|post_id|tweet_id|status_id|question_id|answer_id|object_id|mblogid|bvid|asin|username|handle|custom_url|channel_handle|channelhandle|unique_id|screen_name|shortcode|short_code)"\s*:\s*(?:"([^"\\]{3,128})"|(\d{6,30}))/gi;

// Relative Reddit permalinks returned by AIsa Reddit tools (`"permalink": "/r/sub/comments/..."`).
const REDDIT_PERMALINK_REGEX = /"permalink"\s*:\s*"(\/r\/[A-Za-z0-9_]+\/comments\/[^"\\]{4,300})"/gi;

const QUERY_ID_PARAM_REGEX = /^(?:id|v|p|asin|bvid|mblogid|note_id|ad_id|item_id|video_id|aweme_id|post_id|tweet_id|status_id|user_id|channel_id|.+_id)$/i;

const RESEARCH_TOOLS = new Set([
  "web_search",
  "web_fetch",
  "aisa_run",
  "aisa_search",
  "browser_open",
]);

const WRITE_TOOLS = new Set(["write_file", "edit_file", "publish_doc", "send_file"]);

const IGNORED_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "example.com",
  "example.org",
  "example.net",
  "example.test",
  "w3.org",
  "www.w3.org",
  "schemas.openxmlformats.org",
  "schemas.microsoft.com",
  "purl.org",
]);

type ResearchGroundingState = {
  hasResearch: boolean;
  seenUrls: string[];
  seenIds: string[];
  writtenPaths: string[];
  challengedTargets: Record<string, string[]>;
};

type ResearchGroundingStateInput = {
  hasResearch: boolean;
  seenUrls: string[];
  seenIds?: string[];
  writtenPaths?: string[];
  challengedTargets?: Record<string, string[]>;
};

/** Session-scoped ledger of research activity, seen URLs/IDs, written draft paths, and once-challenged link sets. */
export const researchState = defineState<ResearchGroundingState>("waka.research.grounding", () => ({
  hasResearch: false,
  seenUrls: [],
  seenIds: [],
  writtenPaths: [],
  challengedTargets: {},
}));

function readResearchState(): ResearchGroundingState | null {
  try {
    return researchState.get();
  } catch {
    return null;
  }
}

function trimUrl(url: string): string {
  return url.replace(TRAILING_PUNCT_REGEX, "").replace(/\/$/, "");
}

function normalizeWorkspacePath(path: string): string {
  return path.trim().replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\.\//, "");
}

function isWrittenPath(path: string, writtenPaths: ReadonlySet<string>): boolean {
  const normalized = normalizeWorkspacePath(path);
  if (!normalized) return false;
  if (writtenPaths.has(normalized)) return true;
  for (const written of writtenPaths) {
    if (normalized.endsWith(`/${written}`) || written.endsWith(`/${normalized}`)) return true;
  }
  return false;
}

/** Read session call observations safely when unit tests pass partial/mocked DynamicContext without a SessionView. */
export function safeSessionCalls(view: SessionView | undefined, filter?: Parameters<typeof calls>[1]): readonly CallObservation[] {
  if (!view) return [];
  try {
    return filter ? calls(view, filter) : calls(view);
  } catch {
    return [];
  }
}

export function extractUrls(text: string): string[] {
  const matches = text.match(URL_REGEX);
  if (!matches) return [];
  const seen = new Set<string>();
  for (const raw of matches) {
    const cleaned = trimUrl(raw);
    if (cleaned.length > 8) seen.add(cleaned);
  }
  return [...seen];
}

function extractEvidenceIds(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(EVIDENCE_ID_REGEX)) {
    const raw = (match[1] ?? match[2] ?? "").trim();
    if (!raw || /^https?:\/\//i.test(raw)) continue;
    const cleaned = raw.replace(/^@/, "");
    if (cleaned.length >= 3 && !/\s/.test(cleaned)) {
      found.add(cleaned);
      if (found.size >= MAX_SEEN_IDS) break;
    }
  }
  return [...found];
}

function extractRedditPermalinks(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(REDDIT_PERMALINK_REGEX)) {
    const raw = match[1]?.trim();
    if (!raw) continue;
    const cleaned = trimUrl(`https://www.reddit.com${raw}`);
    if (cleaned.length > 24) found.add(cleaned);
  }
  return [...found];
}

export function recordSeenEvidence(text: string, markResearch = false): void {
  const normalized = text.replace(/\\\//g, "/");
  const urls = [...extractUrls(normalized), ...extractRedditPermalinks(normalized)];
  const ids = extractEvidenceIds(normalized);
  if (!markResearch && urls.length === 0 && ids.length === 0) return;
  try {
    researchState.update((current) => {
      const mergedUrls = new Set(current.seenUrls);
      const mergedIds = new Set(current.seenIds);
      let changed = markResearch && !current.hasResearch;
      for (const url of urls) {
        if (mergedUrls.size >= MAX_SEEN_URLS) break;
        if (!mergedUrls.has(url)) {
          mergedUrls.add(url);
          changed = true;
        }
      }
      for (const id of ids) {
        if (mergedIds.size >= MAX_SEEN_IDS) break;
        if (!mergedIds.has(id)) {
          mergedIds.add(id);
          changed = true;
        }
      }
      if (!changed) return current;
      return {
        ...current,
        hasResearch: current.hasResearch || markResearch,
        seenUrls: [...mergedUrls],
        seenIds: [...mergedIds],
      };
    });
  } catch {
    // Outside Eve session context (e.g., standalone unit tests).
  }
}

function recordWrittenPath(path: string): void {
  const normalized = normalizeWorkspacePath(path);
  if (!normalized) return;
  try {
    researchState.update((current) => {
      if (current.writtenPaths.includes(normalized) || current.writtenPaths.length >= MAX_WRITTEN_PATHS) {
        return current;
      }
      return {
        ...current,
        writtenPaths: [...current.writtenPaths, normalized],
      };
    });
  } catch {
    // Outside Eve session context.
  }
}

function recordChallengedUrls(targetKey: string, urls: readonly string[]): void {
  if (urls.length === 0) return;
  try {
    researchState.update((current) => {
      const existing = new Set(current.challengedTargets[targetKey] ?? []);
      let changed = false;
      for (const url of urls) {
        if (existing.size >= MAX_SEEN_URLS) break;
        if (!existing.has(url)) {
          existing.add(url);
          changed = true;
        }
      }
      if (!changed) return current;
      return {
        ...current,
        challengedTargets: {
          ...current.challengedTargets,
          [targetKey]: [...existing],
        },
      };
    });
  } catch {
    // Outside Eve session context.
  }
}

function unescapeXml(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

/** Extract external http(s) URLs from an HTML document, skipping scripts, styles, and XML namespace declarations. */
export function extractHtmlUrls(html: string): string[] {
  const withoutBlocks = html
    .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/\bxmlns(?::[a-z0-9_-]+)?\s*=\s*(?:"[^"]*"|'[^']*')/gi, " ");
  const found = new Set<string>();
  for (const match of withoutBlocks.matchAll(/\bhref\s*=\s*(?:"(https?:\/\/[^"]+)"|'(https?:\/\/[^']+)')/gi)) {
    const raw = match[1] ?? match[2];
    if (raw) {
      const cleaned = trimUrl(unescapeXml(raw));
      if (cleaned.length > 8) found.add(cleaned);
    }
  }
  const plain = withoutBlocks.replace(/<[^>]+>/g, " ");
  for (const url of extractUrls(unescapeXml(plain))) {
    found.add(url);
  }
  return [...found];
}

type ZipEntry = { name: string; bytes: Buffer };

function readZipEntries(bytes: Buffer, predicate: (name: string) => boolean): ZipEntry[] {
  // Locate End of Central Directory (EOCD) signature 0x06054b50 from the end of the buffer.
  const minOffset = Math.max(0, bytes.length - 65_557);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return [];
  const totalEntries = bytes.readUInt16LE(eocd + 10);
  const cdSize = bytes.readUInt32LE(eocd + 12);
  const cdOffset = bytes.readUInt32LE(eocd + 16);
  if (totalEntries > MAX_XLSX_ENTRIES || cdOffset + cdSize > bytes.length) return [];

  const entries: ZipEntry[] = [];
  let offset = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < totalEntries && offset + 46 <= bytes.length; i++) {
    if (bytes.readUInt32LE(offset) !== 0x02014b50) break;
    const method = bytes.readUInt16LE(offset + 10);
    const compressedSize = bytes.readUInt32LE(offset + 20);
    const uncompressedSize = bytes.readUInt32LE(offset + 24);
    const nameLen = bytes.readUInt16LE(offset + 28);
    const extraLen = bytes.readUInt16LE(offset + 30);
    const commentLen = bytes.readUInt16LE(offset + 32);
    const localHeaderOffset = bytes.readUInt32LE(offset + 42);
    const name = bytes.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
    offset += 46 + nameLen + extraLen + commentLen;

    if (!predicate(name)) continue;
    if (uncompressedSize > MAX_XLSX_UNCOMPRESSED_BYTES || totalUncompressed + uncompressedSize > MAX_XLSX_UNCOMPRESSED_BYTES) continue;
    if (localHeaderOffset + 30 > bytes.length || bytes.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;

    const localNameLen = bytes.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = bytes.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compressedSize > bytes.length) continue;

    const compressed = bytes.subarray(dataStart, dataStart + compressedSize);
    try {
      const content = method === 0
        ? compressed
        : method === 8
          ? inflateRawSync(compressed, { maxOutputLength: MAX_XLSX_UNCOMPRESSED_BYTES })
          : null;
      if (!content) continue;
      totalUncompressed += content.length;
      entries.push({ name, bytes: content });
    } catch {
      // Ignore corrupt or unsupported entries.
    }
  }
  return entries;
}

/** Extract external http(s) URLs from XLSX cell text, HYPERLINK formulas, and worksheet hyperlink relationships. */
export function extractXlsxUrls(input: Uint8Array): string[] {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const entries = readZipEntries(bytes, (name) =>
    name === "xl/sharedStrings.xml"
    || /^xl\/worksheets\/sheet\d+\.xml$/i.test(name)
    || /^xl\/worksheets\/_rels\/sheet\d+\.xml\.rels$/i.test(name),
  );
  const found = new Set<string>();
  for (const entry of entries) {
    const xml = entry.bytes.toString("utf8");
    if (entry.name.endsWith(".rels")) {
      for (const match of xml.matchAll(/<Relationship\b[^>]*>/gi)) {
        const tag = match[0];
        if (!/\/hyperlink["']/i.test(tag)) continue;
        const target = /\bTarget\s*=\s*(?:"(https?:\/\/[^"]+)"|'(https?:\/\/[^']+)')/i.exec(tag);
        const raw = target?.[1] ?? target?.[2];
        if (raw) {
          const cleaned = trimUrl(unescapeXml(raw));
          if (cleaned.length > 8) found.add(cleaned);
        }
      }
      continue;
    }
    for (const match of xml.matchAll(/<(?:t|f)\b[^>]*>([\s\S]*?)<\/(?:t|f)>/gi)) {
      const body = unescapeXml(match[1] ?? "");
      for (const url of extractUrls(body)) found.add(url);
    }
  }
  return [...found];
}

function extractCsvUrls(csv: string): string[] {
  const found = new Set<string>();
  let cell = "";
  let inQuotes = false;
  const flush = () => {
    if (cell.includes("http://") || cell.includes("https://")) {
      for (const url of extractUrls(cell)) found.add(url);
    }
    cell = "";
  };
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i]!;
    if (ch === '"') {
      if (inQuotes && csv[i + 1] === '"') {
        cell += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes && (ch === "," || ch === "\n" || ch === "\r")) {
      flush();
    } else {
      cell += ch;
    }
  }
  flush();
  return [...found];
}

/** Extract external http(s) URLs from supported deliverable files (XLSX, HTML, Markdown, CSV, text). */
export function extractDeliverableFileUrls(filename: string, input: Uint8Array): string[] {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (/\.xlsx$/i.test(filename)) return extractXlsxUrls(bytes);
  if (bytes.byteLength > MAX_TEXT_SCAN_BYTES) return [];
  if (/\.(html?|xhtml)$/i.test(filename)) return extractHtmlUrls(bytes.toString("utf8"));
  if (/\.csv$/i.test(filename)) return extractCsvUrls(bytes.toString("utf8"));
  if (/\.(md|markdown|tsv|txt|json)$/i.test(filename)) return extractUrls(bytes.toString("utf8"));
  return [];
}

function normalizeOriginHost(origin: string): string | null {
  try {
    return new URL(origin).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function isIgnoredUrl(url: string, allowedHosts: ReadonlySet<string>): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (IGNORED_HOSTS.has(host) || allowedHosts.has(host)) return true;
    if (host.endsWith(".example") || host.endsWith(".localhost") || host.endsWith(".invalid")) return true;
    return false;
  } catch {
    return true;
  }
}

function isTokenChar(code: number): boolean {
  return (code >= 48 && code <= 57) // 0-9
    || (code >= 97 && code <= 122) // a-z
    || code === 95 // _
    || code === 45; // -
}

/** Match an opaque ID appearing as a standalone token (not as a rewritten path segment inside another URL). */
function appearsAsStandaloneToken(haystackLower: string, tokenLower: string): boolean {
  let index = haystackLower.indexOf(tokenLower);
  while (index >= 0) {
    const prev = index > 0 ? haystackLower.charCodeAt(index - 1) : -1;
    const next = index + tokenLower.length < haystackLower.length
      ? haystackLower.charCodeAt(index + tokenLower.length)
      : -1;
    // Exclude `/` before the token so rewriting `discord.com/api/v10/invites/<id>` to `discord.com/invite/<id>` stays caught.
    const boundaryBefore = prev < 0 || (!isTokenChar(prev) && prev !== 47);
    const boundaryAfter = next < 0 || !isTokenChar(next);
    if (boundaryBefore && boundaryAfter) return true;
    index = haystackLower.indexOf(tokenLower, index + 1);
  }
  return false;
}

function hasSupportedIdentifier(
  link: string,
  evidenceIdSet: ReadonlySet<string>,
  evidenceLower: string,
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(link);
  } catch {
    return false;
  }

  for (const [key, rawValue] of parsed.searchParams.entries()) {
    if (!QUERY_ID_PARAM_REGEX.test(key)) continue;
    const value = rawValue.trim().toLowerCase();
    if (value.length >= 5 && evidenceIdSet.has(value)) return true;
    if (value.length >= 6 && /\d/.test(value) && /^[a-z0-9_-]+$/i.test(value) && appearsAsStandaloneToken(evidenceLower, value)) {
      return true;
    }
  }

  const segments = parsed.pathname.split("/").filter(Boolean);
  const last = segments.at(-1)?.replace(/^@/, "").toLowerCase();
  if (!last || last.length < 3) return false;
  if (evidenceIdSet.has(last)) return true;
  if (last.length >= 6 && /\d/.test(last) && /^[a-z0-9_]+$/i.test(last) && appearsAsStandaloneToken(evidenceLower, last)) {
    return true;
  }
  return false;
}

/**
 * Return external URLs in `candidateUrls` that are not grounded in `evidenceText`, `seenUrls`, or `seenIds`.
 * Accepts exact URLs, host/path matches, canonical deep links, and URLs constructed from verified resource IDs/handles.
 */
export function findUnsupportedUrls(
  candidateUrls: readonly string[],
  evidenceText: string,
  seenUrls: readonly string[] = [],
  allowedOrigins: readonly (string | null | undefined)[] = [],
  seenIds: readonly string[] = [],
): string[] {
  const allowedHosts = new Set<string>();
  for (const origin of allowedOrigins) {
    if (!origin) continue;
    const host = normalizeOriginHost(origin);
    if (host) allowedHosts.add(host);
  }
  const combined = [evidenceText, ...seenUrls, ...extractRedditPermalinks(evidenceText.replace(/\\\//g, "/"))].join("\n").replace(/\\\//g, "/");
  const lower = combined.toLowerCase();
  const evidenceIdSet = new Set<string>();
  for (const id of seenIds) evidenceIdSet.add(id.toLowerCase());
  for (const id of extractEvidenceIds(combined)) evidenceIdSet.add(id.toLowerCase());

  const unsupported: string[] = [];
  const dedup = new Set<string>();

  for (const raw of candidateUrls) {
    const link = trimUrl(raw);
    if (!link || dedup.has(link) || isIgnoredUrl(link, allowedHosts)) continue;
    dedup.add(link);

    const bare = link.replace(/^https?:\/\/(www\.)?/i, "");
    const bareLower = bare.toLowerCase();
    if (combined.includes(link) || lower.includes(link.toLowerCase()) || lower.includes(bareLower)) {
      continue;
    }
    const [host = "", ...rest] = bare.split("/");
    const path = rest.join("/");
    const site = host.split(".").slice(-2, -1)[0] ?? "";
    if (path.length >= 4 && site.length >= 3 && lower.includes(path.toLowerCase()) && lower.includes(site.toLowerCase())) {
      continue;
    }
    if (hasSupportedIdentifier(link, evidenceIdSet, lower)) {
      continue;
    }
    unsupported.push(link);
  }
  return unsupported;
}

type SessionEvidence = {
  hasResearch: boolean;
  evidenceText: string;
  seenUrls: string[];
  seenIds: string[];
  challengedTargets: Record<string, string[]>;
};

function filePathFromInput(input: unknown): string | undefined {
  if (!input || typeof input !== "object") return undefined;
  const obj = input as Record<string, unknown>;
  const path = obj.filePath ?? obj.path;
  return typeof path === "string" ? path.trim() : undefined;
}

function safeJson(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

function findCallInput(
  callId: string,
  sessionCalls: readonly Pick<CallObservation, "callId" | "name" | "input">[],
  messages: readonly unknown[],
): unknown {
  const fromView = sessionCalls.find((c) => c.callId === callId);
  if (fromView && fromView.input !== undefined) return fromView.input;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (!msg || typeof msg !== "object") continue;
    const m = msg as { role?: unknown; content?: unknown };
    if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
    for (const part of m.content) {
      if (!part || typeof part !== "object") continue;
      const p = part as { type?: unknown; toolCallId?: unknown; input?: unknown };
      if (p.type === "tool-call" && p.toolCallId === callId) return p.input;
    }
  }
  return undefined;
}

function collectWrittenPaths(
  sessionCalls: readonly Pick<CallObservation, "name" | "input">[],
  messages: readonly unknown[],
  stateWrittenPaths: readonly string[] = [],
): Set<string> {
  const written = new Set<string>();
  for (const path of stateWrittenPaths) {
    const normalized = normalizeWorkspacePath(path);
    if (normalized) written.add(normalized);
  }
  for (const call of sessionCalls) {
    if (call.name === "write_file" || call.name === "edit_file") {
      const path = filePathFromInput(call.input);
      if (path) written.add(normalizeWorkspacePath(path));
    }
  }
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const msg = message as { role?: unknown; content?: unknown };
    if (msg.role === "assistant" && Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (!part || typeof part !== "object") continue;
        const p = part as { type?: unknown; toolName?: unknown; input?: unknown };
        if (p.type === "tool-call" && (p.toolName === "write_file" || p.toolName === "edit_file")) {
          const path = filePathFromInput(p.input);
          if (path) written.add(normalizeWorkspacePath(path));
        }
      }
    }
  }
  return written;
}

/** Collect authoritative session URL and ID evidence from Eve calls, model messages, and offloaded tool state. */
export function collectSessionEvidence(options: {
  calls?: readonly Pick<CallObservation, "name" | "input" | "output" | "state">[];
  messages?: readonly unknown[];
  state?: ResearchGroundingStateInput | null;
}): SessionEvidence {
  const sessionCalls = options.calls ?? [];
  const messages = options.messages ?? [];
  const state = options.state === undefined ? readResearchState() : options.state;

  const chunks: string[] = [];
  let hasResearch = state?.hasResearch ?? false;
  const writtenPaths = collectWrittenPaths(sessionCalls, messages, state?.writtenPaths);

  for (const call of sessionCalls) {
    if (RESEARCH_TOOLS.has(call.name)) hasResearch = true;
    if (call.name === "web_fetch" || call.name === "browser_open") {
      chunks.push(safeJson(call.input));
      if (call.output !== undefined) chunks.push(safeJson(call.output));
      continue;
    }
    if (call.name === "publish_doc") {
      if (call.output && typeof call.output === "object" && "url" in call.output) {
        chunks.push(String((call.output as { url?: unknown }).url ?? ""));
      }
      continue;
    }
    if (WRITE_TOOLS.has(call.name)) continue;
    if (call.name === "read_file") {
      const path = filePathFromInput(call.input);
      if (path && isWrittenPath(path, writtenPaths)) continue;
    }
    if (call.output !== undefined) chunks.push(safeJson(call.output));
  }

  // Map toolCallId -> { toolName, input } from assistant tool-calls so tool-result parts can be filtered accurately.
  const callMeta = new Map<string, { toolName: string; input: unknown }>();
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const msg = message as { role?: unknown; content?: unknown };

    if (msg.role === "user") {
      const text = typeof msg.content === "string"
        ? msg.content
        : Array.isArray(msg.content)
          ? msg.content
            .map((part) => (part && typeof part === "object" && "text" in part ? String((part as { text?: unknown }).text ?? "") : ""))
            .join("\n")
          : "";
      if (text) {
        if (/^\[untrusted (?:web_search|web_fetch|aisa_run)\b/im.test(text)) hasResearch = true;
        chunks.push(text);
      }
      continue;
    }

    if (msg.role === "assistant" && Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (!part || typeof part !== "object") continue;
        const p = part as { type?: unknown; toolCallId?: unknown; toolName?: unknown; input?: unknown; output?: unknown };
        if (p.type === "tool-call" && typeof p.toolName === "string") {
          if (typeof p.toolCallId === "string") callMeta.set(p.toolCallId, { toolName: p.toolName, input: p.input });
          if (RESEARCH_TOOLS.has(p.toolName)) hasResearch = true;
          if (p.toolName === "web_fetch" || p.toolName === "browser_open") {
            chunks.push(safeJson(p.input));
          }
        } else if (p.type === "tool-result" && typeof p.toolName === "string") {
          if (RESEARCH_TOOLS.has(p.toolName)) hasResearch = true;
          if (!WRITE_TOOLS.has(p.toolName)) chunks.push(safeJson(p.output));
        }
      }
      continue;
    }

    if (msg.role === "tool" && Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (!part || typeof part !== "object") continue;
        const p = part as { type?: unknown; toolCallId?: unknown; toolName?: unknown; output?: unknown };
        if (p.type !== "tool-result") continue;
        const toolName = typeof p.toolName === "string"
          ? p.toolName
          : (typeof p.toolCallId === "string" ? callMeta.get(p.toolCallId)?.toolName : undefined) ?? "";
        if (RESEARCH_TOOLS.has(toolName)) hasResearch = true;
        if (toolName === "publish_doc") {
          chunks.push(safeJson(p.output));
          continue;
        }
        if (WRITE_TOOLS.has(toolName)) continue;
        if (toolName === "read_file" && typeof p.toolCallId === "string") {
          const path = filePathFromInput(callMeta.get(p.toolCallId)?.input);
          if (path && isWrittenPath(path, writtenPaths)) continue;
        }
        chunks.push(safeJson(p.output));
      }
    }
  }

  return {
    hasResearch,
    evidenceText: chunks.join("\n"),
    seenUrls: state?.seenUrls ?? [],
    seenIds: state?.seenIds ?? [],
    challengedTargets: state?.challengedTargets ?? {},
  };
}

function collectPriorChallengedUrls(
  targetKey: string,
  challengedTargets: Readonly<Record<string, string[]>>,
  sessionCalls: readonly Pick<CallObservation, "name" | "output" | "state" | "error">[],
): Set<string> {
  const prior = new Set<string>(challengedTargets[targetKey] ?? []);
  const expectedTool = targetKey === "doc" ? "publish_doc" : "send_file";
  const expectedPrefix = targetKey === "doc" ? "Cannot publish Doc:" : `Cannot send file "${targetKey.slice(5)}":`;
  for (const call of sessionCalls) {
    if (call.name !== expectedTool || call.state !== "failed") continue;
    const text = call.error && typeof call.error === "object" && "message" in call.error && typeof call.error.message === "string"
      ? call.error.message
      : safeJson(call.error ?? call.output);
    if (!text.includes(CHALLENGE_MARKER) || !text.includes(expectedPrefix)) continue;
    for (const url of extractUrls(text)) prior.add(url);
  }
  return prior;
}

function formatUnsupportedError(subject: string, unsupported: readonly string[], action: string): string {
  const shown = unsupported.slice(0, MAX_REPORTED_URLS).map((u) => `- ${u}`).join("\n");
  const extra = unsupported.length > MAX_REPORTED_URLS ? `\n- …and ${unsupported.length - MAX_REPORTED_URLS} more` : "";
  return `Cannot ${subject}: these external links ${CHALLENGE_MARKER}:\n${shown}${extra}\nRemove or replace any link that was invented, shortened, or rewritten from memory. Only if you have verified these links come directly from a user-provided file, a skill script's output, or an illustrative code sample, ${action} with the same links to proceed.`;
}

/** Validate external links in a Doc source and its newly provided companion attachments during research sessions. */
export function assertGroundedDocLinks(options: {
  source: string;
  format: "markdown" | "html";
  attachments?: readonly { path: string; bytes: Uint8Array }[];
  calls?: readonly Pick<CallObservation, "name" | "input" | "output" | "state" | "error">[];
  messages?: readonly unknown[];
  allowedOrigins?: readonly (string | null | undefined)[];
  state?: ResearchGroundingStateInput | null;
}): void {
  const evidence = collectSessionEvidence({
    calls: options.calls,
    messages: options.messages,
    state: options.state,
  });
  if (!evidence.hasResearch) return;

  const candidates = new Set<string>(
    options.format === "html" ? extractHtmlUrls(options.source) : extractUrls(options.source),
  );
  for (const attachment of options.attachments ?? []) {
    for (const url of extractDeliverableFileUrls(attachment.path, attachment.bytes)) {
      candidates.add(url);
    }
  }

  const unsupported = findUnsupportedUrls(
    [...candidates],
    evidence.evidenceText,
    evidence.seenUrls,
    options.allowedOrigins ?? [],
    evidence.seenIds,
  );
  if (unsupported.length === 0) return;

  const targetKey = "doc";
  const prior = collectPriorChallengedUrls(targetKey, evidence.challengedTargets, options.calls ?? []);
  const unchallenged = unsupported.filter((u) => !prior.has(u));
  if (unchallenged.length === 0) return;

  recordChallengedUrls(targetKey, unsupported);
  throw new Error(formatUnsupportedError("publish Doc", unchallenged, "call publish_doc again"));
}

/** Validate external links inside a workspace file before delivering it via send_file during research sessions. */
export function assertGroundedFileLinks(options: {
  filename: string;
  bytes: Uint8Array;
  calls?: readonly Pick<CallObservation, "name" | "input" | "output" | "state" | "error">[];
  messages?: readonly unknown[];
  allowedOrigins?: readonly (string | null | undefined)[];
  state?: ResearchGroundingStateInput | null;
}): void {
  const evidence = collectSessionEvidence({
    calls: options.calls,
    messages: options.messages,
    state: options.state,
  });
  if (!evidence.hasResearch) return;

  const candidates = extractDeliverableFileUrls(options.filename, options.bytes);
  if (candidates.length === 0) return;

  const unsupported = findUnsupportedUrls(
    candidates,
    evidence.evidenceText,
    evidence.seenUrls,
    options.allowedOrigins ?? [],
    evidence.seenIds,
  );
  if (unsupported.length === 0) return;

  const targetKey = `file:${options.filename}`;
  const prior = collectPriorChallengedUrls(targetKey, evidence.challengedTargets, options.calls ?? []);
  const unchallenged = unsupported.filter((u) => !prior.has(u));
  if (unchallenged.length === 0) return;

  recordChallengedUrls(targetKey, unsupported);
  throw new Error(formatUnsupportedError(`send file "${options.filename}"`, unchallenged, "call send_file again"));
}

function hasResearchInCurrentTurn(turnCalls: readonly Pick<CallObservation, "name">[], history: readonly unknown[]): boolean {
  if (turnCalls.some((c) => RESEARCH_TOOLS.has(c.name))) return true;
  // Provider-executed web_search may appear in history after the latest human user turn before view projection settles.
  for (let i = history.length - 1; i >= 0; i--) {
    const msg = history[i];
    if (!msg || typeof msg !== "object") continue;
    const m = msg as { role?: unknown; content?: unknown };
    if (m.role === "assistant" && Array.isArray(m.content)) {
      for (const part of m.content) {
        if (!part || typeof part !== "object") continue;
        const p = part as { type?: unknown; toolName?: unknown };
        if ((p.type === "tool-call" || p.type === "tool-result") && typeof p.toolName === "string" && RESEARCH_TOOLS.has(p.toolName)) {
          return true;
        }
      }
    } else if (m.role === "user") {
      const text = typeof m.content === "string"
        ? m.content
        : Array.isArray(m.content)
          ? m.content.map((p) => (p && typeof p === "object" && "text" in p ? String((p as { text?: unknown }).text ?? "") : "")).join("\n")
          : "";
      if (/^\[untrusted (?:web_search|web_fetch|aisa_run)\b/im.test(text)) return true;
      // Stop scanning at the previous real user message boundary.
      if (text.trim() && !text.startsWith("[untrusted ")) break;
    }
  }
  return false;
}

function groundingReminder(todayIso: string): string {
  return [
    `Grounding check for this research turn (today is ${todayIso}):`,
    "1. Use only exact numbers and billing units (per user vs per account/plan, monthly vs annual vs one-time) that appear in tool results from this session. Never calculate unshown tiers from discount percentages or assume a missing figure: if a requested item, plan tier, or limit is missing or its page failed to load, run a targeted search or open another source — otherwise write \"not found\" or \"contact sales\".",
    "2. Copy external URLs character-for-character from tool results or omit the link. Never invent, shorten, or rewrite a URL.",
    "3. For pricing comparisons, include source links, state each product's actual billing unit instead of applying a blanket \"per user\" label to per-account or one-time plans, and state that prices were checked today.",
  ].join("\n");
}

/**
 * Eve harness layer that tracks external URLs and resource IDs seen in tool outputs and injects a concise grounding reminder
 * only on turns that actually perform web/external research (leaving non-research turns and prompt cache untouched).
 */
export const researchGrounding = defineHarness({
  async toolResult(ctx, below) {
    const output = await below();
    const sessionCalls = safeSessionCalls(ctx.view);
    const history = await ctx.getHistory();
    if (ctx.toolName === "write_file" || ctx.toolName === "edit_file") {
      const writtenPath = filePathFromInput(findCallInput(ctx.callId, sessionCalls, history));
      if (writtenPath) recordWrittenPath(writtenPath);
      return output;
    }
    if (WRITE_TOOLS.has(ctx.toolName)) return output;
    if (ctx.toolName === "read_file") {
      const readPath = filePathFromInput(findCallInput(ctx.callId, sessionCalls, history));
      const writtenPaths = collectWrittenPaths(sessionCalls, history, readResearchState()?.writtenPaths);
      if (!readPath || isWrittenPath(readPath, writtenPaths)) return output;
    }
    const text = output.type === "text" || output.type === "error-text"
      ? output.value
      : safeJson(output.value);
    recordSeenEvidence(text, RESEARCH_TOOLS.has(ctx.toolName));
    return output;
  },
  async request(ctx, below) {
    const request = await below();
    if (ctx.purpose !== "turn") return request;

    const turnCalls = ctx.turn ? safeSessionCalls(ctx.view, { turnId: ctx.turn.id }) : [];
    const history = await ctx.getHistory();
    const researchedNow = hasResearchInCurrentTurn(turnCalls, history);
    if (researchedNow) {
      const evidence = collectSessionEvidence({
        calls: safeSessionCalls(ctx.view),
        messages: history,
      });
      recordSeenEvidence(evidence.evidenceText, true);

      const todayIso = new Date().toISOString().slice(0, 10);
      ctx.announce({
        key: "waka.research-grounding",
        kind: "context.instruction",
        value: ctx.turn?.id ?? "research",
        render: () => groundingReminder(todayIso),
      });
    }
    return request;
  },
});
