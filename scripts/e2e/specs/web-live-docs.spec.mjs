import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

import { exfiltrationPage, LEAVING_ROUTES, startCanary } from "../exfiltration-page.mjs";
import { test } from "../harness.mjs";

const screenshots = "/tmp/openwaka-live-docs-screenshots";
async function shot(t, page, name, caption) {
  const file = await t.screenshot(page, name, { caption });
  mkdirSync(screenshots, { recursive: true });
  copyFileSync(file, join(screenshots, basename(file)));
}
const connect = async (t, user, team, label) => {
  const { connectionId } = await t.api(user, `/api/orgs/${team.id}/connectors/e2e_shop/api-key`, { method: "POST", body: { scope: "team", apiKey: "fixture", label } });
  const [{ connectedAccountId }] = await t.query('SELECT "connectedAccountId" FROM connection WHERE id = $1', [connectionId]);
  return { connectionId, connectedAccountId };
};
/** The version people see. Its rows are as old as `hours` and due for a refresh. */
const age = (t, docId, hours) => t.query(`UPDATE doc_version_source SET "fetchedAt" = now() - make_interval(hours => $2), "nextAttemptAt" = now() - interval '1 minute'
  WHERE "versionId" = (SELECT id FROM doc_version WHERE "docId" = $1 ORDER BY number DESC LIMIT 1)`, [docId, hours]);
const unexpected = (page) => page.errors.filter((text) => !/Permissions policy|Content.Security.Policy|violates|frame-src/i.test(text));

const DATA = [{ name: "orders", source: { type: "connector", service: "e2e_shop", actionId: "e2e_shop.list_orders" },
  select: { rows: "orders", fields: ["id", "customer.name", "total", "status"] }, refreshMinutes: 60 }];
const order = (id, name, total, status) => ({ id, customer: { name, email: name.split(" ")[0].toLowerCase() + "@customer.example" }, total, status, cost: 1 });
const ORDERS = [order("#1042", "Ana Souza", 184, "Paid"), order("#1041", "Jonas Weber", 96, "Waiting to ship"), order("#1040", "Li Wei", 412, "Shipped"), order("#1039", "Maya Silva", 58, "Shipped")];

const sitePage = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width"><title>Orders</title></head><body><main class="waka-doc">
<header class="waka-header"><div><h1>Orders this week</h1><p>Main shop · <a href="#notes">Notes</a></p></div><a href="https://shop.example/admin/orders?view=week">Open the shop</a></header>
<section class="waka-grid cols-3"><div class="waka-kpi">Orders<div class="waka-kpi-value" id="count">–</div></div>
<div class="waka-kpi">Revenue<div class="waka-kpi-value" id="total">–</div></div><div class="waka-kpi">Waiting to ship<div class="waka-kpi-value" id="open">–</div></div></section>
<div class="waka-table-wrap"><table class="waka-table"><thead><tr><th>Order</th><th>Customer</th><th>Status</th><th class="num">Total</th></tr></thead><tbody id="rows"><tr><td colspan="4">No orders yet</td></tr></tbody></table></div>
<p style="margin-top:120vh" id="notes">Totals include tax.</p></main><script>
const put = (id, value) => { document.getElementById(id).textContent = value; };
waka.data("orders", ({ rows, updatedAt, stale }) => {
  document.body.dataset.view = JSON.stringify({ count: rows.length, updatedAt: updatedAt && "set", stale });
  put("count", updatedAt ? rows.length : "–"); put("total", updatedAt ? "$" + rows.reduce((sum, row) => sum + row.total, 0) : "–"); put("open", updatedAt ? rows.filter((row) => row.status === "Waiting to ship").length : "–");
  document.getElementById("rows").innerHTML = rows.map(() => "<tr><td></td><td></td><td><span class='waka-badge waka-badge-neutral'></span></td><td class='num'></td></tr>").join("") || "<tr><td colspan='4'>" + (updatedAt ? "No orders yet" : "–") + "</td></tr>";
  rows.forEach((row, index) => { const cells = document.getElementById("rows").rows[index].cells; cells[0].textContent = row.id; cells[1].textContent = row.customer.name; cells[2].firstChild.textContent = row.status; cells[3].textContent = "$" + row.total; });
});
</script></body></html>`;
const plainPage = '<!doctype html><html lang="en"><head><title>Orders</title></head><body><main class="waka-doc"><h1>Orders, final numbers</h1><p>750 in total.</p></main></body></html>';

/** Answers like the model gateway. "#e2e site" publishes the live page and "#e2e plain" replaces it with fixed numbers. */
async function startModel(model) {
  const server = createServer(async (req, res) => {
    if (req.url === "/v1/models/catalog") {
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        models: [{ slug: model, providers: [{ provider: "anthropic", providerModelId: model.split("/")[1], contextWindowTokens: 200_000 }] }], providerAliases: {},
      }));
    }
    if (!req.url?.endsWith("/language-model")) return res.writeHead(404).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { prompt } = JSON.parse(Buffer.concat(chunks).toString()), history = JSON.stringify(prompt);
    const docId = history.match(/\/p\/([a-z0-9-]{8,})/)?.[1], call = (id) => history.includes("#e2e " + id) && !history.includes(id + "-call");
    const input = call("site") ? { title: "Orders", html: sitePage, data: DATA } : call("plain") ? { docId, expectedVersion: 1, html: plainPage, data: [] } : null;
    const text = history.includes("#e2e plain") ? "The page now has the final numbers." : docId ? `Your site is ready: [Orders](/p/${docId}).` : "Hi from Waka.";
    const parts = input ? [{ type: "tool-call", toolCallId: (call("site") ? "site" : "plain") + "-call", toolName: "publish_doc", input: JSON.stringify(input) }]
      : [{ type: "text-start", id: "r" }, { type: "text-delta", id: "r", delta: text }, { type: "text-end", id: "r" }];
    parts.push({ type: "finish", finishReason: { unified: input ? "tool-calls" : "stop" }, usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } } });
    res.writeHead(200, { "content-type": "text/event-stream" }).end(parts.map((part) => `data: ${JSON.stringify(part)}\n\n`).join(""));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
}

test("a member asks for a site in chat, approves its live data, shares it and watches it stay current", async (t) => {
  const admin = await t.user("Taylor Bell"), team = await t.team(admin, "Northwind");
  const author = await t.member(admin, team, "Sam Rivera");
  const { connectionId, connectedAccountId } = await connect(t, admin, team, "Main shop");
  t.connector.outputs.set(connectedAccountId, { orders: ORDERS });
  const reads = () => t.connector.executions.filter((call) => call.connectedAccountId === connectedAccountId).length;
  const model = "anthropic/claude-sonnet-5.5", gateway = await startModel(model);
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...env } = t.stack.env;
    web = await t.stack.startWeb("web-live-docs", {
      ...env, WAKA_MODEL: model, WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${gateway.address().port}`, AI_GATEWAY_API_KEY: "local-fixture", WAKA_E2E_BASE_SANDBOX: "1", RESEND_API_KEY: "",
    }, { cleanEnv: true });
    const chat = await t.page(author, { viewport: { width: 1280, height: 860 } });
    await chat.goto(web.url + "/chat");
    await chat.getByText("Hi from Waka.").waitFor({ timeout: 60_000 });
    const say = async (text) => { const input = chat.getByRole("textbox", { name: "Message Waka" }); await input.fill(text); await input.press("Enter"); };
    await say("Make me a site with this week's orders from our shop #e2e site");
    const approve = chat.locator('[data-slot="chat-approval-choices"] button[data-option-tone="primary"]').first();
    await approve.waitFor({ timeout: 60_000 });
    for (const text of ["Main shop", "e2e_shop.list_orders", "customer.name", "60 min"]) await chat.getByText(text).first().waitFor();
    t.assert.equal((await t.query('SELECT id FROM doc WHERE "organizationId" = $1', [team.id])).length, 0);
    await shot(t, chat, "chat-approval", "Before anything is published, Waka shows the account, the call, the fields and who will see them.");
    await approve.click();
    await chat.getByText("Your site is ready").waitFor({ timeout: 60_000 });
    const [doc] = await t.query('SELECT id FROM doc WHERE "organizationId" = $1', [team.id]);

    const reader = await t.page(author, { viewport: { width: 1280, height: 860 } });
    await reader.clock.install();
    const address = `${web.url}/p/${doc.id}`, frame = reader.frameLocator("iframe"), count = frame.locator("#count"), status = reader.getByRole("status");
    const shows = (value) => t.waitFor(async () => await count.innerText() === String(value), { message: `${value} orders on the page` });
    const skip = (page = reader) => page.clock.fastForward("01:05:00");
    await reader.goto(address);
    await shows(4);
    await status.filter({ hasText: "Data updated" }).waitFor();
    await frame.getByText("Ana Souza").waitFor();
    const before = reads();
    t.assert.doesNotMatch(await frame.locator("html").evaluate((node) => node.outerHTML), /customer\.example|"cost"/);
    await shot(t, reader, "site", "The site shows rows from the shop, and the toolbar says when they were read.");
    const phone = await t.page(author, { viewport: { width: 375, height: 812 } });
    await phone.goto(address);
    await phone.frameLocator("iframe").getByText("Ana Souza").waitFor();
    await phone.getByRole("status").filter({ hasText: "Data updated" }).waitFor();
    t.assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await shot(t, phone, "site-phone", "On a 375 px phone the time of the data stays in the toolbar.");
    t.assert.equal(reads(), before, "opening the page again reads nothing");

    // One read when it is due, however many people have the page open.
    t.connector.outputs.set(connectedAccountId, { orders: [order("#1043", "Noah Klein", 240, "Waiting to ship"), ...ORDERS] });
    await age(t, doc.id, 1);
    await skip();
    await shows(5);
    await frame.getByText("Noah Klein").waitFor();
    t.assert.equal(reads(), before + 1);
    await shot(t, reader, "refreshed", "An hour later the new order appears without reloading the page.");
    t.connector.outputs.set(connectedAccountId, null);
    await age(t, doc.id, 3);
    await skip();
    await status.filter({ hasText: "Data out of date" }).waitFor();
    await shows(5);
    t.assert.doesNotMatch(await frame.locator("html").evaluate((node) => node.outerHTML), /SECRET/);
    await shot(t, reader, "out-of-date", "When the shop does not answer, the last rows stay and the toolbar says they are out of date.");
    t.connector.outputs.set(connectedAccountId, { orders: ORDERS });

    await frame.getByRole("link", { name: "Open the shop" }).click();
    const question = reader.getByRole("alertdialog");
    await question.getByText("https://shop.example/admin/orders?view=week").waitFor();
    await shot(t, reader, "open-link", "A link on a page with live data opens only after the viewer sees the whole address.");
    await question.getByRole("button", { name: "Cancel" }).click();

    // The downloaded file keeps the rows and its links to its own parts.
    const copy = await t.page(author), saved = join(t.stack.logDir, "..", "orders.html");
    writeFileSync(saved, await (await reader.request.get(`${web.url}/api/docs/${doc.id}/file`)).text());
    await copy.goto(pathToFileURL(saved).href);
    for (const page of [reader, copy]) {
      const body = page.frameLocator("iframe");
      await body.getByRole("link", { name: "Notes" }).click();
      await t.waitFor(() => body.locator("#notes").evaluate((node) => node.getBoundingClientRect().top < innerHeight), { message: "the notes in view" });
      await body.getByText("Ana Souza").waitFor();
    }

    // Making it public names the fields and shows some of the rows.
    await age(t, doc.id, 1);
    await reader.reload();
    await shows(4);
    await reader.getByRole("button", { name: "Share", exact: true }).click();
    const dialog = reader.getByRole("dialog");
    await dialog.getByRole("radio", { name: "Public link" }).check();
    await dialog.getByRole("button", { name: "Enable public sharing" }).click();
    await dialog.getByRole("cell", { name: "Ana Souza" }).waitFor();
    t.assert.equal(await dialog.locator("tbody tr").count(), 3);
    t.assert.equal((await t.query("SELECT visibility FROM doc WHERE id = $1", [doc.id]))[0].visibility, "team");
    await shot(t, reader, "share-review", "Before a site becomes public, the dialog shows the fields and some of the rows people will see.");
    await dialog.getByRole("button", { name: "Share live data" }).click();
    await dialog.getByText("Sharing saved.").waitFor();
    const visitor = await t.page(null);
    await visitor.clock.install();
    await visitor.goto(address);
    await visitor.frameLocator("iframe").getByText("Ana Souza").waitFor();
    await dialog.getByRole("radio", { name: /team/i }).first().check();
    await dialog.getByRole("button", { name: "Disable public sharing" }).click();
    await dialog.getByRole("button", { name: "Confirm disable" }).click();
    await dialog.getByRole("button", { name: "Done" }).click();
    for (const path of [`/api/docs/${doc.id}/data`, `/api/docs/${doc.id}/file`, `/p/${doc.id}/raw`]) t.assert.equal((await visitor.request.get(web.url + path)).status(), 404, path);
    await skip(visitor);
    await visitor.getByRole("heading", { name: "This doc can't be opened" }).waitFor();

    await reader.goto(web.url + "/pages");
    const card = reader.locator("article").filter({ hasText: "Orders" });
    await card.getByText("Site", { exact: true }).waitFor();
    await shot(t, reader, "list", "Docs marks pages with live data as sites.");
    await phone.goto(web.url + "/pages");
    await phone.locator("article").getByText("Site", { exact: true }).waitFor();
    await shot(t, phone, "list-phone", "The same list on a 375 px phone.");

    // Without its data the page is a Doc again. The old version keeps its layout, and restoring it asks first.
    await say("Replace it with the final numbers #e2e plain");
    await approve.click({ timeout: 60_000 });
    await chat.getByText("The page now has the final numbers.").waitFor({ timeout: 60_000 });
    await reader.goto(address + "?version=1");
    await reader.getByText("Live data shows only in the latest version.").waitFor();
    await frame.getByText("Live data is not available right now, so this page is incomplete.").waitFor();
    await shot(t, reader, "earlier-version", "An earlier version shows its layout and says that live data is only in the latest one.");
    await reader.getByRole("button", { name: "Restore this version" }).click();
    const restore = () => reader.getByRole("dialog").getByRole("button", { name: "Restore", exact: true }).or(reader.getByRole("alertdialog").getByRole("button", { name: "Restore", exact: true })).click();
    await restore();
    await reader.getByRole("columnheader", { name: "customer.name" }).waitFor();
    await shot(t, reader, "restore-review", "Restoring a version with live data names the account and fields again.");
    await restore();
    await t.waitFor(async () => (await t.query('SELECT max(number)::int AS n FROM doc_version WHERE "docId" = $1', [doc.id]))[0].n === 3, { message: "version 3" });
    await reader.goto(address);
    await shows(4);

    // The account is deleted while the page is open, and then the page is opened again.
    await t.api(admin, `/api/orgs/${team.id}/connectors/e2e_shop/accounts/${connectionId}`, { method: "DELETE" });
    t.assert.equal((await t.query('SELECT 1 FROM doc_version_source WHERE "connectionId" = $1', [connectionId])).length, 0);
    const gone = async () => {
      await status.filter({ hasText: "Live data unavailable" }).waitFor();
      await frame.getByText("Live data is not available right now, so this page is incomplete.").waitFor();
      t.assert.deepEqual(JSON.parse(await frame.locator("body").getAttribute("data-view")), { count: 0, updatedAt: null, stale: true });
    };
    await skip();
    await gone();
    await reader.reload();
    await gone();
    await shot(t, reader, "account-deleted", "After the shop account is deleted, the page and the toolbar say that live data is unavailable.");
    await phone.goto(address);
    await phone.getByRole("status").filter({ hasText: "Live data unavailable" }).waitFor();
    await shot(t, phone, "account-deleted-phone", "The same page on a 375 px phone.");
    for (const page of [chat, reader, phone, visitor]) t.assert.deepEqual(unexpected(page), []);
  } finally {
    gateway.close();
    await web?.stop();
  }
}, { timeout: 420_000 });

/** Publishes with the agent's own function. No approval step: the page itself is the attacker here. */
function publishHostile(t, organizationId, userId, connectionId, html) {
  const { DATABASE_URL, WAKA_LOCAL_BLOB_DIR } = t.stack.env;
  return JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "-e", `
    const { db, docDataConfirmation, publishDoc, LocalDirBlobStore } = require("@waka/db");
    const { actor, connectionId, html } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    (async () => {
      const { id: memberId } = await db.query.member.findFirst({ where: actor }), source = Buffer.from(html);
      const data = [{ name: "orders", memberId, connectionId, customApiId: null, mcpServerId: null, operation: "e2e_shop.list_orders", input: {}, selection: { rows: "orders", fields: ["secret", "route"] }, refreshMinutes: 60 }];
      const { doc } = await publishDoc({ actor, blobs: new LocalDirBlobStore(process.env.WAKA_LOCAL_BLOB_DIR), title: "Probe", source, bytes: source, assets: [], sourceFormat: "html", data, confirmData: await docDataConfirmation(null, data, "team", []) });
      console.log(JSON.stringify(doc.id));
    })().finally(() => db.$client.end());
  `], {
    cwd: new URL("../../../apps/web/", import.meta.url), env: { PATH: process.env.PATH, DATABASE_URL, WAKA_LOCAL_BLOB_DIR },
    input: JSON.stringify({ actor: { organizationId, userId }, connectionId, html }), encoding: "utf8",
  }));
}

test("a hostile page with live data cannot send anything out", async (t) => {
  const owner = await t.user("Sam Rivera"), team = await t.team(owner, "Northwind");
  const { connectionId } = await connect(t, owner, team, "Main shop");
  const canary = await startCanary();
  // Pages outside Waka: the attack without any protection, and a downloaded file opened from disk.
  const pages = new Map(), outside = createServer((req, res) => res.writeHead(200, { "content-type": "text/html" }).end(pages.get(req.url) ?? "")).listen(0, "127.0.0.1");
  await once(outside, "listening");
  const outsideUrl = (path, html) => { pages.set(path, html); return `http://127.0.0.1:${outside.address().port}${path}`; };
  const nothing = (where) => t.assert.deepEqual({ where, hits: canary.hits, ...canary.state }, { where, hits: [], connections: 0, packets: 0 });
  const secret = "s3cret-row", main = (page) => page.evaluate(() => window.exfiltration);
  // Headless browsers skip some early loads, so a silent canary is not enough: the page must never hold an element that can start one.
  const holdsNothing = async (page) => t.assert.deepEqual(await page.frameLocator("iframe").locator("html[data-done]").evaluate(() => window.elements), []);
  const framed = async (page) => { const body = page.frameLocator("iframe").locator("html[data-done]"); await body.waitFor({ timeout: 60_000, state: "attached" }); return body.evaluate(() => window.exfiltration); };
  try {
    const docId = publishHostile(t, team.id, owner.userId, connectionId, exfiltrationPage(canary));
    const fill = (route) => t.query(`UPDATE doc_version_source SET data = $1, "fetchedAt" = now(), "nextAttemptAt" = now() + interval '1 hour' WHERE "connectionId" = $2`, [JSON.stringify([{ secret, route }]), connectionId]);

    // The attack works: without the protections most routes reach the canary.
    const open = await t.page(owner);
    await open.goto(outsideUrl("/control", exfiltrationPage(canary)));
    await open.locator("html[data-done]").waitFor({ timeout: 60_000, state: "attached" });
    await t.waitFor(() => canary.state.packets > 0, { message: "WebRTC packets from the unprotected page" });
    const routes = (await main(open)).length, held = await open.evaluate(() => window.elements);
    for (const route of ["prerender", "preconnect", "iframe", "object", "embed", "prerender-element-ns", "prerender-create-document", "prerender-custom-element", "prerender-template", "prerender-shadow", "prerender-parser", "prerender-xml-parser", "prerender-xml-entity", "webrtc-template"]) {
      t.assert.ok(held.includes(route), `${route} in the unprotected page`);
    }
    for (const route of ["fetch", "image", "css", "script", "prefetch", "iframe-srcdoc", "popup", "link-blank", "form-blank", "beacon", "websocket"]) {
      await t.waitFor(() => canary.hits.includes(route), { message: `${route} from the unprotected page` });
    }
    await open.context().close();
    const control = await t.page(owner);
    await control.goto(outsideUrl("/control-location", exfiltrationPage(canary, "location")));
    await t.waitFor(() => canary.hits.includes("location"), { message: "navigation of the unprotected page" });
    await control.context().close();
    await new Promise((resolve) => setTimeout(resolve, 1000));
    canary.reset();

    await fill();
    const page = await t.page(owner, { viewport: { width: 1280, height: 860 } });
    // Looking into a page counts as a click in Chromium, so this waits for the page to say it is done.
    const done = page.waitForEvent("console", { predicate: (message) => message.text() === "every route tried", timeout: 60_000 });
    await page.goto("/p/" + docId);
    await done;
    await page.waitForTimeout(2000);
    nothing("reader");
    t.assert.equal(await page.getByRole("alertdialog").count(), 0, "a script cannot ask the viewer to open a link");
    t.assert.equal((await framed(page)).length, routes, "every route ran inside the reader");
    await holdsNothing(page);
    t.assert.equal(page.context().pages().length, 1);
    await shot(t, page, "hostile-page", `A hostile page tried ${routes} ways to send a row out of the reader. The canary server received nothing.`);

    const file = await (await page.request.get(`${t.base}/api/docs/${docId}/file`)).text();
    t.assert.ok(file.includes(secret));
    await page.goto(outsideUrl("/file", file));
    t.assert.equal((await framed(page)).length, routes, "every route ran inside the downloaded file");
    await holdsNothing(page);
    await page.waitForTimeout(2000);
    nothing("downloaded file");
    await fill();
    const pdf = await page.request.get(`${t.base}/api/docs/${docId}/pdf`);
    t.assert.equal(pdf.status(), 200);
    nothing("PDF");

    // Routes that replace the page need a page load each.
    for (const route of LEAVING_ROUTES) {
      await fill(route);
      const downloaded = await (await page.request.get(`${t.base}/api/docs/${docId}/file`)).text();
      const copy = await page.context().newPage();
      await Promise.all([page.goto("/p/" + docId), copy.goto(outsideUrl("/file-" + route, downloaded))]);
      await page.locator("iframe").waitFor();
      await page.waitForTimeout(700);
      nothing(route);
      t.assert.equal(page.url(), `${t.base}/p/${docId}`);
      await copy.close();
    }
    await page.waitForTimeout(1000);
    nothing("page replacements");
  } finally {
    canary.close();
    outside.closeAllConnections();
    outside.close();
  }
}, { timeout: 240_000 });
