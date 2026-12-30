import { visitorPage } from "../analytics-page.mjs";
import { test } from "../harness.mjs";
import { zipFiles } from "../fake-github.mjs";

const commit = "ef".repeat(20);
const catalog = (name) => ({
  ".claude-plugin/plugin.json": JSON.stringify({ name, version: "1.4", author: { name: "Inventory Labs" } }),
  ".mcp.json": JSON.stringify({ mcpServers: { inventory: { type: "http", url: "https://catalog.example.test/mcp" }, local: { command: "stock" } } }),
  "skills/stock/SKILL.md": "---\nname: stock\ndescription: Check today's inventory.\n---\nCheck stock.",
  "scripts/inventory.py": "print('sample')",
});
const button = (page, name) => page.getByRole("button", { name, exact: true });
const menu = page => page.getByRole("menuitem", { name: "Install from GitHub or ZIP" });
const upload = (dialog, files) => dialog.locator('input[type="file"]').setInputFiles({
  name: "inventory.zip", mimeType: "application/zip", buffer: zipFiles(Object.entries(files).map(([path, data]) => ({ path, data }))),
});

test("plugins: opt in, review one ZIP, choose a pinned package and uninstall without affecting the rest", async t => {
  const admin = await t.user("Shop Admin"), team = await t.team(admin, "Inventory"), member = await t.member(admin, team, "Shop Member");
  const page = await visitorPage(t, admin);
  await page.goto("/connector?plugin=unavailable");
  await button(page, "Add Custom").click({ timeout: 60_000 });
  await page.getByRole("menuitem", { name: "API", exact: true }).waitFor();
  await page.getByRole("menuitem", { name: "MCP Server", exact: true }).waitFor();
  t.assert.equal(await menu(page).count(), 0);
  t.assert.equal((await fetch(t.base + "/api/orgs/" + team.id + "/plugins/catalog", { headers: { cookie: admin.cookie } })).status, 404);
  await page.keyboard.press("Escape");
  const web = await t.stack.startWeb("web-skills", { WAKA_FLAG_PLUGIN_PREVIEW: team.id });
  try {
    const url = web.url + "/api/orgs/" + team.id + "/plugins";
    const list = async () => (await (await fetch(url, { headers: { cookie: admin.cookie } })).json()).plugins;
    const other = await visitorPage(t, member, { viewport: { width: 390, height: 844 } });
    await other.addInitScript(() => localStorage.setItem("__ph_opt_in_out_phc_e2e", "0"));
    const open = async () => {
      await button(page, "Add Custom").click({ timeout: 60_000 });
      await menu(page).click({ timeout: 15_000 });
    };
    const dialog = page.getByRole("dialog");
    await page.goto(web.url + "/connector");
    await page.getByRole("heading", { name: "Integrations" }).first().waitFor({ timeout: 60_000 });
    await open();
    await t.screenshot(page, "add-plugin", { caption: "Administrators can start from a public GitHub URL or a local ZIP." });
    await upload(dialog, { "SKILL.md": catalog("stock")["skills/stock/SKILL.md"] });
    await dialog.getByRole("link", { name: "Open Skills" }).waitFor();
    await button(dialog, "Back").click();
    await upload(dialog, catalog("inventory"));
    await dialog.getByText("catalog.example.test", { exact: true }).waitFor();
    await dialog.getByText("Inventory Labs", { exact: true }).waitFor();
    t.assert.equal(await dialog.getByText(/inventory\.py|SKILL\.md/).count(), 0);
    t.assert.deepEqual(await list(), []);
    await t.screenshot(page, "package-preview", { caption: "Review skills, service domains and skipped items before installing. No accounts are connected." });
    await button(dialog, "Install").click();
    await dialog.waitFor({ state: "hidden" });
    const [{ id }] = await list();
    await page.getByRole("link", { name: /inventory.*1 skill/i }).first().waitFor();
    await t.screenshot(page, "catalog", { caption: "Installed plugins appear in Integrations without refreshing." });
    await page.getByRole("link", { name: /inventory.*1 skill/i }).first().click();
    await button(page, "Uninstall").waitFor();
    const opened = await t.waitFor(() => t.posthog.events.find(e => e.event === "waka_catalog_item_opened"
      && e.properties.catalog === "plugins" && e.properties.org_id === team.id), { message: "plugin rank" });
    t.assert.equal(opened.properties.$groups.team, team.id);
    t.assert.equal(opened.properties.rank_band, "first");
    t.assert.doesNotMatch(JSON.stringify(opened), /inventory|catalog\.example|SKILL\.md/);
    await t.screenshot(page, "installed", { caption: "The team admin can inspect the installed plugin and its service declarations." });
    await button(page, "Turn off").click();
    await button(dialog, "Cancel").click();
    t.assert.equal((await list())[0].enabled, true);
    for (const [action, enabled] of [["Turn off", false], ["Turn on", true]]) {
      await button(page, action).click();
      await dialog.getByRole("heading", { name: /inventory.*team/i }).waitFor();
      if (!enabled) await t.screenshot(page, "pause", { caption: "Turning a plugin off for the team leaves it installed." });
      await button(dialog, action).click();
      await dialog.waitFor({ state: "hidden" });
      await button(page, enabled ? "Turn off" : "Turn on").waitFor();
      t.assert.equal((await list())[0].enabled, enabled);
    }
    await other.goto(page.url());
    await other.getByText("Check today's inventory.", { exact: true }).waitFor({ timeout: 60_000 });
    t.assert.equal(await button(other, "Uninstall").count(), 0);
    t.assert.equal(await button(other, "Turn off").count(), 0);
    t.assert.equal(await other.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await t.screenshot(other, "member-mobile", { fullPage: false, caption: "A member can read plugin details on a phone without admin controls." });
    await other.goto(web.url + "/connector");
    await other.getByRole("link", { name: /inventory.*1 skill/i }).first().waitFor();
    t.assert.equal(await button(other, "Add Custom").count(), 0);
    await other.getByRole("link", { name: /inventory.*1 skill/i }).first().click();
    await other.getByText("Check today's inventory.", { exact: true }).waitFor();
    await t.team(member, "Different studio");
    await other.reload();
    await other.getByRole("heading", { name: "Integrations" }).first().waitFor();
    t.assert.equal(await other.getByText("Check today's inventory.", { exact: true }).count(), 0);
    await button(other, "Add Custom").click();
    await other.getByRole("menuitem", { name: "API", exact: true }).waitFor();
    t.assert.equal(await menu(other).count(), 0);
    const repo = "inventory/catalog";
    const files = { "broken/plugin.json": JSON.stringify({ $schema: "https://agent-plugins.org/schemas/9.0.0/plugin.schema.json" }) };
    for (const name of ["shipping", "report"]) for (const [path, data] of Object.entries(catalog(name))) files[name + "/" + path] = data;
    t.github.revision(repo, "HEAD", commit, files);
    await page.goto(web.url + "/connector");
    await open();
    await dialog.getByRole("textbox").fill("https://github.com/" + repo);
    await button(dialog, "Preview").click();
    await dialog.getByRole("checkbox", { name: "shipping" }).check();
    await dialog.getByText(/unsupported.*schema/i).waitFor();
    await t.screenshot(page, "pick-plugin", { caption: "Select one plugin from a repository. An invalid neighbor cannot be selected." });
    t.github.revision(repo, "HEAD", "a".repeat(40), {});
    await button(dialog, "Install selected").click();
    await dialog.waitFor({ state: "hidden" });
    t.assert.deepEqual((await list()).map(p => [p.name, p.commit]), [["inventory", undefined], ["shipping", commit]]);
    await page.goto(web.url + "/connector?plugin=" + id);
    await button(page, "Uninstall").click();
    await t.screenshot(page, "uninstall", { caption: "Review which skills will leave the team before removing a plugin." });
    await button(dialog, "Uninstall").click();
    await dialog.waitFor({ state: "hidden" });
    t.assert.deepEqual((await list()).map(p => p.name), ["shipping"]);
    await page.getByRole("link", { name: /shipping.*1 skill/i }).waitFor();
    t.assert.equal(await page.getByRole("link", { name: /inventory.*1 skill/i }).count(), 0);
    const changes = () => t.posthog.events.filter(e => e.event === "waka_plugin_changed" && e.properties.org_id === team.id);
    await t.waitFor(() => changes().length === 5, { message: "two installs, two state changes and one uninstall" });
    t.assert.deepEqual(changes().map(e => e.properties.action).sort(), ["disable", "enable", "install", "install", "uninstall"]);
    t.assert.doesNotMatch(JSON.stringify(changes()), /inventory|catalog\.example|SKILL\.md|shipping/);
    t.assert.equal(t.posthog.events.filter(e => e.event === "waka_catalog_item_opened" && e.properties.catalog === "plugins").length, 1);
    t.assert.deepEqual(page.errors, []);
    t.assert.deepEqual(other.errors, []);
  } finally {
    await web.stop();
  }
}, { timeout: 300_000 });
