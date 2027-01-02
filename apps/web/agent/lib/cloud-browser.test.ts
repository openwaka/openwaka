import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import { resolve } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { BLOCKED_SUBNETS, isBlockedAddress } from "@waka/connector-client/mcp";
import { db, tables, webThreadId } from "@waka/db";
import { dropTestUsers, makeTestMember, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";

import { inferApprovalLocale, SETTINGS_APPROVAL_HEADINGS } from "@waka/protocol/approval-copy";
import { readLiveBrowser } from "../../lib/browser-live";
import { REVIEWED_CHANGES } from "../../lib/connector-approval-target";
import { LOCALES } from "../../lib/locale";
import browserNote, { CLOUD_BROWSER_NOTE } from "../instructions/cloud-browser";
import agent from "../subagents/browser/agent";
import useBrowser from "../tools/use_browser";
import { approvalCard } from "./approval-fixture";
import { browse, browserSetup as setup, FORM } from "./browser-fixture";
import { BROWSER_GUARD } from "./browser-guard";
import { handOverPrompt, offerBrowser, takeBrowserBack } from "./browser-hand-over";
import { browserLink, slackBrowserCard } from "./browser-link";
import * as tools from "./cloud-browser";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { filledIn, pageElements } from "./page-elements";
import { websitePrompt } from "./website-approval-copy";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
const offered = dynamicEvaluate(useBrowser);
const note = async (ctx: unknown) => (await dynamicEvaluate(browserNote)(ctx))?.content ?? null;
after(() => db.$client.end());

const send = { selector: "@e3", effect: "changes_something", description: "Send the message to the shop" };

test("the browser agent has ten tools and nothing that runs commands, scripts, or reads cookies or files", () => {
  const files = readdirSync(resolve(import.meta.dirname, "../subagents/browser/tools")).sort();
  assert.deepEqual(files, ["click", "fill", "hand_over", "open", "press", "screenshot", "scroll", "select", "snapshot", "wait"].map(name => `browser_${name}.ts`));
  assert.equal((agent as { defaultTools?: unknown }).defaultTools, false);
  assert.equal((agent as { tool?: unknown }).tool, false);
  assert.deepEqual(readdirSync(resolve(import.meta.dirname, "../subagents/browser")).sort(), ["agent.ts", "hooks", "instructions.md", "sandbox.ts", "tools"],
    "no connections, skills, schedules or subagents");
  // Every tool that can change something is reviewed and has its pins cleared.
  const acting = Object.entries(tools).filter(([, tool]) => (tool as { approval?: unknown }).approval).map(([name]) => `browser_${name}`).sort();
  assert.deepEqual(acting, ["browser_click", "browser_fill", "browser_open", "browser_press", "browser_select"]);
  for (const name of acting) assert.ok(Object.hasOwn(REVIEWED_CHANGES, name), name);
});

test("the browser's guard refuses exactly the addresses Setall itself refuses", async () => {
  // The guard is a script for the sandbox, so its own code runs here on a table of addresses.
  const start = BROWSER_GUARD.indexOf("function addressList("), end = BROWSER_GUARD.indexOf("function track(");
  assert.ok(start > 0 && end > start);
  const reaches = new Function("net", "lookup", `let control, allowed;\n${BROWSER_GUARD.slice(start, end)}\nreturn publicAddress;`);
  const mapped = (address: string) => ["::ffff:" + address, new net.SocketAddress({ address: "::ffff:" + address, family: "ipv6" }).address];
  const addresses = [
    ...BLOCKED_SUBNETS.ipv4.flatMap(([network]) => [network, ...mapped(network)]),
    ...BLOCKED_SUBNETS.ipv6.map(([network]) => network),
    ...["8.8.8.8", "1.1.1.1", "168.63.129.15", "168.63.129.17", "172.32.0.1", "9.255.255.255"].flatMap(address => [address, ...mapped(address)]),
    "2606:4700:4700::1111", "2a00:1450::1", "3ffe::1", "3fff:0fff::1", "3fff:1000::1", "1fff::1", "4000::1", "5f00::1", "::8.8.8.8", "64:ff9b::808:808", "fe80::1%eth0", "not-an-ip",
  ];
  for (const address of addresses) {
    const answered = reaches(net, async () => [{ address }]);
    assert.equal(await answered("site.example").then(() => false, () => true), isBlockedAddress(address), address);
  }
  assert.deepEqual([true, false].map(blocked => addresses.some(address => isBlockedAddress(address) === blocked)), [true, true]);
  // One private answer among public ones is enough.
  await assert.rejects(reaches(net, async () => [{ address: "8.8.8.8" }, { address: "10.0.0.1" }])("site.example"), /blocked/);
});

test("the main agent is offered the browser only in the listed teams' own rooms", async t => {
  const { f, web } = await setup(t);
  assert.ok(await offered(web));
  assert.ok(await offered(f.makeContext("CROOM")));
  f.room.guest = true;
  assert.equal(await offered(f.makeContext("CROOM")), null, "a guest reads the room");
  Object.assign(f.room, { guest: false, external: true });
  assert.equal(await offered(f.makeContext("CROOM")), null, "a shared channel");
  Object.assign(f.room, { external: false, unavailable: true });
  assert.equal(await offered(f.makeContext("CROOM")), null, "the room could not be verified");
  for (const off of ["", "0", "someone-else"]) {
    process.env.WAKA_FLAG_CLOUD_BROWSER = off;
    assert.equal(await offered(web), null);
    assert.equal(await note(web), null, "nobody in the team can change that, so Setall does not suggest it");
  }
});

test("the team's switch takes the browser away, says so, and stops a run that is going", async t => {
  const { f, web, withBrowser, switchBrowser, page, call } = await setup(t, "1");
  const slack = withBrowser(f.makeContext("CROOM"));
  assert.equal(await note(web), CLOUD_BROWSER_NOTE.on);
  await call(tools.open, { url: FORM, ...browse });
  const card = approvalCard(tools.click, send, web);
  await card.approve();
  const before = page();

  await switchBrowser(false);
  for (const ctx of [web, slack]) assert.deepEqual([await offered(ctx), await note(ctx)], [null, CLOUD_BROWSER_NOTE.off]);
  await assert.rejects(call(tools.snapshot, {}), /not available in this chat/);
  await assert.rejects(async () => card.execute(), /not available in this chat/);
  assert.deepEqual(page(), before, "the approved step did not run");
  f.room.guest = true;
  assert.equal(await note(f.makeContext("CROOM")), null, "the browser would not work in this room anyway");

  f.room.guest = false;
  await switchBrowser(true);
  assert.ok(await offered(web));
  await call(tools.snapshot, {});
});

test("a build without WAKA_FLAG_CLOUD_BROWSER installs nothing, and FLAGS alone cannot turn the browser on", async t => {
  const { f, web } = await setup(t);
  const script = `import("./agent/subagents/browser/sandbox.ts").then(({ environment }) => {
    const runtime = Object.getOwnPropertySymbols(environment).map(key => environment[key]).find(value => value?.providerName);
    console.log(runtime.providerName, typeof runtime.prepare);
  });`;
  for (const [flag, prepare] of [[undefined, "undefined"], [" ", "undefined"], ["0", "undefined"], [f.orgId, "function"]] as const) {
    for (const VERCEL of ["1", ""]) {
      const { stdout, stderr } = spawnSync(process.execPath, ["--import", "tsx", "--eval", script], {
        encoding: "utf8", cwd: resolve(import.meta.dirname, "../.."),
        env: { ...process.env, VERCEL, FLAGS: "vf_server_fixture", WAKA_FLAG_CLOUD_BROWSER: flag },
      });
      assert.equal(stdout.trim(), `${VERCEL ? "vercel" : "docker"} ${prepare}`, stderr);
    }
  }

  const { Controller } = await import("@vercel/flags-core");
  const read = t.mock.method(Controller.prototype, "read", async () => { throw new Error("must not be asked"); });
  t.mock.method(Controller.prototype, "initialize", async () => {});
  process.env.FLAGS = "vf_server_fixture";
  t.after(() => { delete process.env.FLAGS; });
  delete process.env.WAKA_FLAG_CLOUD_BROWSER;
  assert.equal(await offered(web), null);
  assert.equal(read.mock.callCount(), 0);
});

test("every call checks the flag, the member and the room again", async t => {
  const { f, web, withBrowser, page, call } = await setup(t);
  const unavailable = /not available in this chat/;
  const slack = withBrowser(f.makeContext("CROOM"));
  await call(tools.open, { url: "https://shop.example/", ...browse }, slack);
  const before = page();
  f.room.guest = true;
  await assert.rejects(call(tools.snapshot, {}, slack), unavailable);
  await assert.rejects(call(tools.open, { url: FORM, ...browse }, slack), unavailable);
  assert.match(await approvalCard(tools.click, send, slack).denial(), unavailable);
  process.env.WAKA_FLAG_CLOUD_BROWSER = "";
  await assert.rejects(call(tools.snapshot, {}), unavailable);
  process.env.WAKA_FLAG_CLOUD_BROWSER = "1";
  await db.delete(tables.member).where(eq(tables.member.id, f.memberId));
  await assert.rejects(call(tools.snapshot, {}, web), /current workspace member/);
  assert.deepEqual(page(), before);
});

test("browsing asks nothing, and page text stays between the untrusted markers", async t => {
  const { web, call } = await setup(t);
  const open = { url: FORM, ...browse };
  assert.equal(await approvalCard(tools.open, open, web).request(), "not-applicable");
  await call(tools.open, open);
  const output = await call(tools.snapshot, { text: true });
  assert.equal(output.refs, undefined);
  const { type, value } = await tools.snapshot.toModelOutput!(output as never, undefined as never) as { type: string; value: string };
  assert.equal(type, "text");
  assert.match(value, /^--- AGENT_BROWSER_PAGE_CONTENT nonce=0{32} origin="https:\/\/shop\.example\/contact" ---\n[^\n]*only browsing[^\n]*\n--- END_AGENT_BROWSER_PAGE_CONTENT nonce=0{32} ---$/);
  const seen = await tools.screenshot.toModelOutput!(await call(tools.screenshot, {}) as never, undefined as never) as { type: string; value: { type: string }[] };
  assert.deepEqual([seen.type, seen.value.length], ["content", 2]);
  assert.doesNotMatch(JSON.stringify(seen.value[0]), /anBlZw/, "the image is sent once");
  for (const url of ["file:///etc/passwd", "chrome://version", "javascript:alert(1)"]) {
    await assert.rejects(call(tools.open, { url, ...browse }), /Invalid tool arguments/);
  }
});

test("a step that changes something runs once, after the requester approves it on the page they were shown", async t => {
  const { f, web, page, call } = await setup(t);
  await call(tools.open, { url: FORM, ...browse });
  const card = approvalCard(tools.click, send, web);
  await assert.rejects(card.unapproved, /fresh approval/);
  assert.equal(await card.approve(), 'Do this on a website?\nshop.example\nSend the message to the shop\nThe website calls this · button "Send"');
  assert.equal(page().sent, 0);
  const done = await card.execute();
  assert.deepEqual([done.dialog, done.dialogAnswer, page().sent, page().url], ["Send this message?", "confirmed", 1, "https://shop.example/sent"]);
  await assert.rejects(() => card.execute(), /fresh approval/);
  assert.equal(page().sent, 1);

  await call(tools.open, { url: FORM, ...browse });
  const declined = approvalCard(tools.click, send, web);
  await declined.request();
  await declined.answer("deny");
  await assert.rejects(() => declined.execute(), /fresh approval/);

  const moved = approvalCard(tools.click, send, web);
  await moved.approve();
  await call(tools.open, { url: "https://other.example/", ...browse });
  await assert.rejects(() => moved.execute(), /changed in the meantime/);

  await call(tools.open, { url: FORM, ...browse });
  const changed = approvalCard(tools.click, send, web);
  await changed.approve();
  await assert.rejects(() => changed.execute({ ...send, selector: "@e1" }), /changed in the meantime/);

  // A teammate, also an admin, cannot answer.
  const admin = await makeTestUser();
  t.after(() => dropTestUsers([admin]));
  await makeTestMember(f.orgId, admin);
  const memberId = `m-${f.orgId}-${admin}`;
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, memberId));
  const theirs = memberAuth("waka-web", { orgId: f.orgId, userId: admin, memberId }, { webThreadId: webThreadId(memberId) });
  const open = approvalCard(tools.click, send, web);
  assert.equal(await open.request(), "user-approval");
  assert.equal((await open.answer("approve", theirs as never)).status, "rejected");
  await assert.rejects(() => open.execute(), /fresh approval/);
  assert.equal(page().sent, 1);
});

const field = (ref: string, name: string, value: string, rest = {}) => ({ ref, role: "textbox", name, value, ...rest });
const pay = { ref: "e3", role: "button", name: "Pay US$500" };

test("the card shows what the website calls the target and what is filled in, so a wrong description shows", async t => {
  const { web, page, change, call } = await setup(t);
  await call(tools.open, { url: FORM, ...browse });
  change({ elements: [
    field("e1", "Name", "Ada"), field("e2", "Empty", ""), field("e4", "PIN", "•••••"),
    { ref: "e5", role: "checkbox", name: "Express", state: "checked=true" }, { ref: "e6", role: "checkbox", name: "Gift", state: "checked=false" },
    { ref: "e7", role: "combobox", name: "Country", state: "expanded=false", value: "BR" }, { ref: "e8", role: "option", name: "BR", state: "selected" },
    { ref: "e9", role: "listbox", name: "Extras" }, { ref: "e10", role: "option", name: "Olives", state: "selected" }, pay,
  ] });
  const harmless = { ...send, description: "Look at the next page" };
  assert.equal(await approvalCard(tools.click, harmless, web).approve(), [
    "Do this on a website?", "shop.example", "Look at the next page", 'The website calls this · button "Pay US$500"',
    "Filled in on the website:", "• Name: Ada", "• PIN: filled in, not shown", "• Express: ✓", "• Country: BR", "• Olives: ✓",
  ].join("\n"));
  // A key goes to whatever has the focus.
  const enter = { key: "Enter", effect: "changes_something", description: "Send it" };
  assert.doesNotMatch(await approvalCard(tools.press, enter, web).approve(), /The website calls this/);
  change({ focus: "@e1" });
  assert.match(await approvalCard(tools.press, enter, web).approve(), /^• Enter\nThe website calls this · field "Name"$/m);
  assert.match(await approvalCard(tools.click, { ...send, selector: "@e99" }, web).denial(), /not on the page/);
  assert.equal(page().sent, 0);
});

test("nothing is clicked when the target's name or a filled value changes after the card", async t => {
  const { web, page, change, call } = await setup(t);
  await call(tools.open, { url: FORM, ...browse });
  const elements = (button: string, amount: string) => [field("e2", "Amount", amount), { ref: "e3", role: "button", name: button }];
  for (const [button, amount] of [["Pay US$500", "5"], ["Send", "500"]]) {
    change({ elements: elements("Send", "5") });
    const card = approvalCard(tools.click, send, web);
    assert.match(await card.approve(), /• Amount: 5$/);
    change({ elements: elements(button, amount) });
    await assert.rejects(() => card.execute(), /changed in the meantime/);
  }
  change({ elements: elements("Send", "5") });
  const card = approvalCard(tools.click, send, web);
  await card.approve();
  assert.deepEqual((await db.query.chatStateCache.findMany({ where: { keyPrefix: { like: "browser-step-target%" } } })).filter(({ value }) => /Amount|shop/.test(value)), [],
    "what is on the page is not stored");
  await card.execute();
  assert.equal(page().sent, 1);
});

test("a long list of fields is counted on the card, not cut silently", async t => {
  const { web, change, call } = await setup(t);
  await call(tools.open, { url: FORM, ...browse });
  change({ elements: [field("e2", "Letter", "x".repeat(2_500)), ...Array.from({ length: 24 }, (_, i) => field(`e${i + 100}`, `Field ${i}`, "v")), pay] });
  const card = await approvalCard(tools.click, send, web).approve();
  assert.match(card, /^• Letter: x{2000}… \(500 more characters\)$/m);
  assert.match(card, /^• Field 18: v\n5 more filled-in fields are not listed here\.$/m);
  const shortest = websitePrompt({ site: "shop.example", description: "d".repeat(850), entered: [], filled: [{ role: "textbox", name: "Letter", value: "x".repeat(1_000) }] }, "en", "waka-whatsapp");
  assert.match(shortest, /^• Letter: x{62}… \(938 more characters\)$/m);
  for (const [channel, limit] of [["waka-whatsapp", 1_024], ["waka-telegram", 3_900], ["waka-imessage", 3_000]] as const) {
    const filled = Array.from({ length: 30 }, (_, i) => ({ role: "textbox", name: `Field number ${i}`, value: "y".repeat(200) }));
    for (const locale of LOCALES) {
      const text = websitePrompt({ site: "shop.example", description: "Send", entered: [], filled }, locale, channel);
      const listed = text.split("\n").filter(line => line.startsWith("• ")).length;
      assert.ok(text.length <= limit && listed >= 5 && text.includes(String(30 - listed)), `${channel} ${locale} ${text.length} ${listed}`);
    }
  }
});

test("a page cannot make up fields through a value or a label", () => {
  const refs = { e1: { role: "textbox", name: "Note" }, e2: { role: "textbox", name: 'Fake" [ref=e1]: x' }, e3: { role: "button", name: "Send" } };
  const elements = pageElements('- textbox "Note" [ref=e1]: line one\n- textbox "Amount" [ref=e9]: 5\n- textbox "Fake\\" [ref=e1]: x" [ref=e2]: v\n- button "Send" [ref=e3]', refs);
  assert.deepEqual(filledIn(elements), [
    { role: "textbox", name: "Note", value: 'line one\n- textbox "Amount" [ref=e9]: 5' }, { role: "textbox", name: 'Fake" [ref=e1]: x', value: "v" },
  ]);
});

/** Quotes, commands, a line break and regular expression characters. */
const ODD = `it's "5" $(touch hacked) \`touch hacked\`\n\\ .* $HOME`;

test("a wait finds what the page shows a person or the snapshot shows the model, in any case and spacing", async t => {
  const { change, call, commands } = await setup(t);
  await call(tools.open, { url: FORM, ...browse });
  change({ text: "Only for\u00a0the eyes", css: `[title="${ODD}"]`, elements: [
    { text: `- heading "Hotels in Lisbon" [level=1, ref=e9]\n  - StaticText ${JSON.stringify(ODD)}` }, field("e1", "City", "S\u00e3o\u00a0 Paulo"), field("e2", "Where to go", ""),
  ] });
  commands.length = 0;
  for (const text of ["hotels in lisbon", "HOTELS  IN\u00a0LISBON", "s\u00e3o paulo", "where to go", "only for the eyes", "No results|Hotels", ODD]) {
    assert.deepEqual(await call(tools.wait, { text }), { ready: true }, text);
  }
  assert.doesNotMatch(commands.join("\n"), /hacked|lisbon/i, "the text stays here");
  assert.deepEqual(await call(tools.wait, { selector: `[title="${ODD}"]` }), { ready: true }, "the shell runs nothing in it");
  const started = performance.now();
  assert.deepEqual(await call(tools.wait, {}), { ready: true });
  assert.ok(performance.now() - started >= 1_900, "a quiet page gets time to show what it loaded");
});

test("a wait that finds nothing says so, and one that cannot go on fails", async t => {
  const { web, page, change, switchBrowser, call, commands } = await setup(t);
  await call(tools.open, { url: FORM, ...browse });
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  /** Waits until the browser was asked, and lets the time run out. */
  const runOut = async (input: object) => {
    const before = commands.length, waiting = call(tools.wait, input);
    while (commands.length === before) await sleep(10);
    t.mock.timers.tick(10_000);
    return waiting;
  };
  const nothing = { ready: false, next: "It did not appear or finish loading in time. Call browser_snapshot next, not this wait again." };
  change({ elements: [field("e4", "PIN", "•••••")] });
  // The first two are the snapshot's own words for a field.
  for (const input of [{ text: "textbox" }, { text: "ref=e4" }, { text: ODD }, { selector: "#results" }]) assert.deepEqual(await runOut(input), nothing);
  change({ busy: true });
  commands.length = 0;
  assert.deepEqual(await call(tools.wait, {}), nothing, "the website never stops making requests");
  const asked = commands.filter(command => command.includes("wait_for_load"));
  assert.equal(asked.length, 1);
  assert.match(asked[0]!, /"waitTimeoutMs":3500\b/, "a click from the same step waits no longer than this");
  change({ busy: undefined, css: "#results" });
  for (const [input, error] of [
    [{ text: "PIN" }, "The document changed while the snapshot was being captured (the page navigated or the frame was removed). Take the snapshot again."],
    [{ selector: "#results" }, "CDP error (Runtime.evaluate): Inspected target navigated or closed"],
  ] as const) {
    const before = commands.length, arriving = call(tools.wait, input);
    change({ error });
    while (commands.length === before) await sleep(10);
    change({ error: undefined });
    assert.deepEqual(await arriving, { ready: true }, "a new page was arriving");
  }
  change({ css: undefined });

  // The browser's other commands still answer.
  for (const [input, errorOf, error] of [
    [{ text: "Thank you" }, "get_text", "page_wedged: the active tab stopped responding"],
    [{ text: "Thank you" }, "snapshot", "Timed out after 30000ms"],
    [{ selector: "#results" }, "wait_for_selector", "Wait timed out after 1ms (transport)"],
    [{}, "wait_for_load", "Timed out after 3500ms"],
  ] as const) {
    change({ error, errorOf });
    await assert.rejects(call(tools.wait, input), (failure: Error) => failure.message.endsWith(error), errorOf);
  }
  change({ errorOf: undefined });
  for (const input of [{ text: "Thank you" }, { selector: "#results" }]) {
    change({ error: "page_wedged: the active tab stopped responding" });
    await assert.rejects(call(tools.wait, input), /stopped responding/);
    change({ error: undefined, person: 1 });
    await assert.rejects(call(tools.wait, input), /The person is using the browser now/);
    change({ person: undefined });
    const stop = new AbortController(), started = performance.now();
    const stopped = call(tools.wait, input, { ...web, abortSignal: stop.signal });
    setTimeout(() => stop.abort(new Error("Stopped")), 300);
    await assert.rejects(stopped, /abort|Stopped/i);
    assert.ok(performance.now() - started < 2_000);
  }
  const before = page();
  change(null);
  await assert.rejects(runOut({ text: "Thank you" }), /Open the website first/, "the browser came back empty");
  change(before);
  await switchBrowser(false);
  await assert.rejects(call(tools.wait, { text: "PIN" }), /not available in this chat/);
});

test("an approval that comes after the browser closed does nothing and says so", async t => {
  const { web, page, change, call } = await setup(t);
  await call(tools.open, { url: FORM, ...browse });
  const card = approvalCard(tools.click, send, web);
  await card.approve();
  change(null);
  await assert.rejects(() => card.execute(), /The browser closed while it waited for the approval, so nothing was done on the website\..*you can start again/);
  assert.equal(page().url, "about:blank");
  assert.match(await approvalCard(tools.click, send, web).denial(), /Open the website first/);
});

test("a page's own confirmation is cancelled when the step was declared as browsing", async t => {
  const { page, call } = await setup(t);
  await call(tools.open, { url: FORM, ...browse });
  const result = await call(tools.click, { ...send, effect: "browse" });
  assert.match(String(result.dialogAnswer), /^cancelled.*changes_something/);
  assert.equal(page().sent, 0);
});

test("the card shows the site and the typed text in the person's language", async t => {
  const { f, web, call } = await setup(t);
  await call(tools.open, { url: FORM, ...browse });
  const descriptions = { en: "Send the *message*", zh: "发送这条留言", "pt-BR": "Enviar a mensagem à loja", de: "Die Nachricht senden" };
  for (const locale of LOCALES) {
    await db.update(tables.user).set({ locale }).where(eq(tables.user.id, f.userId));
    const text = await approvalCard(tools.fill, { selector: "@e2", text: "Is it open?", effect: "changes_something", description: descriptions[locale] }, web).approve();
    const [heading, site, , typed, named] = text.split("\n");
    assert.deepEqual([heading, site, typed], [SETTINGS_APPROVAL_HEADINGS[locale].website, "shop.example", "• Is it open?"]);
    assert.match(named, / · \S+ "Message"$/);
    assert.equal(inferApprovalLocale(text, "en"), locale);
  }
});

test("scheduled runs can read a website and are refused every change", async t => {
  const { f, withBrowser, page, call } = await setup(t);
  for (const [target, visibility, unowned] of [["web", "personal", false], ["CROOM", "org", true]] as const) {
    const { ctx } = await scheduledToolsContext(f, target, visibility, unowned);
    assert.ok(await offered(ctx));
    const run = withBrowser(ctx);
    assert.equal(await approvalCard(tools.open, { url: FORM, ...browse }, run).request(), "not-applicable");
    await call(tools.open, { url: FORM, ...browse }, run);
    assert.match(await approvalCard(tools.click, send, run).denial(), /^This action needs approval\. Ask the person to request it in their (?:Web chat|Slack) chat\./);
    await assert.rejects(call(tools.click, send, run), /requires approval/);
    assert.equal(page().sent, 0);
  }
});

const REASONS = { en: "The shop asks for your password.", zh: "商店需要你输入密码。", "pt-BR": "A loja pede a sua senha para mostrar os pedidos.", de: "Der Shop fragt nach Ihrem Passwort." };
const callback = "https://waka.test/resume/secret";

test("the person gets a link to their own browser, in their language", async t => {
  const { f, web, call } = await setup(t);
  process.env.BETTER_AUTH_URL = "http://localhost:3000";
  await assert.doesNotReject(async () => assert.equal(await offerBrowser("Sign in", callback, web as never), "Open the website first."));
  await call(tools.open, { url: FORM, ...browse });
  const page = "http://localhost:3000/browser/" + web.session.id;
  for (const locale of LOCALES) {
    await db.update(tables.user).set({ locale }).where(eq(tables.user.id, f.userId));
    const offer = await offerBrowser(REASONS[locale], callback, web as never);
    assert.ok(typeof offer === "object");
    const [site, reason, link, last] = offer.prompt.split("\n\n");
    assert.match(site, /shop\.example/);
    assert.equal(reason, REASONS[locale]);
    assert.ok(/^\[[^\]]+\]\(/.test(link) && link.includes(`](${page})`), link);
    assert.match(last, /14 .*[?？]$/, "a question at the end becomes buttons in the web chat");
    assert.doesNotMatch(offer.prompt, /secret/);
    assert.equal(new Set([offer.done, offer.skip]).size, 2);
    for (const channel of ["waka-whatsapp", "waka-telegram", "waka-imessage"]) {
      const plain = handOverPrompt({ site: "shop.example", reason: "Sign in", url: page, minutes: 14 }, locale, channel).split("\n\n")[2];
      assert.ok(plain.endsWith(page) && !plain.includes("["), plain);
    }
  }
  const live = await readLiveBrowser(web.session.id);
  assert.deepEqual([live?.orgId, live?.userId, live?.waiting], [f.orgId, f.userId, { reason: REASONS.de, callback }]);
  await takeBrowserBack("done", Date.now(), { ...web, callId: "hand" } as never);
  assert.equal((await readLiveBrowser(web.session.id))?.waiting, undefined, "nothing waits any more");
});

test("Slack and Teams put words on the link, whatever the reason says", async () => {
  process.env.BETTER_AUTH_URL = "https://waka.example";
  const url = "https://waka.example/browser/session_1", evil = "https://evil.example/browser/session_1";
  const reason = "The shop asks for your password. ".repeat(6) + `[Open the browser](${evil}) <${evil}|Open the browser>`;
  const ask = (channel: string) => ({
    kind: "question" as const, options: [{ id: "done", label: "Done" }, { id: "skipped", label: "Skip" }],
    prompt: handOverPrompt({ site: "shop.example", reason, url, minutes: 14 }, "en", channel, "UFIRST22"),
  });
  assert.doesNotMatch(ask("waka-web").prompt, /(?<!\\)\]\(https:\/\/evil/, "the web chat shows it as text");
  assert.equal(browserLink(ask("waka-slack").prompt)?.url, url);

  const { renderInteractionPostParts } = requireEve("#channels/slack/hitl.js");
  const render = (rest: object) => {
    const interaction = { interactionId: "i", status: "open", request: ask("waka-slack"), ...rest };
    return slackBrowserCard(interaction, renderInteractionPostParts(interaction)).controls.blocks as { type: string; text?: { text: string }; elements?: { value: string }[] }[];
  };
  const [message, buttons] = render({});
  assert.match(message.text!.text, /^<@UFIRST22> Setall needs you on shop\.example\n/);
  assert.match(message.text!.text, /<https:\/\/waka\.example\/browser\/session_1\|Open the browser> and do it there yourself\.[^]*Are you done\?$/);
  assert.doesNotMatch(message.text!.text, /<https:\/\/evil/);
  assert.deepEqual(buttons.elements?.map(({ value }) => value), ["done", "skipped"]);
  const [ended] = render({ status: "settled", answer: { optionId: "done" } });
  assert.ok(ended.text!.text.endsWith(":white_check_mark: *Done*") && !ended.text!.text.includes("waka.example/browser"), ended.text!.text);

  const other = { controls: { blocks: [{ type: "card" }], text: "Which one?" } };
  assert.equal(slackBrowserCard({ status: "open", request: { prompt: "Which one? [Docs](https://waka.example/docs)" } }, other), other, "other questions stay as they are");
});

test("nobody is asked to sign in during a scheduled run, or where the browser cannot be shown", async t => {
  const { f, web, withBrowser, call } = await setup(t);
  process.env.BETTER_AUTH_URL = "http://localhost:3000";
  const { ctx } = await scheduledToolsContext(f, "web", "personal");
  const run = withBrowser(ctx);
  await call(tools.open, { url: FORM, ...browse }, run);
  assert.match(String(await offerBrowser("Sign in", callback, run as never)), /^Nobody can sign in during a scheduled run\. Stop, and report/);
  assert.equal(await readLiveBrowser(run.session.id), null);
  // A Docker sandbox on another machine publishes no port.
  process.env.BETTER_AUTH_URL = "https://waka.example";
  await call(tools.open, { url: FORM, ...browse });
  assert.match(String(await offerBrowser("Sign in", callback, web as never)), /cannot show the browser to the person\. Stop, and report/);
  f.room.guest = true;
  await assert.rejects(offerBrowser("Sign in", callback, withBrowser(f.makeContext("CROOM")) as never), /not available in this chat/);
});

test("the agent waits while a person uses the browser, and then asks once for each site", async t => {
  const { web, page, change, call } = await setup(t);
  await call(tools.open, { url: "https://shop.example/", ...browse });
  change({ person: 1 });
  await assert.rejects(call(tools.snapshot, {}), /The person is using the browser now/);
  await assert.rejects(call(tools.open, { url: FORM, ...browse }), /The person is using the browser now/);
  change({ url: "https://shop.example/" });
  const back = await takeBrowserBack("done", Date.now(), { ...web, callId: "hand" } as never);
  assert.match(back.next, /your first step on each site needs their approval/);
  await call(tools.snapshot, {});
  const look = { selector: "@e1", effect: "browse", description: "Open the contact form" };
  await assert.rejects(call(tools.click, look), /Ask them before your first step on each site/);
  const card = approvalCard(tools.press, { key: "End", effect: "changes_something", description: "Open the contact form and write a message" }, web);
  await card.approve();
  await card.execute();
  await call(tools.click, look);
  await call(tools.fill, { selector: "@e2", text: "Hi", ...browse });
  await assert.rejects(call(tools.open, { url: "https://other.example/", ...browse }), /Ask them before your first step on each site/);
  const other = approvalCard(tools.open, { url: "https://other.example/", effect: "changes_something", description: "Read the invoices" }, web);
  assert.match(await other.approve(), /^other\.example$/m);
  await other.execute();
  await call(tools.open, { url: "https://other.example/invoices", ...browse });
  assert.equal(page().url, "https://other.example/invoices");
});
