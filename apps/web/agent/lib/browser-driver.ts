import { BLOCKED_SUBNETS } from "@waka/connector-client/mcp";

/**
 * The sandbox browser, written to /opt/waka-browser/driver.mjs by the template and run as the waka-browser user.
 * Each tool call runs it as a client with one base64 JSON request and reads one JSON line from stdout. The first call
 * starts a daemon that owns Chrome Headless Shell and a proxy that refuses private, loopback and internal destinations
 * for every request the page makes, including redirects, subresources and WebSockets.
 *
 * The source is plain JavaScript in String.raw, so it cannot contain backticks or template placeholders.
 */
export const BROWSER_DRIVER = String.raw`import { spawn } from "node:child_process";
import { lookup } from "node:dns/promises";
import { openSync, statSync, unlinkSync } from "node:fs";
import http from "node:http";
import net from "node:net";

const HOME = "/var/lib/waka-browser";
const SOCKET = HOME + "/driver.sock";
const IDLE_MS = 10 * 60_000;
const REQUEST_MS = 75_000;
const SNAPSHOT_CHARS = 100_000;
process.env.HOME = HOME;
process.env.TMPDIR = HOME;
process.env.PLAYWRIGHT_BROWSERS_PATH = "/opt/waka-browser/browsers";

const SUBNETS = ` + JSON.stringify(BLOCKED_SUBNETS) + String.raw`;
const BLOCKED = new net.BlockList();
for (const [network, prefix] of SUBNETS.ipv4) BLOCKED.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of SUBNETS.ipv6) BLOCKED.addSubnet(network, prefix, "ipv6");
const CODES = new Set(["bad_request", "bad_url", "bad_ref", "blocked_address", "navigation_failed", "no_page", "timeout"]);
const noop = () => {};
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const state = { allowPrivate: false, approved: false, blocked: new Set(), dialogs: [], browser: null, context: null, page: null, proxy: null, server: null, idle: null, snapshot: "" };

function failure(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function refuse(host) {
  state.blocked.add(host);
  return failure("blocked_address", "Blocked a private, local or internal address: " + host);
}

function blockedIp(address) {
  const family = net.isIP(address);
  return family === 0 || BLOCKED.check(address, family === 4 ? "ipv4" : "ipv6");
}

async function resolvePublic(hostname) {
  const bare = hostname.replace(/^\[|\]$/g, "");
  const name = bare.toLowerCase().replace(/\.$/, "");
  if (net.isIP(bare)) {
    if (!state.allowPrivate && blockedIp(bare)) throw refuse(bare);
    return { address: bare, family: net.isIP(bare) };
  }
  if (!state.allowPrivate && (name === "localhost" || name.endsWith(".localhost") || name.endsWith(".local") || name.endsWith(".internal"))) {
    throw refuse(name);
  }
  const addresses = await lookup(bare, { all: true, verbatim: true });
  if (!addresses.length) throw failure("navigation_failed", "No address for " + name);
  if (!state.allowPrivate && addresses.some((entry) => blockedIp(entry.address))) throw refuse(name);
  return addresses[0];
}

function startProxy() {
  const server = http.createServer((request, response) => {
    let target = null;
    try { target = new URL(request.url); } catch { target = null; }
    if (!target || target.protocol !== "http:") return void response.writeHead(400).end();
    resolvePublic(target.hostname).then((resolved) => {
      const headers = { ...request.headers };
      delete headers["proxy-connection"];
      delete headers["proxy-authorization"];
      const upstream = http.request({
        host: resolved.address, family: resolved.family, port: Number(target.port) || 80,
        method: request.method, path: target.pathname + target.search, headers, setHost: false,
      });
      upstream.on("response", (reply) => {
        response.writeHead(reply.statusCode || 502, reply.headers);
        reply.pipe(response);
      });
      upstream.on("error", () => response.destroy());
      request.pipe(upstream);
    }, (error) => response.writeHead(error.code === "blocked_address" ? 403 : 502).end());
  });
  server.on("connect", (request, client, head) => {
    client.on("error", noop);
    const match = /^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/.exec(request.url || "");
    if (!match) return void client.end("HTTP/1.1 400 Bad Request\r\n\r\n");
    resolvePublic(match[1] || match[2]).then((resolved) => {
      const upstream = net.connect({ host: resolved.address, port: Number(match[3]) });
      upstream.on("error", () => client.destroy());
      client.on("close", () => upstream.destroy());
      upstream.once("connect", () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
      });
    }, (error) => client.end("HTTP/1.1 " + (error.code === "blocked_address" ? "403 Forbidden" : "502 Bad Gateway") + "\r\n\r\n"));
  });
  server.on("upgrade", (request, socket) => socket.destroy());
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

const tracked = new WeakSet();
function track(page) {
  state.page = page;
  if (tracked.has(page)) return;
  tracked.add(page);
  page.on("dialog", (dialog) => {
    state.dialogs.push({ type: dialog.type(), message: dialog.message().slice(0, 500), accepted: state.approved });
    (state.approved ? dialog.accept() : dialog.dismiss()).catch(noop);
  });
  page.on("close", () => {
    if (state.page === page) state.page = state.context ? state.context.pages().at(-1) || null : null;
  });
}

async function ensurePage(request) {
  if (!state.browser) {
    const { chromium } = await import("playwright-core");
    state.proxy = state.proxy || await startProxy();
    state.browser = await chromium.launch({
      headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
      proxy: { server: "http://127.0.0.1:" + state.proxy.address().port },
      args: ["--disable-quic", "--dns-prefetch-disable", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
    });
    state.browser.on("disconnected", () => {
      state.browser = null;
      state.context = null;
      state.page = null;
    });
  }
  if (!state.context) {
    state.context = await state.browser.newContext({
      viewport: { width: 1280, height: 800 }, serviceWorkers: "block", acceptDownloads: false, locale: request.locale || "en-US",
    });
    state.context.setDefaultTimeout(15_000);
    state.context.setDefaultNavigationTimeout(30_000);
    state.context.on("page", track);
  }
  if (!state.page || state.page.isClosed()) track(await state.context.newPage());
  return state.page;
}

function requirePage() {
  if (!state.page || state.page.isClosed()) throw failure("no_page", "No page is open. Call browser_open first.");
  return state.page;
}

async function settle() {
  await pause(300);
  const page = requirePage();
  await page.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(noop);
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(noop);
  return page;
}

async function pageState(page, withSnapshot) {
  const result = { url: page.url(), title: await page.title().catch(() => ""), tabs: state.context.pages().length };
  result.loginRequired = await page.locator("input[type=password]:visible").count().then((count) => count > 0, () => false);
  if (withSnapshot) {
    let snapshot = await page.ariaSnapshot({ mode: "ai", timeout: 10_000 });
    // The snapshot shows input values, including a password the person typed.
    const hidden = new Set();
    for (const frame of page.frames()) {
      const values = await frame.evaluate(() => Array.from(document.querySelectorAll("input[type=password]"), (input) => input.value)).catch(() => []);
      for (const value of values) if (value) hidden.add(": " + value).add(": " + JSON.stringify(value));
    }
    if (hidden.size) {
      snapshot = snapshot.split("\n").map((line) => {
        for (const suffix of hidden) if (line.endsWith(suffix)) return line.slice(0, -suffix.length) + ": ********";
        return line;
      }).join("\n");
    }
    state.snapshot = snapshot;
    result.snapshotTruncated = snapshot.length > SNAPSHOT_CHARS;
    result.snapshot = result.snapshotTruncated ? snapshot.slice(0, SNAPSHOT_CHARS) : snapshot;
  }
  return result;
}

function elementFacts(element) {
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
}

async function describe(page, ref) {
  if (typeof ref !== "string" || !/^[a-z0-9]{1,16}$/i.test(ref)) throw failure("bad_ref", "Use a ref from the latest snapshot.");
  const locator = page.getByRef(ref);
  if (await locator.count().catch(() => 0) !== 1) throw failure("bad_ref", "No element has ref " + ref + ". Take a new snapshot.");
  // Another aria snapshot would replace the refs, so read the role and name from the one the model used.
  const line = state.snapshot.split("\n").find((entry) => entry.includes("[ref=" + ref + "]")) || "";
  const match = /^\s*- ([\w-]+)(?: ("(?:[^"\\]|\\.)*"))?/.exec(line);
  let name = "";
  try { name = match && match[2] ? JSON.parse(match[2]) : ""; } catch { name = ""; }
  const facts = await locator.evaluate(elementFacts);
  return { locator, element: { role: match ? match[1] : "", name: String(name).replace(/\s+/g, " ").trim().slice(0, 200), ...facts, site: facts.site || new URL(page.url()).hostname } };
}

async function act(request, perform) {
  const { locator, element } = await describe(requirePage(), request.ref);
  if (JSON.stringify(element) !== JSON.stringify(request.expect)) return { changed: true, element };
  await perform(locator);
  return { element, ...(await pageState(await settle(), true)) };
}

const ACTIONS = {
  async open(request) {
    let url = null;
    try { url = new URL(request.url); } catch { url = null; }
    if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) throw failure("bad_url", "Only http and https pages can be opened.");
    const page = await ensurePage(request);
    const host = (value) => new URL(value).hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
    const refused = () => failure("blocked_address", "The page needs a private, local or internal address: " + Array.from(state.blocked).join(", "));
    let status = null;
    try {
      const response = await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 30_000 });
      status = response ? response.status() : null;
    } catch (error) {
      if (state.blocked.size) throw refused();
      throw failure(error && error.name === "TimeoutError" ? "timeout" : "navigation_failed", String(error && error.message || error));
    }
    // The proxy answers a refused page or redirect target with 403.
    if (state.blocked.has(host(url.href)) || state.blocked.has(host(page.url()))) {
      await page.goto("about:blank").catch(noop);
      throw refused();
    }
    return { status, ...(await pageState(await settle(), true)) };
  },
  async snapshot() {
    return pageState(requirePage(), true);
  },
  async describe(request) {
    return { element: (await describe(requirePage(), request.ref)).element };
  },
  click: (request) => act(request, (locator) => locator.click({ timeout: 10_000 })),
  type: (request) => act(request, async (locator) => {
    await locator.fill(String(request.text), { timeout: 10_000 });
    if (request.submit) await locator.press("Enter", { timeout: 10_000 });
  }),
  async screenshot() {
    const page = requirePage();
    const image = await page.screenshot({ type: "jpeg", quality: 70, timeout: 15_000 });
    return { image: image.toString("base64"), ...(await pageState(page, false)) };
  },
  async close() {
    if (state.server) state.server.close();
    const browser = state.browser;
    Object.assign(state, { browser: null, context: null, page: null, snapshot: "" });
    if (browser) await browser.close().catch(noop);
    setTimeout(() => process.exit(0), 100);
    return { closed: true };
  },
};

async function handle(line) {
  touch();
  let request = null;
  try { request = JSON.parse(line); } catch { request = null; }
  if (!request || typeof request !== "object") return { ok: false, error: { code: "bad_request", message: "Malformed request." } };
  state.allowPrivate = request.allowPrivate === true;
  state.approved = request.approved === true;
  state.blocked = new Set();
  state.dialogs = [];
  try {
    const action = Object.hasOwn(ACTIONS, request.action) ? ACTIONS[request.action] : null;
    if (!action) throw failure("bad_request", "Unknown action.");
    const result = await action(request);
    return { ok: true, result: { ...result, dialogs: state.dialogs, blocked: Array.from(state.blocked) } };
  } catch (error) {
    const code = error && CODES.has(error.code) ? error.code : error && error.name === "TimeoutError" ? "timeout" : "failed";
    const message = String(error && error.message || error).split("\n")[0].slice(0, 300);
    return { ok: false, error: { code, message, blocked: Array.from(state.blocked) } };
  } finally {
    state.approved = false;
    touch();
  }
}

function touch() {
  clearTimeout(state.idle);
  state.idle = setTimeout(shutdown, IDLE_MS);
}

async function shutdown() {
  if (state.browser) await state.browser.close().catch(noop);
  process.exit(0);
}

function connect() {
  return new Promise((resolve, reject) => {
    const socket = net.connect(SOCKET);
    socket.once("connect", () => {
      socket.off("error", reject);
      resolve(socket);
    });
    socket.once("error", reject);
  });
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(SOCKET, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

async function serve() {
  let queue = Promise.resolve();
  const server = net.createServer((socket) => {
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("error", noop);
    socket.on("data", (chunk) => {
      buffer += chunk;
      const end = buffer.indexOf("\n");
      if (end < 0) return;
      const line = buffer.slice(0, end);
      buffer = "";
      queue = queue.then(() => handle(line)).then((reply) => socket.end(JSON.stringify(reply) + "\n"));
    });
  });
  state.server = server;
  try {
    await listen(server);
  } catch (error) {
    if (error.code !== "EADDRINUSE") throw error;
    if (await connect().then((socket) => (socket.destroy(), true), () => false)) process.exit(0);
    try { unlinkSync(SOCKET); } catch { /* already gone */ }
    await listen(server);
  }
  // A second daemon that replaced the socket owns the browser from now on.
  const inode = statSync(SOCKET).ino;
  setInterval(() => {
    let current = null;
    try { current = statSync(SOCKET).ino; } catch { current = null; }
    if (current !== inode) void shutdown();
  }, 30_000).unref();
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
  touch();
}

let finished = false;
function finish(reply) {
  if (finished) return;
  finished = true;
  process.stdout.write((typeof reply === "string" ? reply : JSON.stringify(reply)) + "\n", () => process.exit(0));
}

async function client(encoded) {
  const unavailable = { ok: false, error: { code: "unavailable", message: "The browser could not start." } };
  setTimeout(() => finish({ ok: false, error: { code: "timeout", message: "The browser did not answer in time." } }), REQUEST_MS).unref();
  let socket = await connect().catch(() => null);
  if (!socket) {
    const log = openSync(HOME + "/driver.log", "w");
    spawn(process.execPath, [import.meta.filename, "--serve"], { cwd: HOME, detached: true, stdio: ["ignore", log, log] }).unref();
    for (let attempt = 0; !socket && attempt < 100; attempt++) {
      await pause(150);
      socket = await connect().catch(() => null);
    }
  }
  if (!socket) return finish(unavailable);
  let reply = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk) => { reply += chunk; });
  socket.on("end", () => finish(reply.trim() || unavailable));
  socket.on("error", () => finish(unavailable));
  socket.write(Buffer.from(encoded || "", "base64").toString("utf8") + "\n");
}

if (process.argv[2] === "--serve") await serve();
else await client(process.argv[2]);
`;
