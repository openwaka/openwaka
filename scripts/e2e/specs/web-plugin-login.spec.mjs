import { execFileSync } from "node:child_process";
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
  const admin = await t.user("Robin"), team = await t.team(admin, "Warehouse"), member = await t.member(admin, team, "Lee");
  const initialCalls = t.mcp.calls.length;
  const web = await t.stack.startWeb("plugin-login", { WAKA_FLAG_PLUGIN_PREVIEW: team.id, WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: team.id });
  try {
    const id = await install(t, web, admin, team);
    const url = web.url + "/connector?plugin=" + id;
    const page = await t.page(admin);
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
    await allow.click();
    await dialog.waitFor({ state: "hidden" });
    await button(orders, "Turn off service").waitFor();
    const bound = await saved();
    t.assert.equal(bound.enabled, true);
    t.assert.equal(bound.external, false);
    await button(orders, "Choose tools").click();
    await dialog.getByLabel("cancel_order").waitFor();
    t.assert.equal(await dialog.getByLabel("cancel_order").inputValue(), "ask");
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
    await button(orders, "Turn off service").click();
    await button(dialog, "Turn off service").click();
    await button(orders, "Change account").waitFor();
    t.assert.equal((await saved()).enabled, false);
    t.assert.equal(t.mcp.calls.length, initialCalls);
    await page.close();
    await other.close();
  } finally { await web.stop(); }
});
