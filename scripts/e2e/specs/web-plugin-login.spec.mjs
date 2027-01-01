import { execFileSync } from "node:child_process";
import { visitorPage } from "../analytics-page.mjs";
import { startGateway } from "../fake-gateway.mjs";
import { test } from "../harness.mjs";
import { zipFiles } from "../fake-github.mjs";
import { FAKE_MCP_TOKEN } from "../fake-mcp.mjs";

const button = (root, name) => root.getByRole("button", { name, exact: true });

// Exercise the real installer first. Point just this disposable team's records at the harness providers.
async function install(t, web, admin, team) {
  const form = new FormData();
  form.set("zip", new Blob([zipFiles([
    { path: ".claude-plugin/plugin.json", data: JSON.stringify({ name: "warehouse", version: "1.0.0" }) },
    { path: ".mcp.json", data: JSON.stringify({ mcpServers: {
      Orders: { type: "http", url: "https://orders.example.org/mcp" },
      Shipping: { type: "http", url: "https://shipping.example.org/mcp" },
    } }) },
    { path: "skills/stock/SKILL.md", data: "---\nname: stock\ndescription: Check stock.\n---\nCheck stock." },
  ])]), "warehouse.zip");
  const base = web.url + "/api/orgs/" + team.id + "/plugins";
  const send = path => fetch(base + path, { method: "POST", body: form, headers: { cookie: admin.cookie } });
  const { plugins: [item] } = await (await send("/preview")).json();
  form.set("directory", item.directory ?? "");
  form.set("fingerprint", item.fingerprint);
  const result = await send("");
  t.assert.equal(result.status, 201);
  const { plugin: { id } } = await result.json();
  execFileSync(process.execPath, ["--import", "tsx", "-e", `
    const { LocalDirBlobStore } = require("@waka/db");
    const { id, team, domain } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    (async () => {
      const objects = new LocalDirBlobStore(process.env.WAKA_LOCAL_BLOB_DIR).objects();
      const key = team + "/meta/plugins.json";
      const data = await objects.get(key);
      const items = JSON.parse(Buffer.from(data.bytes).toString());
      for (const c of items.find(p => p.id === id).connections) c.domain = domain;
      await objects.put(key, Buffer.from(JSON.stringify(items)), { ifMatch: data.meta.etag });
    })();
  `], { cwd: new URL("../../../apps/web/", import.meta.url),
    env: { PATH: process.env.PATH, WAKA_LOCAL_BLOB_DIR: t.stack.env.WAKA_LOCAL_BLOB_DIR },
    input: JSON.stringify({ id, team: team.id, domain: new URL(t.mcp.url).host }) });
  for (const [name, url] of [["Orders", t.mcp.oauthUrl], ["Shipping", t.mcp.url]]) {
    await t.query('UPDATE mcp_server SET url=$1 WHERE "organizationId"=$2 AND "pluginInstallationId"=$3 AND "pluginServerName"=$4',
      [url, team.id, id, name]);
  }
  return id;
}

test("plugin login: consent, tool approval, sharing and a separate token on mobile", async t => {
  const admin = await t.user("Ada Reed"), team = await t.team(admin, "Warehouse"), member = await t.member(admin, team, "Lee");
  const initialCalls = t.mcp.calls.length;
  const gateway = await startGateway({});
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("plugin-login", {
      ...stackEnv, ...gateway.env, WAKA_FLAG_PLUGIN_PREVIEW: team.id, WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: team.id,
    }, { cleanEnv: true });
    const id = await install(t, web, admin, team);
    const url = web.url + "/connector?plugin=" + id;
    const page = await visitorPage(t, admin);
    await page.goto(url);
    const row = (root, name) => root.getByRole("listitem").filter({ has: root.getByText(name, { exact: true }) });
    const orders = row(page, "Orders"), dialog = page.getByRole("dialog");
    const saved = async () => (await t.query(`SELECT id, enabled, "allowExternalChannels" AS external FROM mcp_server
      WHERE "organizationId"=$1 AND "pluginInstallationId"=$2 AND "pluginServerName"='Orders'`, [team.id, id]))[0];
    await button(orders, "Sign in now").click({ timeout: 60_000 });
    await t.screenshot(page, "team-login", { caption: "Check the service and team sharing before signing in." });
    await page.evaluate(() => { window.originalOpen = window.open; window.open = () => null; });
    try {
      await button(dialog, "Sign in now").click();
      await dialog.getByRole("alert").filter({ hasText: "blocked" }).waitFor();
      await t.screenshot(page, "popup-blocked", { caption: "A blocked sign-in window explains how to try again." });
    } finally { await page.evaluate(() => { window.open = window.originalOpen; delete window.originalOpen; }); }
    await dialog.getByRole("combobox").selectOption("registered");
    await dialog.getByText(web.url + "/api/mcp-oauth/callback").waitFor();
    await t.screenshot(page, "manual-registration", { caption: "Services with a registered app show the callback address and two fields." });
    await dialog.getByRole("combobox").selectOption("oauth");
    await button(dialog, "Sign in now").click();
    const allow = button(dialog, "Allow selected tools");
    await allow.waitFor({ timeout: 45_000 });
    await dialog.getByLabel("lookup_order").waitFor();
    t.assert.equal(await allow.isDisabled(), true);
    const reads = dialog.getByRole("region", { name: "Marked read-only" });
    const changes = dialog.getByRole("region", { name: "May delete or undo changes" });
    t.assert.equal(await reads.getByRole("combobox").count(), 2);
    t.assert.equal(await reads.getByLabel("lookup_order").inputValue(), "off");
    t.assert.equal(await changes.getByLabel("cancel_order").inputValue(), "off");
    await dialog.getByText(/Even read-only tools may incur charges/).waitFor();
    t.assert.equal((await saved()).enabled, false);
    t.assert.equal(await dialog.getByRole("checkbox").isChecked(), false);
    await dialog.getByLabel("lookup_order").selectOption("auto");
    await dialog.getByLabel("cancel_order").selectOption("ask");
    t.assert.equal(await dialog.getByLabel("order_photo").inputValue(), "off");
    t.assert.equal((await saved()).enabled, false, "selecting tools without saving leaves the service off");
    await t.screenshot(page, "tool-review", { caption: "Allow automatic lookups, ask before cancellation and leave photos and external access off." });
    const draft = "What can I do with the tools I just enabled?";
    const example = dialog.getByRole("link", { name: draft, exact: true });
    t.assert.equal(await example.count(), 0);
    await allow.click();
    await dialog.getByText("Orders is ready", { exact: true }).waitFor();
    await dialog.getByText(/External channels are off/).waitFor();
    t.assert.equal(await example.getAttribute("href"), "/chat?prompt=" + encodeURIComponent(draft));
    t.assert.equal(await dialog.getByRole("link", { name: "Try in chat" }).getAttribute("href"), "/chat");
    await t.screenshot(page, "service-ready", { caption: "The team can use the saved tools. External channels stay off. Close to return without starting a chat." });
    await button(dialog, "Back to plugin").click();
    await dialog.waitFor({ state: "hidden" });
    await button(orders, "Turn off service").waitFor();
    const bound = await saved();
    t.assert.equal(bound.enabled, true);
    t.assert.equal(bound.external, false);
    await button(orders, "Choose tools").click();
    await dialog.getByLabel("cancel_order").waitFor();
    t.assert.equal(await dialog.getByLabel("cancel_order").inputValue(), "ask");
    await dialog.getByLabel("order_photo").selectOption("ask");
    await allow.click();
    await button(dialog, "Back to plugin").click();
    const choose = async () => {
      await button(orders, "Choose tools").click();
      await dialog.getByLabel("lookup_order").waitFor();
    };
    const search = dialog.getByRole("searchbox", { name: "Search tools" });
    const modes = () => dialog.getByRole("combobox").evaluateAll(elements => Object.fromEntries(elements.map(el => [el.getAttribute("aria-label"), el.value])));
    const baseline = { lookup_order: "auto", cancel_order: "ask", order_photo: "ask", list_sites: "off", site_details: "off" };
    const extra = name => ({ name, description: "Warehouse location", inputSchema: { type: "object" } });
    t.mcp.oauth.extraTools.push(extra("list_sites"), extra("site_details"));
    await choose();
    const badges = dialog.getByText("New", { exact: true });
    t.assert.deepEqual(await modes(), baseline);
    t.assert.equal(await badges.count(), 2);
    await search.fill("nothing matches");
    await dialog.getByText("No tools found").waitFor();
    for (const name of ["Set to Ask (0)", "Set to Auto (0)", "Reset to Off (0)"]) t.assert.ok(await button(dialog, name).isDisabled());
    t.assert.equal(await badges.count(), 0);
    await search.fill(" WAREHOUSE ");
    await dialog.getByText(/Tools marked New/).waitFor();
    await t.screenshot(page, "new-tools", { caption: "The service added two tools. Both start off." });
    await button(dialog, "Cancel").click();
    const refreshes = t.mcp.oauth.refreshes;
    t.mcp.oauth.access.clear(); // The test service expires this access token.
    await choose();
    t.assert.equal(t.mcp.oauth.refreshes, refreshes + 1);
    await button(dialog, "Cancel").click();
    await choose();
    t.assert.equal(await badges.count(), 2);
    t.assert.deepEqual(await modes(), baseline);
    await search.fill(" WAREHOUSE ");
    await t.screenshot(page, "new-after-refresh", { caption: "Reopening after automatic sign-in renewal keeps both tools marked New and off." });
    await button(dialog, "Set to Ask (2)").click();
    await dialog.getByText(/Total tools available after saving.*· 5/).waitFor();
    t.assert.equal(await dialog.getByRole("checkbox").isChecked(), false);
    await t.screenshot(page, "filtered", { caption: "Two matching tools will ask. The other three keep their settings and all five count toward the total." });
    await search.fill("");
    const five = { ...baseline, list_sites: "ask", site_details: "ask" };
    t.assert.deepEqual(await modes(), five);
    await search.fill("site");
    await allow.click();
    await button(dialog, "Back to plugin").click();
    await choose();
    t.assert.equal(await badges.count(), 0);
    t.assert.deepEqual(await modes(), five);
    await search.fill("site");
    await button(dialog, "Set to Auto (2)").click();
    t.assert.deepEqual(await modes(), { list_sites: "auto", site_details: "auto" });
    await button(dialog, "Undo all tool edits").click();
    t.assert.deepEqual(await modes(), { list_sites: "ask", site_details: "ask" });
    await button(dialog, "Reset to Off (2)").click();
    await dialog.getByText(/Total tools available after saving.*· 3/).waitFor();
    await allow.click();
    await button(dialog, "Back to plugin").click();
    await choose();
    t.assert.deepEqual(await modes(), baseline);
    await button(dialog, "Reset to Off (5)").click();
    await button(dialog, "Review turning off the service").click();
    await dialog.getByText(/The account stays connected/).waitFor();
    t.assert.equal((await saved()).enabled, true);
    await button(dialog, "Cancel").click();
    await choose();
    t.assert.deepEqual(await modes(), baseline);
    // A changed service must not accept the user's stale draft or display a success message.
    await search.fill("site");
    await button(dialog, "Set to Ask (2)").click();
    t.mcp.oauth.extraTools.push(extra("new_site"));
    await allow.click();
    await dialog.getByRole("alert").filter({ hasText: "Close this window" }).waitFor();
    t.assert.equal(await allow.isDisabled(), true);
    t.assert.equal(await example.count(), 0);
    await button(dialog, "Cancel").click();
    await choose();
    t.assert.deepEqual(await modes(), { ...baseline, new_site: "off" });
    t.assert.equal(await badges.count(), 1);
    await dialog.getByRole("listitem").filter({ hasText: "new_site" }).getByText("New", { exact: true }).waitFor();
    await search.fill("site");
    await t.screenshot(page, "new-after-failed-save", { caption: "The list changed during the save. Only the new tool has a badge. The two previously turned off stay off." });
    await button(dialog, "Cancel").click();
    const phone = { viewport: { width: 390, height: 844 } };
    const other = await t.page(member, phone);
    await other.goto(url);
    await other.getByText("Service enabled", { exact: true }).waitFor({ timeout: 45_000 });
    t.assert.equal(await button(other, "Choose tools").count(), 0);
    t.assert.equal(await button(other, "Sign in now").count(), 0);
    const denied = await fetch(web.url + "/api/orgs/" + team.id + "/plugins/" + id + "/services/" + bound.id, {
      method: "POST", headers: { cookie: member.cookie, "content-type": "application/json" }, body: JSON.stringify({ action: "review" }),
    });
    t.assert.equal(denied.status, 403);
    await t.screenshot(other, "member-services", { fullPage: false, caption: "Members see status and skills without account or tool controls." });
    await page.setViewportSize(phone.viewport);
    await button(row(page, "Shipping"), "Sign in now").click();
    await dialog.getByRole("combobox").selectOption("bearer");
    await dialog.locator('input[type="password"]').fill("invalid-fixture");
    await button(dialog, "Choose tools").click();
    await dialog.getByRole("alert").filter({ hasText: "Check your details" }).waitFor();
    t.assert.equal(await dialog.locator('input[type="password"]').inputValue(), "");
    t.assert.equal((await saved()).enabled, true, "one failed login does not disable another service");
    await dialog.locator('input[type="password"]').fill(FAKE_MCP_TOKEN);
    await button(dialog, "Choose tools").click();
    await dialog.getByLabel("lookup_order").waitFor();
    t.assert.equal(await allow.isDisabled(), true);
    t.assert.equal(await dialog.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
    await changes.getByLabel("cancel_order").waitFor();
    t.assert.ok(await dialog.getByRole("combobox").evaluateAll(fields => fields.every(field => field.value === "off")));
    await t.screenshot(page, "phone-review", { fullPage: false, caption: "The second service has its own choices. All tools start off." });
    await button(dialog, "Cancel").click();
    await button(row(page, "Shipping"), "Change account").waitFor();
    await choose();
    await button(dialog, "Reset to Off (6)").click();
    await button(dialog, "Review turning off the service").click();
    await button(dialog, "Turn off service").click();
    const stopped = page.getByText("Turned off Orders for the team", { exact: true });
    await stopped.waitFor();
    await button(orders, "Change account").waitFor();
    t.assert.equal((await saved()).enabled, false);
    t.assert.equal(await example.count(), 0);

    await button(row(page, "Shipping"), "Choose tools").click();
    await dialog.getByLabel("lookup_order").selectOption("ask");
    await dialog.getByRole("checkbox").check();
    await allow.click();
    await dialog.getByText("Shipping is ready", { exact: true }).waitFor();
    await dialog.getByText(/including in permitted external channels/).waitFor();
    t.assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
    await stopped.waitFor({ state: "hidden" });
    await t.screenshot(page, "service-ready-phone", { fullPage: false, caption: "Only this service includes external channels. Choose a question to edit." });
    // The first visit starts its own introduction. The sample must stay unsent through that turn.
    await example.click();
    await page.waitForURL(url => url.pathname === "/chat", { timeout: 60_000 });
    const composer = page.locator("textarea").first();
    await t.waitFor(async () => (await composer.inputValue()) === draft, { message: "question is editable", timeout: 60_000 });
    // The composer reads the draft during render. The chat page removes the query parameter after mount.
    await page.waitForURL(url => url.pathname === "/chat" && !url.searchParams.has("prompt"), { timeout: 10_000 });
    await page.locator(".is-assistant").filter({ hasText: "Hi Ada" }).waitFor({ timeout: 60_000 });
    t.assert.equal(await page.locator(".is-user").count(), 0);
    await button(page, "Send").waitFor({ timeout: 60_000 });
    await button(page, "Stop").waitFor({ state: "hidden" });
    t.assert.equal(await composer.inputValue(), draft);
    await t.screenshot(page, "chat-draft", { fullPage: false, caption: "The question stays in the editor until the administrator sends it." });
    await composer.fill("Another question");
    t.assert.deepEqual(await t.query('SELECT id FROM message WHERE "organizationId" = $1 AND parts::text LIKE $2', [team.id, "%" + draft + "%"]), []);
    const clicks = () => t.posthog.events.filter(e => e.event === "waka_plugin_link_clicked" && e.properties.org_id === team.id);
    await t.waitFor(() => clicks().some(e => e.properties.destination === "chat_example"), { message: "draft link intent" });
    t.assert.doesNotMatch(JSON.stringify(clicks()), /what can I do|lookup_order|warehouse|shipping/i);
    t.assert.equal(t.mcp.calls.length, initialCalls);
    await page.close();
    await other.close();
  } finally {
    t.mcp.oauth.extraTools.length = 0;
    await gateway.stop();
    await web?.stop();
  }
});
