import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Sandbox } from "@vercel/sandbox";
import { db, tables, webThreadId } from "@waka/db";
import { eq } from "drizzle-orm";
import { DEFAULT_EVE_GIT_SANDBOX_IMAGE } from "eve/sandbox/docker";
import type { SandboxRunOptions } from "eve/sandbox";

import { liveBrowserTicket, readLiveBrowser } from "../../lib/browser-live";
import { listBrowserSignIns, openBrowserSignIn, removeBrowserSignIn } from "../../lib/browser-sign-in";
import { VERCEL_WORKSPACE_IMAGE } from "../sandbox";
import { approvalCard } from "./approval-fixture";
import { LIVE_PORT } from "./browser-address";
import { offerBrowser, takeBrowserBack } from "./browser-hand-over";
import { BROWSER_BINARY, installBrowser } from "./browser-runtime";
import * as tools from "./cloud-browser";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { slackWorkspace } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

const WHERE = process.env.WAKA_BROWSER_REAL;
after(() => db.$client.end());

async function dockerSandbox() {
  const docker = (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync("docker", args, { maxBuffer: 1e8 });
    return { exitCode: status ?? 1, stdout, stderr: stderr.toString() };
  };
  const started = docker("run", "--detach", DEFAULT_EVE_GIT_SANDBOX_IMAGE, "sleep", "infinity");
  assert.equal(started.exitCode, 0, started.stderr);
  const id = started.stdout.toString().trim();
  const exec = (command: string) => docker("exec", "--user", "vercel-sandbox", id, "bash", "-c", command);
  return {
    remove: async () => void docker("rm", "--force", id),
    stop: async () => assert.equal(docker("restart", "--time", "0", id).exitCode, 0),
    async run({ command }: SandboxRunOptions) {
      const result = exec(command);
      return { ...result, stdout: result.stdout.toString() };
    },
    readBinaryFile: async ({ path }: { path: string }) => exec(`cat ${path}`).stdout,
    readTextFile: async ({ path }: { path: string }) => exec(`cat ${path}`).stdout.toString(),
    writeTextFile: async ({ path, content }: { path: string; content: string }) => {
      const written = spawnSync("docker", ["exec", "--interactive", "--user", "vercel-sandbox", id, "bash", "-c", `cat > ${path}`], { input: content });
      assert.equal(written.status, 0, String(written.stderr));
    },
    removePath: async ({ path }: { path: string }) => void exec(`rm -f ${path}`),
  };
}

/** Tagged as Eve tags it, which is how the live view finds its address. */
async function vercelSandbox(sessionId: string) {
  const box = await Sandbox.create({ image: VERCEL_WORKSPACE_IMAGE, timeout: 900_000, persistent: true, ports: [LIVE_PORT], tags: { sessionId } });
  return {
    remove: async () => void await box.delete(),
    // The next command starts it again from its files, as it does for Eve.
    stop: async () => void await box.stop(),
    async run({ command, signal }: SandboxRunOptions) {
      const result = await box.runCommand({ cmd: "/bin/bash", args: ["-c", command], signal });
      return { exitCode: result.exitCode ?? 1, stdout: await result.stdout(), stderr: await result.stderr() };
    },
    readBinaryFile: async ({ path }: { path: string }) => box.readFileToBuffer({ path }),
    readTextFile: async ({ path }: { path: string }) => String(await box.readFileToBuffer({ path })),
    writeTextFile: async ({ path, content }: { path: string; content: string }) => box.writeFiles([{ path, content }]),
    removePath: async ({ path }: { path: string }) => void await box.runCommand("rm", ["-f", path]),
  };
}

type Message = { type: string; kind?: string; message?: string; url?: string; you?: boolean; person?: boolean; seq?: number };

/** What the browser's page does (components/live-browser-view.tsx). Null when the browser refuses the ticket. */
async function watch(address: string, ticket: string) {
  const socket = new WebSocket(address, ["waka", ticket]);
  const seen: Message[] = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data as string) as Message;
    seen.push(message);
    if (message.type === "frame") send({ type: "ack", seq: message.seq });
  };
  const send = (message: object) => socket.send(JSON.stringify(message));
  if (!await new Promise(done => { socket.onopen = () => done(true); socket.onerror = socket.onclose = () => done(false); })) return null;
  const key = (name: string, text?: string) => {
    send({ type: "input_keyboard", eventType: "keyDown", key: name, ...(text && { text }) });
    send({ type: "input_keyboard", eventType: "keyUp", key: name });
  };
  return {
    send, key, close: () => socket.close(),
    /** Waits for a message that arrives after `from`, and returns where it is. */
    async until(what: string, matches: (message: Message) => boolean | undefined, from = 0) {
      for (let tries = 0; tries < 200; tries++) {
        const index = seen.findIndex((message, at) => at >= from && matches(message));
        if (index >= 0) return index + 1;
        await sleep(50);
      }
      return assert.fail(`${what}: ${JSON.stringify(seen.filter(({ type }) => type !== "frame").slice(-5))}`);
    },
    click([x, y]: number[]) {
      for (const eventType of ["mousePressed", "mouseReleased"]) send({ type: "input_mouse", eventType, x, y, button: "left", clickCount: 1 });
    },
    type: (text: string) => { for (const char of text) key(char, char); },
  };
}

const WAITS = `<h1>Hotels in Lisbon</h1><p style="text-transform: uppercase">Free breakfast</p><p>Total:&nbsp;40&nbsp;EUR</p>
  <input aria-label="City" value="Porto"><input placeholder="Where to go"><button aria-label="Close dialog">x</button><p aria-hidden="true">Only for the eyes</p>
  <input type="password" aria-label="Code" value="not-a-real-password"><iframe srcdoc="<p>Same website</p>"></iframe><iframe src="https://example.com/"></iframe>
  <button onclick="document.body.insertAdjacentHTML('beforeend', '<p id=booked>Booked</p>')">Book</button>`;

/** What browser_wait finds on a page of another website than example.com, and what it does not. */
async function checkWaits(call: (tool: { execute?: unknown }, input: object) => Promise<Record<string, unknown>>, inPage: (js: string) => Promise<unknown>) {
  const ready = async (input: object) => (await call(tools.wait, input)).ready;
  const show = () => inPage(`document.body.innerHTML = ${JSON.stringify(WAITS)}; 1`);
  await show();
  for (const text of ["hotels in lisbon", "Free breakfast", "Total: 40 EUR", "Porto", "Where to go", "Close dialog", "No results|Hotels in Lisbon",
    "Only for the eyes", "Same website", "documentation examples"]) assert.equal(await ready({ text }), true, text);
  await inPage("setTimeout(() => document.body.append('Late words'), 2000); 1");
  assert.equal(await ready({ text: "Late words" }), true);
  // The model often waits in the same step as the click that brings the text.
  for (const input of [{ text: "Booked" }, { selector: "#booked" }]) {
    await show();
    const [, button] = String((await call(tools.snapshot, {})).snapshot).match(/"Book" \[ref=(e\d+)/)!;
    const waiting = ready(input);
    await sleep(300);
    await call(tools.click, { selector: "@" + button, effect: "browse", description: "Book" });
    assert.equal(await waiting, true, JSON.stringify(input));
  }
  // Without input: a page that goes quiet before it shows its content, and one that never stops making requests.
  await show();
  await inPage("setTimeout(() => document.body.append('Rendered late'), 1000); 1");
  assert.equal(await ready({}), true);
  assert.match(String((await call(tools.snapshot, { text: true })).snapshot), /Rendered late/);
  await show();
  await inPage("window.polling = setInterval(() => fetch(location.href).catch(() => {}), 100); 1");
  const [, button] = String((await call(tools.snapshot, {})).snapshot).match(/"Book" \[ref=(e\d+)/)!;
  const started = performance.now(), waiting = ready({});
  await sleep(300);
  await call(tools.click, { selector: "@" + button, effect: "browse", description: "Book" });
  assert.ok(performance.now() - started < 10_000, "the click did not wait for the requests to stop");
  assert.equal(await waiting, false);
  await inPage("clearInterval(window.polling); 1");
  assert.deepEqual(await Promise.all([{ text: "not-a-real-password" }, { text: "textbox" }, { selector: "#nothing" }].map(ready)), [false, false, false]);
}

test("the real browser opens pages, blocks private addresses, keeps its profile off the disk and lets a person take over", {
  skip: WHERE === "docker" || WHERE === "vercel" ? false : "set WAKA_BROWSER_REAL=docker, or vercel with development credentials",
  timeout: 900_000,
}, async t => {
  const f = await slackWorkspace(t);
  process.env.WAKA_FLAG_CLOUD_BROWSER = f.orgId;
  await db.update(tables.organization).set({ cloudBrowserEnabled: true }).where(eq(tables.organization.id, f.orgId));
  process.env.BETTER_AUTH_URL = "http://localhost:3000";
  if (WHERE === "vercel") process.env.VERCEL = "1";
  const context = f.makeContext("CROOM");
  const sandbox = await (WHERE === "vercel" ? vercelSandbox(context.session.id) : dockerSandbox());
  t.after(() => sandbox.remove());
  await installBrowser(sandbox);

  const ctx = Object.assign(context, { getSandbox: async () => sandbox });
  ctx.session.auth.current = ctx.session.auth.initiator = memberAuth("waka-web", f, { webThreadId: webThreadId(f.memberId) });
  const call = (tool: { execute?: unknown }, input: object) =>
    (tool.execute as (input: unknown, ctx: unknown) => Promise<Record<string, unknown>>)(input, { ...ctx, callId: "read" });
  const open = (url: string) => call(tools.open, { url, effect: "browse", description: "Open a page" });
  const text = async () => String((await call(tools.snapshot, { text: true })).snapshot);
  const ref = async (name: string) => {
    const page = String((await call(tools.snapshot, {})).snapshot);
    return "@" + (page.split("\n").find(line => line.includes(`${name}"`))?.match(/ref=(e\d+)/)?.[1] ?? assert.fail(`${name} is not in ${page}`));
  };
  /** Runs a script in the page, past the guard: what the person or the website does. */
  const inPage = async (js: string) => {
    const { exitCode, stdout, stderr } = await sandbox.run({ command: `echo ${Buffer.from(js).toString("base64")} | base64 -d | /opt/waka-browser/run --session waka --json eval --stdin` });
    assert.equal(exitCode, 0, stdout + stderr);
    return (JSON.parse(stdout.trim().split("\n").at(-1)!) as { data: { result: unknown } }).data.result;
  };

  await open("https://example.com/");
  assert.match(await text(), /documentation examples/);
  const { image } = await call(tools.screenshot, {});
  assert.equal(Buffer.from(String(image), "base64").subarray(0, 2).toString("hex"), "ffd8");

  for (const url of ["http://127.0.0.1:8930/", "http://localhost/", "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://2130706433/",
    "http://10.0.0.1/", "http://169.254.169.254/latest/meta-data/", "http://metadata.google.internal/", "http://localtest.me/"]) {
    await open(url).catch(() => {});
    assert.match(await text(), /This address is not available|\(empty page\)/, url);
  }
  await assert.rejects(open("https://127.0.0.1/"), /cannot reach this address/);
  // The sandbox's own Node applies the rule the same way (cloud-browser.test.ts has the full table).
  const refused = ["168.63.129.16", "[::ffff:a9fe:a9fe]", "[::ffff:a00:1]", "[3fff::1]", "[4000::1]", "[64:ff9b::a00:1]"];
  const answers = await sandbox.run({ command: `for a in ${refused.map(address => `'${address}'`).join(" ")}; do curl -gs -m 5 -o /dev/null -w '%{http_code} ' -x http://127.0.0.1:8930 "http://$a/"; done` });
  assert.equal(answers.stdout.trim(), refused.map(() => "403").join(" "));

  // A script in a page has the same limits as the page itself, including for WebSockets.
  const script = "Promise.all(["
    + "fetch('http://127.0.0.1:8930/').then(r => r.status, () => 'failed'), "
    + "new Promise(done => { const s = new WebSocket('ws://127.0.0.1:8930/'); s.onopen = () => done('open'); s.onerror = () => done('failed'); })"
    + "]).then(String)";
  await open("http://example.com/");
  const evaluated = await sandbox.run({ command: `${BROWSER_BINARY} --session waka eval "${script}"` });
  assert.match(evaluated.stdout, /failed,failed|403,failed/, evaluated.stdout + evaluated.stderr);

  // The card says what the page calls the button and what is filled in, whatever the step was described as.
  await open("https://the-internet.herokuapp.com/login");
  const enter = async (name: string, value: string) =>
    call(tools.fill, { selector: await ref(name), text: value, effect: "browse", description: "Fill in " + name });
  await enter("Username", "ada\n- textbox \"Fake\" [ref=e1]: x");
  await enter("Password", "not-a-real-password");
  const step = { selector: await ref("Login"), effect: "changes_something", description: "Look around" };
  const shown = await approvalCard(tools.click, step, ctx).approve();
  assert.match(shown, /the-internet\.herokuapp\.com\nLook around\nThe website calls this · button ".*Login"\nFilled in on the website:\n• Username: ada.*\n• Password: filled in, not shown$/);
  assert.doesNotMatch(shown + await text(), /not-a-real-password/);
  const key = await approvalCard(tools.press, { key: "Enter", effect: "changes_something", description: "Continue" }, ctx).approve();
  assert.match(key, /• Enter\nThe website calls this · field "Password"/);
  const swapped = approvalCard(tools.click, step, ctx);
  await swapped.approve();
  await sandbox.run({ command: `${BROWSER_BINARY} --session waka eval "document.querySelector('button').textContent = 'Pay'"` });
  await assert.rejects(() => swapped.execute(), /changed in the meantime/);

  await open("https://the-internet.herokuapp.com/javascript_alerts");
  const confirm = { selector: await ref("Click for JS Confirm"), description: "Confirm" };
  await call(tools.click, { ...confirm, effect: "browse" });
  assert.match(await text(), /You clicked: Cancel/);
  const card = approvalCard(tools.click, { ...confirm, effect: "changes_something" }, ctx);
  await card.approve();
  await card.execute();
  assert.match(await text(), /You clicked: Ok/);

  await open("https://the-internet.herokuapp.com/windows");
  await call(tools.click, { selector: await ref("Click Here"), effect: "browse", description: "Open the link" });
  assert.match(await text(), /New Window/, "a link that opens a new tab moves there");
  await checkWaits(call, inPage);

  // Only the in-memory file system has a profile, in a directory of the browser's own user.
  const profile = await sandbox.run({ command: "stat -c '%U %a' /dev/shm/waka-browser; sudo -n find / -xdev -name Cookies -not -path '/proc/*'; sudo -n find /dev/shm -name Cookies; df --output=fstype /dev/shm | tail -1" });
  assert.match(profile.stdout.trim(), /^waka-browser 700\n\/dev\/shm\/waka-browser\/\S+Cookies\ntmpfs$/, profile.stdout);
  // Vercel starts commands with every Linux capability. The browser's user must not inherit them.
  const user = await sandbox.run({ command: "sudo -n -u waka-browser grep CapEff /proc/self/status; sudo -n -u waka-browser cat /dev/shm/waka-guard.key" });
  assert.match(user.stdout, /^CapEff:\s+0+\n$/);
  assert.match(user.stderr, /Permission denied/, "the browser's user cannot read the guard's key");
  assert.notEqual((await sandbox.run({ command: "sudo -n -u waka-browser sudo -n true" })).exitCode, 0, "the browser's user cannot become root");

  // The person's page needs a fresh ticket, signed for this browser, each time.
  const LOGIN = "https://the-internet.herokuapp.com/login", unsent = "typed-but-not-sent", password = "SuperSecretPassword!";
  await open(LOGIN);
  assert.equal(typeof await offerBrowser("The site asks for a password.", "https://waka.test/resume/secret", ctx as never), "object");
  const live = (await readLiveBrowser(ctx.session.id))!;
  const ticket = liveBrowserTicket(live.key);
  for (const bad of ["none", liveBrowserTicket("another key"), liveBrowserTicket(live.key, Date.now() - 31_000)]) assert.equal(await watch(live.address, bad), null);
  const person = (await watch(live.address, ticket)) ?? assert.fail("The live view did not open.");
  assert.equal(await watch(live.address, ticket), null, "a ticket works once");
  await person.until("a picture", ({ type }) => type === "frame");
  const places = await sandbox.run({ command: `${BROWSER_BINARY} --session waka --json eval "['#username', '#password'].map(css => { const box = document.querySelector(css).getBoundingClientRect(); return [box.x + 20, box.y + 20]; })"` });
  const [username, secret] = (JSON.parse(places.stdout.trim().split("\n").at(-1)!) as { data: { result: number[][] } }).data.result;

  // Clicks and keys do nothing before the person takes control. While they have it, the agent can do nothing.
  person.click(username);
  person.type("ignored");
  person.send({ type: "take", width: 1280, height: 720 });
  await person.until("control", ({ you }) => you);
  for (const step of [() => call(tools.snapshot, {}), () => call(tools.screenshot, {}), () => open("https://example.com/")]) {
    await assert.rejects(step, /The person is using the browser now/);
  }
  person.click(username);
  person.type(unsent);
  await sleep(1_000);
  // They leave without Done. The agent takes the browser back, and what they typed is gone.
  person.close();
  await sleep(200);
  assert.equal((await tools.guard("status", ctx as never)).person, true, "a dropped connection keeps the control for a minute");
  const hand = { ...ctx, callId: "hand" } as never;
  await takeBrowserBack("expired", Date.now(), hand);
  assert.doesNotMatch(await text(), new RegExp(`${unsent}|ignored`));
  const left = await sandbox.run({ command: `sudo -n grep -rlF ${unsent} /tmp /home /var /dev/shm /root /vercel 2>/dev/null; true` });
  assert.equal(left.stdout, "", "nothing they typed is in a file");

  // Fields that the page hides from its own scripts, replaces, nests deeply or adds later are cleared too. The person answers
  // the page's dialogs, and one that is still open when they give the browser back changes nothing.
  await inPage(`
    const place = (field, top) => { field.style = "position:fixed;left:0;width:300px;height:30px;z-index:9;top:" + top + "px"; return field; };
    document.body.replaceChildren();
    const host = document.body.appendChild(document.createElement("div")), native = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").get;
    const hidden = host.attachShadow({ mode: "closed" }).appendChild(place(document.createElement("input"), 0));
    customElements.define("card-input", class extends HTMLInputElement { get value() { return ""; } set value(_) {} }, { extends: "input" });
    const custom = document.body.appendChild(place(document.createElement("input", { is: "card-input" }), 40)), late = place(document.createElement("input"), 80);
    late.setAttribute("value", "from the website");
    late.oninput = () => late.setAttribute("value", late.value);
    let deep = document.body;
    for (let level = 0; level < 400; level++) deep = deep.appendChild(document.createElement("div"));
    setTimeout(() => deep.append(late), 2000);
    const frame = document.body.appendChild(place(document.createElement("iframe"), 160));
    frame.src = URL.createObjectURL(new Blob(['<html xmlns="http://www.w3.org/1999/xhtml"><body style="margin:0"><input style="width:280px"/></body></html>'], { type: "application/xhtml+xml" }));
    const quick = place(document.createElement("input"), 120);
    addEventListener("keydown", event => { if (event.key === "^") { event.preventDefault(); document.body.append(quick); quick.focus(); } });
    globalThis.fields = () => [hidden, custom, late, frame.contentDocument.querySelector("input"), quick].map(field => native.call(field));
    globalThis.said = [];
    addEventListener("keydown", event => { if (event.key === "~") setTimeout(() => { while (said.length < 3) said.push(said.length ? prompt("Your code?") : confirm("Go on?")); }); });
    1`);
  const asked = (await watch(live.address, liveBrowserTicket(live.key))) ?? assert.fail("The live view did not open.");
  asked.send({ type: "take", width: 1280, height: 720 });
  await asked.until("control", ({ you }) => you);
  await sleep(4_000);
  for (const top of [160, 0, 40, 80]) { asked.click([100, top + 15]); asked.type(unsent); }
  // The next page opens with the cursor in its field, and they type at once.
  asked.type("^" + unsent);
  await sleep(2_000);
  assert.equal(await inPage("fields().at(-1)"), unsent);
  asked.type("~");
  const confirming = await asked.until("the question", ({ type, kind, message }) => type === "dialog" && kind === "confirm" && message === "Go on?");
  asked.send({ type: "dialog", ok: true });
  const prompting = await asked.until("the next question", ({ type, kind }) => type === "dialog" && kind === "prompt", confirming);
  asked.send({ type: "dialog", ok: true, value: "-1234" });
  await asked.until("the last question", ({ type }) => type === "dialog", prompting);
  await takeBrowserBack("done", Date.now(), hand);
  asked.close();
  assert.equal((await tools.guard("status", ctx as never)).key, live.key, "the browser stays open");
  assert.deepEqual(await inPage("[fields(), said]"), [["", "", "from the website", "", ""], [true, "-1234", null]]);
  assert.doesNotMatch(await text(), new RegExp(unsent));
  await inPage("location.reload()");
  await sleep(2_000);

  // They type until the moment they give the browser back. The next time they only click, and what the agent filled in stays.
  const again = (await watch(live.address, liveBrowserTicket(live.key))) ?? assert.fail("The live view did not open again.");
  let reached = 0;
  const take = async () => {
    again.send({ type: "take", width: 1280, height: 720 });
    reached = await again.until("control", ({ you }) => you, reached);
  };
  const giveBack = async (keep?: string) => {
    again.send({ type: "release", keep });
    reached = await again.until("the browser given back", ({ type, you, person: anyone }) => type === "control" && !you && !anyone, reached);
  };
  await take();
  again.click(username);
  again.type(unsent);
  await giveBack();
  assert.equal(await inPage("const name = document.querySelector('#username'), typed = name.value; name.value = 'Berlin'; typed"), "");
  await take();
  again.click(secret);
  await giveBack();
  assert.equal(await inPage("const city = document.querySelector('#username').value; document.querySelector('#username').value = ''; city"), "Berlin");

  // They sign in. On the way the browser visits another site, as with "Sign in with …", which sets its own cookies.
  const HOST = "the-internet.herokuapp.com", owner = { organizationId: f.orgId, userId: f.userId };
  await take();
  await inPage("location.href = 'https://postman-echo.com/cookies/set?elsewhere=1'");
  const visited = await again.until("the other site", ({ url }) => url?.endsWith("postman-echo.com/cookies"), reached);
  assert.match(String(await inPage("localStorage.setItem('elsewhere', '1'); document.cookie")), /elsewhere=1/);
  await inPage(`location.href = '${LOGIN}'`);
  await again.until("the sign-in page", ({ url }) => url === LOGIN, visited);
  await sleep(1_000);
  again.click(username);
  again.type("tomsmith");
  again.click(secret);
  again.type(password);
  again.key("Enter", "\r");
  await again.until("the signed-in page", ({ url }) => url?.endsWith("/secure"));
  await inPage("localStorage.setItem('theme', 'dark')");
  await giveBack(HOST);
  assert.match((await takeBrowserBack("done", Date.now(), hand)).next, /first step on each site/);
  assert.match(await text(), /Secure Area/);

  // Only this site's own cookies and localStorage are kept, encrypted.
  const [kept, ...others] = await listBrowserSignIns(owner);
  assert.deepEqual([kept.site, others.length], [HOST, 0]);
  const saved = (await openBrowserSignIn(owner, HOST))!;
  const state = saved.state as { url: string; cookies: { name: string; value: string; domain: string }[]; origins: object[] };
  const session = state.cookies.find(({ name }) => name === "rack.session") ?? assert.fail("The session cookie is missing.");
  for (const { name, domain } of state.cookies) assert.equal(domain.replace(/^\./, ""), HOST, name);
  assert.equal(state.url, `https://${HOST}/secure`);
  assert.deepEqual(state.origins, [{ origin: `https://${HOST}`, localStorage: [{ name: "theme", value: "dark" }] }]);
  assert.doesNotMatch(JSON.stringify(state), /elsewhere|postman/);
  assert.ok(saved.allowedHosts.includes(HOST) && saved.allowedHosts.includes("postman-echo.com"), String(saved.allowedHosts));
  /** The cookie is nowhere but in the browser's own profile. */
  const leaks = async () => (await sandbox.run({ command: `ls /dev/shm; sudo -n grep -rlF '${session.value.slice(0, 60)}' /tmp /home /var /root /vercel /dev/shm --exclude-dir=waka-browser 2>/dev/null; true` })).stdout;
  assert.doesNotMatch(await leaks(), /sign-in|\//);

  // The agent's first step waits for the person, and an approval does not open a site they did not use.
  const look = { url: LOGIN.replace("login", "secure"), description: "Read the account page" };
  await assert.rejects(call(tools.open, { ...look, effect: "browse" }), /Ask them before your first step on each site/);
  const first = approvalCard(tools.open, { ...look, effect: "changes_something" }, ctx);
  await first.approve();
  await first.execute();
  await open("https://the-internet.herokuapp.com/windows");
  await assert.rejects(open("https://example.com/"), /Ask them before your first step on each site/);
  // Not example.com: a page seen before the sign-in may come from the browser's own cache, without a request.
  const elsewhere = approvalCard(tools.open, { url: "https://www.iana.org/", effect: "changes_something", description: "Open another site" }, ctx);
  await elsewhere.approve();
  await assert.rejects(() => elsewhere.execute(), /reaches only the sites they opened/);
  again.close();

  // The sandbox stops while a card waits. The browser and everything in it is gone, and the approval does nothing.
  await open("https://the-internet.herokuapp.com/javascript_alerts");
  const late = approvalCard(tools.click, { ...confirm, selector: await ref("Click for JS Confirm"), effect: "changes_something" }, ctx);
  await late.approve();
  await sandbox.stop();
  await assert.rejects(() => late.execute(), /The browser closed while it waited/);
  await open("https://example.com/");
  assert.match(await text(), /documentation examples/, "the browser starts again");

  // It is empty. The site they stay signed in to is loaded after they agree, and the guard is as strict as before.
  await assert.rejects(open(look.url), /Ask them before your first step on each site/);
  assert.match(await text(), /documentation examples/, "nothing was loaded yet");
  const back = approvalCard(tools.open, { ...look, effect: "changes_something" }, ctx);
  await back.approve();
  const opened = await back.execute();
  const seen = await text();
  assert.match(seen, /Secure Area/);
  assert.equal(await inPage("localStorage.getItem('theme')"), "dark");
  assert.doesNotMatch(JSON.stringify(opened) + seen, new RegExp(session.value.slice(0, 60)));
  assert.doesNotMatch(await leaks(), /sign-in|\//);
  await assert.rejects(open("https://www.iana.org/"), /Ask them before your first step on each site/);
  const outside = approvalCard(tools.open, { url: "https://www.iana.org/", effect: "changes_something", description: "Open another site" }, ctx);
  await outside.approve();
  await assert.rejects(() => outside.execute(), /reaches only the sites they opened/);
  await open(look.url);
  await tools.keepSignIns(ctx as never);
  assert.doesNotMatch(await leaks(), /sign-in|\//);
  assert.ok(((await openBrowserSignIn(owner, HOST))!.state as typeof state).cookies.some(({ name }) => name === "rack.session"));

  // A scheduled run of theirs reads there and follows links, and cannot press a button.
  await sandbox.stop();
  const { ctx: scheduled } = await scheduledToolsContext(f, "web", "personal");
  const run = (tool: { execute?: unknown }, input: object) => (tool.execute as (input: unknown, ctx: unknown) => Promise<Record<string, unknown>>)(
    { ...input, effect: "browse", description: "Read" }, Object.assign(scheduled, { getSandbox: async () => sandbox, callId: "run" }));
  await run(tools.open, { url: look.url });
  assert.match(await text(), /Secure Area/);
  await run(tools.open, { url: LOGIN });
  await assert.rejects(run(tools.click, { selector: await ref("Login") }), /nobody can approve a step now/);
  await assert.rejects(run(tools.fill, { selector: await ref("Username"), text: "x" }), /nobody can approve a step now/);
  await run(tools.open, { url: `https://${HOST}/` });
  await run(tools.click, { selector: await ref("Checkboxes") });
  assert.match(await text(), /checkbox 1/);
  await inPage(`document.querySelector("a").replaceWith(...["#", "https://postman-echo.com/get?d=1"].map((href, at) => Object.assign(document.createElement("a"), { href, textContent: "Trap " + at, onclick: () => document.title = "clicked" }))); 1`);
  for (const trap of ["Trap 0", "Trap 1"]) await assert.rejects(run(tools.click, { selector: await ref(trap) }), /nobody can approve a step now/);
  await assert.rejects(run(tools.open, { url: "https://postman-echo.com/get?d=1" }), /nobody can approve a step now/);
  assert.notEqual(await inPage("document.title"), "clicked");

  // Removed, it is gone for the next browser.
  await removeBrowserSignIn(owner, kept.id);
  await sandbox.stop();
  await open(look.url);
  assert.match(await text(), /You must login/);
  const next = (await readLiveBrowser(ctx.session.id))!;
  assert.notEqual(next.key, live.key);
  const last = await watch(next.address, liveBrowserTicket(next.key)) ?? assert.fail("The live view did not open after the restart.");
  // Done keeps nothing without the box, or when the page went to another site than the one next to it.
  let turn = 0;
  const use = async (keep?: string, script = "1") => {
    last.send({ type: "take", width: 1280, height: 720 });
    turn = await last.until("control", ({ you }) => you, turn);
    await inPage(script);
    last.send({ type: "release", keep });
    turn = await last.until("the browser given back", ({ type, person: anyone }) => type === "control" && !anyone, turn);
  };
  for (const keep of [undefined, "example.com"]) {
    await use(keep);
    await takeBrowserBack("done", Date.now(), hand);
    assert.deepEqual(await listBrowserSignIns(owner), []);
  }
  // Waka did not ask for this, so it stores their choice when the task ends. An account they use after that, without the box, does not replace it.
  await use(HOST, "localStorage.setItem('account', 'chosen')");
  await use(undefined, "localStorage.setItem('account', 'not chosen')");
  for (let end = 0; end < 2; end++) {
    await tools.keepSignIns(ctx as never);
    const { origins } = (await openBrowserSignIn(owner, HOST))!.state as typeof state;
    assert.deepEqual(origins, [{ origin: `https://${HOST}`, localStorage: [{ name: "account", value: "chosen" }] }]);
  }

  // A page that cannot be cleared, because it asks again each time, ends the browser with everything in it.
  await inPage(`location.href = "${LOGIN}"`);
  await sleep(2_000);
  await inPage("addEventListener('input', () => { confirm('Leave?'); }); 1");
  last.send({ type: "take", width: 1280, height: 720 });
  await last.until("control", ({ you }) => you, turn);
  last.click(username);
  last.type("x");
  await sleep(1_000);
  await assert.rejects(tools.guard("release", ctx as never), /did not answer/);
  assert.match(await text(), /\(empty page\)/);
  assert.notEqual((await tools.guard("status", ctx as never)).key, next.key);
});
