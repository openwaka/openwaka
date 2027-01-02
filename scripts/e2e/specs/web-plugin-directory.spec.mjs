import { visitorPage } from "../analytics-page.mjs";
import { test } from "../harness.mjs";

const tab = (page, name) => page.getByRole("tab", { name });
const button = (page, name) => page.getByRole("button", { name, exact: true });
const fits = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

test("plugin directory: added accounts and custom connections, no results and first connection", async t => {
  const admin = await t.user("Shop Admin"), team = await t.team(admin, "Corner Coffee");
  const page = await visitorPage(t, admin);
  await page.goto("/connector?tab=connected");
  await tab(page, /^Connected/).waitFor({ timeout: 60_000 });
  t.assert.equal(await page.title(), "Integrations · Setall");
  const web = await t.stack.startWeb("web-skills", { WAKA_FLAG_PLUGIN_PREVIEW: team.id });
  try {
    const counts = active => ({ active, expired: 0, reconnecting: 0 });
    let configured = true;
    await page.route("**/api/orgs/*/connectors", async route => {
      const zero = counts(0);
      const services = ["Gmail", "Shopify"].map(name => ({
        service: name.toLowerCase(), displayName: name, iconUrl: null, description: "Connect " + name, searchAliases: [],
        categoryIds: ["productivity"], accounts: configured && name === "Gmail"
          ? { ...counts(3), team: counts(1), personal: counts(1), shared: counts(1), expired: 1 } : zero,
      }));
      await route.fulfill({ json: { runtime: "ready", canManage: true, categories: [{ id: "productivity", displayName: "Productivity", count: 2 }], services } });
    });
    await page.route("**/api/orgs/*/integrations?part=services", route => route.fulfill({ json: { accounts: [], unavailable: [] } }));
    await page.route(/\/api\/orgs\/[^/]+\/integrations(\?part=local)?$/, async route => {
      const accounts = [{ source: "aisa_data", targetId: "aisa", label: "AIsa", status: "active" }];
      if (configured) for (const source of ["custom_api", "mcp"]) accounts.push({ source, label: "Inventory", targetId: "stock", status: "disabled", scope: "team" });
      await route.fulfill({ json: { accounts, unavailable: [], canManage: true, pluginPreview: true } });
    });
    const stock = { id: "stock", name: "Inventory", enabled: false, scope: "team", canManage: false };
    const api = { ...stock, baseUrl: "https://api.example.org", allowedMethods: ["GET"], connected: false };
    const server = { ...stock, url: "https://mcp.example.org", icons: [], pausedByAdmin: true, auth: { type: "none", headerNames: [] } };
    await page.route("**/api/orgs/*/*/stock/tools", route => route.fulfill({ json: { tools: [], canManage: false } }));
    await page.route("**/api/orgs/*/custom-apis", route => route.fulfill({ json: { apis: configured ? [api] : [] } }));
    await page.route("**/api/orgs/*/custom-apis/stock", route => route.fulfill({ json: { api, canManage: false } }));
    await page.route("**/api/orgs/*/mcp-servers", route => route.fulfill({ json: { servers: configured ? [server] : [] } }));
    await page.goto(web.url + "/connector?tab=connected");
    await page.getByText("Inventory", { exact: true }).first().waitFor({ timeout: 60_000 });
    const main = page.getByRole("heading", { name: "Plugins", exact: true });
    t.assert.equal(await main.count(), 1);
    await t.waitFor(async () => (await page.title()) === "Plugins · Setall", { message: "page title follows team" });
    await page.getByRole("link", { name: "Plugins", exact: true }).first().waitFor();
    await tab(page, /^Added/).getByText("4", { exact: true }).waitFor();
    const gmail = page.locator('a[href="/connector/gmail"]');
    await gmail.getByText("1 Team · 1 Shared · 1 Private").waitFor();
    await gmail.getByText("Sign-in expired").waitFor();
    t.assert.equal(await page.getByText("Inventory", { exact: true }).count(), 2);
    for (const kind of ["mcp", "api"]) await page.locator('a[href="/connector/' + kind + '/stock"]').waitFor();
    await tab(page, /^Custom/).getByText("2", { exact: true }).waitFor();
    await tab(page, /^All/).click();
    t.assert.equal(await page.locator('a[href="/connector/gmail"]').count(), 1);
    t.assert.equal(await page.locator('a[href="/connector/shopify"]').count(), 1);
    t.assert.ok(await fits(page));
    await t.screenshot(page, "directory", { caption: "Two distinct connections named Inventory and all three Gmail account scopes remain visible. The built-in service needs no sign-in." });
    for (const kind of ["mcp", "api"]) {
      await page.getByRole("region", { name: /^Added/ }).locator('a[href="/connector/' + kind + '/stock"]').click();
      await page.getByRole("heading", { name: /Inventory/ }).first().waitFor();
      await page.locator('nav a[href="/connector?tab=mcp"]').click();
      await page.locator('a[href="/connector/' + kind + '/stock"]').waitFor();
      t.assert.equal(await tab(page, /^Custom/).getAttribute("aria-selected"), "true");
      await tab(page, /^All/).click();
    }
    await page.goto(web.url + "/connector?category=productivity&sort=name&q=shop");
    await page.locator('a[href="/connector/shopify"]').waitFor();
    t.assert.equal(await gmail.count(), 0);
    await page.getByRole("group", { name: "Categories" }).getByRole("button", { name: /^All/ }).click();
    const search = page.getByPlaceholder("Search plugins");
    await search.fill("absent inventory");
    await page.getByText("No results for “absent inventory”").waitFor();
    const empty = page.locator("[data-slot=empty-state]");
    await button(empty, "API").waitFor();
    await button(empty, "MCP server").waitFor();
    await button(empty, "Install from GitHub or ZIP").click();
    await page.getByRole("dialog").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 390, height: 844 });
    t.assert.ok(await fits(page));
    await t.screenshot(page, "empty", { caption: "An administrator can install a plugin or add a connection right from an empty search." });
    configured = false;
    await page.goto(web.url + "/connector");
    await page.getByText("Connect your first app").waitFor({ timeout: 30_000 });
    await page.getByRole("link", { name: "Connect Gmail", exact: true }).waitFor();
    await page.getByRole("link", { name: "Connect Shopify", exact: true }).waitFor();
    t.assert.ok(await fits(page));
    await t.screenshot(page, "first", { caption: "A new team can connect an app and still browse the rest of the directory on a phone." });
    const opens = () => t.posthog.events.filter(e => e.event === "waka_catalog_item_opened" && e.properties.org_id === team.id);
    await t.waitFor(() => ["custom_api", "custom_mcp"].every(kind => opens().some(e => e.properties.catalog === kind)), { message: "both custom entry points" });
    t.assert.doesNotMatch(JSON.stringify(opens()), /example\.org|Inventory|stock|absent inventory/);
    t.assert.deepEqual(page.errors, []);

    await t.query('UPDATE organization SET "allowMemberCustomTools" = false WHERE id = $1', [team.id]);
    const member = await visitorPage(t, await t.member(admin, team, "Shop Member"), { viewport: { width: 390, height: 844 } });
    await member.goto(web.url + "/connector?q=no-such-package");
    await member.getByText("No results for “no-such-package”").waitFor();
    await tab(member, /^Custom/).getByText("0", { exact: true }).waitFor();
    for (const label of ["Add plugin", "Add custom", "Install from GitHub or ZIP", "MCP server", "API"]) {
      t.assert.equal(await button(member, label).count(), 0, label);
    }
    t.assert.ok(await fits(member));
    await t.screenshot(member, "member", { caption: "When personal connections are disabled, members can clear their search but see no setup or installation actions." });
    t.assert.deepEqual(member.errors, []);
  } finally {
    await web.stop();
  }
}, { timeout: 160_000 });
