import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { SandboxSession } from "eve/sandbox";

import { BLOCKED_SUBNETS } from "@waka/connector-client/mcp";

/** The browser command in the sandbox. Absolute, so nothing in a user's PATH can replace it. */
export const BROWSER_BINARY = "/usr/local/bin/waka-browser";
const HOME = "/opt/waka-browser";

/**
 * Every request a page makes goes through this proxy. It resolves the name itself and connects only to public addresses,
 * so a page cannot reach the sandbox, its network or a cloud metadata service, also through a redirect or a DNS name that
 * points inside. Plain JavaScript in String.raw: no backticks or template placeholders.
 */
export const BROWSER_PROXY = String.raw`import { lookup } from "node:dns/promises";
import http from "node:http";
import net from "node:net";

const SUBNETS = ` + JSON.stringify(BLOCKED_SUBNETS) + String.raw`;
const blocked = new net.BlockList();
for (const [network, prefix] of SUBNETS.ipv4) blocked.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of SUBNETS.ipv6) blocked.addSubnet(network, prefix, "ipv6");

async function publicAddress(hostname) {
  const name = hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  if (/(^|\.)(localhost|local|internal)$/.test(name)) throw new Error("blocked");
  const found = net.isIP(name) ? [{ address: name, family: net.isIP(name) }] : await lookup(name, { all: true, verbatim: true });
  if (!found.length || found.some((entry) => blocked.check(entry.address, entry.family === 4 ? "ipv4" : "ipv6"))) throw new Error("blocked");
  return found[0];
}

const server = http.createServer((request, response) => {
  const target = URL.canParse(request.url) ? new URL(request.url) : null;
  if (target?.protocol !== "http:") return void response.writeHead(400).end();
  publicAddress(target.hostname).then(({ address, family }) => {
    const { "proxy-connection": _connection, "proxy-authorization": _authorization, ...headers } = request.headers;
    const upstream = http.request({
      host: address, family, port: Number(target.port) || 80, method: request.method, path: target.pathname + target.search, headers, setHost: false,
    });
    upstream.on("response", (reply) => { response.writeHead(reply.statusCode, reply.headers); reply.pipe(response); });
    upstream.on("error", () => response.destroy());
    request.pipe(upstream);
  }).catch(() => response.writeHead(403).end("This address is not available."));
});
server.on("connect", (request, client, head) => {
  client.on("error", () => {});
  const target = URL.canParse("http://" + request.url) ? new URL("http://" + request.url) : null;
  if (!target) return void client.end("HTTP/1.1 400 Bad Request\r\n\r\n");
  publicAddress(target.hostname).then(({ address, family }) => {
    const upstream = net.connect({ host: address, family, port: Number(target.port) || 80 });
    upstream.on("error", () => client.destroy());
    client.on("close", () => upstream.destroy());
    upstream.once("connect", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      upstream.pipe(client).pipe(upstream);
    });
  }).catch(() => client.end("HTTP/1.1 403 Forbidden\r\n\r\n"));
});
server.on("upgrade", (_request, socket) => socket.destroy());
server.listen(8930, "127.0.0.1");
`;

/**
 * Runs agent-browser as a user that cannot use sudo, and starts the proxy when it is not running (a sandbox that was
 * stopped loses its processes). The profile is in memory: a stopped or saved sandbox never holds a cookie.
 */
const BROWSER_COMMAND = String.raw`#!/bin/bash
set -eu
up() { (exec 3<>/dev/tcp/127.0.0.1/8930) 2>/dev/null; }
if ! up; then
  setsid /usr/bin/env node /opt/waka-browser/proxy.mjs </dev/null >/dev/null 2>&1 &
  for _ in $(seq 100); do up && break; sleep 0.05; done
  up || { echo "The browser proxy did not start." >&2; exit 1; }
fi
exec /usr/bin/sudo -n -u waka-browser /usr/bin/env -i PATH="$PATH" LANG=C.UTF-8 \
  HOME=/dev/shm/waka-browser TMPDIR=/dev/shm/waka-browser XDG_RUNTIME_DIR=/dev/shm/waka-browser \
  AGENT_BROWSER_EXECUTABLE_PATH=/opt/waka-browser/chrome \
  AGENT_BROWSER_NO_VERSION_CHECK=1 AGENT_BROWSER_CONTENT_BOUNDARIES=1 \
  AGENT_BROWSER_PROXY=http://127.0.0.1:8930 \
  AGENT_BROWSER_ARGS="--proxy-bypass-list=<-loopback>,--disable-quic,--dns-prefetch-disable,--force-webrtc-ip-handling-policy=disable_non_proxied_udp,--disk-cache-size=8388608" \
  /bin/sh -c 'mkdir -p -m 700 "$HOME" && cd "$HOME" && exec /opt/waka-browser/node_modules/.bin/agent-browser "$@"' waka-browser "$@"
`;

const file = (path: string, content: string, mode: string) =>
  `echo ${Buffer.from(content).toString("base64")} | base64 -d | sudo -n tee ${path} >/dev/null && sudo -n chmod ${mode} ${path}`;

// End-to-end runs replace the browser with a script that answers from fixed pages.
const fake = process.env.WAKA_E2E_BROWSER_CLI;
const INSTALL = fake ? [file(BROWSER_BINARY, readFileSync(fake, "utf8"), "755")] : [
  "sudo -n useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin waka-browser",
  // agent-browser publishes no Chrome for Linux on ARM, so Playwright installs the browser on both architectures.
  `sudo -n npm install --prefix ${HOME} --no-audit --no-fund --no-save agent-browser@0.45.0 playwright-core@1.64.0`,
  "sudo -n apt-get update -qq",
  "sudo -n env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends fonts-noto-cjk fonts-noto-color-emoji",
  `sudo -n env PLAYWRIGHT_BROWSERS_PATH=${HOME}/browsers ${HOME}/node_modules/.bin/playwright-core install --with-deps --only-shell chromium`,
  "sudo -n apt-get clean",
  `sudo -n ln -s "$(ls -d ${HOME}/browsers/chromium_headless_shell-*/*/chrome-headless-shell)" ${HOME}/chrome`,
  file(`${HOME}/proxy.mjs`, BROWSER_PROXY, "644"),
  file(BROWSER_BINARY, BROWSER_COMMAND, "755"),
  `${BROWSER_BINARY} --version`,
];

/** Eve rebuilds a template when its environment changes, not when an imported module does. */
export const BROWSER_SETUP = createHash("sha256").update(INSTALL.join("\n")).digest("hex").slice(0, 16);

export async function installBrowser(sandbox: Pick<SandboxSession, "run">) {
  const result = await sandbox.run({ command: "set -e\n" + INSTALL.join("\n") });
  if (result.exitCode !== 0) throw new Error("Could not prepare the browser sandbox: " + result.stderr.slice(-2_000));
}
