// Spec entry point. test() registers cases and passes the stack, helpers and assertions via t. See docs/testing.md#writing-a-spec.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { LOCAL_HOSTS } from "../local-db.mjs";
import { openBrowser } from "./browser.mjs";

const registry = [];

/**
 * Register an async fn(t) with opts.timeout in milliseconds (default 90 seconds). opts.nextDev: needs `next dev`, also in a run
 * that shares one build (docs/testing.md#one-build-for-the-whole-run).
 * Cases share one stack and create their own data with t.user() and t.team() so they can run in any order.
 */
export function test(name, fn, opts = {}) {
  registry.push({ name, fn, timeout: opts.timeout ?? 90_000, billing: Boolean(opts.billing), stripe: Boolean(opts.stripe), oneTimeTopUps: Boolean(opts.oneTimeTopUps), nextDev: Boolean(opts.nextDev), earlyAccess: Boolean(opts.earlyAccess), file: currentFile });
}

let currentFile = null;
export function setCurrentFile(file) {
  currentFile = file;
}
export function registeredTests() {
  return registry;
}

/** Generate a unique ID fragment for test users, teams and bots. */
function uid(prefix = "") {
  return `${prefix}${randomBytes(5).toString("hex")}`;
}

/** Poll fn until it returns a truthy value. On timeout, throw with the last value or error. */
export async function waitFor(fn, { timeout = 30_000, interval = 250, message = "condition" } = {}) {
  const deadline = Date.now() + timeout;
  let last;
  for (;;) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    if (Date.now() > deadline) {
      const detail = last instanceof Error ? last.message : JSON.stringify(last);
      throw new Error(`timed out after ${timeout}ms waiting for ${message}${detail ? `; last: ${detail}` : ""}`);
    }
    await new Promise((r) => setTimeout(r, interval));
  }
}

/** Create a per-test context. The runner calls this before each test and calls dispose() afterward. */
/** Put a file in the local workspace store. */
export async function seedObject(t, key, bytes, contentType) {
  const digest = createHash("sha256").update(bytes).digest("hex");
  const dir = join(t.stack.env.WAKA_LOCAL_BLOB_DIR, "objects");
  await mkdir(dir, { recursive: true });
  const header = { key, etag: `"${digest}"`, mtime: new Date().toISOString(), contentType, metadata: {} };
  await writeFile(join(dir, createHash("sha256").update(key).digest("hex")), JSON.stringify(header) + "\n" + bytes);
}

/** Seed a team-only Doc with one version and one stored file. */
async function seedDoc(t, organizationId, userId, title, { file, contentType, bytes }) {
  const id = randomUUID();
  const versionId = randomUUID();
  const digest = createHash("sha256").update(bytes).digest("hex");
  await t.query(`INSERT INTO doc (id, "organizationId", "createdByUserId", title) VALUES ($1, $2, $3, $4)`,
    [id, organizationId, userId, title]);
  await t.query(`INSERT INTO doc_version (id, "docId", "createdByUserId", number, size, sha256, "sourceSha256")
    VALUES ($1, $2, $3, 1, $4, $5, $5)`, [versionId, id, userId, Buffer.byteLength(bytes), digest]);
  await seedObject(t, `${organizationId}/docs/${id}/${versionId}/${file}`, bytes, contentType);
  return { id, bytes };
}

/** Seed a cached, team-only PDF for channel transport tests that do not exercise Chromium. */
export function seedDocPdf(t, organizationId, userId, title) {
  return seedDoc(t, organizationId, userId, title, { file: "index.pdf", contentType: "application/pdf", bytes: "%PDF-1.7 channel fixture" });
}

/** Seed a team-only Doc that the web reader can open. */
export function seedDocHtml(t, organizationId, userId, title, body) {
  const bytes = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
  return seedDoc(t, organizationId, userId, title, { file: "index.html", contentType: "text/html; charset=utf-8", bytes });
}

export function createContext({ stack, runOptions, artifacts }) {
  const pages = [];
  /** Account saves that pages have sent and the server has not answered. */
  const accountSaves = new Set();
  let browser = null;
  const base = stack.webUrl;

  async function request(path, { method = "GET", body, cookie, headers = {} } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: {
        origin: base,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(cookie ? { cookie } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {}
    return { status: res.status, json, text, headers: res.headers };
  }

  /** Make an API request with cookies. Throw with status and body on non-2xx responses. */
  async function api(user, path, opts = {}) {
    const res = await request(path, { ...opts, cookie: user?.cookie });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`${opts.method ?? "GET"} ${path} -> ${res.status} ${res.text.slice(0, 300)}`);
    }
    return res.json;
  }

  /**
   * The first page someone opens saves the browser's language and time zone to their account in the background.
   * Changing the user in the database first would let that save undo the change, so wait for it.
   */
  async function query(text, params = []) {
    if (/^\s*UPDATE\s+"user"/i.test(text)) await Promise.all(accountSaves);
    return (await stack.db.query(text, params)).rows;
  }

  /**
   * The workspace files the stack has stored for an organization, in every space: `{ path, userId, sha256 }`.
   * `path` is the path inside the space, without the leading slash: the agent sees it as `/team/<path>` when `userId`
   * is null, and as `/member/<path>` for the member whose personal space holds the file (what their private chats work
   * in). `userId` is null for the team's space (what groups work in, and which every chat sees). They are read from the directory the web
   * stores into (LocalDirObjectStore: one file per object, a line of JSON naming the key and metadata, then
   * the bytes). The store keeps no digest: `sha256` is computed from the bytes, as the workspace computes it.
   */
  async function storedFiles(organizationId) {
    const dir = join(stack.env.WAKA_LOCAL_BLOB_DIR, "objects");
    const names = await readdir(dir).catch((error) => (error.code === "ENOENT" ? [] : Promise.reject(error)));
    const files = [];
    for (const name of names) {
      if (!/^[0-9a-f]{64}$/.test(name)) continue;
      const raw = await readFile(join(dir, name)).catch(() => null);
      if (!raw) continue;
      const end = raw.indexOf(0x0a);
      if (end === -1) continue;
      const header = JSON.parse(raw.subarray(0, end).toString("utf8"));
      // The team's space is under team/, a member's under member/<userId>/ (fileScopePrefix).
      const match = /^(team|member\/[^/]+)\/(.+)$/.exec(header.key.slice(organizationId.length + 1));
      if (!header.key.startsWith(`${organizationId}/`) || !match || match[2].endsWith("/")) continue;
      const [kind, owner] = match[1].split("/");
      files.push({
        path: match[2],
        userId: kind === "member" ? owner : null,
        sha256: createHash("sha256").update(raw.subarray(end + 1)).digest("hex"),
      });
    }
    return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  /**
   * Read the code from the latest sign-in email in fake Resend (fake-email.mjs). Both English and Chinese put the
   * code first in the subject.
   * Pass mailCursor() as after to inspect only newer mail. If sign-in changes, update this helper, signIn and
   * signInInBrowser.
   */
  async function latestSignInCode(email, { after = 0 } = {}) {
    return waitFor(
      () =>
        stack.mail.messages
          .slice(after)
          .filter((m) => m.to === email)
          .map((m) => /^(\d{6}) /.exec(m.subject)?.[1])
          .filter(Boolean)
          .at(-1),
      { timeout: 15_000, message: `sign-in code email to ${email}` },
    );
  }

  function mailCursor() {
    return stack.mail.cursor();
  }

  /** Sign in with an email code, registering if necessary. Return { email, cookie, cookies, userId, name }. */
  async function signIn(email, { name } = {}) {
    const after = mailCursor();
    const sent = await request("/api/auth/email-otp/send-verification-otp", { method: "POST", body: { email, type: "sign-in" } });
    if (sent.status !== 200) throw new Error(`send sign-in code -> ${sent.status} ${sent.text.slice(0, 200)}`);
    const otp = await latestSignInCode(email, { after });
    const res = await request("/api/auth/sign-in/email-otp", { method: "POST", body: { email, otp, ...(name ? { name } : {}) } });
    if (res.status !== 200) throw new Error(`sign in ${email} -> ${res.status} ${res.text.slice(0, 200)}`);
    const cookies = res.headers.getSetCookie().map((line) => line.split(";")[0]);
    const cookie = cookies.join("; ");
    const userId = res.json?.user?.id ?? (await request("/api/auth/get-session", { cookie })).json?.user?.id;
    return { email, cookie, cookies, userId, name: res.json?.user?.name ?? name };
  }

  const t = {
    stack,
    connector: stack.connector,
    /** Fake custom team MCP server; see fake-mcp.mjs. */
    mcp: stack.mcp,
    /** Fake OTLP collector in place of Grafana. The web app sends service spans and metrics here (see fake-otlp.mjs). */
    otel: stack.otel,
    /** Fake Resend inbox for every email sent by the web app (see fake-email.mjs). */
    mail: stack.mail,
    /** Fake GitHub archive downloads. Register a public repo with t.github.repo(owner, repo, ref, files). See fake-github.mjs. */
    github: stack.github,
    dub: stack.dub,
    posthog: stack.posthog,
    base,
    options: runOptions,
    assert,
    waitFor,
    uid,
    query,
    storedFiles,
    request,
    api,
    signIn,
    latestSignInCode,
    mailCursor,
    // Legacy name from when codes came from logs. Specs on other branches still use it.
    webLogSize: mailCursor,

    /** Create a new signed-in user. */
    async user(name = "E2E User") {
      return signIn(`${uid("e2e-")}@example.test`, { name });
    },

    /** Create and activate a team for user. Return { id, slug, name }. */
    async team(user, name = "E2E Team") {
      const slug = uid("e2e-");
      const org = await api(user, "/api/auth/organization/create", { method: "POST", body: { name, slug } });
      await api(user, "/api/auth/organization/set-active", { method: "POST", body: { organizationId: org.id } });
      return { id: org.id, slug, name };
    },

    /**
     * Have admin invite a new email to team. Sign the user in with a code, accept the invitation and activate the
     * team. Return the same shape as user().
     * role is member by default, or admin.
     */
    async member(admin, team, name = "E2E Member", { role = "member" } = {}) {
      const email = `${uid("e2e-")}@example.test`;
      const invitation = await api(admin, "/api/auth/organization/invite-member", {
        method: "POST",
        body: { email, role, organizationId: team.id },
      });
      const user = await signIn(email, { name });
      await api(user, "/api/auth/organization/accept-invitation", { method: "POST", body: { invitationId: invitation.id } });
      await api(user, "/api/auth/organization/set-active", { method: "POST", body: { organizationId: team.id } });
      return user;
    },

    /** Open a signed-in Playwright page in local Chrome, or a guest page if user is null. `appearance` is what the member chose for this browser (apps/web/lib/appearance.ts), such as "sidebar=wide". Capture a screenshot on failure and close the page after the test. */
    async page(user, { locale = "en", viewport, touch = false, userAgent, headers, timezoneId, ignoreHTTPSErrors, appearance } = {}) {
      browser ??= await openBrowser({ headed: runOptions.headed, video: runOptions.video ? artifacts.videoDir : null });
      const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, userAgent, timezoneId, ignoreHTTPSErrors, extraHTTPHeaders: headers, recordVideo: runOptions.video ? { dir: artifacts.videoDir } : undefined });
      // On a busy runner the dev server can take over 20 seconds for one request while it compiles.
      context.setDefaultTimeout(60_000);
      const url = new URL(base);
      const cookies = [{ name: "waka_locale", value: locale, domain: url.hostname, path: "/" }];
      if (appearance) cookies.push({ name: "waka_appearance", value: appearance, domain: url.hostname, path: "/" });
      for (const pair of user?.cookies ?? []) {
        const index = pair.indexOf("=");
        cookies.push({ name: pair.slice(0, index), value: pair.slice(index + 1), domain: url.hostname, path: "/" });
      }
      await context.addCookies(cookies);
      const page = await context.newPage();
      // The dev server can close a reused connection. Playwright sends the request again only when asked, and the rejection
      // of a route handler ends the whole run.
      const handlers = new Map();
      const retried = (handler) => (route, request) => {
        const fetch = route.fetch.bind(route);
        route.fetch = (options) => fetch({ maxRetries: 2, ...options });
        return handler(route, request);
      };
      for (const target of [context, page]) {
        const route = target.route.bind(target), unroute = target.unroute.bind(target);
        target.route = (url, handler, options) => {
          if (!handlers.has(handler)) handlers.set(handler, retried(handler));
          return route(url, handlers.get(handler), options);
        };
        target.unroute = (url, handler) => unroute(url, handlers.get(handler) ?? handler);
      }
      // Next's navigation insight can cover dialog and sidebar buttons, even with devIndicators disabled.
      const navInsight = page.locator('[data-next-badge][data-insights-only="true"]');
      await page.addLocatorHandler(navInsight, badge => badge.evaluate(element => {
        // The Next overlay can remount while navigating. Scope this rule to informational badges in its shadow root.
        const style = document.createElement("style");
        style.textContent = '[data-next-badge-root]:has([data-next-badge][data-insights-only="true"]) { display: none !important; }';
        element.getRootNode().appendChild(style);
      }));
      page.errors = [];
      // Label screenshots and recordings with the page user and language, plus viewport width for mobile pages.
      page.label = [user ? (user.name ?? user.email) : "未登录", locale, viewport ? `${viewport.width}px` : null].filter(Boolean).join(" · ");
      page.on("request", (req) => {
        if (new URL(req.url()).pathname !== "/api/auth/update-user") return;
        // A page change cuts a save off, and Playwright then never reports its end. The server still gets it, so give it time.
        const save = Promise.race([req.response().catch(() => null), sleep(15_000, null, { ref: false })]).finally(() => accountSaves.delete(save));
        accountSaves.add(save);
      });
      page.on("pageerror", (error) => page.errors.push(`pageerror: ${error.message}`));
      page.on("console", (msg) => {
        if (msg.type() === "error" && !/Failed to load resource/.test(msg.text())) page.errors.push(`console: ${msg.text().slice(0, 300)}`);
      });
      page.on("response", (res) => {
        // Tests also start servers of their own, so match every local address, not only the shared server.
        const url = new URL(res.url());
        if (res.status() >= 500 && LOCAL_HOSTS.has(url.hostname)) page.errors.push(`HTTP ${res.status()} ${url.pathname}`);
      });
      // A request that dies in the browser leaves no trace in the server logs, so name it here. Leaving a page aborts its own,
      // and a stopped server refuses the ones that follow.
      page.on("requestfailed", (req) => {
        const url = new URL(req.url());
        const reason = req.failure()?.errorText;
        if (LOCAL_HOSTS.has(url.hostname) && !["net::ERR_ABORTED", "net::ERR_CONNECTION_REFUSED"].includes(reason)) console.log(`    ${reason} ${req.method()} ${url.pathname}`);
      });
      const goto = page.goto.bind(page);
      // The first visit to a page compiles it, which can take longer than Playwright's 30 seconds on a busy runner.
      page.goto = (path, o) => goto(/^(https?|file):/.test(path) ? path : base + path, { timeout: 90_000, ...o });
      pages.push(page);
      return page;
    },

    /**
     * Start at /login, or the login address given, on a guest page from t.page(null), enter the email, continue and fill
     * in the code. Leave the browser at its post-sign-in destination and return the email.
     */
    async signInInBrowser(page, email = `${uid("e2e-")}@example.test`, login = "/login") {
      await page.goto(login);
      const after = mailCursor();
      await page.getByLabel("Work email").fill(email);
      await page.getByRole("button", { name: "Continue with email", exact: true }).click();
      const otp = await latestSignInCode(email, { after });
      await page.getByLabel("Code").fill(otp);
      await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 60_000 });
      return email;
    },

    /**
     * After a new account signs in with no team, wait for /onboarding/org, name the team, keep the first chat app
     * offered (web chat when none is set up), create it and wait for the setup page. Return the name.
     */
    async createTeamInBrowser(page, name = "E2E Team") {
      await page.waitForURL((url) => url.pathname === "/onboarding/org", { timeout: 90_000 });
      await page.getByLabel("Team name").fill(name);
      await page.getByRole("button", { name: "Create and continue" }).click();
      await page.waitForURL((url) => url.pathname === "/setup", { timeout: 90_000 });
      return name;
    },

    /**
     * Save a full-page screenshot in the test directory, or capture only locator for a local change.
     * In --report, caption appears below the image and defaults to name. Number and display screenshots in capture
     * order.
     */
    async screenshot(page, name, { caption, locator, fullPage = true } = {}) {
      const file = artifacts.shot(name, { caption, page: page.label });
      // Playwright hides the caret by styling inputs, which React reports as a hydration mismatch on a page still loading.
      const options = { path: file, animations: "disabled", caret: "initial" };
      if (locator) await locator.screenshot(options);
      else await page.screenshot({ ...options, fullPage });
      return file;
    },
  };

  t.dispose = async ({ failed }) => {
    const shots = [];
    if (failed) {
      for (const [i, page] of pages.entries()) {
        try {
          const file = artifacts.shot(`fail-${i + 1}`, { caption: `失败时的页面 ${i + 1}`, page: page.label });
          await page.screenshot({ path: file, fullPage: true });
          shots.push(file);
        } catch {}
      }
    }
    // A route handler still waiting on route.fetch() rejects once its page closes, and that unhandled rejection ends
    // the whole run. Drop the routes first and ignore what the handlers in flight still throw.
    for (const page of pages) await page.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
    for (const page of pages) await page.context().close().catch(() => {});
    // Recordings finish writing after the page closes. Record files and page labels in page-open order.
    const videos = [];
    for (const page of pages) {
      const file = await page.video()?.path().catch(() => null);
      if (file) videos.push({ file, label: page.label });
    }
    if (browser) await browser.close().catch(() => {});
    return { shots, pageErrors: pages.flatMap((p) => p.errors), videos };
  };
  return t;
}
