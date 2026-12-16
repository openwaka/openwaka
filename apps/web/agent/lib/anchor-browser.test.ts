import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import type { ToolContext } from "eve/tools";
import type { Browser } from "playwright-core";

import dynamicBrowser, { browserTools } from "../tools/browser";
import {
  ANCHOR_PRESETS, browserProvider, handlesBotChecks, refLine, runAnchorBrowser, type AnchorConfig, type AnchorHandle, type AnchorHandleStore,
} from "./anchor-browser";
import { ANCHOR_HANDLE_PATH, sandboxHandleStore } from "./anchor-browser-store";
import { whatsappAuth } from "./whatsapp-auth";

const KEY = "fake-anchor-key";
const CDP = "wss://connect.anchorbrowser.io?sessionId=s-1&rt=secret-rt";
const config: AnchorConfig = { apiKey: KEY, preset: "basic", options: {} };
const secretEnv: NodeJS.ProcessEnv = { NODE_ENV: "test", CHANNEL_SECRET_KEY: "test-channel-secret-0123456789" };
const SNAPSHOT = '- main [ref=e1]:\n  - button "Delete account" [ref=e2]';
const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");

/** A fake Anchor API: records requests and hands out sessions s-1, s-2, ... */
function fakeAnchor(options: { create?: number } = {}) {
  const requests: { method: string; url: string; body: unknown; key: string | null }[] = [];
  let created = 0;
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    requests.push({ method: init?.method ?? "GET", url: String(input), body: init?.body ? JSON.parse(String(init.body)) : null, key: headers.get("anchor-api-key") });
    if (init?.method === "POST") {
      if (options.create && options.create !== 200) return new Response("{}", { status: options.create });
      created += 1;
      return Response.json({ data: { id: `s-${created}`, cdp_url: `wss://connect.anchorbrowser.io?sessionId=s-${created}&rt=secret-rt`, live_view_url: "https://live.anchorbrowser.io/x" } });
    }
    return new Response(null, { status: 200 });
  }) as typeof fetch;
  return { fetcher, requests };
}

/** A fake CDP browser with one page. `connections` lists connects; `fail` makes the next connects throw. */
function fakeBrowser(snapshot = SNAPSHOT) {
  const state = { connections: [] as string[], fail: false, url: "about:blank", closed: 0, titles: [] as string[] };
  const page = {
    isClosed: () => false,
    on: () => {},
    url: () => state.url,
    // `titles` in turn, then the last one again; "Admin" when there are none.
    title: async () => (state.titles.length > 1 ? state.titles.shift()! : state.titles[0]) ?? "Admin",
    goto: async (url: string) => { state.url = url; return { status: () => 200 }; },
    waitForLoadState: async () => {},
    ariaSnapshot: async () => snapshot,
    frames: () => [{ evaluate: async () => [] }],
    locator: () => ({ count: async () => 0 }),
    getByRef: () => ({
      count: async () => 1,
      evaluate: async () => ({
        tag: "button", type: "", ariaRole: "", text: "Delete account", label: "", fieldName: "", autocomplete: "", editable: false, href: "", inDialog: false,
        site: "admin.example.com", form: null,
      }),
    }),
    screenshot: async () => Buffer.from([0xff, 0xd8, 0xff]),
    context: () => context,
  };
  const context = { setDefaultTimeout: () => {}, setDefaultNavigationTimeout: () => {}, pages: () => [page], newPage: async () => page, on: () => {} };
  const browser = { contexts: () => [context], close: async () => { state.closed += 1; } };
  const connect = async (url: string, key: string) => {
    assert.equal(key, KEY);
    if (state.fail) throw new Error("WebSocket error: 404");
    state.connections.push(url);
    return browser as unknown as Browser;
  };
  return { connect, state };
}

function memoryStore(initial: AnchorHandle | null = null) {
  const saved = { handle: initial };
  const store: AnchorHandleStore = { load: async () => saved.handle, save: async (handle) => { saved.handle = handle; }, clear: async () => { saved.handle = null; } };
  return { store, saved };
}

test("WAKA_BROWSER_PROVIDER selects the sandbox by default and Anchor only with a key, a known preset and valid options", () => {
  const anchor = { WAKA_BROWSER_PROVIDER: "anchor", ANCHORBROWSER_API_KEY: KEY };
  assert.deepEqual(browserProvider({}), { kind: "sandbox" });
  assert.deepEqual(browserProvider({ WAKA_BROWSER_PROVIDER: "sandbox" }), { kind: "sandbox" });
  assert.equal(browserProvider({ WAKA_BROWSER_PROVIDER: "anchor" }), null);
  assert.equal(browserProvider({ WAKA_BROWSER_PROVIDER: "other", ANCHORBROWSER_API_KEY: KEY }), null);
  assert.equal(browserProvider({ ...anchor, WAKA_ANCHOR_PRESET: "fast" }), null);
  for (const bad of ["not json", "[]", '{"session":[]}', '{"identity":{}}']) {
    assert.equal(browserProvider({ ...anchor, WAKA_ANCHOR_SESSION_OPTIONS: bad }), null, bad);
  }
});

test("Anchor sessions default to the recommended stealth configuration; presets fit the plan and options merge over them", () => {
  function anchorConfig(env: Record<string, string> = {}) {
    return (browserProvider({ WAKA_BROWSER_PROVIDER: "anchor", ANCHORBROWSER_API_KEY: KEY, ...env }) as { config: AnchorConfig }).config;
  }
  const stealth = anchorConfig();
  assert.deepEqual(stealth, { apiKey: KEY, preset: "stealth", options: ANCHOR_PRESETS.stealth });
  assert.deepEqual(stealth.options, {
    session: { proxy: { active: true, type: "anchor_proxy", country_code: "us" } },
    browser: {
      captcha_solver: { active: true }, keep_http_cache: { active: true }, adblock: { active: false }, popup_blocker: { active: false },
      extra_stealth: { active: true },
    },
  });
  const starter = anchorConfig({ WAKA_ANCHOR_PRESET: "stealth-starter" });
  assert.equal("extra_stealth" in (starter.options.browser ?? {}), false);
  assert.equal(anchorConfig({ WAKA_ANCHOR_PRESET: "mac" }).options.session?.hardware, "mac");
  assert.deepEqual(anchorConfig({ WAKA_ANCHOR_PRESET: "basic" }).options, {});

  const gb = { active: true, type: "anchor_proxy", country_code: "gb" };
  const merged = anchorConfig({ WAKA_ANCHOR_SESSION_OPTIONS: JSON.stringify({ session: { proxy: gb }, browser: { captcha_solver: { active: false } } }) }).options;
  assert.deepEqual(merged.session, { proxy: gb });
  assert.deepEqual(merged.browser?.captcha_solver, { active: false });
  assert.deepEqual(merged.browser?.extra_stealth, { active: true });

  assert.equal(handlesBotChecks(stealth), true);
  assert.equal(handlesBotChecks({ apiKey: KEY, preset: "basic", options: {} }), false);
  assert.equal(handlesBotChecks({ apiKey: KEY, preset: "basic", options: { session: { proxy: { active: true } } } }), true);
});

test("the tools are not offered when Anchor is selected without a usable key", async (t) => {
  const direct = { current: whatsappAuth({ orgId: "org", userId: "user", memberId: "member" }) };
  const mocked = { ...process.env, WAKA_BROWSER: "1", WAKA_BROWSER_PROVIDER: "anchor", ANCHORBROWSER_API_KEY: "" };
  t.mock.property(process, "env", mocked);
  assert.equal(await dynamicEvaluate(dynamicBrowser)({ session: { auth: direct } }), null);
  mocked.ANCHORBROWSER_API_KEY = KEY;
  assert.ok(await dynamicEvaluate(dynamicBrowser)({ session: { auth: direct } }));
});

test("browser_open starts one Anchor session with the idle limit and reuses it", async () => {
  const anchor = fakeAnchor();
  const cdp = fakeBrowser();
  const { store, saved } = memoryStore();
  const options = { session: { proxy: { active: true }, timeout: { idle_timeout: 99 } }, browser: { captcha_solver: { active: true } } };
  const withOptions = { ...config, options };
  const opened = await runAnchorBrowser(withOptions, store, { action: "open", url: "https://admin.example.com/" }, { fetch: anchor.fetcher, connect: cdp.connect });
  assert.equal(opened.status, 200);
  assert.equal(opened.snapshot, SNAPSHOT);
  assert.deepEqual(anchor.requests.map((request) => [request.method, request.url, request.key]), [["POST", "https://api.anchorbrowser.io/v1/sessions", KEY]]);
  assert.deepEqual(anchor.requests[0]!.body, {
    browser: { captcha_solver: { active: true } },
    session: { proxy: { active: true }, timeout: { idle_timeout: 10, max_duration: 30 } },
  });
  // The page action ran on one connection and the returned snapshot was taken on a fresh one.
  assert.deepEqual(cdp.state.connections, [CDP, CDP]);
  assert.ok(cdp.state.closed >= 2);
  assert.deepEqual(saved.handle, { id: "s-1", cdpUrl: CDP, snapshot: SNAPSHOT });

  await runAnchorBrowser(withOptions, store, { action: "snapshot" }, { fetch: anchor.fetcher, connect: cdp.connect });
  assert.equal(anchor.requests.length, 1, "no second session");
  assert.doesNotMatch(JSON.stringify(opened), /s-1|secret-rt|live\.anchorbrowser|fake-anchor-key/);
});

test("browser_open waits for an interstitial bot check and reports one that does not clear", async () => {
  const cleared = fakeBrowser();
  cleared.state.titles = ["Just a moment...", "Just a moment...", "Shop"];
  const { store } = memoryStore();
  const passed = await runAnchorBrowser(config, store, { action: "open", url: "https://shop.example.com/" }, { fetch: fakeAnchor().fetcher, connect: cleared.connect, botCheckMs: 10_000 });
  assert.equal(passed.botCheck, undefined);
  assert.equal(passed.title, "Shop");

  const stuck = fakeBrowser();
  stuck.state.titles = ["Just a moment..."];
  const blocked = await runAnchorBrowser(config, memoryStore().store, { action: "open", url: "https://shop.example.com/" }, { fetch: fakeAnchor().fetcher, connect: stuck.connect, botCheckMs: 1_000 });
  assert.equal(blocked.botCheck, true);
});

test("refs are checked against the snapshot the model saw", async () => {
  const cdp = fakeBrowser();
  const { store, saved } = memoryStore({ id: "s-1", cdpUrl: CDP, snapshot: SNAPSHOT });
  const described = await runAnchorBrowser(config, store, { action: "describe", ref: "e2" }, { fetch: fakeAnchor().fetcher, connect: cdp.connect });
  assert.equal((described.element as { name: string }).name, "Delete account");
  saved.handle = { id: "s-1", cdpUrl: CDP, snapshot: '- button "Something else" [ref=e2]' };
  await assert.rejects(runAnchorBrowser(config, store, { action: "describe", ref: "e2" }, { connect: cdp.connect }), /page changed since the last snapshot/);
  await assert.rejects(runAnchorBrowser(config, store, { action: "describe", ref: "e9" }, { connect: cdp.connect }), /No element has ref e9/);
  assert.deepEqual(refLine('  - link "Next \\"page\\"" [ref=e4] [cursor=pointer]:', "e4"), { role: "link", name: 'Next "page"' });
});

test("an ended Anchor session clears the handle; only browser_open starts a new one", async () => {
  const anchor = fakeAnchor();
  const cdp = fakeBrowser();
  const { store, saved } = memoryStore({ id: "s-0", cdpUrl: "wss://old", snapshot: SNAPSHOT });
  cdp.state.fail = true;
  await assert.rejects(runAnchorBrowser(config, store, { action: "snapshot" }, { fetch: anchor.fetcher, connect: cdp.connect }), /session ended\. Call browser_open again/);
  assert.equal(saved.handle, null);
  assert.deepEqual(anchor.requests.map((request) => [request.method, request.url]), [["DELETE", "https://api.anchorbrowser.io/v1/sessions/s-0"]], "the old session is ended");
  await assert.rejects(runAnchorBrowser(config, store, { action: "screenshot" }, { fetch: anchor.fetcher, connect: cdp.connect }), /No page is open/);
  assert.equal(anchor.requests.length, 1, "no new session without browser_open");

  const failing = fakeAnchor({ create: 402 });
  await assert.rejects(
    runAnchorBrowser(config, store, { action: "open", url: "https://a.example/" }, { fetch: failing.fetcher, connect: cdp.connect }),
    /could not start a session \(HTTP 402\)/,
  );
});

test("browser_close ends the Anchor session and forgets the handle", async () => {
  const anchor = fakeAnchor();
  const { store, saved } = memoryStore({ id: "s-7", cdpUrl: CDP, snapshot: SNAPSHOT });
  const closed = { closed: true, dialogs: [], blocked: [] };
  assert.deepEqual(await runAnchorBrowser(config, store, { action: "close" }, { fetch: anchor.fetcher, connect: fakeBrowser().connect }), closed);
  assert.deepEqual(anchor.requests.map((request) => [request.method, request.url, request.key]), [["DELETE", "https://api.anchorbrowser.io/v1/sessions/s-7", KEY]]);
  assert.equal(saved.handle, null);
  assert.deepEqual(await runAnchorBrowser(config, store, { action: "close" }, { fetch: anchor.fetcher }), closed);
  assert.equal(anchor.requests.length, 1, "nothing to end the second time");
});

function sandboxFiles() {
  const files = new Map<string, string>();
  const sandbox = {
    async readTextFile({ path }: { path: string }) { return files.get(path) ?? null; },
    async writeTextFile({ path, content }: { path: string; content: string }) { files.set(path, content); },
    async removePath({ path }: { path: string }) { files.delete(path); },
    async run() { throw new Error("the Anchor provider never runs sandbox commands"); },
  };
  return { files, sandbox };
}

test("the handle is sealed in the sandbox and opens only for the same chat session", async () => {
  const { files, sandbox } = sandboxFiles();
  const store = sandboxHandleStore(async () => sandbox, "eve-session-1", secretEnv);
  await store.save({ id: "s-1", cdpUrl: CDP, snapshot: SNAPSHOT });
  const sealed = files.get(ANCHOR_HANDLE_PATH)!;
  assert.doesNotMatch(sealed, /s-1|secret-rt|connect\.anchorbrowser|Delete account/);
  assert.deepEqual(await store.load(), { id: "s-1", cdpUrl: CDP, snapshot: SNAPSHOT });

  assert.equal(await sandboxHandleStore(async () => sandbox, "eve-session-2", secretEnv).load(), null, "another chat's handle");
  files.set(ANCHOR_HANDLE_PATH, sealed.slice(0, -4) + (sealed.endsWith("AAAA") ? "BBBB" : "AAAA"));
  assert.equal(await store.load(), null, "a modified handle");
  files.set(ANCHOR_HANDLE_PATH, "v1:not-a-handle");
  assert.equal(await store.load(), null);
  await store.clear();
  assert.equal(files.has(ANCHOR_HANDLE_PATH), false);
});

test("with WAKA_BROWSER_PROVIDER=anchor the tools never run the sandbox driver", async (t) => {
  const anchor = fakeAnchor();
  const { files, sandbox } = sandboxFiles();
  t.mock.property(globalThis, "fetch", anchor.fetcher);
  t.mock.property(process, "env", { ...process.env, ...secretEnv });
  const identity = { orgId: "org", userId: "user", memberId: "member" };
  const ctx = {
    session: { id: "eve-session-1", auth: { current: whatsappAuth(identity) } },
    abortSignal: new AbortController().signal,
    callId: "call_test",
    getSandbox: async () => sandbox,
  } as unknown as ToolContext;
  const tools = browserTools({ auth: ctx.session.auth }, { ...secretEnv, WAKA_BROWSER_PROVIDER: "anchor", ANCHORBROWSER_API_KEY: KEY });
  assert.match(tools.browser_open.description ?? "", /Anchor Browser with a residential proxy, stealth and captcha solving/);
  const basic = browserTools({ auth: ctx.session.auth }, { ...secretEnv, WAKA_BROWSER_PROVIDER: "anchor", ANCHORBROWSER_API_KEY: KEY, WAKA_ANCHOR_PRESET: "basic" });
  assert.doesNotMatch(basic.browser_open.description ?? "", /Anchor Browser/);
  assert.doesNotMatch(browserTools({ auth: ctx.session.auth }, secretEnv).browser_open.description ?? "", /Anchor Browser/);
  const view = await tools.browser_open.toModelOutput!({ url: "https://shop.example.com/", botCheck: true, snapshot: "" }, undefined);
  assert.match(String((view.value as { notice?: string }).notice), /still showing a bot check/);
  await assert.rejects(async () => tools.browser_open.execute({ url: "http://169.254.169.254/" }, ctx), /Private, local and internal/);
  assert.equal(anchor.requests.length, 0);
  await assert.rejects(async () => tools.browser_snapshot.execute({}, ctx), /No page is open/);
  assert.deepEqual(await tools.browser_close.execute({}, ctx), { closed: true, dialogs: [], blocked: [] });
  assert.equal(files.size, 0);
});
