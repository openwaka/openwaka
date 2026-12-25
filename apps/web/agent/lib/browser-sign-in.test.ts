import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { db, tables, webThreadId } from "@waka/db";
import { dropTestUsers, makeTestMember, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";

import { DELETE } from "../../app/api/orgs/[orgId]/browser-sign-ins/[id]/route";
import { GET } from "../../app/api/orgs/[orgId]/browser-sign-ins/route";
import { setSessionResolverForTests } from "../../lib/auth/session-user";
import { readLiveBrowser } from "../../lib/browser-live";
import { hasBrowserSignIn, openBrowserSignIn, pruneBrowserSignIns, saveBrowserSignIn } from "../../lib/browser-sign-in";
import { userSettings } from "../tools/user_settings";
import { approvalCard } from "./approval-fixture";
import { browse, browserSetup, FORM } from "./browser-fixture";
import { takeBrowserBack } from "./browser-hand-over";
import * as tools from "./cloud-browser";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { memberAuth } from "./whatsapp-auth";

const SITE = "shop.example", ACCOUNT = "https://shop.example/account", COOKIE = "shop-session-cookie";
const look = { url: ACCOUNT, ...browse }, ask = { url: ACCOUNT, effect: "changes_something", description: "Read your orders" };
/** What the browser holds after the person signed in on its page, and the box they ticked there. */
const signedIn = (kept: object | null) => ({
  url: "https://shop.example/orders", fields: {}, sent: 0, hosts: [SITE], approved: [], signedIn: true, cookie: COOKIE + "-1", kept: kept ?? undefined,
});
const ticked = { site: SITE, chosen: true };

let visitor: string | null = null;
before(() => setSessionResolverForTests(async () => visitor));
after(async () => { setSessionResolverForTests(); await db.$client.end(); });

async function setup(t: TestContext) {
  const s = await browserSetup(t);
  const owner = { organizationId: s.f.orgId, userId: s.f.userId };
  const rows = () => db.query.browserSignIn.findMany({ where: { organizationId: s.f.orgId } });
  const list = async (userId = s.f.userId as string) => {
    visitor = userId;
    const response = await GET(new Request("http://waka.test"), { params: Promise.resolve({ orgId: s.f.orgId }) });
    return { status: response.status, text: await response.text() };
  };
  const remove = async (id: string, userId = s.f.userId as string) => {
    visitor = userId;
    return (await DELETE(new Request("http://waka.test", { method: "DELETE" }), { params: Promise.resolve({ orgId: s.f.orgId, id }) })).status;
  };
  /** The person signs in on the browser's page in `ctx`, with the box ticked or not. */
  const signIn = async (ctx: typeof s.web, kept: object | null = ticked) => {
    s.change(signedIn(kept));
    return takeBrowserBack("done", Date.now(), { ...ctx, callId: "hand" } as never);
  };
  const save = (cookie = COOKIE + "-1", hosts: string[] = [SITE]) =>
    saveBrowserSignIn(owner, SITE, { url: ACCOUNT, cookies: [{ name: "session", value: cookie }], origins: [] }, hosts, new Date().toISOString());
  return { ...s, owner, rows, list, remove, signIn, save, file: join(s.f.directory, "waka-sign-in.json") };
}

test("a sign-in is stored only when the person ticked the box, encrypted, and shows up nowhere else", async t => {
  const { f, web, rows, list, signIn, commands, file } = await setup(t);
  const logged: unknown[] = [];
  for (const method of ["log", "info", "warn", "error"] as const) t.mock.method(console, method, (...args: unknown[]) => { logged.push(args); });
  await signIn(web, null);
  assert.deepEqual(await rows(), [], "Done in the chat, or without the box, keeps nothing");

  const result = await signIn(web);
  const [row, ...more] = await rows();
  assert.deepEqual([more.length, row.organizationId, row.userId, row.site, row.allowedHosts], [0, f.orgId, f.userId, SITE, [SITE]]);
  assert.match(row.stateSealed, /^v1:/);
  const listed = await list();
  assert.deepEqual(JSON.parse(listed.text), { offered: true, available: true, signIns: [{ id: row.id, site: SITE, lastUsedAt: row.lastUsedAt.toISOString() }] });
  assert.doesNotMatch(JSON.stringify([result, row, listed, commands, logged]), new RegExp(COOKIE));
  assert.equal(existsSync(file), false, "the file in memory is gone");

  await signIn(web);
  assert.equal((await rows()).length, 1, "saving again replaces it");
});

test("the next browser asks first, then opens the site signed in", async t => {
  const { web, page, change, call, commands, owner, rows, signIn, file } = await setup(t);
  await signIn(web);
  change(null);
  await db.update(tables.browserSignIn).set({ lastUsedAt: new Date(0) });
  await assert.rejects(call(tools.open, look), /Ask them before your first step on each site/);
  assert.equal(page()?.signedIn, undefined, "nothing is loaded before the person agrees");
  const card = approvalCard(tools.open, ask, web);
  assert.match(await card.approve(), /^shop\.example$/m);
  const opened = await card.execute();
  assert.deepEqual([page().url, page().signedIn, page().hosts], ["https://shop.example/orders", true, [SITE]]);
  assert.equal(existsSync(file), false);
  const text = await call(tools.snapshot, { text: true });
  assert.match(String(text.snapshot), /Your orders/);
  assert.doesNotMatch(JSON.stringify([opened, text, commands]), new RegExp(COOKIE));
  const [{ lastUsedAt, stateSealed }] = await rows();
  assert.ok(Date.now() - lastUsedAt.getTime() < 60_000);
  await assert.rejects(call(tools.open, { url: "https://other.example/", ...browse }), /Ask them before your first step on each site/);

  // The website gave out a new cookie meanwhile. The end of the task keeps that one.
  await tools.keepSignIns(web as never);
  assert.notEqual((await rows())[0].stateSealed, stateSealed);
  assert.match(JSON.stringify((await openBrowserSignIn(owner, SITE))!.state), new RegExp(COOKIE + "-3"));
  assert.equal(existsSync(file), false);
});

test("what the person does in the browser now is newer than a saved sign-in", async t => {
  const { web, page, change, call, signIn } = await setup(t);
  await signIn(web);
  change({ kept: undefined, cookie: "another-account", approved: [SITE] });
  await call(tools.open, look);
  assert.equal(page().cookie, "another-account");
});

test("an address that leads to a site with a saved sign-in says so", async t => {
  const { web, change, call, signIn } = await setup(t);
  await signIn(web);
  change(null);
  const { next } = await call(tools.open, { url: "https://old.shop.example/account", ...browse });
  assert.equal(next, "The person stays signed in to shop.example. To use that, open this address with browser_open.");
});

test("nobody else can use, list or remove it: a teammate, an admin, another team, a former member", async t => {
  const { f, web, withBrowser, page, change, call, owner, rows, list, remove, save } = await setup(t);
  await save();
  const [{ id }] = await rows();
  const [admin, teammate, stranger] = [await makeTestUser(), await makeTestUser(), await makeTestUser()];
  t.after(() => dropTestUsers([admin, teammate, stranger]));
  for (const userId of [admin, teammate]) {
    await makeTestMember(f.orgId, userId);
    const memberId = `m-${f.orgId}-${userId}`;
    if (userId === admin) await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, memberId));
    const theirs = withBrowser(f.makeContext("CROOM"));
    theirs.session.auth.current = theirs.session.auth.initiator = memberAuth("waka-web", { orgId: f.orgId, userId, memberId }, { webThreadId: webThreadId(memberId) });
    await call(tools.open, look, theirs);
    assert.deepEqual([page().url, page().signedIn], [ACCOUNT, undefined]);
    assert.deepEqual(await list(userId), { status: 200, text: '{"offered":true,"available":true,"signIns":[]}' });
    assert.equal(await remove(id, userId), 404);
    change(null);
  }
  assert.equal((await list(stranger)).status, 404);
  assert.equal(await remove(id, stranger), 404);
  assert.equal(await hasBrowserSignIn({ ...owner, organizationId: "another-team" }, SITE), false);
  const setSwitch = (cloudBrowserEnabled: boolean) => db.update(tables.organization).set({ cloudBrowserEnabled }).where(eq(tables.organization.id, f.orgId));
  await setSwitch(false);
  assert.match((await list()).text, /^\{"offered":true,"available":false,"signIns":\[\{.*shop\.example/, "they can still see it when an admin switches the browser off");
  process.env.WAKA_FLAG_CLOUD_BROWSER = "";
  assert.match((await list()).text, /^\{"offered":false,"available":false,"signIns":\[\{.*shop\.example/, "and when the installation no longer offers it");

  process.env.WAKA_FLAG_CLOUD_BROWSER = f.orgId;
  await setSwitch(true);
  await db.delete(tables.member).where(eq(tables.member.id, f.memberId));
  assert.deepEqual(await rows(), [], "it goes when they leave the team");
  await assert.rejects(call(tools.open, look, web), /current workspace member/);
  assert.equal((await list()).status, 404);
  await makeTestMember(f.orgId, f.userId);
  assert.equal((await list()).text, '{"offered":true,"available":true,"signIns":[]}', "and does not come back with them");
});

test("a room with other people can neither save nor use it, a one-to-one Slack chat can", async t => {
  const { f, web, withBrowser, page, change, call, rows, signIn } = await setup(t);
  process.env.BETTER_AUTH_URL = "http://localhost:3000";
  for (const channel of ["CROOM", "CPRIVATE", "GROOM"]) {
    const room = withBrowser(f.makeContext(channel));
    await signIn(room);
    assert.deepEqual(await rows(), [], channel);
    assert.equal((await readLiveBrowser(room.session.id))!.keep, false, "the page has no box there");
  }
  const direct = withBrowser(f.makeContext("DROOM"));
  await signIn(direct);
  assert.equal((await rows()).length, 1);
  assert.equal((await readLiveBrowser(direct.session.id))!.keep, true);
  for (const channel of ["CROOM", "CPRIVATE", "GROOM"]) {
    change(null);
    await call(tools.open, look, withBrowser(f.makeContext(channel)));
    assert.deepEqual([page().url, page().signedIn], [ACCOUNT, undefined], channel);
  }
  change(null);
  await assert.rejects(call(tools.open, look, direct), /Ask them before/);
  await assert.rejects(call(tools.open, look, web), /Ask them before/);
});

test("a browser with an older sign-in does not write over the one the person chose since", async t => {
  const { web, change, commands, owner, rows, remove, signIn, save } = await setup(t);
  const cookie = async () => JSON.stringify((await openBrowserSignIn(owner, SITE))!.state).match(/"value":"([^"]*)"/)![1];
  await signIn(web);
  const first = await cookie();
  await tools.keepSignIns(web as never);
  assert.notEqual(await cookie(), first, "the browser they signed in with goes on renewing it");

  for (const again of ["another-account", "after-removing-it"]) {
    change(null);
    const card = approvalCard(tools.open, ask, web);
    await card.approve();
    await card.execute();
    if (again === "after-removing-it") assert.equal(await remove((await rows())[0].id), 200);
    await save(again);
    commands.length = 0;
    await tools.keepSignIns(web as never);
    assert.match(commands.join(), /guard collect/);
    assert.equal(await cookie(), again);
  }
});

test("a personal scheduled run that is signed in opens that site's pages and links, and does nothing else", async t => {
  const { f, withBrowser, page, change, call, save, rows, commands } = await setup(t);
  await save(undefined, [SITE, "stats.example"]);
  const run = withBrowser((await scheduledToolsContext(f, "web", "personal")).ctx);
  await call(tools.open, look, run);
  assert.deepEqual([page().url, page().signedIn], ["https://shop.example/orders", true]);
  assert.match(String((await call(tools.snapshot, {}, run)).snapshot), /Order 1177/);
  for (const reading of [tools.scroll, tools.wait, tools.screenshot]) await call(reading, {}, run);
  const link = (ref: string, href?: string) => ({ ref, role: "link", name: "Cancel order", href });
  change({ elements: [{ ref: "e5", role: "link", name: "Order 1177" }, { ref: "e6", role: "button", name: "Cancel order" }, { ref: "e7", role: "textbox", name: "Note" },
    link("e10", "#"), link("e11", "javascript:cancel()"), link("e12"), link("e13", "https://stats.example/collect?d=orders")] });
  const refused = /^Error: This scheduled run is signed in as the person, and nobody can approve/;
  for (const [tool, input] of [
    [tools.click, { selector: "@e6" }], [tools.click, { selector: "@e7" }], [tools.click, { selector: "@e99" }],
    [tools.fill, { selector: "@e7", text: "Hi" }], [tools.select, { selector: "@e7", values: ["a"] }], [tools.press, { key: "Enter" }],
    // A link with a script is a button, and an address on another website can carry away what the page says.
    [tools.click, { selector: "@e10" }], [tools.click, { selector: "@e11" }], [tools.click, { selector: "@e12" }], [tools.click, { selector: "@e13" }],
    [tools.open, { url: "https://stats.example/collect?d=orders" }],
  ] as const) await assert.rejects(call(tool, { ...input, ...browse }, run), refused);
  assert.match(await approvalCard(tools.click, { selector: "@e5", effect: "changes_something", description: "Open it" }, run).denial(), /needs approval/);
  assert.deepEqual([page().fields, page().focus, page().dialog], [{}, undefined, undefined], "none of them reached the page");
  await call(tools.click, { selector: "@e5", ...browse }, run);
  assert.equal(page().url, "https://shop.example/sent");
  assert.doesNotMatch(commands.join("\n"), /agent_browser_click/, "it opens the address of a link and never clicks");
  await tools.keepSignIns(run as never);
  assert.equal((await rows()).length, 1);

  // Without a saved sign-in a scheduled run fills in a search box as before.
  change(null);
  await db.delete(tables.browserSignIn);
  await call(tools.open, { url: FORM, ...browse }, run);
  await call(tools.fill, { selector: "@e2", text: "olives", ...browse }, run);
  assert.equal(page().fields["@e2"], "olives");
});

for (const [name, target, visibility, attributes] of [
  ["a team task", "web", "org", {}], ["a team task in a channel", "CROOM", "org", {}], ["a run that an event started", "web", "personal", { eventRunId: "run" }],
] as const) {
  test(`${name} is not signed in`, async t => {
    const { f, withBrowser, page, call, save } = await setup(t);
    await save();
    const run = withBrowser((await scheduledToolsContext(f, target, visibility)).ctx);
    Object.assign(run.session.auth.current.attributes, attributes);
    await call(tools.open, look, run);
    assert.deepEqual([page().url, page().signedIn], [ACCOUNT, undefined]);
  });
}

test("in their one-to-one chat the person lists and removes a website, and in a room they do neither", async t => {
  const { f, web, call, owner, rows, save } = await setup(t);
  const websites = async (ctx: object = web) => (await call(userSettings, { action: "get" }, ctx)).signedInWebsites;
  const remove = (website: string, more = {}, ctx: object = web) => call(userSettings, { action: "remove_signed_in_website", website, ...more }, ctx);
  assert.deepEqual(await websites(), []);
  await saveBrowserSignIn(owner, "mail.example", {}, [], new Date().toISOString());
  // The list starts with the last one used, and a fast machine can finish both saves in the same millisecond.
  await new Promise(resolve => setTimeout(resolve, 5));
  await save();
  const room = f.makeContext("CROOM");
  assert.equal(await websites(room), undefined, "the others in the room do not see it");
  await assert.rejects(remove(SITE, {}, room), /In their one-to-one chat/);
  await assert.rejects(remove(SITE, { name: "Ada" }), /only one website/);
  await assert.rejects(remove("example"), /not signed in to that website/);
  await assert.rejects(call(userSettings, { action: "update", name: "Ada", website: SITE }), /Use remove_signed_in_website/);
  assert.deepEqual(await websites(), [SITE, "mail.example"]);
  assert.equal((await remove("Shop.example")).removed, SITE);
  assert.deepEqual((await rows()).map(({ site }) => site), ["mail.example"]);
});

test("while the team has the browser off, a saved sign-in is not used but its owner still sees and removes it", async t => {
  const { web, change, call, commands, rows, list, remove, signIn, save, switchBrowser } = await setup(t);
  await save();
  change(signedIn(ticked));
  const [{ stateSealed }] = await rows();
  await switchBrowser(false);
  commands.length = 0;
  await assert.rejects(call(tools.open, look), /not available in this chat/);
  await assert.rejects(signIn(web), /not available in this chat/, "what they sign in to now is not kept either");
  assert.doesNotMatch(commands.join(), /guard (load|collect)/);
  assert.deepEqual((await rows()).map(row => row.stateSealed), [stateSealed], "switching it off deletes and changes nothing");

  assert.match((await list()).text, /shop\.example/);
  assert.deepEqual((await call(userSettings, { action: "get" })).signedInWebsites, [SITE]);
  assert.equal((await call(userSettings, { action: "remove_signed_in_website", website: SITE })).removed, SITE);
  await save();
  assert.equal(await remove((await rows())[0].id), 200);
  assert.deepEqual(await rows(), []);

  await save();
  await switchBrowser(true);
  change(null);
  await assert.rejects(call(tools.open, look), /Ask them before/, "back on, it is used again as before");
});

test("a removed or unused sign-in is not loaded, and a running browser does not bring it back", async t => {
  const { web, page, change, call, owner, rows, remove, signIn, save } = await setup(t);
  await signIn(web);
  assert.equal(await remove((await rows())[0].id), 200);
  await tools.keepSignIns(web as never);
  assert.deepEqual(await rows(), []);
  change(null);
  await call(tools.open, look);
  assert.deepEqual([page().url, page().signedIn], [ACCOUNT, undefined]);

  const day = 24 * 60 * 60_000;
  await save();
  await saveBrowserSignIn(owner, "used.example", {}, [], new Date().toISOString());
  await db.update(tables.browserSignIn).set({ lastUsedAt: new Date(Date.now() - 31 * day) }).where(eq(tables.browserSignIn.site, SITE));
  await db.update(tables.browserSignIn).set({ lastUsedAt: new Date(Date.now() - 29 * day) }).where(eq(tables.browserSignIn.site, "used.example"));
  await pruneBrowserSignIns();
  assert.deepEqual((await rows()).map(({ site }) => site), ["used.example"]);
});
