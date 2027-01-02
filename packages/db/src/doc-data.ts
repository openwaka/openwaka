/**
 * Live data in interactive HTML Docs: what a source is, which fields may leave the server, and how rows get into a page.
 * Reading an account happens in apps/web/lib/api/doc-data.ts.
 */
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

/** `rows` is the path to the list, empty when the result is the list. `fields` are the only values kept from each row. `accountField` (Sites with sign-in only) scopes client rows to their account. */
export type DocDataSelection = { rows: string; fields: string[]; accountField?: string };

/** Derive the Site label from the current version. */
export type DocKind = "doc" | "site";
export function docKind(currentVersionHasSources: boolean, format?: import("./doc-source").DocSourceFormat): DocKind {
  return currentVersionHasSources || format === "app" ? "site" : "doc";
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
export type DocDataError = "not_allowed" | "rejected" | "shape" | "sign_in" | "timeout" | "too_large" | "unavailable";

export type DocDataRecord = DocDataSource & {
  versionId: string;
  data: string | null;
  fetchedAt: Date | null;
  /** When the next refresh may run. Moving it forward claims the refresh, so it is also the lease and the backoff. */
  nextAttemptAt: Date;
  lastError: DocDataError | null;
};

export class DocDataFailure extends Error {
  constructor(public readonly code: DocDataError) { super(code); }
}

type Plain = Record<string, unknown>;
const isPlain = (value: unknown): value is Plain => value !== null && typeof value === "object" && !Array.isArray(value);
const isScalar = (value: unknown) => value === null || ["string", "number", "boolean"].includes(typeof value);

/** Dotted names such as `owner.name`. No wildcards, indexes or expressions. */
function isDocDataPath(path: string) {
  return path.length <= 200 && path.split(".").every(part =>
    part.length > 0 && part.length <= 100 && !/\p{Cc}/u.test(part) && !["__proto__", "constructor", "prototype"].includes(part));
}

export function isDocDataSelection({ rows, fields, accountField }: DocDataSelection) {
  return (rows === "" || isDocDataPath(rows)) && fields.length > 0 && fields.length <= DOC_DATA_MAX_FIELDS && fields.every(isDocDataPath)
    // `owner` next to `owner.name` would be two answers for one value.
    && fields.every((field, index) => fields.every((other, at) => at === index || (other !== field && !other.startsWith(field + "."))))
    && (accountField === undefined || (isDocDataPath(accountField) && fields.includes(accountField)));
}

function at(value: unknown, path: string) {
  let current = value;
  for (const part of path ? path.split(".") : []) {
    if (!isPlain(current) || !Object.hasOwn(current, part)) return undefined;
    current = current[part];
  }
  return current;
}

function isSheetValueRange(value: unknown): value is { range: string; majorDimension?: string; values?: unknown[][] } {
  if (!isPlain(value) || typeof value.range !== "string") return false;
  if (!Object.keys(value).every(key => key === "range" || key === "majorDimension" || key === "values")) return false;
  if (value.majorDimension !== undefined && typeof value.majorDimension !== "string") return false;
  if (value.values === undefined) return value.majorDimension !== undefined;
  if (!Array.isArray(value.values) || !value.values.every(Array.isArray)) return false;
  return value.majorDimension !== undefined || value.values.length > 0;
}

function isSheetBatchResponse(value: unknown): value is { spreadsheetId?: string; valueRanges: unknown[] } {
  if (!isPlain(value) || !Array.isArray(value.valueRanges)) return false;
  if (!Object.keys(value).every(key => key === "spreadsheetId" || key === "valueRanges")) return false;
  if (value.spreadsheetId !== undefined && typeof value.spreadsheetId !== "string") return false;
  return value.valueRanges.every(isSheetValueRange);
}

function unwrapSheetRows(output: unknown, path: string, list: unknown[]): unknown[] {
  if (path === "values" || path.endsWith(".values")) {
    const parent = at(output, path === "values" ? "" : path.slice(0, -".values".length));
    if (isSheetValueRange(parent) && parent.majorDimension !== undefined && parent.majorDimension !== "ROWS") {
      throw new DocDataFailure("shape");
    }
  }
  if (list.length === 1 && isSheetBatchResponse(list[0])) {
    list = list[0].valueRanges;
    if (list.length !== 1) throw new DocDataFailure("shape");
  }
  if (list.length > 0 && list.some(isSheetValueRange)) {
    if (list.length !== 1 || !isSheetValueRange(list[0])) throw new DocDataFailure("shape");
    const range = list[0];
    if ((range.majorDimension !== undefined && range.majorDimension !== "ROWS") || !Array.isArray(range.values)) {
      throw new DocDataFailure("shape");
    }
    return range.values;
  }
  return list;
}

const isBlankCell = (value: unknown) => value === undefined || value === null || (typeof value === "string" && value.trim() === "");

function tabularObjects(list: unknown[], fields: readonly string[], accountField?: string): Plain[] {
  if (!list.every(Array.isArray)) throw new DocDataFailure("shape");
  const [headerRow, ...dataRows] = list;
  const counts = new Map<string, { count: number; index: number }>();
  for (let i = 0; i < headerRow!.length; i++) {
    const cell = headerRow![i];
    if (typeof cell !== "string") continue;
    const entry = counts.get(cell);
    counts.set(cell, entry ? { count: entry.count + 1, index: entry.index } : { count: 1, index: i });
  }
  const required = accountField !== undefined && !fields.includes(accountField) ? [...fields, accountField] : fields;
  const columns: [string, number][] = [];
  for (const field of required) {
    if (field.trim().length === 0 || field.includes(".") || !isDocDataPath(field)) throw new DocDataFailure("shape");
    const match = counts.get(field);
    if (!match || match.count !== 1) throw new DocDataFailure("shape");
    columns.push([field, match.index]);
  }
  const rows: Plain[] = [];
  for (const cells of dataRows) {
    if (cells.every(isBlankCell)) continue;
    const row: Plain = {};
    for (const [field, index] of columns) {
      if (index < cells.length) row[field] = cells[index];
    }
    rows.push(row);
  }
  return rows;
}

/**
 * Keep only the allowed fields of each row. A field that holds an object is dropped, because its contents were never
 * approved. `missing` lists the fields no row has as a plain value.
 */
export function selectDocRows(output: unknown, { rows: path, fields, accountField }: DocDataSelection) {
  const value = at(output, path);
  const raw = isPlain(value) ? [value] : value;
  if (!Array.isArray(raw)) throw new DocDataFailure("shape");
  const unwrapped = unwrapSheetRows(output, path, raw);
  const list = unwrapped.length > 0 && Array.isArray(unwrapped[0]) ? tabularObjects(unwrapped, fields, accountField) : unwrapped;
  const missing = new Set(fields);
  const rows = list.map(item => {
    const row: Plain = {};
    for (const field of fields) {
      const value = at(item, field);
      if (!isScalar(value) && !(Array.isArray(value) && value.every(isScalar))) continue;
      missing.delete(field);
      const parts = field.split("."), last = parts.pop()!;
      let target = row;
      for (const part of parts) {
        if (!Object.hasOwn(target, part)) target[part] = {};
        target = target[part] as Plain;
      }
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
    ...(s.selection.accountField ? [s.selection.accountField] : []),
  ]));
}

/** What a page gets for one source. `updatedAt` is null when there is nothing to show. */
export type DocDataView = { rows: unknown[]; updatedAt: string | null; stale: boolean };

/** What a Site with sign-in gets for one source. `stopped` is true once the connected account or permission is revoked/disconnected. */
export type SiteDataView = DocDataView & { stopped: boolean };

export function docDataView(record: Pick<DocDataRecord, "data" | "fetchedAt" | "refreshMinutes">, now = new Date()): DocDataView {
  const age = record.fetchedAt ? now.getTime() - record.fetchedAt.getTime() : Infinity;
  if (record.data === null || age > DOC_DATA_MAX_AGE_MS) return { rows: [], updatedAt: null, stale: true };
  return { rows: JSON.parse(record.data) as unknown[], updatedAt: record.fetchedAt!.toISOString(), stale: age > record.refreshMinutes * 60_000 };
}

/** Server-side client isolation for live data in Sites with sign-in. Default-deny when `accountField` is absent. */
export function filterDocRowsForAccount(rows: unknown[], accountField: string | undefined, account: string | null | undefined): unknown[] {
  if (!accountField || !account) return [];
  return rows.filter(row => {
    const value = at(row, accountField);
    return (typeof value === "string" || typeof value === "number") && String(value) === account;
  });
}

export function siteDataView(
  record: Pick<DocDataRecord, "data" | "fetchedAt" | "refreshMinutes" | "lastError" | "selection">,
  viewer: { role: "team" | "client"; account?: string | null },
  now = new Date(),
): SiteDataView {
  const base = docDataView(record, now);
  const stopped = record.lastError === "not_allowed";
  if (stopped) return { rows: [], updatedAt: null, stale: true, stopped: true };
  const rows = viewer.role === "client"
    ? filterDocRowsForAccount(base.rows, record.selection.accountField, viewer.account)
    : base.rows;
  return { ...base, rows, stopped: false };
}

/** Names the page asks for in plain sight. A computed name cannot be checked and gets no rows. */
export function docDataNames(html: string) {
  return [...new Set([...html.matchAll(/\bwaka\s*\.\s*data\s*\(\s*(["'`])([^"'`\\$]{1,100})\1/g)].map(match => match[2]!))];
}

/** JSON that cannot end its script element, open a comment or break a JavaScript string. */
export function docDataJson(views: Record<string, DocDataView>) {
  return JSON.stringify(views).replace(/[<>&\u2028\u2029]/g, char => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));
}

/** The policy the script below needs. Every response that carries rows sends it. */
export const DOC_DATA_CSP = "require-trusted-types-for 'script'; trusted-types default";

/** `link` can load or connect before a content policy is asked (prerender, preconnect). The others hold a fresh window. */
const BLOCKED_TAGS = "link|iframe|frame|object|embed|fencedframe";
/** Such a tag in HTML or, with a prefix, in XML. Script text counts too, so an author learns at publication and not from an empty page. */
export const DOC_DATA_BLOCKED_HTML = new RegExp(String.raw`<(?:[^\s<>\/]*:)?(?:${BLOCKED_TAGS})[\s\/>]`, "i");

/**
 * Runs before anything the author wrote and closes what a content policy leaves open. It removes the constructors that reach the
 * network without asking the policy (WebRTC, media artwork), and keeps the page from ever holding a `BLOCKED_TAGS` element: every
 * method that creates an element by name refuses them, customized built-in elements are off, and the Trusted Types policy drops
 * HTML that contains them or hides them behind an XML entity. The policy requires a named sink. Streaming writes and newer
 * HTML methods outside the policy are disabled. `javascript:` addresses are refused because they can replace the page.
 * It uses builtins saved at the start, because the author can replace them. A browser without Trusted Types gets no rows.
 *
 * Then it offers `waka.data(name, callback)`. A name without rows, or without a source because its account was deleted, calls
 * back with an empty, stale result. The page says so itself, so nobody takes it for an empty list, and tells the reader page
 * when a source is missing: the server has no trace of a deleted one.
 */
const SCRIPT = String.raw`
(() => {
  const { apply } = Reflect, { exec } = RegExp.prototype, text = String, supported = !!window.trustedTypes;
  const matches = (pattern, value) => apply(exec, pattern, [value]) !== null;
  const hasSink = sink => typeof sink === "string" && sink.length > 0;
  if (supported) trustedTypes.createPolicy("default", {
    createHTML: (html, type, sink) => {
      if (!hasSink(sink)) return null;
      return matches(/write/i, sink) || matches(/<!entity/i, html) || matches(/${DOC_DATA_BLOCKED_HTML.source}/i, html) ? "" : html;
    },
    createScript: (code, type, sink) => !hasSink(sink) || matches(/location/i, sink) ? null : code,
    createScriptURL: (url, type, sink) => hasSink(sink) ? url : null,
  });
  const fix = (target, name, value) => Object.defineProperty(target, name, { value, writable: false, configurable: false });
  for (const method of ["write", "writeln"]) fix(Document.prototype, method, undefined);
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection", "WebTransport", "MediaMetadata", "XSLTProcessor"]) {
    try { fix(window, name, undefined); } catch {}
  }
  for (const [{ prototype }, method, at] of [[Document, "createElement", 0], [Document, "createElementNS", 1], [DOMImplementation, "createDocument", 1]]) {
    const create = prototype[method];
    fix(prototype, method, function (...args) {
      if (args.length > at) {
        // Read once: an object could give another name the second time.
        const name = args[at] = args[at] === null ? "" : text(args[at]);
        if (matches(/^(?:[^]*:)?(?:${BLOCKED_TAGS})$/i, name)) throw new TypeError("A page with live data cannot create <" + name + ">.");
      }
      return apply(create, this, args);
    });
  }
  const { define } = CustomElementRegistry.prototype;
  fix(CustomElementRegistry.prototype, "define", function (name, type) { return apply(define, this, [name, type]); });
  const checked = ["innerHTML", "outerHTML", "getHTML", "insertAdjacentHTML", "setHTMLUnsafe", "parseHTMLUnsafe"];
  for (const type of [Element, ShadowRoot, DocumentFragment, Document, HTMLTemplateElement, Range]) for (const target of [type, type.prototype]) {
    for (const key of Object.getOwnPropertyNames(target)) if (key.includes("HTML") && !checked.includes(key)) delete target[key];
  }
  const gone = {
    en: "Live data is not available right now, so this page is incomplete.",
    zh: "实时数据目前不可用，此页面内容不完整。",
    pt: "Os dados ao vivo não estão disponíveis no momento. Esta página está incompleta.",
    de: "Live-Daten sind derzeit nicht verfügbar. Diese Seite ist unvollständig.",
  };
  const old = {
    en: "Update your browser to see the live data on this page.",
    zh: "请更新浏览器以查看此页面的实时数据。",
    pt: "Atualize o navegador para ver os dados ao vivo desta página.",
    de: "Aktualisieren Sie Ihren Browser, um die Live-Daten dieser Seite zu sehen.",
  };
  const listeners = [], used = new Set(), holder = document.getElementById("waka-doc-data");
  let views = supported ? JSON.parse(holder.textContent) : {}, notice;
  if (!supported) holder.textContent = "{}";
  const view = (name) => Object.hasOwn(views, name) ? views[name] : { rows: [], updatedAt: null, stale: true };
  const show = () => {
    const empty = [...used].some((name) => view(name).updatedAt === null);
    if (empty && !notice?.isConnected) {
      notice = document.createElement("p");
      notice.className = "waka-callout is-warning";
      notice.setAttribute("role", "status");
      notice.dataset.wakaDataNotice = "";
      const texts = supported ? gone : old;
      notice.textContent = texts[document.documentElement.lang.slice(0, 2).toLowerCase()] ?? texts.en;
      (document.querySelector(".waka-doc") ?? document.body).prepend(notice);
    } else if (!empty) notice?.remove();
    const missing = [...used].some((name) => !Object.hasOwn(views, name));
    if (window.parent !== window) window.parent.postMessage({ type: "waka:doc-data-state", missing }, "*");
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
  // In a downloaded file "#part" would resolve to the file around this frame, and following it would close the page.
  if (location.href === "about:srcdoc") addEventListener("click", (event) => {
    const link = event.target.closest?.("a[href^='#']");
    if (!link || event.defaultPrevented) return;
    event.preventDefault();
    document.getElementById(decodeURIComponent(link.hash.slice(1)))?.scrollIntoView();
  });
  addEventListener("message", (event) => {
    if (!supported || window.parent === window || event.source !== window.parent || event.data?.type !== "waka:doc-data") return;
    views = event.data.sources;
    listeners.forEach(call);
    show();
  });
})();
`.replace(/^\s*\/\/.*$/gm, "").replace(/\n\s*/g, "\n");

const DATA_OPEN = '<script type="application/json" id="waka-doc-data" data-waka-ui-kit="">';
const EMPTY = DATA_OPEN + "{}</script>";

/** Goes first into the head of a live Doc's snapshot: the UI kit and the author's scripts need its policy. */
export const DOC_DATA_HEAD = `<meta http-equiv="x-dns-prefetch-control" content="off" data-waka-ui-kit="">${EMPTY}<script data-waka-ui-kit="">${SCRIPT}</script>`;

/** Put the current rows into a stored snapshot. The first placeholder is ours: publication writes it ahead of the author's tags. */
export function withDocData(snapshot: Uint8Array, views: Record<string, DocDataView>) {
  const bytes = Buffer.from(snapshot);
  const start = bytes.indexOf(EMPTY);
  if (start < 0) return bytes;
  return Buffer.concat([bytes.subarray(0, start), Buffer.from(`${DATA_OPEN}${docDataJson(views)}</script>`), bytes.subarray(start + EMPTY.length)]);
}
