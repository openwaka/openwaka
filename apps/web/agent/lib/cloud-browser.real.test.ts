import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, test } from "node:test";
import { Sandbox } from "@vercel/sandbox";
import { db, webThreadId } from "@waka/db";
import { DEFAULT_EVE_GIT_SANDBOX_IMAGE } from "eve/sandbox/docker";
import type { SandboxRunOptions } from "eve/sandbox";

import { VERCEL_WORKSPACE_IMAGE } from "../sandbox";
import { approvalCard } from "./approval-fixture";
import { BROWSER_BINARY, installBrowser } from "./browser-runtime";
import * as tools from "./cloud-browser";
import { slackWorkspace } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

const WHERE = process.env.WAKA_BROWSER_REAL;
after(() => db.$client.end());

async function dockerSandbox() {
  const docker = (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync("docker", args, { maxBuffer: 1e8 });
    return { exitCode: status ?? 1, stdout, stderr: stderr.toString() };
  };
  const started = docker("run", "--detach", "--rm", DEFAULT_EVE_GIT_SANDBOX_IMAGE, "sleep", "infinity");
  assert.equal(started.exitCode, 0, started.stderr);
  const id = started.stdout.toString().trim();
  const exec = (command: string) => docker("exec", "--user", "vercel-sandbox", id, "bash", "-c", command);
  return {
    remove: async () => void docker("rm", "--force", id),
    async run({ command }: SandboxRunOptions) {
      const result = exec(command);
      return { ...result, stdout: result.stdout.toString() };
    },
    readBinaryFile: async ({ path }: { path: string }) => exec(`cat ${path}`).stdout,
  };
}

async function vercelSandbox() {
  const box = await Sandbox.create({ image: VERCEL_WORKSPACE_IMAGE, timeout: 900_000 });
  return {
    remove: async () => void await box.delete(),
    async run({ command, signal }: SandboxRunOptions) {
      const result = await box.runCommand({ cmd: "/bin/bash", args: ["-c", command], signal });
      return { exitCode: result.exitCode ?? 1, stdout: await result.stdout(), stderr: await result.stderr() };
    },
    readBinaryFile: async ({ path }: { path: string }) => box.readFileToBuffer({ path }),
  };
}

test("the real browser opens pages, blocks private addresses and keeps its profile off the disk", {
  skip: WHERE === "docker" || WHERE === "vercel" ? false : "set WAKA_BROWSER_REAL=docker, or vercel with development credentials",
  timeout: 900_000,
}, async t => {
  const f = await slackWorkspace(t);
  process.env.WAKA_FLAG_CLOUD_BROWSER = f.orgId;
  const sandbox = await (WHERE === "vercel" ? vercelSandbox() : dockerSandbox());
  t.after(() => sandbox.remove());
  await installBrowser(sandbox);

  const ctx = Object.assign(f.makeContext("CROOM"), { getSandbox: async () => sandbox });
  ctx.session.auth.current = ctx.session.auth.initiator = memberAuth("waka-web", f, { webThreadId: webThreadId(f.memberId) });
  const call = (tool: { execute?: unknown }, input: object) =>
    (tool.execute as (input: unknown, ctx: unknown) => Promise<Record<string, unknown>>)(input, { ...ctx, callId: "read" });
  const open = (url: string) => call(tools.open, { url, effect: "browse", description: "Open a page" });
  const text = async () => String((await call(tools.snapshot, { text: true })).snapshot);

  await open("https://example.com/");
  assert.match(await text(), /documentation examples/);
  const { image } = await call(tools.screenshot, {});
  assert.equal(Buffer.from(String(image), "base64").subarray(0, 2).toString("hex"), "ffd8");

  for (const url of ["http://127.0.0.1:8930/", "http://localhost/", "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://2130706433/",
    "http://10.0.0.1/", "http://169.254.169.254/latest/meta-data/", "http://metadata.google.internal/", "http://localtest.me/"]) {
    await open(url).catch(() => {});
    assert.match(await text(), /This address is not available|\(empty page\)/, url);
  }
  await assert.rejects(open("https://127.0.0.1/"), /ERR_TUNNEL_CONNECTION_FAILED/);

  // A script in a page has the same limits as the page itself, including for WebSockets.
  const script = "Promise.all(["
    + "fetch('http://127.0.0.1:8930/').then(r => r.status, () => 'failed'), "
    + "new Promise(done => { const s = new WebSocket('ws://127.0.0.1:8930/'); s.onopen = () => done('open'); s.onerror = () => done('failed'); })"
    + "]).then(String)";
  await open("http://example.com/");
  const evaluated = await sandbox.run({ command: `${BROWSER_BINARY} --session waka eval "${script}"` });
  assert.match(evaluated.stdout, /failed,failed|403,failed/, evaluated.stdout + evaluated.stderr);

  await open("https://the-internet.herokuapp.com/javascript_alerts");
  const confirm = { selector: "button[onclick*=jsConfirm]", description: "Confirm" };
  await call(tools.click, { ...confirm, effect: "browse" });
  assert.match(await text(), /You clicked: Cancel/);
  const card = approvalCard(tools.click, { ...confirm, effect: "changes_something" }, ctx);
  await card.approve();
  await card.execute();
  assert.match(await text(), /You clicked: Ok/);

  await open("https://the-internet.herokuapp.com/windows");
  await call(tools.click, { selector: "a[href='/windows/new']", effect: "browse", description: "Open the link" });
  assert.match(await text(), /New Window/, "a link that opens a new tab moves there");

  // Only the in-memory file system has a profile, and the sandbox's own user cannot read it.
  const profile = await sandbox.run({ command: "ls /dev/shm/waka-browser; sudo -n find / -xdev -name Cookies -not -path '/proc/*'; sudo -n find /dev/shm -name Cookies; df --output=fstype /dev/shm | tail -1" });
  assert.match(profile.stderr, /Permission denied/);
  assert.match(profile.stdout.trim(), /^\/dev\/shm\/waka-browser\/\S+Cookies\ntmpfs$/, profile.stdout);
  assert.notEqual((await sandbox.run({ command: "sudo -n -u waka-browser sudo -n true" })).exitCode, 0, "the browser's user cannot become root");
});
