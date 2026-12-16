import { chromium, type Browser, type Dialog, type Page } from "playwright-core";

import type { BrowserRequest } from "./browser";

/**
 * The browser tools on an Anchor Browser cloud session instead of Chrome in the session sandbox.
 *
 * The server holds the Anchor key and every connection. The session's CDP URL gives full control of that browser, so
 * the handle (session ID and CDP URL) never reaches the sandbox or the model: it lives sealed in a store
 * ([anchor-browser-store.ts]), and tool results carry only page state. Each driver request connects over CDP, acts and disconnects, so the provider works
 * in serverless functions; Anchor starts the session's idle timer when the last connection closes.
 *
 * Playwright keeps snapshot refs in a script it injects per connection, so they do not survive a reconnect. The first
 * snapshot of a connection numbers an unchanged page the same way every time, so every snapshot returned to the model is
 * the first one of its connection, and an action first takes a fresh snapshot to restore the refs and checks that the
 * ref still names the same element as in the snapshot the model saw.
 */

const ANCHOR_API = "https://api.anchorbrowser.io";
// The sandbox driver's idle limit. MAX bounds a session the model forgets to close.
const IDLE_MINUTES = 10;
const MAX_MINUTES = 30;
const SNAPSHOT_CHARS = 100_000;
const CONNECT_MS = 20_000;
// How long browser_open, click and type wait for an interstitial bot check to clear before reporting it.
const BOT_CHECK_MS = 25_000;
const CODES = new Set(["bad_request", "bad_ref", "navigation_failed", "no_page", "timeout", "unavailable"]);

/** Create-session options: `session` and `browser` objects as in Anchor's API. */
export type AnchorOptions = { session?: Record<string, unknown>; browser?: Record<string, unknown> };

const PROXY = { active: true, type: "anchor_proxy", country_code: "us" };
const CLOUD_BROWSER = { captcha_solver: { active: true }, keep_http_cache: { active: true }, adblock: { active: false }, popup_blocker: { active: false } };

/**
 * Anchor's recommended configuration for sites that block bots, per plan
 * (https://docs.anchorbrowser.io/essentials/stealth#recommended-configuration): Anchor's residential proxy, automatic
 * captcha solving, its stealth browser build and a kept HTTP cache, with ad and popup blocking off so pages render as
 * they do for people. `mac` runs the session on Mac hardware, for sites that still block the cloud configuration.
 */
export const ANCHOR_PRESETS = {
  stealth: { session: { proxy: PROXY }, browser: { ...CLOUD_BROWSER, extra_stealth: { active: true } } },
  "stealth-starter": { session: { proxy: PROXY }, browser: CLOUD_BROWSER },
  mac: { session: { hardware: "mac", proxy: PROXY }, browser: { captcha_solver: { active: true } } },
  basic: {},
} satisfies Record<string, AnchorOptions>;

type AnchorPreset = keyof typeof ANCHOR_PRESETS;

export type AnchorConfig = {
  apiKey: string;
  preset: AnchorPreset;
  /** The preset with WAKA_ANCHOR_SESSION_OPTIONS merged over it; sent with every create-session request. */
  options: AnchorOptions;
};

export type BrowserProvider = { kind: "sandbox" } | { kind: "anchor"; config: AnchorConfig };

/** `extra` over `base`, key by key within `session` and `browser`: an option set in `extra` replaces the whole option of `base`. */
function mergeOptions(base: AnchorOptions, extra: AnchorOptions): AnchorOptions {
  const session = { ...base.session, ...extra.session };
  const browser = { ...base.browser, ...extra.browser };
  const merged: AnchorOptions = {};
  if (Object.keys(session).length) merged.session = session;
  if (Object.keys(browser).length) merged.browser = browser;
  return merged;
}

/** The provider WAKA_BROWSER_PROVIDER selects, or null when Anchor is selected without a usable key, preset or options. */
export function browserProvider(env: Readonly<Record<string, string | undefined>> = process.env): BrowserProvider | null {
  const name = env.WAKA_BROWSER_PROVIDER?.trim() || "sandbox";
  if (name === "sandbox") return { kind: "sandbox" };
  if (name !== "anchor") return null;
  const apiKey = env.ANCHORBROWSER_API_KEY?.trim();
  if (!apiKey) return null;
  const presetName = env.WAKA_ANCHOR_PRESET?.trim() || "stealth";
  if (!Object.hasOwn(ANCHOR_PRESETS, presetName)) return null;
  const preset = presetName as AnchorPreset;
  const base: AnchorOptions = ANCHOR_PRESETS[preset];
  const raw = env.WAKA_ANCHOR_SESSION_OPTIONS?.trim();
  if (!raw) return { kind: "anchor", config: { apiKey, preset, options: mergeOptions(base, {}) } };
  try {
    const parsed = JSON.parse(raw) as unknown;
    const valid = isRecord(parsed) && Object.entries(parsed).every(([key, value]) => (key === "session" || key === "browser") && isRecord(value));
    if (!valid) return null;
    return { kind: "anchor", config: { apiKey, preset, options: mergeOptions(base, parsed as AnchorOptions) } };
  } catch {
    return null;
  }
}

/** Whether the session options include anything that gets past bot checks: a proxy, captcha solving, stealth or Mac hardware. */
export function handlesBotChecks(config: AnchorConfig): boolean {
  const active = (option: unknown) => isRecord(option) && option.active === true;
  const { session = {}, browser = {} } = config.options;
  return active(session.proxy) || active(browser.captcha_solver) || active(browser.extra_stealth) || session.hardware === "mac";
}

/** One Anchor session: its ID and CDP URL, and the last snapshot returned to the model. Secret: keep it server-side. */
export type AnchorHandle = { id: string; cdpUrl: string; snapshot: string };

export type AnchorHandleStore = {
  load(): Promise<AnchorHandle | null>;
  save(handle: AnchorHandle): Promise<void>;
  clear(): Promise<void>;
};

export type AnchorDeps = {
  fetch?: typeof fetch;
  connect?: (cdpUrl: string, apiKey: string) => Promise<Browser>;
  /** Overrides BOT_CHECK_MS, for tests. */
  botCheckMs?: number;
};

type Failure = Error & { code: string };

function failure(code: string, message: string): Failure {
  return Object.assign(new Error(message), { code });
}

/** A thrown Playwright error as a failure: `timeout` for a timeout, otherwise `code`, with the first line of its message. */
function asFailure(error: unknown, code: string): Failure {
  const timeout = error instanceof Error && error.name === "TimeoutError";
  const message = String(error instanceof Error ? error.message : error).split("\n")[0]!.slice(0, 300);
  return failure(timeout ? "timeout" : code, message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

const noop = () => {};
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function startSession(config: AnchorConfig, fetcher: typeof fetch, signal?: AbortSignal): Promise<AnchorHandle> {
  const body = {
    ...(config.options.browser ? { browser: config.options.browser } : {}),
    session: { ...config.options.session, timeout: { idle_timeout: IDLE_MINUTES, max_duration: MAX_MINUTES } },
  };
  const response = await fetcher(`${ANCHOR_API}/v1/sessions`, {
    method: "POST", headers: { "anchor-api-key": config.apiKey, "content-type": "application/json" }, body: JSON.stringify(body), signal,
  }).catch(() => null);
  if (!response?.ok) {
    const status = response ? ` (HTTP ${response.status})` : "";
    throw failure("unavailable", `Anchor Browser could not start a session${status}. If the Anchor plan lacks options of the "${config.preset}" preset, set WAKA_ANCHOR_PRESET.`);
  }
  const data = (await response.json().catch(() => null) as { data?: { id?: unknown; cdp_url?: unknown } } | null)?.data;
  if (typeof data?.id !== "string" || typeof data.cdp_url !== "string") throw failure("unavailable", "Anchor Browser returned no session.");
  return { id: data.id, cdpUrl: data.cdp_url, snapshot: "" };
}

/** Ends the session now instead of after its idle timeout. A session that already ended is not an error. */
async function endSession(config: AnchorConfig, id: string, fetcher: typeof fetch, signal?: AbortSignal) {
  await fetcher(`${ANCHOR_API}/v1/sessions/${encodeURIComponent(id)}`, { method: "DELETE", headers: { "anchor-api-key": config.apiKey }, signal })
    .catch(noop);
}

function connectOverCdp(cdpUrl: string, apiKey: string) {
  return chromium.connectOverCDP(cdpUrl, { headers: { "anchor-api-key": apiKey }, timeout: CONNECT_MS });
}

/** The page tools act on: the newest open tab of the session's browser, or a new one. */
async function currentPage(browser: Browser): Promise<Page> {
  const context = browser.contexts()[0] ?? await browser.newContext();
  context.setDefaultTimeout(15_000);
  context.setDefaultNavigationTimeout(30_000);
  return context.pages().filter((page) => !page.isClosed()).at(-1) ?? await context.newPage();
}

async function settle(page: Page) {
  await pause(300);
  await page.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(noop);
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(noop);
}

// Interstitial checks such as Cloudflare's "Just a moment..." clear by themselves once the stealth options pass them.
const BOT_CHECK_TITLE = /^(?:just a moment|attention required|verifying you are human|checking your browser)/i;

/** Waits for an interstitial bot check to clear. Returns true when the page still shows one. */
async function waitForBotCheck(page: Page, limitMs: number) {
  const showing = async () => BOT_CHECK_TITLE.test(await page.title().catch(() => ""));
  for (let waited = 0; waited < limitMs; waited += 1_000) {
    if (!await showing()) break;
    await pause(1_000);
  }
  return showing();
}

// Same rules as the sandbox driver's pageState: the snapshot shows input values, including a typed password.
const PASSWORD_VALUES = "Array.from(document.querySelectorAll('input[type=password]'), (input) => input.value)";

async function snapshotOf(page: Page) {
  let snapshot = await page.ariaSnapshot({ mode: "ai", timeout: 10_000 });
  const hidden = new Set<string>();
  for (const frame of page.frames()) {
    const values = await frame.evaluate(PASSWORD_VALUES).catch(() => []) as unknown;
    for (const value of Array.isArray(values) ? values : []) if (typeof value === "string" && value) hidden.add(": " + value).add(": " + JSON.stringify(value));
  }
  if (hidden.size) {
    snapshot = snapshot.split("\n").map((line) => {
      for (const suffix of hidden) if (line.endsWith(suffix)) return line.slice(0, -suffix.length) + ": ********";
      return line;
    }).join("\n");
  }
  return snapshot;
}

async function pageState(page: Page, snapshot?: string) {
  const loginRequired = await page.locator("input[type=password]:visible").count().then((count) => count > 0, () => false);
  const result: Record<string, unknown> = { url: page.url(), title: await page.title().catch(() => ""), tabs: page.context().pages().length, loginRequired };
  if (snapshot !== undefined) {
    result.snapshotTruncated = snapshot.length > SNAPSHOT_CHARS;
    result.snapshot = result.snapshotTruncated ? snapshot.slice(0, SNAPSHOT_CHARS) : snapshot;
  }
  return result;
}

// The sandbox driver's elementFacts, as source: Playwright serializes a function with toString(), and test runners that
// rewrite functions (tsx keeps names with __name helpers) would otherwise send code the page cannot run.
const elementFacts = new Function("element", String.raw`
  const tag = element.tagName.toLowerCase();
  const attr = (name) => (element.getAttribute(name) || "").trim();
  const squash = (value) => String(value || "").replace(/\s+/g, " ").trim().slice(0, 200);
  const type = attr("type").toLowerCase();
  const valueLabel = tag === "input" && ["button", "submit", "reset", "image"].includes(type);
  const field = tag === "input" || tag === "textarea" || tag === "select" || element.isContentEditable;
  const form = element.form || element.closest("form");
  const anchor = element.closest("a[href]");
  return {
    tag, type, ariaRole: attr("role"),
    text: squash(valueLabel ? element.value || attr("alt") : field ? "" : element.innerText),
    label: squash([element.labels ? Array.from(element.labels, (label) => label.innerText).join(" ") : "",
      attr("aria-label"), attr("placeholder"), attr("title")].join(" ")),
    fieldName: squash(attr("name") + " " + attr("id")),
    autocomplete: attr("autocomplete").toLowerCase(),
    editable: element.isContentEditable,
    href: anchor ? anchor.href.slice(0, 500) : "",
    inDialog: Boolean(element.closest("dialog, [role=dialog], [role=alertdialog]")),
    site: location.hostname,
    form: form ? {
      method: (form.getAttribute("method") || "").toLowerCase(),
      action: (form.getAttribute("action") || "").slice(0, 500),
      search: form.getAttribute("role") === "search" || Boolean(form.closest("[role=search], search")) || Boolean(form.querySelector("input[type=search]")),
      password: Boolean(form.querySelector("input[type=password]")),
    } : null,
  };
`) as (element: Element) => Record<string, unknown>;

/** The role and accessible name a snapshot line gives a ref, as the sandbox driver reads them. */
export function refLine(snapshot: string, ref: string): { role: string; name: string } | null {
  const line = snapshot.split("\n").find((entry) => entry.includes(`[ref=${ref}]`));
  const match = line ? /^\s*- ([\w-]+)(?: ("(?:[^"\\]|\\.)*"))?/.exec(line) : null;
  if (!match) return null;
  let name = "";
  try {
    name = match[2] ? String(JSON.parse(match[2])) : "";
  } catch {
    name = "";
  }
  return { role: match[1]!, name: name.replace(/\s+/g, " ").trim().slice(0, 200) };
}

/** Restores the refs of the snapshot the model saw and describes one element, or fails if the ref names another one now. */
async function describe(page: Page, ref: string, seen: string) {
  if (!/^[a-z0-9]{1,16}$/i.test(ref)) throw failure("bad_ref", "Use a ref from the latest snapshot.");
  const expected = refLine(seen, ref);
  if (!expected) throw failure("bad_ref", `No element has ref ${ref}. Take a new snapshot.`);
  const now = refLine(await page.ariaSnapshot({ mode: "ai", timeout: 10_000 }), ref);
  if (!now || now.role !== expected.role || now.name !== expected.name) {
    throw failure("bad_ref", `The page changed since the last snapshot, so ${ref} may be another element now. Take a new snapshot.`);
  }
  const locator = page.getByRef(ref);
  if (await locator.count().catch(() => 0) !== 1) throw failure("bad_ref", `No element has ref ${ref}. Take a new snapshot.`);
  const facts = await locator.evaluate(elementFacts);
  return { locator, element: { role: now.role, name: now.name, ...facts, site: (facts.site as string) || new URL(page.url()).hostname } };
}

type Connection = { page: Page; dialogs: { type: string; message: string; accepted: boolean }[]; close(): Promise<void> };

/**
 * Drives one Anchor session for a browser tool call. `request` is the sandbox driver's JSON protocol, and the result has
 * the same shape, so the tools, approvals and output projection are shared by both providers.
 */
export async function runAnchorBrowser(
  config: AnchorConfig,
  store: AnchorHandleStore,
  request: BrowserRequest,
  options: { signal?: AbortSignal } & AnchorDeps = {},
): Promise<Record<string, unknown>> {
  const fetcher = options.fetch ?? fetch;
  const connect = options.connect ?? connectOverCdp;
  const botCheckMs = options.botCheckMs ?? BOT_CHECK_MS;
  let handle = await store.load();

  if (request.action === "close") {
    if (handle) await endSession(config, handle.id, fetcher, options.signal);
    await store.clear();
    return { closed: true, dialogs: [], blocked: [] };
  }

  async function open(approved = false): Promise<Connection> {
    const browser = await connect(handle!.cdpUrl, config.apiKey);
    const page = await currentPage(browser);
    const dialogs: Connection["dialogs"] = [];
    // Anchor sessions can dismiss a native dialog before this handler runs, so `accepted` reports what happened.
    const onDialog = (dialog: Dialog) => {
      const entry = { type: dialog.type(), message: dialog.message().slice(0, 500), accepted: false };
      dialogs.push(entry);
      if (approved) dialog.accept().then(() => { entry.accepted = true; }, noop);
      else dialog.dismiss().catch(noop);
    };
    page.context().on("page", (opened) => opened.on("dialog", onDialog));
    page.on("dialog", onDialog);
    return { page, dialogs, close: () => browser.close().catch(noop) };
  }

  // A fresh connection, so the snapshot returned to the model is the first one of its connection.
  async function finish(dialogs: Connection["dialogs"], extra: Record<string, unknown> = {}) {
    const connection = await open();
    try {
      const snapshot = await snapshotOf(connection.page);
      handle = { ...handle!, snapshot };
      await store.save(handle);
      return { ...extra, ...(await pageState(connection.page, snapshot)), dialogs: [...dialogs, ...connection.dialogs], blocked: [] };
    } finally {
      await connection.close();
    }
  }

  if (!handle) {
    if (request.action !== "open") throw failure("no_page", "No page is open. Call browser_open first.");
    handle = await startSession(config, fetcher, options.signal);
    await store.save(handle);
  }

  let connection: Connection;
  try {
    connection = await open(request.action === "click" || request.action === "type" ? request.approved : false);
  } catch {
    // Usually Anchor ended the session after its idle or maximum time. If it is still running, end it so a failed
    // connect does not leave it alive next to its replacement.
    await endSession(config, handle.id, fetcher, options.signal);
    await store.clear();
    if (request.action !== "open") throw failure("no_page", "The browser session ended. Call browser_open again.");
    handle = await startSession(config, fetcher, options.signal);
    await store.save(handle);
    connection = await open();
  }

  try {
    switch (request.action) {
      case "open": {
        let status: number | null = null;
        try {
          const response = await connection.page.goto(request.url, { waitUntil: "domcontentloaded", timeout: 30_000 });
          status = response ? response.status() : null;
        } catch (error) {
          throw asFailure(error, "navigation_failed");
        }
        await settle(connection.page);
        const botCheck = await waitForBotCheck(connection.page, botCheckMs);
        await connection.close();
        return await finish(connection.dialogs, { status, ...(botCheck ? { botCheck } : {}) });
      }
      case "snapshot": {
        await connection.close();
        return await finish([]);
      }
      case "describe": {
        const { element } = await describe(connection.page, request.ref, handle.snapshot);
        return { element, dialogs: connection.dialogs, blocked: [] };
      }
      case "click":
      case "type": {
        const { locator, element } = await describe(connection.page, request.ref, handle.snapshot);
        if (JSON.stringify(element) !== JSON.stringify(request.expect)) return { changed: true, element, dialogs: connection.dialogs, blocked: [] };
        if (request.action === "click") {
          await locator.click({ timeout: 10_000 });
        } else {
          await locator.fill(request.text, { timeout: 10_000 });
          if (request.submit) await locator.press("Enter", { timeout: 10_000 });
        }
        await settle(connection.page);
        const botCheck = await waitForBotCheck(connection.page, botCheckMs);
        await connection.close();
        return await finish(connection.dialogs, { element, ...(botCheck ? { botCheck } : {}) });
      }
      case "screenshot": {
        const image = await connection.page.screenshot({ type: "jpeg", quality: 70, timeout: 15_000 });
        return { image: image.toString("base64"), ...(await pageState(connection.page)), dialogs: connection.dialogs, blocked: [] };
      }
    }
  } catch (error) {
    const coded = error as Partial<Failure>;
    if (coded.code && CODES.has(coded.code)) throw error;
    throw asFailure(error, "failed");
  } finally {
    await connection.close();
  }
}
