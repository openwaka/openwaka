import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { DOC_SOURCE_MAX_BYTES } from "@waka/db";
import { signInLanguage } from "../../../../site-starter/app/sign-in/copy";
import starter from "../generated/site-starter.json";
import { packSite, siteFiles, unpackSite } from "./site-source";

const files = starter as Record<string, string>;
const page = { path: "app/page.tsx", bytes: Buffer.from("await requireMember()") };
const text = (list: { path: string; bytes: Uint8Array }[], path: string) => Buffer.from(list.find(f => f.path === path)!.bytes).toString();
const repo = (path: string) => readFile(new URL("../../../../" + path, import.meta.url), "utf8");

test("sign-in follows the Site before the browser and falls back for older or unsupported Sites", () => {
  assert.equal(signInLanguage("en", "zh-CN"), "en");
  assert.equal(signInLanguage("en", "de-DE"), "en");
  assert.equal(signInLanguage("auto", "de-DE"), "de");
  assert.equal(signInLanguage("zh", "en-US"), "zh");
  assert.equal(signInLanguage("pt-BR", "de"), "pt");
  const legacy = JSON.parse(text(siteFiles([page]), "app/language.json"));
  assert.equal(signInLanguage(legacy.language, "zh-CN,en;q=0.9"), "zh");
  assert.equal(signInLanguage("it", "it,de-DE;q=0.8"), "de");
  assert.equal(signInLanguage(undefined, null), "en");
});

test("a Site keeps its own branding and language while every other starter file is replaced", async () => {
  const bad = Object.keys(files).map(path => ({ path, bytes: Buffer.from("changed") }));
  const packed = await packSite(siteFiles([page, ...bad]));
  const published = await unpackSite(packed);
  for (const [path, content] of Object.entries(files)) {
    const bytes = Buffer.from(published.find(f => f.path === path)!.bytes);
    assert.equal(bytes.toString("base64"), path === "app/brand.css" || path === "app/language.json" ? Buffer.from("changed").toString("base64") : content, path);
  }
  for (const path of ["app/layout.tsx", "app/globals.css", "app/sign-in/form.tsx", "components/ui/button.tsx", "components/fonts/inter.woff2",
    "app/api/files/route.ts", "components/file-upload.tsx", "components/live-data-refresh.tsx", "components/live-data-refresh-client.tsx",
    "lib/files.ts", "lib/file-wire.ts", "lib/file-limits.ts", "lib/live-data-refresh.ts", "lib/site-file.ts",
    "app/api/waka/open/route.ts", "lib/site-sso.ts", "lib/auth.ts", "lib/db.ts", "lib/member.ts", "lib/waka.ts", "package.json", "pnpm-lock.yaml", "proxy.ts"]) assert.ok(files[path], path);

  // A Site from before brand.css gets the default, which globals.css imports.
  assert.equal(text(siteFiles([page]), "app/brand.css"), Buffer.from(files["app/brand.css"]!, "base64").toString());
  assert.match(Buffer.from(files["app/globals.css"]!, "base64").toString(), /@import "\.\/brand\.css";\s*$/);
  assert.throws(() => siteFiles([page, { path: "app/brand.css", bytes: Buffer.from([0xff, 0xfe]) }]), /UTF-8/);
  assert.throws(() => siteFiles([page, { path: "components/fonts/other.woff2", bytes: Buffer.from("x") }]), /Invalid/);
  assert.ok(packed.length < DOC_SOURCE_MAX_BYTES / 4, `The packed starter takes ${packed.length} bytes and leaves too little room for a Site.`);
  assert.ok(published.length < 100, `The starter has ${published.length} files.`);
});

test("the Site starter matches the console's tokens and components", async () => {
  const root = (css: string) => Object.fromEntries([.../:root \{([\s\S]*?)\n\}/.exec(css)![1]!.matchAll(/^ {2}--([\w-]+): (.+);$/gm)].map(m => [m[1]!, m[2]!]));
  const console_ = root(await repo("apps/web/app/globals.css"));
  const site = root(await repo("site-starter/app/globals.css"));
  for (const [name, value] of Object.entries(site)) {
    if (name.startsWith("font-")) continue;
    assert.equal(value === "var(--primary)" ? site.primary : value, console_[name], `--${name} differs. Change both globals.css files.`);
  }
  // Dialog, sheet and sonner leave out the console's language and theme hooks. Card and chart exist only here.
  for (const name of ["alert-dialog", "badge", "button", "dropdown-menu", "input", "select", "skeleton", "switch", "table", "tabs", "textarea", "tooltip"]) {
    const path = `components/ui/${name}.tsx`;
    assert.equal(await repo("site-starter/" + path), await repo("apps/web/" + path), `Copy apps/web/${path} to site-starter/${path}.`);
  }
});

test("the Site SDK sees only host-bound login cookies on shared domains, including refresh and sign-out", async () => {
  const { hostCookies } = await import("../../../../site-starter/lib/auth-cookies");
  const handle = hostCookies(async (request: Request) => {
    const response = new Response(request.headers.get("cookie"));
    response.headers.append("set-cookie", "__Secure-neon-auth.session_token=updated; Path=/; Secure; HttpOnly; SameSite=Lax");
    response.headers.append("set-cookie", "__Secure-neon-auth.local.session_data=; Domain=example.org; Max-Age=0");
    return response;
  });
  const sibling = "__Secure-neon-auth.session_token=other";
  const cookie = sibling + "; __Host-neon-auth.session_token=here; __Secure-neon-auth.local.session_data=other";
  const response = await handle(new Request("https://one.example.org", { headers: { cookie } }));
  assert.equal(await response.text(), "__Secure-neon-auth.session_token=here");
  assert.deepEqual(response.headers.getSetCookie(), [
    "__Host-neon-auth.session_token=updated; SameSite=Lax; Path=/; Secure; HttpOnly",
    "__Host-neon-auth.local.session_data=; Max-Age=0; Path=/; Secure; HttpOnly",
  ]);
  const other = await handle(new Request("https://two.example.org", { headers: { cookie: sibling } }));
  assert.equal(await other.text(), "");
  const legacy = await handle(new Request("https://waka-site-one.vercel.app", { headers: { cookie: sibling } }));
  assert.equal(await legacy.text(), sibling);
  assert.match(legacy.headers.getSetCookie()[0], /^__Secure-/);
});

test("live-data auto-refresh computes server-relative delays and schedules visibility-aware one-shot refreshes", async () => {
  const { MIN_WAIT_MS, SKEW_BUFFER_MS, nextRefreshDelayMs, scheduleLiveDataRefresh } = await import("../../../../site-starter/lib/live-data-refresh");
  const now = Date.parse("2026-12-30T12:00:00.000Z");

  // No live data, preview, stopped, or invalid timestamps schedule nothing.
  assert.equal(nextRefreshDelayMs(null, now), null);
  assert.equal(nextRefreshDelayMs(undefined, now), null);
  assert.equal(nextRefreshDelayMs([null, undefined, "", "not-a-date"], now), null);

  // Uses earliest timestamp across multiple sources plus clock-skew buffer.
  assert.equal(
    nextRefreshDelayMs(["2026-12-30T12:15:00.000Z", "2026-12-30T12:05:00.000Z", null], now),
    5 * 60_000 + SKEW_BUFFER_MS,
  );
  // Clamps past or imminent timestamps to MIN_WAIT_MS.
  assert.equal(nextRefreshDelayMs("2026-12-30T11:59:00.000Z", now), MIN_WAIT_MS);

  // Fake clock + visibility + network target for deterministic controller tests.
  const makeHarness = (initialVisibility: DocumentVisibilityState = "visible", initialOnline = true) => {
    let clock = 1_000;
    let nextId = 1;
    let visibilityState = initialVisibility;
    let onLine = initialOnline;
    const listeners = new Set<() => void>();
    const onlineListeners = new Set<() => void>();
    const pending = new Map<number, { at: number; fn: () => void }>();
    const target = {
      get visibilityState() { return visibilityState; },
      addEventListener(_: "visibilitychange", fn: () => void) { listeners.add(fn); },
      removeEventListener(_: "visibilitychange", fn: () => void) { listeners.delete(fn); },
    };
    const network = {
      get onLine() { return onLine; },
      addEventListener(_: "online", fn: () => void) { onlineListeners.add(fn); },
      removeEventListener(_: "online", fn: () => void) { onlineListeners.delete(fn); },
    };
    const timers = {
      now: () => clock,
      setTimeout: (fn: () => void, ms: number) => {
        const id = nextId++;
        pending.set(id, { at: clock + ms, fn });
        return id as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeout: (id: ReturnType<typeof setTimeout>) => {
        pending.delete(id as unknown as number);
      },
    };
    return {
      target,
      network,
      timers,
      pending,
      listeners,
      onlineListeners,
      advance(ms: number) {
        clock += ms;
        for (const [id, entry] of [...pending.entries()]) {
          if (entry.at <= clock) {
            pending.delete(id);
            entry.fn();
          }
        }
      },
      setVisibility(next: DocumentVisibilityState) {
        visibilityState = next;
        for (const fn of [...listeners]) fn();
      },
      setOnline(next: boolean) {
        onLine = next;
        if (next) for (const fn of [...onlineListeners]) fn();
      },
    };
  };

  // Visible tab fires once after waitMs and never loops on its own (expired session / failed refresh).
  {
    const h = makeHarness("visible", true);
    let refreshes = 0;
    const stop = scheduleLiveDataRefresh(300_000, () => { refreshes += 1; }, h.target, h.timers, h.network);
    h.advance(299_999);
    assert.equal(refreshes, 0);
    h.advance(1);
    assert.equal(refreshes, 1);
    assert.equal(h.pending.size, 0);
    h.advance(600_000);
    assert.equal(refreshes, 1);
    stop();
    assert.equal(h.listeners.size, 0);
    assert.equal(h.onlineListeners.size, 0);
  }

  // Hidden tab makes zero requests while hidden, then refreshes once when visible again.
  {
    const h = makeHarness("hidden", true);
    let refreshes = 0;
    const stop = scheduleLiveDataRefresh(300_000, () => { refreshes += 1; }, h.target, h.timers, h.network);
    h.advance(300_000);
    assert.equal(refreshes, 0);
    h.setVisibility("visible");
    assert.equal(refreshes, 1);
    // Repeated visibility toggles do not re-trigger the same one-shot refresh.
    h.setVisibility("hidden");
    h.setVisibility("visible");
    assert.equal(refreshes, 1);
    stop();
  }

  // Offline tab stays on the current page when due, then refreshes once after reconnecting.
  {
    const h = makeHarness("visible", false);
    let refreshes = 0;
    const stop = scheduleLiveDataRefresh(300_000, () => { refreshes += 1; }, h.target, h.timers, h.network);
    h.advance(300_000);
    assert.equal(refreshes, 0);
    h.setOnline(true);
    assert.equal(refreshes, 1);
    // Subsequent offline/online cycles do not re-trigger the same one-shot refresh.
    h.setOnline(false);
    h.setOnline(true);
    assert.equal(refreshes, 1);
    stop();
    assert.equal(h.onlineListeners.size, 0);
  }

  // Offline + hidden tab waits until both online and visible before refreshing.
  {
    const h = makeHarness("hidden", false);
    let refreshes = 0;
    const stop = scheduleLiveDataRefresh(300_000, () => { refreshes += 1; }, h.target, h.timers, h.network);
    h.advance(300_000);
    assert.equal(refreshes, 0);
    h.setOnline(true);
    assert.equal(refreshes, 0);
    h.setVisibility("visible");
    assert.equal(refreshes, 1);
    stop();
  }

  // Default timers invoke global setTimeout/clearTimeout without binding `this` to a wrapper object (browser Illegal invocation check).
  {
    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    let calledSet = false;
    let calledClear = false;
    try {
      globalThis.setTimeout = function (this: unknown, fn: (...args: unknown[]) => void, ms?: number) {
        if (this !== globalThis && this !== undefined) throw new TypeError("Illegal invocation");
        calledSet = true;
        return origSetTimeout(fn, ms);
      } as typeof globalThis.setTimeout;
      globalThis.clearTimeout = function (this: unknown, id?: ReturnType<typeof globalThis.setTimeout>) {
        if (this !== globalThis && this !== undefined) throw new TypeError("Illegal invocation");
        calledClear = true;
        return origClearTimeout(id);
      } as typeof globalThis.clearTimeout;
      const h = makeHarness("visible", true);
      const stop = scheduleLiveDataRefresh(60_000, () => {}, h.target);
      stop();
      assert.equal(calledSet, true);
      assert.equal(calledClear, true);
    } finally {
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
    }
  }

  // Unmount cleanup cancels pending timers and removes listeners (e.g., redirect to /sign-in).
  {
    const h = makeHarness("visible", true);
    let refreshes = 0;
    const stop = scheduleLiveDataRefresh(300_000, () => { refreshes += 1; }, h.target, h.timers, h.network);
    stop();
    assert.equal(h.pending.size, 0);
    assert.equal(h.listeners.size, 0);
    assert.equal(h.onlineListeners.size, 0);
    h.advance(500_000);
    assert.equal(refreshes, 0);
  }
});
