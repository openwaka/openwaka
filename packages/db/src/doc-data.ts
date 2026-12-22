/**
 * Live data in interactive HTML Docs: what a source is, which fields may leave the server, and how rows get into a page.
 * Reading an account happens in apps/web/lib/api/doc-data.ts.
 */
import type { Database } from "./client";

export const DOC_DATA_MAX_SOURCES = 10;
export const DOC_DATA_MAX_FIELDS = 40;
export const DOC_DATA_MIN_REFRESH_MINUTES = 5;
export const DOC_DATA_DEFAULT_REFRESH_MINUTES = 60;
export const DOC_DATA_MAX_REFRESH_MINUTES = 24 * 60;
/** Measured after field selection. */
export const DOC_DATA_MAX_BYTES = 256 * 1024;
/** Rows older than this are never shown. */
export const DOC_DATA_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const DOC_DATA_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;

/** `rows` is the path to the list, empty when the result is the list. `fields` are the only values kept from each row. */
export type DocDataSelection = { rows: string; fields: string[] };

/** A Doc whose current version has live data is called a Site. Only the name differs, so nothing stores it. */
export type DocKind = "doc" | "site";
export function docKind(currentVersionHasSources: boolean): DocKind {
  return currentVersionHasSources ? "site" : "doc";
}

/** What the publisher approved. Exactly one of the three account columns is set. */
export type DocDataSource = {
  name: string;
  /** The member who approved it. A personal account must still be theirs at every read. */
  memberId: string;
  connectionId: string | null;
  customApiId: string | null;
  mcpServerId: string | null;
  /** Connector action ID, API path or MCP tool name. */
  operation: string;
  input: Record<string, unknown>;
  selection: DocDataSelection;
  refreshMinutes: number;
};

/** Safe categories only. Upstream text never reaches a viewer. `not_allowed` means reading stopped and the rows were erased. */
export const DOC_DATA_ERRORS = ["not_allowed", "rejected", "shape", "sign_in", "timeout", "too_large", "unavailable"] as const;
export type DocDataError = typeof DOC_DATA_ERRORS[number];

export type DocDataRecord = DocDataSource & {
  versionId: string;
  data: string | null;
  fetchedAt: Date | null;
  /** When the next refresh may run. Moving it forward claims the refresh, so it is also the lease and the backoff. */
  nextAttemptAt: Date;
  lastError: DocDataError | null;
};

/** Where sources and their last rows live. Every write names the `nextAttemptAt` it saw, so a stale writer changes nothing. */
export interface DocDataStore {
  /** Which of these versions have sources. */
  live(versionIds: string[]): Promise<Set<string>>;
  list(versionId: string, tx?: Database): Promise<DocDataRecord[]>;
  /** Attach sources to a new version and erase the rows of the one it replaces, in the publication's transaction. */
  save(tx: Database, versionId: string, sources: readonly DocDataSource[], replacedVersionId?: string): Promise<void>;
  /** Take the refresh when nobody else has. */
  claim(source: Pick<DocDataRecord, "versionId" | "name" | "nextAttemptAt">, until: Date): Promise<boolean>;
  /** Save a finished refresh while the claim is still this one. */
  settle(source: Pick<DocDataRecord, "versionId" | "name">, claim: Date, result: DocDataResult): Promise<boolean>;
  /** Erase the rows and drop any claim, so a refresh already in flight cannot save. */
  erase(source: Pick<DocDataRecord, "versionId" | "name">, now: Date): Promise<void>;
}
export type DocDataResult = { nextAttemptAt: Date } & (
  | { data: string; fetchedAt: Date; lastError: null }
  | { lastError: DocDataError }
);

export class DocDataFailure extends Error {
  constructor(public readonly code: DocDataError) { super(code); }
}

type Plain = Record<string, unknown>;
const isPlain = (value: unknown): value is Plain => value !== null && typeof value === "object" && !Array.isArray(value);
const isScalar = (value: unknown) => value === null || ["string", "number", "boolean"].includes(typeof value);

/** Dotted names such as `owner.name`. No wildcards, indexes or expressions. */
export function isDocDataPath(path: string) {
  return path.length <= 200 && path.split(".").every(part =>
    part.length > 0 && part.length <= 100 && !/\p{Cc}/u.test(part) && !["__proto__", "constructor", "prototype"].includes(part));
}

export function isDocDataSelection({ rows, fields }: DocDataSelection) {
  return (rows === "" || isDocDataPath(rows)) && fields.length > 0 && fields.length <= DOC_DATA_MAX_FIELDS && fields.every(isDocDataPath)
    // `owner` next to `owner.name` would be two answers for one value.
    && fields.every((field, index) => fields.every((other, at) => at === index || (other !== field && !other.startsWith(field + "."))));
}

function at(value: unknown, path: string) {
  let current = value;
  for (const part of path ? path.split(".") : []) {
    if (!isPlain(current) || !Object.hasOwn(current, part)) return undefined;
    current = current[part];
  }
  return current;
}

/**
 * Keep only the allowed fields of each row. A field that holds an object is dropped, because its contents were never
 * approved. `missing` lists the fields no row has as a plain value.
 */
export function selectDocRows(output: unknown, { rows: path, fields }: DocDataSelection) {
  let list = at(output, path);
  if (isPlain(list)) list = [list];
  if (!Array.isArray(list)) throw new DocDataFailure("shape");
  const missing = new Set(fields);
  const rows = list.map(item => {
    const row: Plain = {};
    for (const field of fields) {
      const value = at(item, field);
      if (!isScalar(value) && !(Array.isArray(value) && value.every(isScalar))) continue;
      missing.delete(field);
      const parts = field.split("."), last = parts.pop()!;
      let target = row;
      for (const part of parts) target = (target[part] ??= {}) as Plain;
      target[last] = value;
    }
    return row;
  });
  const data = JSON.stringify(rows);
  if (Buffer.byteLength(data) > DOC_DATA_MAX_BYTES) throw new DocDataFailure("too_large");
  return { rows, data, missing: rows.length ? [...missing] : [] };
}

/** Two definitions are the same consent only when nothing the publisher read on the card differs. Key order does not count. */
export function docDataFingerprint(sources: readonly DocDataSource[]) {
  const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted)
    : isPlain(value) ? Object.keys(value).sort().map(key => [key, sorted(value[key])]) : value;
  return JSON.stringify([...sources].sort((a, b) => a.name < b.name ? -1 : 1).map(s => [
    s.name, s.memberId, s.connectionId, s.customApiId, s.mcpServerId, s.operation, sorted(s.input), s.selection.rows, s.selection.fields, s.refreshMinutes,
  ]));
}

/** What a page gets for one source. `updatedAt` is null when there is nothing to show. */
export type DocDataView = { rows: unknown[]; updatedAt: string | null; stale: boolean };

export function docDataView(record: Pick<DocDataRecord, "data" | "fetchedAt" | "refreshMinutes">, now = new Date()): DocDataView {
  const age = record.fetchedAt ? now.getTime() - record.fetchedAt.getTime() : Infinity;
  if (record.data === null || age > DOC_DATA_MAX_AGE_MS) return { rows: [], updatedAt: null, stale: true };
  return { rows: JSON.parse(record.data) as unknown[], updatedAt: record.fetchedAt!.toISOString(), stale: age > record.refreshMinutes * 60_000 };
}

/** Names the page asks for in plain sight. A computed name cannot be checked and gets no rows. */
export function docDataNames(html: string) {
  return [...new Set([...html.matchAll(/\bwaka\s*\.\s*data\s*\(\s*(["'`])([^"'`\\$]{1,100})\1/g)].map(match => match[2]!))];
}

/** JSON that cannot end its script element, open a comment or break a JavaScript string. */
export function docDataJson(views: Record<string, DocDataView>) {
  return JSON.stringify(views).replace(/[<>&\u2028\u2029]/g, char => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));
}

/**
 * Runs before anything the author wrote. It removes the one network API the frame's policy cannot block (WebRTC), then
 * offers `waka.data(name, callback)`. A page whose rows are gone says so itself, so a download or a PDF is not read as empty.
 */
const SCRIPT = String.raw`
(() => {
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection", "WebTransport"]) {
    try { Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false }); } catch {}
  }
  const gone = {
    en: "Live data is not available right now, so this page is incomplete.",
    zh: "实时数据目前不可用，此页面内容不完整。",
    pt: "Os dados ao vivo não estão disponíveis no momento. Esta página está incompleta.",
    de: "Live-Daten sind derzeit nicht verfügbar. Diese Seite ist unvollständig.",
  };
  const parse = JSON.parse, listeners = [], used = new Set();
  let views = parse(document.getElementById("waka-doc-data").textContent), notice;
  const view = (name) => Object.hasOwn(views, name) ? views[name] : { rows: [], updatedAt: null, stale: true };
  const show = () => {
    const missing = [...used].some((name) => view(name).updatedAt === null);
    if (missing && !notice?.isConnected) {
      notice = document.createElement("p");
      notice.className = "waka-callout is-warning";
      notice.setAttribute("role", "status");
      notice.dataset.wakaDataNotice = "";
      notice.textContent = gone[document.documentElement.lang.slice(0, 2).toLowerCase()] ?? gone.en;
      (document.querySelector(".waka-doc") ?? document.body).prepend(notice);
    } else if (!missing) notice?.remove();
  };
  const call = ({ name, callback }) => {
    // One failing callback must not stop the others.
    try { callback(structuredClone(view(name))); } catch (error) { console.error(error); }
  };
  const ready = (run) => document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", run, { once: true }) : queueMicrotask(run);
  window.waka = Object.freeze({
    data(name, callback) {
      const listener = { name: String(name), callback };
      ready(() => { listeners.push(listener); used.add(listener.name); call(listener); show(); });
    },
  });
  addEventListener("message", (event) => {
    if (window.parent === window || event.source !== window.parent || event.data?.type !== "waka:doc-data") return;
    views = event.data.sources;
    listeners.forEach(call);
    show();
  });
})();
`.replace(/^\s*\/\/.*$/gm, "").replace(/\n\s*/g, "\n");

const DATA_OPEN = '<script type="application/json" id="waka-doc-data" data-waka-ui-kit="">';
const EMPTY = DATA_OPEN + "{}</script>";

/** Goes into the head of a live Doc's snapshot, after the UI kit and before the author's tags. */
export const DOC_DATA_HEAD = `${EMPTY}<script data-waka-ui-kit="">${SCRIPT}</script>`;

/** Put the current rows into a stored snapshot. The first placeholder is ours: publication writes it ahead of the author's tags. */
export function withDocData(snapshot: Uint8Array, views: Record<string, DocDataView>) {
  const bytes = Buffer.from(snapshot);
  const start = bytes.indexOf(EMPTY);
  if (start < 0) return bytes;
  return Buffer.concat([bytes.subarray(0, start), Buffer.from(`${DATA_OPEN}${docDataJson(views)}</script>`), bytes.subarray(start + EMPTY.length)]);
}

const attribute = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/**
 * A downloaded page leaves the reader's protections behind. The file keeps them by framing the page in the same sandbox:
 * the frame inherits this policy, and `frame-src 'none'` stops it from navigating anywhere with the rows.
 */
export function docDataFile(page: Uint8Array, title: string) {
  return Buffer.from(`<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data:; frame-src 'none'; form-action 'none'; base-uri 'none'"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${attribute(title)}</title><style>html,body{margin:0;height:100%}iframe{display:block;width:100%;height:100%;border:0}</style></head><body><iframe sandbox="allow-scripts" title="${attribute(title)}" srcdoc="${attribute(Buffer.from(page).toString())}"></iframe></body></html>`);
}
