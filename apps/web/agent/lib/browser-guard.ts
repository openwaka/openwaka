import { BLOCKED_SUBNETS, ROUTABLE_SUBNETS } from "@waka/connector-client/mcp";

/** Carries a sign-in between Waka and the browser. It is in memory, and whoever reads it deletes it. */
export const SIGN_IN_FILE = "/dev/shm/waka-sign-in.json";

/**
 * One process in the browser's sandbox that decides what the browser may reach and who drives it.
 *
 * - Every request a page makes goes through its proxy. It resolves the name itself and connects only to public addresses,
 *   so a page cannot reach the sandbox, its network or a cloud metadata service, also through a redirect or a DNS name that
 *   points inside.
 * - It shows the browser to someone who has a ticket from Waka (lib/browser-live.ts) and passes on their clicks and keys.
 *   While a person has control, `waka-browser` refuses the agent. Nothing a person types is written down.
 * - Once a person had control the browser counts as signed in. It then reaches only the hosts contacted in that time, and
 *   the agent's first step on each site needs an approval. The same holds after Waka loads a sign-in the person kept.
 * - It reads and loads a sign-in for one site. The state passes through a file in memory, never through its output.
 *
 * Plain JavaScript in String.raw: no backticks or template placeholders.
 */
export const BROWSER_GUARD = String.raw`import { execFile, spawn } from "node:child_process";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { once } from "node:events";
import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { promisify } from "node:util";
import { WebSocketServer } from "ws";

const KEY = "/dev/shm/waka-guard.key", GATE = "/dev/shm/waka-guard.gate", LOCK = "/dev/shm/waka-guard.lock";
const SIGN_IN = ` + JSON.stringify(SIGN_IN_FILE) + String.raw`;

const site = (url) => URL.canParse(url) ? new URL(url).host : "";

// "guard.mjs <command> <value>" asks the running guard. For "step" the value is the input of an official tool.
if (process.argv[2]) {
  const [command, value = ""] = process.argv.slice(2);
  const about = command === "step" ? site(JSON.parse(value).url) : value;
  const response = await fetch("http://127.0.0.1:8930/" + command + "?" + encodeURIComponent(about), { headers: { "x-waka-key": readFileSync(KEY, "utf8") } });
  console.log(await response.text());
  process.exit(response.ok ? 0 : 1);
}

const key = randomBytes(32).toString("hex");
const same = (given, wanted) => given.length === wanted.length && timingSafeEqual(given, wanted);

let control = null;     // the viewer that has control, or true while the one that had it may come back
let allowed = null;     // once a person had control: the only hosts the browser may reach
const approved = new Set(); // the sites the person let the agent act on since then
const open = new Map(); // open connection -> host
const kept = new Map(); // site -> the sign-in Setall keeps: its page, when the person chose it, and its state while that is not stored yet

// The same rule as isBlockedAddress in @waka/connector-client/mcp, from the same lists.
function addressList(subnets) {
  const list = new net.BlockList();
  for (const [network, prefix] of subnets.ipv4) list.addSubnet(network, prefix, "ipv4");
  for (const [network, prefix] of subnets.ipv6) list.addSubnet(network, prefix, "ipv6");
  return list;
}
const ROUTABLE = addressList(` + JSON.stringify(ROUTABLE_SUBNETS) + String.raw`);
const BLOCKED = addressList(` + JSON.stringify(BLOCKED_SUBNETS) + String.raw`);
const isPublic = (address) => {
  const type = net.isIP(address) === 4 ? "ipv4" : "ipv6";
  return net.isIP(address) && ROUTABLE.check(address, type) && !BLOCKED.check(address, type);
};

async function publicAddress(hostname) {
  const name = hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  if (/(^|\.)(localhost|local|internal)$/.test(name)) throw new Error("blocked");
  if (control) allowed.add(name);
  else if (allowed && !allowed.has(name)) throw new Error("blocked");
  const found = net.isIP(name) ? [{ address: name, family: net.isIP(name) }] : await lookup(name, { all: true, verbatim: true });
  if (!found.length || !found.every((entry) => isPublic(entry.address))) throw new Error("blocked");
  return { ...found[0], name };
}
function track(socket, name) {
  open.set(socket, name);
  socket.once("close", () => open.delete(socket));
}

const proxy = http.createServer((request, response) => {
  if (request.url.startsWith("/")) return void answer(request, response);
  const target = URL.canParse(request.url) ? new URL(request.url) : null;
  if (target?.protocol !== "http:") return void response.writeHead(400).end();
  publicAddress(target.hostname).then(({ address, family, name }) => {
    const { "proxy-connection": _connection, "proxy-authorization": _authorization, ...headers } = request.headers;
    const upstream = http.request({
      host: address, family, port: Number(target.port) || 80, method: request.method, path: target.pathname + target.search, headers, setHost: false, agent: false,
    });
    upstream.on("socket", (socket) => track(socket, name));
    upstream.on("response", (reply) => { response.writeHead(reply.statusCode, reply.headers); reply.pipe(response); });
    upstream.on("error", () => response.destroy());
    request.pipe(upstream);
  }).catch(() => response.writeHead(403).end("This address is not available."));
});
proxy.on("connect", (request, client, head) => {
  client.on("error", () => {});
  const target = URL.canParse("http://" + request.url) ? new URL("http://" + request.url) : null;
  if (!target) return void client.end("HTTP/1.1 400 Bad Request\r\n\r\n");
  publicAddress(target.hostname).then(({ address, family, name }) => {
    const upstream = net.connect({ host: address, family, port: Number(target.port) || 80 });
    track(upstream, name);
    upstream.on("error", () => client.destroy());
    upstream.on("close", () => client.destroy());
    client.on("close", () => upstream.destroy());
    upstream.once("connect", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      upstream.pipe(client).pipe(upstream);
    });
  }).catch(() => client.end("HTTP/1.1 403 Forbidden\r\n\r\n"));
});
proxy.on("upgrade", (_request, socket) => socket.destroy());

/** The commands of "waka-browser guard". Pages cannot call them: the proxy never connects to this machine. */
async function answer(request, response) {
  if (!same(Buffer.from(String(request.headers["x-waka-key"] ?? "")), Buffer.from(key))) return void response.writeHead(404).end();
  const [command, value] = request.url.slice(1).split("?").map(decodeURIComponent);
  if (command === "release") await inOrder(release);
  if (command === "load") await inOrder(load);
  if (command === "collect") await inOrder(() => collect(value));
  if (command === "approve") approved.add(value);
  if (command === "step" && !approved.has(value || site((await browser("get", "url")).url))) response.statusCode = 403;
  response.end(JSON.stringify({ key, person: Boolean(control), signedIn: Boolean(allowed), hosts: [...allowed ?? []], keeps: kept.size > 0 }));
}

const browser = async (...args) => {
  const { stdout } = await promisify(execFile)("/opt/waka-browser/run", ["--session", "waka", "--json", ...args]);
  return JSON.parse(stdout.trim().split("\n").at(-1)).data;
};

let last = Promise.resolve();
const inOrder = (work) => last = last.then(() => work(), () => work());
let lock, leaving, watching, tab, size, asked, scan = 0, pressed = false;
const hasty = new Set(); // the scans for fields that may have come after the person's first key in a new field

async function take(viewer, wanted) {
  clearTimeout(leaving);
  const first = !control;
  if (first) {
    // Waits for the step that runs now. Until the lock is released no other step starts.
    const holder = spawn("flock", ["-x", LOCK, "sh", "-c", "echo; cat"], { stdio: ["pipe", "pipe", "ignore"] });
    await once(holder.stdout, "data");
    lock = holder;
    allowed ??= new Set();
    // What they do now is kept only if they choose it again. A choice that is not stored yet stays as it was then.
    for (const [name, entry] of kept) if (entry.chosen) entry.page = ""; else kept.delete(name);
  }
  control = viewer;
  asked = false;
  await resize(wanted);
  if (first) {
    // An open connection would not show which host it goes to.
    for (const socket of open.keys()) socket.destroy();
    await follow();
  }
  tell();
  if (viewer.readyState !== viewer.OPEN) leave();
}

/** If this fails the process ends, and with it the browser: the next command starts an empty one. */
async function release(keep) {
  if (!control) return;
  clearTimeout(leaving);
  clearTimeout(watching);
  control = true;
  tell();
  // A page cannot run the script while its own dialog is open. One it opens again makes the clearing below fail.
  if ((await browser("dialog", "status"))?.hasDialog) await browser("dialog", "dismiss");
  if (keep) await choose(keep).catch(() => {});
  await inEveryField(CLEAR, [[...hasty]], true);
  hasty.clear();
  pressed = false;
  await resize({ width: 1280, height: 720 });
  control = null;
  approved.clear();
  writeFileSync(GATE, "");
  for (const [socket, name] of open) if (!allowed.has(name)) socket.destroy();
  lock.stdin.end();
  tell();
}

/** The person stays signed in to the site they saw next to the box they ticked, and to no other. */
async function choose(name) {
  const { url } = await browser("get", "url");
  if (site(url) !== name) return;
  const page = new URL(url).origin + new URL(url).pathname;
  kept.set(name, { page, chosen: true, state: await stateOf(page) });
}

/** What signs the browser in at this page: the cookies the browser itself would send there, and what its origin stored. */
const stateOf = (url) => devtools(async (send) => {
  const { origin } = new URL(url);
  const { targetInfos = [] } = await send("Target.getTargets");
  const tab = targetInfos.find((target) => target.type === "page" && URL.canParse(target.url) && new URL(target.url).origin === origin);
  if (!tab) return null;
  const { sessionId } = await send("Target.attachToTarget", { targetId: tab.targetId, flatten: true });
  const { cookies } = await send("Network.getCookies", { urls: [url] }, sessionId);
  const { entries } = await send("DOMStorage.getDOMStorageItems", { storageId: { securityOrigin: origin, isLocalStorage: true } }, sessionId);
  return cookies && entries ? { url, cookies, origins: [{ origin, localStorage: entries.map(([name, value]) => ({ name, value })) }] } : null;
});

/** Writes the sign-ins to store: new choices, and the newest state of the others while their site is open. */
async function collect(now) {
  const found = [];
  for (const [name, entry] of kept) {
    const state = await stateOf(entry.page).catch(() => null) ?? entry.state, since = entry.chosen ? now : entry.since;
    if (state) found.push({ site: name, chosen: Boolean(entry.chosen), hosts: [...allowed], state, since });
    kept.set(name, { page: entry.page, since });
  }
  rmSync(SIGN_IN, { force: true });
  writeFileSync(SIGN_IN, JSON.stringify(found), { mode: 0o600 });
}

/** Signs the browser in with a state Setall stored. From here on it is as after a person had control. */
async function load() {
  try {
    if (control) return;
    const { url, hosts, since } = JSON.parse(readFileSync(SIGN_IN, "utf8"));
    // Nothing that was open before gets to run next to a signed-in site.
    if (!allowed) await browser("close");
    allowed = new Set([...allowed ?? [], ...hosts, new URL(url).hostname]);
    writeFileSync(GATE, "");
    for (const [socket, name] of open) if (!allowed.has(name)) socket.destroy();
    // The browser's own user reads it. A site that does not answer now fails again when the agent opens it.
    chmodSync(SIGN_IN, 0o644);
    await browser("state", "load", SIGN_IN).catch(() => {});
    kept.set(site(url), { page: url, since });
  } finally { rmSync(SIGN_IN, { force: true }); }
}

/** A phone that switches to another app for a code drops the connection. It gets a minute to come back. */
function leave() {
  control = true;
  leaving = setTimeout(() => inOrder(release), 60_000);
}

const between = (value, low, high) => Math.min(high, Math.max(low, Math.round(Number(value)) || high));
async function resize({ width, height }) {
  size = [between(width, 320, 1280), between(height, 200, 900)].map(String);
  await browser("set", "viewport", ...size).catch(() => {});
}

/** Every second while a person has control: shows them a new tab or a dialog, and notes the fields that appeared. */
async function follow() {
  if (!control) return;
  try {
    // agent-browser notices a new tab, such as a sign-in window, on its next command.
    const { tabs } = await browser("tab", "list");
    const active = tabs.find((item) => item.active)?.targetId;
    if (tab !== active && tab) await browser("set", "viewport", ...size);
    tab = active;
    const dialog = await browser("dialog", "status");
    if (!dialog?.hasDialog) {
      asked = false;
      const before = pressed;
      pressed = false;
      hasty.add(++scan);
      await inEveryField(REMEMBER, [scan]);
      if (!before && !pressed) hasty.delete(scan);
    } else if (!asked && control !== true) {
      asked = true;
      control.send(JSON.stringify({ type: "dialog", kind: dialog.type, message: dialog.message, value: dialog.defaultPrompt }));
    }
  } catch {}
  watching = setTimeout(() => inOrder(follow), 1_000);
}

const HOSTS = '[location.href, ...performance.getEntriesByType("resource").map(entry => entry.name)]'
  + '.flatMap(url => { try { return [new URL(url).hostname]; } catch { return []; } })';
/** Both run on a text field, and use the browser's own value property because a page can put another one on its fields. */
const VALUE = 'const before = globalThis[Symbol.for("waka")] ??= new WeakMap();'
  + ' const { get, set } = Object.getOwnPropertyDescriptor((this.localName === "textarea" ? HTMLTextAreaElement : HTMLInputElement).prototype, "value");';
/** Notes what a field holds when it first appears, and in which scan. */
const REMEMBER = 'function (scan) { ' + VALUE + ' if (!before.has(this)) before.set(this, { scan, value: get.call(this) }); }';
/**
 * Puts back what a field held, so the agent never reads what the person typed and did not send. A field first seen in a
 * hasty scan is emptied, because the person may have typed in it before. Rich text editors are left alone: many save on
 * their own, so clearing one could delete what the person wrote from the website.
 */
const CLEAR = 'function (hasty) { ' + VALUE + ' const first = before.get(this), value = first && !hasty.includes(first.scan) ? first.value : ""; before.delete(this);'
  + ' if (get.call(this) === value) return; set.call(this, value); this.dispatchEvent(new Event("input", { bubbles: true })); }';

const isTextField = ({ nodeName, attributes = [] }) => /^textarea$/i.test(nodeName) || /^input$/i.test(nodeName)
  && !attributes.some((name, at) => at % 2 === 0 && name === "type" && /^(checkbox|radio|hidden|submit|button|image|reset|file|range|color)$/i.test(attributes[at + 1]));

/**
 * Runs one of the two functions above on every text field of every tab, also in frames of other websites and in shadow
 * roots that the page's own scripts cannot open, and allows the hosts the pages use. With "all" it fails when a page does not answer or a field refuses, because nobody knows what that
 * page still holds.
 */
const inEveryField = (work, values, all) => devtools(async (send, contexts) => {
  const { targetInfos = [] } = await send("Target.getTargets");
  await Promise.all(targetInfos.filter(({ type }) => type === "page" || type === "iframe").map(async ({ targetId }) => {
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    if (!sessionId) return;
    await send("Runtime.enable", {}, sessionId);
    await send("DOM.enable", {}, sessionId);
    // As a flat list, because a page can nest its elements deeper than a tree may be here.
    const { nodes = [] } = await send("DOM.getFlattenedDocument", { depth: -1, pierce: true }, sessionId);
    await Promise.all(nodes.filter(isTextField).map(async ({ backendNodeId }) => {
      const { object } = await send("DOM.resolveNode", { backendNodeId }, sessionId);
      if (object) await send("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: work, arguments: values.map((value) => ({ value })) }, sessionId);
    }));
  }));
  const results = await Promise.all(contexts.map(([sessionId, contextId]) => send("Runtime.evaluate", { expression: HOSTS, contextId, returnByValue: true }, sessionId)));
  for (const { result } of results) for (const host of result?.value ?? []) if (host) allowed.add(host);
}, all);

/** Lets "work" talk to the browser over its DevTools protocol. With "all" a request that fails makes the work fail. */
async function devtools(work, all = false) {
  const socket = new WebSocket((await browser("get", "cdp-url")).cdpUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const waiting = new Map(), contexts = [], gone = new Set();
  let count = 0;
  socket.onmessage = ({ data }) => {
    const { id, method, params, result, error, sessionId } = JSON.parse(data);
    if (method === "Runtime.executionContextCreated" && params.context.auxData?.isDefault) contexts.push([sessionId, params.context.id]);
    if (method === "Target.detachedFromTarget") gone.add(params.sessionId);
    waiting.get(id)?.(result ?? {}, error);
  };
  // A page that a dialog blocks does not answer. One that closed has nothing left to clear.
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const failed = (why) => {
      if (gone.has(sessionId)) return resolve({});
      // Fields of this page may be new to the next scan, although the person typed in them.
      pressed = true;
      if (all) reject(new Error(why)); else resolve({});
    };
    const timer = setTimeout(failed, 3_000, "A page did not answer.");
    waiting.set(++count, (result, error) => {
      clearTimeout(timer);
      if (result.exceptionDetails || error && method === "DOM.getFlattenedDocument") failed("A field was not cleared."); else resolve(result);
    });
    socket.send(JSON.stringify({ id: count, method, params, sessionId }));
  });
  try { return await work(send, contexts); } finally { socket.close(); }
}

/** A ticket is signed with this process's key, works once, and expires (lib/browser-live.ts). */
const used = new Map();
function valid(ticket) {
  const [body = "", signature = ""] = String(ticket).split(".");
  if (!same(Buffer.from(signature, "base64url"), createHmac("sha256", key).update(body).digest())) return false;
  const { id, expires } = JSON.parse(Buffer.from(body, "base64url").toString());
  for (const [old, until] of used) if (until < Date.now()) used.delete(old);
  if (!(expires > Date.now()) || used.has(id)) return false;
  used.set(id, expires);
  return true;
}

const viewers = new Set();
const tell = () => { for (const viewer of viewers) viewer.send(JSON.stringify({ type: "control", person: Boolean(control), you: control === viewer })); };
const view = new WebSocketServer({
  port: 8931, host: "0.0.0.0", maxPayload: 4_096, handleProtocols: () => "waka",
  verifyClient: ({ req }, done) => done(viewers.size < 4 && valid(String(req.headers["sec-websocket-protocol"] ?? "").split(",")[1]?.trim()), 401),
});
view.on("connection", async (viewer) => {
  viewers.add(viewer);
  let stream;
  viewer.on("error", () => {});
  viewer.on("close", () => {
    viewers.delete(viewer);
    stream?.close();
    if (control === viewer) leave();
  });
  viewer.on("message", (data) => {
    let message;
    try { message = JSON.parse(data) ?? {}; } catch { return; }
    if (message.type === "take") return void inOrder(() => take(viewer, message)).catch(() => viewer.close());
    if (message.type !== "ack" && control !== viewer) return;
    if (message.type === "release") return void inOrder(() => release(message.keep));
    if (message.type === "resize") return void resize(message);
    if (message.type === "dialog") return void inOrder(async () => {
      await browser("dialog", ...(message.ok ? ["accept", ...(message.value ? ["--", String(message.value)] : [])] : ["dismiss"])).catch(() => {});
      asked = false;
    });
    if (message.type === "input_keyboard") pressed = true;
    if (/^(ack|input_(mouse|keyboard))$/.test(message.type) && stream?.readyState === 1) stream.send(JSON.stringify(message));
  });
  try {
    stream = new WebSocket("ws://127.0.0.1:" + (await browser("stream", "status")).port + "/?pacing=ack&maxFps=15");
    stream.onmessage = ({ data }) => { if (["frame", "url"].includes(JSON.parse(data).type)) viewer.send(data); };
    stream.onclose = stream.onerror = () => viewer.close();
    tell();
  } catch { viewer.close(); }
});

proxy.listen(8930, "127.0.0.1", () => writeFileSync(KEY, key, { mode: 0o600 }));
`;

/** agent-browser as a user that cannot use sudo. The profile is in memory: a stopped or saved sandbox never holds a cookie. */
export const BROWSER_RUN = String.raw`#!/bin/bash
exec /usr/bin/sudo -n -u waka-browser /usr/bin/env -i PATH="$PATH" LANG=C.UTF-8 \
  HOME=/dev/shm/waka-browser TMPDIR=/dev/shm/waka-browser XDG_RUNTIME_DIR=/dev/shm/waka-browser \
  AGENT_BROWSER_EXECUTABLE_PATH=/opt/waka-browser/chrome \
  AGENT_BROWSER_NO_VERSION_CHECK=1 AGENT_BROWSER_CONTENT_BOUNDARIES=1 \
  AGENT_BROWSER_PROXY=http://127.0.0.1:8930 \
  AGENT_BROWSER_ARGS="--proxy-bypass-list=<-loopback>,--disable-quic,--dns-prefetch-disable,--force-webrtc-ip-handling-policy=disable_non_proxied_udp,--disk-cache-size=8388608" \
  /bin/sh -c 'mkdir -p -m 700 "$HOME" && cd "$HOME" && exec /opt/waka-browser/node_modules/.bin/agent-browser "$@"' waka-browser "$@"
`;

export const ASK_FIRST = "This browser may be signed in as the person. Ask them before your first step on each site: "
  + "repeat this step with effect changes_something and let its description say everything you plan to do on this site.";

/**
 * The agent's way to the browser. It starts the guard when that is not running (a sandbox that was stopped loses its
 * processes). A new guard does not know whether a person signed in, so it starts with an empty browser.
 */
export const BROWSER_COMMAND = String.raw`#!/bin/bash
set -e
up() { (exec 3<>/dev/tcp/127.0.0.1/8930) 2>/dev/null && [ -s /dev/shm/waka-guard.key ]; }
if ! up; then
  exec 9>/dev/shm/waka-guard.start; flock 9
  if ! up; then
    sudo -n pkill -KILL -u waka-browser || true
    sudo -n rm -rf /dev/shm/waka-browser /dev/shm/waka-guard.key /dev/shm/waka-guard.gate
    setsid /usr/bin/env node /opt/waka-browser/guard.mjs </dev/null >/dev/null 2>&1 9>&- &
    for _ in $(seq 100); do up && break; sleep 0.05; done
    up || { echo "The browser guard did not start." >&2; exit 1; }
  fi
  exec 9>&-
fi
guard() { /usr/bin/env node /opt/waka-browser/guard.mjs "$@"; }
if [ "$1" = guard ]; then shift; guard "$@"; exit; fi
refuse() { echo '{"isError":true,"content":[{"type":"text","text":"'"$1"'"}]}'; exit 1; }
case "$3" in agent_browser_open|agent_browser_click|agent_browser_fill|agent_browser_select|agent_browser_press)
  [ ! -e /dev/shm/waka-guard.gate ] || guard step "$4" >/dev/null || refuse "` + ASK_FIRST + String.raw`" ;;
esac
code=0
flock -n -s -o -E 75 /dev/shm/waka-guard.lock /opt/waka-browser/run "$@" || code=$?
[ $code != 75 ] || refuse "The person is using the browser now. Call browser_hand_over to wait for them."
exit $code
`;
