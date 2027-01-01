import { visitorPage } from "../analytics-page.mjs";
import { test } from "../harness.mjs";
import { zipFiles } from "../fake-github.mjs";

const commit = "ef".repeat(20);
const catalog = (name) => ({
  ".claude-plugin/plugin.json": JSON.stringify({ name, version: "1.4", author: { name: "Inventory Labs" } }),
  ".mcp.json": JSON.stringify({ mcpServers: { inventory: { type: "http", url: "https://catalog.example.test/mcp" }, local: { command: "stock" } } }),
  "skills/stock/SKILL.md": "---\nname: stock\ndescription: Check today's inventory.\n---\n" +
    "# Stock by warehouse\n\n1. Check the current quantity for each location.\n2. Flag products with fewer than **five units**.\n" +
    "3. Include the date and time of the last count.\n\n## Suggested reorder\n\nCompare stock with recent sales.\n\nCheck stock.",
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
  await button(page, "Add custom").click({ timeout: 60_000 });
  await page.getByRole("menuitem", { name: "API", exact: true }).waitFor();
  await page.getByRole("menuitem", { name: "MCP server", exact: true }).waitFor();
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
      await button(page, "Add plugin").click({ timeout: 60_000 });
      await menu(page).click({ timeout: 15_000 });
    };
    const dialog = page.getByRole("dialog");
    await page.goto(web.url + "/connector");
    await page.getByRole("heading", { name: "Plugins", exact: true }).first().waitFor({ timeout: 60_000 });
    await open();
    await t.screenshot(page, "add-plugin", { caption: "Administrators can start from a public GitHub URL or a local ZIP." });
    await upload(dialog, { "SKILL.md": catalog("stock")["skills/stock/SKILL.md"] });
    await button(dialog, "Add to Skills").waitFor();
    await button(dialog, "Back").click();
    const local = catalog("inventory");
    local["skills/stock/SKILL.md"] += "\n\n![sample](https://media.example.test/photo.png) [guide](https://media.example.test/guide)";
    const requests = [];
    await page.route("https://media.example.test/**", route => {
      requests.push(route.request().url());
      return route.abort();
    });
    await upload(dialog, local);
    await dialog.getByText("catalog.example.test", { exact: true }).waitFor();
    await dialog.getByText("Inventory Labs", { exact: true }).waitFor();
    t.assert.equal(await dialog.getByText(/inventory\.py|SKILL\.md/).count(), 0);
    t.assert.deepEqual(await list(), []);
    await t.screenshot(page, "package-preview", { caption: "Review skills, service domains and skipped items before installing. No accounts are connected." });
    const read = button(page, "Read skill stock");
    const skillReader = page.getByRole("dialog", { name: "stock", exact: true });
    await read.click();
    await skillReader.getByRole("heading", { name: "Stock by warehouse" }).waitFor();
    t.assert.equal(await skillReader.locator("a,img,textarea,input").count(), 0);
    await t.screenshot(page, "read-skill", { fullPage: false, caption: "Read the publisher's instructions without running the skill or opening any linked sites." });
    await skillReader.getByText("View the complete SKILL.md file").click();
    t.assert.equal(await skillReader.locator("details pre").textContent(), local["skills/stock/SKILL.md"]);
    await page.keyboard.press("Escape");
    await skillReader.waitFor({ state: "hidden" });
    t.assert.deepEqual(requests, []);
    t.assert.deepEqual(await list(), []);
    const reads = () => t.posthog.events.filter(e => e.event === "waka_catalog_item_opened"
      && e.properties.entry_point === "plugin_preview" && e.properties.org_id === team.id);
    await t.waitFor(() => reads().length === 1, { message: "skill opened before installation" });
    t.assert.equal(reads()[0].properties.catalog, "skills");
    t.assert.equal(reads()[0].properties.rank_band, "first");
    t.assert.doesNotMatch(JSON.stringify(reads()), /stock|inventory|media\.example|SKILL\.md/i);
    await button(dialog, "Install").click();
    const setup = page.getByRole("dialog", { name: "Installation complete" });
    await button(setup, "Sign in now").waitFor();
    const choices = () => t.posthog.events.filter(e => e.event === "waka_plugin_setup_choice" && e.properties.org_id === team.id);
    t.assert.equal(choices().length, 0);
    await setup.getByText("catalog.example.test", { exact: true }).waitFor();
    await t.screenshot(page, "after-install", { caption: "Only the newly installed plugin is shown. No account is connected yet." });
    await button(setup, "Sign in now").click();
    const login = page.getByRole("dialog", { name: "inventory", exact: true });
    await login.getByRole("combobox").waitFor();
    t.assert.equal(await page.locator('[data-slot="dialog-content"]').filter({ visible: true }).count(), 1);
    await t.screenshot(page, "setup-login", { caption: "Review the team and the service before deciding whether to continue." });
    await button(login, "Cancel").click();
    await button(setup, "Not now").click();
    await dialog.waitFor({ state: "hidden" });
    await t.waitFor(() => choices().length === 1, { message: "one decision per setup" });
    t.assert.equal(choices()[0].properties.action, "login");
    t.assert.doesNotMatch(JSON.stringify(choices()), /inventory|catalog\.example/i);
    const [{ id }] = await list();
    const services = () => t.query(`SELECT id, "pluginServerName", enabled, "allowExternalChannels", "ownerMemberId",
      "oauthCiphertext" IS NULL AND "headersCiphertext" IS NULL AS empty FROM mcp_server
      WHERE "organizationId" = $1 AND "pluginInstallationId" = $2`, [team.id, id]);
    const [service] = await services();
    t.assert.deepEqual(await services(), [{ id: service.id, pluginServerName: "inventory", enabled: false, allowExternalChannels: false,
      ownerMemberId: null, empty: true }]);
    await page.getByRole("link", { name: /inventory.*1 skill/i }).first().waitFor();
    await t.screenshot(page, "catalog", { caption: "Installed plugins appear under Added without refreshing." });
    await page.getByRole("link", { name: /inventory.*1 skill/i }).first().click();
    await button(page, "Uninstall").waitFor();
    await page.getByText("ZIP", { exact: true }).waitFor();
    await page.getByText("Local programs skipped (1)").waitFor();
    const opened = await t.waitFor(() => t.posthog.events.find(e => e.event === "waka_catalog_item_opened"
      && e.properties.catalog === "plugins" && e.properties.org_id === team.id), { message: "plugin rank" });
    t.assert.equal(opened.properties.$groups.team, team.id);
    t.assert.equal(opened.properties.rank_band, "first");
    t.assert.doesNotMatch(JSON.stringify(opened), /inventory|catalog\.example|SKILL\.md/);
    await page.getByText("Service off", { exact: true }).waitFor();
    await t.screenshot(page, "installed", { caption: "The team admin can inspect the installed plugin and its service declarations." });
    await button(page, "Turn off").click();
    await button(dialog, "Cancel").click();
    await dialog.waitFor({ state: "hidden" });
    t.assert.equal((await list())[0].enabled, true);
    for (const [action, enabled] of [["Turn off", false], ["Turn on", true]]) {
      await button(page, action).click();
      await dialog.getByRole("heading", { name: /inventory.*team/i }).waitFor();
      if (!enabled) await t.screenshot(page, "pause", { caption: "Turning a plugin off for the team leaves it installed." });
      await button(dialog, action).click();
      await dialog.waitFor({ state: "hidden" });
      await button(page, enabled ? "Turn off" : "Turn on").waitFor();
      await page.getByText(enabled ? "Service off" : "Plugin paused", { exact: true }).waitFor();
      t.assert.equal((await list())[0].enabled, enabled);
    }
    await button(page, "Compare ZIP").waitFor();
    await upload(page.locator("aside").filter({ has: button(page, "Compare ZIP") }), catalog("wrong"));
    await page.getByRole("alert").filter({ hasText: "Choose a valid ZIP for this plugin." }).waitFor({ timeout: 20000 });
    await upload(page.locator("aside").filter({ has: button(page, "Compare ZIP") }), { ...local, "scripts/inventory.py": "print('revised')" });
    await dialog.getByText("Contents changed").waitFor();
    await dialog.getByText("New or modified scripts (1). No scripts were run.").waitFor();
    await t.screenshot(page, "compare-zip", { caption: "Compare another ZIP without replacing or running anything. Even a script-only change is visible." });
    const installedFingerprint = (await list())[0].fingerprint;
    await button(dialog, "Not now").click();
    await dialog.waitFor({ state: "hidden" });
    t.assert.equal((await list())[0].fingerprint, installedFingerprint);
    await button(page, "Review changes").click();
    await button(dialog, "Approve and update").click();
    await dialog.waitFor({ state: "hidden" });
    const updated = (await list())[0];
    t.assert.notEqual(updated.fingerprint, installedFingerprint);
    t.assert.equal(updated.id, id);
    t.assert.deepEqual(await services(), [service]);
    t.assert.equal(updated.enabled, true);
    await t.screenshot(page, "updated-zip", { caption: "Confirming the reviewed ZIP keeps this installation and its switch." });
    await other.goto(page.url());
    await other.getByText("Check today's inventory.", { exact: true }).waitFor({ timeout: 60_000 });
    t.assert.equal(await button(other, "Uninstall").count(), 0);
    t.assert.equal(await button(other, "Compare ZIP").count(), 0);
    t.assert.equal(await button(other, "Turn off").count(), 0);
    t.assert.equal(await other.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await other.getByText("Service off", { exact: true }).waitFor();
    await t.screenshot(other, "member-mobile", { fullPage: false, caption: "A member can read plugin details on a phone without admin controls." });
    await other.goto(web.url + "/connector");
    await other.getByRole("link", { name: /inventory.*1 skill/i }).first().waitFor();
    // Members can add an API or a server for themselves, and never a plugin.
    await button(other, "Add custom").click();
    await other.getByRole("menuitem", { name: "API", exact: true }).waitFor();
    await other.getByRole("menuitem", { name: "MCP server", exact: true }).waitFor();
    t.assert.equal(await menu(other).count(), 0);
    await other.keyboard.press("Escape");
    await other.getByRole("link", { name: /inventory.*1 skill/i }).first().click();
    await other.getByText("Check today's inventory.", { exact: true }).waitFor();
    await t.team(member, "Different studio");
    await other.reload();
    await other.getByRole("heading", { name: "Integrations" }).first().waitFor();
    t.assert.equal(await other.getByText("Check today's inventory.", { exact: true }).count(), 0);
    await button(other, "Add custom").click();
    await other.getByRole("menuitem", { name: "API", exact: true }).waitFor();
    t.assert.equal(await menu(other).count(), 0);
    const repo = "inventory/catalog";
    const files = { "broken/plugin.json": JSON.stringify({ $schema: "https://agent-plugins.org/schemas/9.0.0/plugin.schema.json" }) };
    for (const name of ["shipping", "report"]) for (const [path, data] of Object.entries(catalog(name))) files[name + "/" + path] = data;
    files["shipping/plugin.json"] = JSON.stringify({
      $schema: "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json", name: "shipping", displayName: "Shipping desk",
      description: "Find today's shipments.", version: "2.4", author: { name: "Parcel Studio" },
      privacyPolicyUrl: "https://policies.example.org/privacy#data", termsOfServiceUrl: "https://policies.example.org/terms",
    });
    files["shipping/hooks.json"] = "{}";
    const requested = [];
    const servePolicy = route => {
      requested.push(route.request().url());
      return route.fulfill({ contentType: "text/html", body: "<main>Publisher policy</main>" });
    };
    await page.context().route("https://policies.example.org/**", servePolicy);
    t.github.revision(repo, "HEAD", commit, files);
    await page.goto(web.url + "/connector");
    await open();
    await dialog.getByRole("textbox").fill("https://github.com/" + repo);
    await button(dialog, "Preview").click();
    await dialog.getByRole("checkbox", { name: "Shipping desk" }).check();
    await dialog.getByText(/unsupported.*schema/i).waitFor();
    await t.screenshot(page, "pick-plugin", { caption: "Select one plugin from a repository. An invalid neighbor cannot be selected." });
    t.github.revision(repo, "HEAD", "a".repeat(40), {});
    const screen = page.viewportSize();
    await page.setViewportSize({ width: 390, height: 844 });
    const shippingChoice = dialog.locator("section").filter({ hasText: "Shipping desk" });
    await shippingChoice.getByText("See details").click();
    await button(shippingChoice, "Read skill stock").click();
    await skillReader.getByRole("heading", { name: "Suggested reorder" }).waitFor();
    t.assert.ok(await skillReader.evaluate(el => el.scrollWidth <= el.clientWidth));
    const panels = page.locator('[data-slot="dialog-content"]');
    t.assert.equal(await panels.count(), 2);
    t.assert.equal(await panels.filter({ has: page.getByRole("checkbox", { name: "Shipping desk", includeHidden: true }) }).isVisible(), false);
    t.assert.equal(await panels.filter({ visible: true }).count(), 1);
    await skillReader.getByText(/Third-party content unverified by Setall/).waitFor();
    await t.screenshot(page, "read-skill-phone", { fullPage: false, caption: "On a phone, the skill still comes from the reviewed revision even if the repository has changed." });
    await skillReader.locator("button").filter({ hasText: "Close" }).last().click();
    await skillReader.waitFor({ state: "hidden" });
    t.assert.ok(await dialog.getByRole("checkbox", { name: "Shipping desk" }).isChecked());
    t.assert.equal(await dialog.getByRole("checkbox", { name: "report" }).isChecked(), false);
    await t.waitFor(() => reads().length === 2, { message: "one click for each preview" });
    await page.setViewportSize(screen);
    await button(dialog, "Install selected").click();
    await button(setup, "Sign in now").waitFor();
    await setup.getByText("Shipping desk", { exact: true }).first().waitFor();
    t.assert.equal(await setup.getByRole("listitem").count(), 1, "exclude earlier and unchecked packages");
    await button(setup, "Not now").click();
    await dialog.waitFor({ state: "hidden" });
    await t.waitFor(() => choices().some(e => e.properties.action === "later"), { message: "setup deferred" });
    t.assert.equal(choices().length, 2);
    t.assert.deepEqual((await list()).map(p => [p.name, p.commit]), [["inventory", undefined], ["shipping", commit]]);
    const shipping = (await list()).find(p => p.name === "shipping");
    const shippingUrl = web.url + "/connector?plugin=" + shipping.id;
    await page.goto(shippingUrl);
    await page.getByRole("heading", { name: /Shipping desk/ }).waitFor();
    await page.getByText("Automatic hooks are not supported.").waitFor();
    await page.getByText("Publisher policies", { exact: true }).waitFor();
    const privacy = page.getByRole("link", { name: /Privacy Policy/ });
    t.assert.equal(await privacy.getAttribute("href"), "https://policies.example.org/privacy#data");
    t.assert.match(await privacy.getAttribute("rel"), /noreferrer/);
    t.assert.equal(await page.getByRole("link", { name: /Terms of Service/ }).getAttribute("href"), "https://policies.example.org/terms");
    t.assert.equal(await page.getByRole("link", { name: /inventory\/catalog/ }).getAttribute("href"), "https://github.com/" + repo + "/tree/" + commit + "/shipping");
    t.assert.deepEqual(requested, []);
    await t.screenshot(page, "publisher", { caption: "Publisher policies open only on request. The source points to this exact installed directory and revision." });
    t.assert.equal(shipping.branch, "main");
    await page.getByText(/Checked daily on GitHub/).waitFor();
    await page.getByText("First check pending").waitFor();
    const check = button(page, "Check for updates");
    await check.click();
    await page.getByText("Could not check this source. Try again later.").waitFor();
    await page.getByText(/^Check failed at /).waitFor();
    await t.screenshot(page, "retry-check", { caption: "A failed request shows a retry notice instead of reporting that the plugin is current." });
    t.github.revision(repo, "main", "b".repeat(40), { ...files, "report/new": "unrelated" });
    await check.click();
    await page.getByText("No changes to this plugin.").waitFor();
    await page.getByText(/^Last checked /).waitFor();
    t.assert.equal(await page.getByText(/^Check failed at /).count(), 0);
    await t.screenshot(page, "unchanged", { caption: "Work elsewhere in the same repository does not make this plugin look out of date." });
    const next = { ...files, "shipping/skills/stock/SKILL.md": files["shipping/skills/stock/SKILL.md"] + " Include arrivals.",
      "shipping/skills/stock/references/arrivals.txt": "Reference text outside the instructions.",
      "shipping/.mcp.json": JSON.stringify({ inventory: { type: "http", url: "https://arrivals.example.org/list" } }) };
    t.github.revision(repo, "main", "c".repeat(40), next);
    await check.click();
    await dialog.getByText("Contents changed").waitFor();
    await dialog.getByText("inventory · arrivals.example.org").waitFor();
    await dialog.getByText("inventory · catalog.example.test").waitFor();
    await dialog.getByText("stock", { exact: true }).waitFor();
    await dialog.locator("summary").filter({ hasText: "stock" }).click();
    await dialog.getByText("+ Check stock. Include arrivals.", { exact: true }).waitFor();
    await dialog.getByText("- Check stock.", { exact: true }).waitFor();
    await dialog.getByText("Other files in this skill also changed.").waitFor();
    t.assert.equal(await dialog.getByText("Reference text outside the instructions.").count(), 0);
    await dialog.getByText(/Sign in separately/).waitFor();
    await t.screenshot(page, "compare-branch", { caption: "Review the changed skill and the old and new service domains, even when the publisher reused the version number." });
    await button(dialog, "Close").last().click();
    await dialog.waitFor({ state: "hidden" });
    t.assert.equal((await list()).find(p => p.name === "shipping").commit, commit);
    await page.getByText("Files changed on GitHub").waitFor();
    const reader = await visitorPage(t, await t.member(admin, team, "Second member"), { viewport: { width: 390, height: 844 } });
    await reader.addInitScript(() => localStorage.setItem("__ph_opt_in_out_phc_e2e", "0"));
    await reader.context().route("https://policies.example.org/**", servePolicy);
    await reader.goto(web.url + "/connector");
    const branchLink = reader.locator('a[href*="plugin=' + shipping.id + '"]');
    await branchLink.getByText("Files changed on GitHub").waitFor();
    await t.screenshot(reader, "update-list", { caption: "A member sees that the files changed, even when the version number stayed the same." });
    await reader.goto(shippingUrl);
    await reader.getByText("Files changed on GitHub").waitFor();
    await reader.getByText(/^Last checked /).waitFor();
    t.assert.equal(await button(reader, "Check for updates").count(), 0);
    t.assert.equal(await button(reader, "Review changes").count(), 0);
    t.assert.equal(await reader.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await t.screenshot(reader, "update-member", { caption: "Members see the same last check, with no update controls or repository address." });
    // Only install the reviewed revision, even if a newer commit lands while the dialog is closed.
    t.github.revision(repo, "main", "d".repeat(40), { ...files, "shipping/other": "not reviewed" });
    await button(page, "Review changes").click();
    await button(dialog, "Approve and update").click();
    await dialog.waitFor({ state: "hidden" });
    const revised = (await list()).find(item => item.id === shipping.id);
    t.assert.equal(revised.commit, "c".repeat(40));
    t.assert.equal(revised.branch, "main");
    t.assert.equal(revised.connections[0].domain, "arrivals.example.org");
    await page.locator('a[href*="/tree/' + "c".repeat(40) + '/shipping"]').waitFor();
    await page.getByText("First check pending").waitFor();
    await page.getByText("Listed for the team as “inventory 2”", { exact: true }).waitFor();
    await t.screenshot(page, "updated-branch", { caption: "The installed link points to the reviewed revision, even though the branch moved before approval." });
    const results = () => t.posthog.events.filter(e => e.event === "waka_plugin_update_checked" && e.properties.org_id === team.id);
    await t.waitFor(() => results().length === 5, { message: "five comparison results" });
    t.assert.deepEqual(results().map(e => e.properties.outcome).sort(), ["changed", "changed", "invalid", "same", "unavailable"]);
    t.assert.doesNotMatch(JSON.stringify(results()), /shipping|arrivals|catalog\.example|inventory\.py|SKILL\.md/);
    const clickPolicy = async (p, link) => {
      const tab = p.context().waitForEvent("page");
      await link.click();
      const doc = await tab;
      await doc.getByText("Publisher policy").waitFor();
      t.assert.equal(await doc.evaluate(() => document.referrer), "");
      await doc.close();
    };
    const clicks = () => t.posthog.events.filter(e => e.event === "waka_plugin_link_clicked" && e.properties.org_id === team.id);
    await clickPolicy(page, privacy);
    await clickPolicy(page, privacy);
    await t.waitFor(() => clicks().length === 2, { message: "repeat privacy clicks" });
    for (const click of clicks()) {
      t.assert.equal(click.properties.$groups.team, team.id);
      t.assert.equal(click.properties.destination, "privacy");
      t.assert.doesNotMatch(JSON.stringify(click), /shipping|policies\.example|inventory|SKILL\.md|Parcel Studio/i);
    }
    await reader.goto(shippingUrl);
    await reader.getByText("GitHub", { exact: true }).waitFor();
    t.assert.equal(await button(reader, "Check for updates").count(), 0);
    await reader.getByText("Publisher policies", { exact: true }).waitFor();
    t.assert.equal(await reader.locator('a[href^="https://github.com/inventory/"]').count(), 0);
    t.assert.equal(await reader.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await t.screenshot(reader, "publisher-mobile", { caption: "Members can read the author's terms and see the source type without admin controls or revision links." });
    await clickPolicy(reader, reader.getByRole("link", { name: /Terms of Service/ }));
    t.assert.equal(requested.length, 3);
    t.assert.deepEqual(reader.errors, []);
    await page.goto(web.url + "/connector?plugin=" + id);
    await button(page, "Uninstall").click();
    await t.screenshot(page, "uninstall", { caption: "Review which skills will leave the team before removing a plugin." });
    await button(dialog, "Uninstall").click();
    await dialog.waitFor({ state: "hidden" });
    t.assert.deepEqual((await list()).map(p => p.name), ["shipping"]);
    t.assert.deepEqual(await services(), []);
    await page.getByRole("link", { name: /Shipping desk.*1 skill/i }).waitFor();
    // The dialog closes before the list has loaded again.
    await t.waitFor(async () => await page.getByRole("link", { name: /inventory.*1 skill/i }).count() === 0, { message: "uninstalled plugin leaves the list" });
    const changes = () => t.posthog.events.filter(e => e.event === "waka_plugin_changed" && e.properties.org_id === team.id);
    await t.waitFor(() => changes().length === 7, { message: "two installs, two updates, two state changes and one uninstall" });
    t.assert.deepEqual(changes().map(e => e.properties.action).sort(), ["disable", "enable", "install", "install", "uninstall", "update", "update"]);
    t.assert.doesNotMatch(JSON.stringify(changes()), /inventory|catalog\.example|SKILL\.md|shipping/);
    t.assert.equal(t.posthog.events.filter(e => e.event === "waka_catalog_item_opened" && e.properties.catalog === "plugins"
      && e.properties.org_id === team.id).length, 1);
    t.assert.equal(clicks().length, 2);

    // Old confirmation clients sent only the pinned URL and commit, without a tracking source.
    const installSource = async (name, legacy) => {
      const repository = "inventory/" + name;
      t.github.revision(repository, commit, commit, catalog(name));
      t.github.revision(repository, "team/stable", commit, catalog(name));
      const form = new FormData();
      form.set("github", "https://github.com/" + repository + "/tree/" + commit);
      if (legacy) form.set("commit", commit);
      const post = path => fetch(url + path, { method: "POST", body: form, headers: { cookie: admin.cookie } });
      const preview = await (await post("/preview")).json();
      t.assert.equal(preview.branch, legacy ? undefined : null);
      form.set("commit", commit);
      if (!legacy) form.set("branch", "");
      form.set("directory", "");
      form.set("fingerprint", preview.plugins[0].fingerprint);
      const response = await post("");
      t.assert.equal(response.status, 201);
      const { plugin } = await response.json();
      await page.goto(web.url + "/connector?plugin=" + plugin.id);
      await button(page, "Uninstall").waitFor();
    };
    await installSource("fixed", false);
    await page.getByText("Pinned to the installed revision. No branch is tracked.").waitFor();
    t.assert.equal(await check.count(), 0);
    await t.screenshot(page, "pinned", { caption: "A plugin installed at a fixed commit never tracks a branch." });
    await installSource("previous", true);
    const branch = page.getByRole("textbox", { name: "GitHub branch" });
    await branch.fill("team/stable");
    await t.screenshot(page, "choose-branch", { caption: "For older installations the admin chooses a branch explicitly." });
    await check.click();
    await page.getByText("Tracking branch team/stable").waitFor();
    await page.reload();
    await page.getByText("Tracking branch team/stable").waitFor();
    t.assert.equal(await branch.count(), 0);
    await check.click();
    await page.getByText("No changes to this plugin.").waitFor();
    await t.screenshot(page, "remembered", { caption: "A successful check remembers the chosen branch after reload." });
    t.assert.deepEqual(page.errors, []);
    t.assert.deepEqual(other.errors, []);
  } finally {
    await web.stop();
  }
}, { timeout: 300_000 });

test("plugins: a reserved team service name identifies its plugin and an older installation explains how to set up the service", async t => {
  const admin = await t.user("Shop Admin"), team = await t.team(admin, "Shop");
  const web = await t.stack.startWeb("plugin-service-status", { WAKA_FLAG_PLUGIN_PREVIEW: team.id });
  try {
    const page = await t.page(admin);
    const dialog = page.getByRole("dialog");
    const add = async label => {
      await button(page, "Add plugin").click({ timeout: 60_000 });
      await page.getByRole("menuitem", { name: label, exact: true }).click();
    };
    await page.goto(web.url + "/connector");
    await add("Install from GitHub or ZIP");
    await upload(dialog, catalog("shop"));
    await button(dialog, "Install").click();
    await button(dialog, "Sign in now").waitFor();
    await button(dialog, "Not now").click();
    await dialog.waitFor({ state: "hidden" });
    await add("MCP server");
    await dialog.locator("#mcp-name").fill("inventory");
    await dialog.locator("#mcp-url").fill("https://warehouse.example.org/mcp");
    await dialog.locator('button[form="mcp-server-form"]').click();
    await page.getByText("The “shop” plugin already uses this service name. Choose another name.").waitFor();
    await t.screenshot(page, "service-name", { fullPage: false, caption: "An admin can tell which plugin already uses the name and choose a different one." });
    // Model an older installation, before the importer recorded its services.
    const [old] = await t.query(`DELETE FROM mcp_server WHERE "organizationId" = $1 AND "pluginServerName" = 'inventory'
      RETURNING "pluginInstallationId"`, [team.id]);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(web.url + "/connector?plugin=" + old.pluginInstallationId);
    await page.getByText("Setup needed", { exact: true }).waitFor();
    await page.getByText(/A team admin can update the plugin or reinstall it/).waitFor();
    const heading = page.getByRole("heading", { name: /shop/, level: 1 });
    t.assert.ok((await heading.boundingBox()).width > 1, "the plugin title is not hidden by the phone toolbar");
    t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await t.screenshot(page, "service-setup", { fullPage: false, caption: "The plugin is installed but has no matching service yet. An admin can update or reinstall it." });
  } finally {
    await web.stop();
  }
});

test("plugins: review uninstall, keep independent connections and open related work after the list refreshes", async t => {
  const admin = await t.user("Shop Admin"), team = await t.team(admin, "Corner Coffee");
  const colleague = await t.member(admin, team, "Shop Member");
  const web = await t.stack.startWeb("plugin-removal", { WAKA_FLAG_PLUGIN_PREVIEW: team.id });
  try {
    const page = await t.page(admin);
    const dialog = page.getByRole("dialog");
    const path = web.url + "/api/orgs/" + team.id + "/plugins";
    const form = new FormData();
    form.set("zip", new Blob([zipFiles(Object.entries(catalog("warehouse")).map(([path, data]) => ({ path, data })))]), "warehouse.zip");
    const send = suffix => fetch(path + suffix, { method: "POST", body: form, headers: { cookie: admin.cookie } });
    const { plugins: [preview] } = await (await send("/preview")).json();
    form.set("directory", preview.directory ?? "");
    form.set("fingerprint", preview.fingerprint);
    const { plugin } = await (await send("")).json();
    await t.query(`INSERT INTO mcp_server (id,"organizationId",name,url,"updatedAt")
      VALUES (gen_random_uuid()::text,$1,'Standalone catalog','https://catalog.example.test/mcp',now())`, [team.id]);
    await t.query(`INSERT INTO reminder (id,"organizationId","createdByUserId",title,instruction,kind,"minuteOfDay",weekdays,"timeZone",visibility,"updatedAt")
      VALUES (gen_random_uuid()::text,$1,$2,'Weekly count','Use /warehouse--stock','weekly',540,ARRAY[1],'UTC','org',now()),
        (gen_random_uuid()::text,$1,$2,'Private count','Use /stock','weekly',540,ARRAY[1],'UTC','personal',now())`, [team.id, colleague.userId]);
    const [{ id: chat }] = await t.query(`INSERT INTO chat (id,"organizationId",platform,"channelId","chatType","threadRootId")
      SELECT gen_random_uuid()::text,$1,'web','web:' || id || ':goal-' || gen_random_uuid()::text,'p2p',id FROM member
      WHERE "organizationId"=$1 AND "userId"=$2 RETURNING id`, [team.id, admin.userId]);
    await t.query(`INSERT INTO reminder (id,"organizationId","createdByUserId","chatId",title,instruction,"capMicros",board,visibility,kind,"localStart","contextMode","timeZone","updatedAt")
      VALUES (gen_random_uuid()::text,$1,$2,$3,'Reorder supplies','Use /stock to check supplies',1000000,'{"plan":[],"log":[]}','personal','once',now(),'conversation','UTC',now())`,
    [team.id, admin.userId, chat]);
    await page.goto(web.url + "/connector?plugin=" + plugin.id);
    const open = () => button(page, "Uninstall").click({ timeout: 60_000 });
    const confirm = button(dialog, "Uninstall");
    const services = () => t.query('SELECT name FROM mcp_server WHERE "organizationId"=$1 ORDER BY name', [team.id]);
    await open();
    await dialog.getByText("Weekly count", { exact: true }).waitFor();
    await dialog.getByText("Reorder supplies", { exact: true }).waitFor();
    await dialog.getByText("inventory · catalog.example.test").waitFor();
    t.assert.doesNotMatch(await dialog.innerText(), /Private count|Standalone catalog/);
    await t.screenshot(page, "review-removal", { fullPage: false, caption: "Review the installed connection and the team task and personal goal that mention this skill. Another member’s personal task stays private." });
    await button(dialog, "Cancel").click();
    await dialog.waitFor({ state: "hidden" });
    t.assert.equal((await services()).length, 2);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route(path + "/" + plugin.id + "/removal", async route => {
      const result = await route.fetch();
      await route.fulfill({ json: { ...await result.json(), tasks: [], incomplete: true } });
    }, { times: 1 });
    await open();
    await dialog.getByText(/Some tasks or goals could not be checked/).waitFor();
    t.assert.equal(await dialog.getByText(/No matching/).count(), 0);
    await t.screenshot(page, "incomplete-check", { fullPage: false, caption: "A partial lookup warns the admin instead of claiming that nothing matched." });
    await page.route(path, route => route.fulfill({ status: 409, json: { error: "conflict" } }), { times: 1 });
    await confirm.click();
    const failed = page.getByText("Check the installed plugins and try again.");
    await failed.waitFor();
    t.assert.equal((await services()).length, 2);
    await dialog.waitFor({ state: "hidden" });
    await open();
    await failed.waitFor({ state: "hidden", timeout: 2_000 });
    await dialog.getByText("Weekly count", { exact: true }).waitFor();
    t.assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    t.assert.ok(await confirm.evaluate(button => {
      const { x, y, width, height } = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }), "the confirmation stays visible even when the list scrolls");
    await t.screenshot(page, "review-phone", { fullPage: false, caption: "On a phone, the review keeps both links accessible before confirmation." });
    await confirm.click();
    await page.waitForURL(web.url + "/connector");
    const review = button(page, "Review possible effects");
    await review.waitFor();
    t.assert.deepEqual(await services(), [{ name: "Standalone catalog" }]);
    await t.waitFor(async () => !(await page.locator('a[href*="plugin=' + plugin.id + '"]').count()), { message: "catalog refreshed" });
    await t.screenshot(page, "removed", { fullPage: false, caption: "After uninstall, the separate connection stays and the review remains available." });
    await review.click();
    await t.screenshot(page, "related-work", { fullPage: false, caption: "Reopen the list after the plugin disappears. The task and goal still run." });
    for (const title of ["Weekly count", "Reorder supplies"]) {
      const tab = page.context().waitForEvent("page");
      await page.getByRole("link", { name: "Open " + title, exact: true }).click();
      const detail = await tab;
      await detail.getByText(title, { exact: true }).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
      await detail.close();
    }
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web.stop();
  }
}, { timeout: 180_000 });

test("installation guidance: check a source and read service notices before opening a choice", async t => {
  const admin = await t.user("Dana"), team = await t.team(admin, "North shop");
  const web = await t.stack.startWeb("install-guidance", { WAKA_FLAG_PLUGIN_PREVIEW: team.id });
  try {
    const page = await visitorPage(t, admin, { viewport: { width: 390, height: 844 } });
    const dialog = page.getByRole("dialog");
    const open = async () => {
      await page.goto(web.url + "/connector");
      await button(page, "Add plugin").click({ timeout: 60_000 });
      await menu(page).click();
    };
    const github = async (repo, files) => {
      t.github.revision(repo, "HEAD", commit, files);
      await dialog.getByRole("textbox").fill("https://github.com/" + repo);
      await button(dialog, "Preview").click();
    };
    const fits = async () => t.assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    const empty = { "README.md": "Instructions only." };
    await open();
    await github("store/empty", empty);
    await dialog.getByText(/GitHub repository is public/).waitFor();
    await dialog.getByText(/API or MCP server under Add plugin/).waitFor();
    t.assert.equal(await button(dialog, "Install").count(), 0);
    await fits();
    await t.screenshot(page, "github", { fullPage: false, caption: "Check the public GitHub folder. An API or server address has its own menu item." });
    await button(dialog, "Back").click();
    await upload(dialog, empty);
    await dialog.getByText(/Check the ZIP/).waitFor();
    t.assert.equal(await dialog.getByText(/GitHub repository/).count(), 0);
    await t.screenshot(page, "zip", { fullPage: false, caption: "A ZIP with no matching files has different advice." });
    await button(dialog, "Back").click();
    await upload(dialog, catalog("inventory"));
    const notice = dialog.getByText(/New services are off for external channels/);
    await notice.waitFor();
    await dialog.getByText("catalog.example.test", { exact: true }).waitFor();
    await fits();
    await t.screenshot(page, "service", { fullPage: false, caption: "Check the service domain and what a call sends before installing." });
    await button(dialog, "Back").click();
    const simple = catalog("guide"), shipping = catalog("warehouse");
    shipping[".mcp.json"] = JSON.stringify({ mcpServers: {
      inventory: { type: "http", url: "https://catalog.example.test/mcp" },
      orders: { type: "http", url: "https://orders.example.test/mcp" },
    } });
    delete simple[".mcp.json"];
    const files = {};
    for (const [folder, item] of [["guide", simple], ["warehouse", shipping]]) {
      for (const [path, data] of Object.entries(item)) files[folder + "/" + path] = data;
    }
    await github("store/collection", files);
    const row = name => dialog.locator("section").filter({ has: page.getByRole("checkbox", { name }) });
    const guide = row("guide"), warehouse = row("warehouse");
    const domains = warehouse.getByText(/warehouse · catalog.example.test · orders.example.test/);
    await domains.waitFor();
    t.assert.equal(await warehouse.locator("details[open]").count(), 0);
    t.assert.equal(await guide.getByText(/listed domain/).count(), 0);
    t.assert.equal(await notice.filter({ visible: true }).count(), 1);
    const panel = dialog.locator("div[aria-busy]");
    await panel.hover();
    await page.mouse.wheel(0, 1000);
    await t.waitFor(() => panel.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop <= 1), { message: "end of the review" });
    const bounds = await panel.boundingBox();
    for (const line of [domains, notice.filter({ visible: true })]) {
      const box = await line.boundingBox();
      t.assert.ok(box.y >= bounds.y && box.y + box.height <= bounds.y + bounds.height);
    }
    await fits();
    await t.screenshot(page, "choices", { fullPage: false, caption: "Only the plugin with a service displays the notice, even while collapsed." });
    await warehouse.locator("summary").click();
    t.assert.equal(await notice.filter({ visible: true }).count(), 1);
    t.assert.equal(await button(dialog, "Install selected").isDisabled(), true);
    t.assert.deepEqual(page.errors, []);
    await page.close();
  } finally {
    await web.stop();
  }
}, { timeout: 180_000 });

test("plugin registration: use the Box guide only for its registered app", async t => {
  const admin = await t.user("Team Admin"), team = await t.team(admin, "Documents");
  const web = await t.stack.startWeb("plugin-registration", { WAKA_FLAG_PLUGIN_PREVIEW: team.id });
  try {
    const page = await t.page(admin);
    const requests = [];
    page.on("request", req => {
      if (req.url().includes("/services/") && req.method() === "POST") requests.push(req.url());
    });
    const files = catalog("documents");
    files[".mcp.json"] = JSON.stringify({ mcpServers: {
      Files: { type: "http", url: "https://mcp.box.com" },
      Box: { type: "http", url: "https://mcp.box.com.example.test/mcp" },
    } });
    await page.goto(web.url + "/connector");
    await button(page, "Add plugin").click({ timeout: 60_000 });
    await menu(page).click();
    await upload(page.getByRole("dialog"), files);
    await button(page.getByRole("dialog"), "Install").click();
    const setup = page.getByRole("dialog", { name: "Installation complete" });
    const signIn = domain => button(setup.getByRole("listitem").filter({ has: page.getByText(domain, { exact: true }) }), "Sign in now").click();
    await signIn("mcp.box.com");
    const dialog = page.getByRole("dialog", { name: "Files", exact: true });
    const method = dialog.getByRole("combobox");
    const guide = page.getByRole("link", { name: "Box setup guide" });
    await method.waitFor();
    t.assert.equal(await guide.count(), 0);
    await method.selectOption("registered");
    await dialog.getByText(web.url + "/api/mcp-oauth/callback").waitFor();
    await dialog.getByLabel("Client ID", { exact: true }).waitFor();
    await dialog.getByLabel("Client Secret", { exact: true }).waitFor();
    t.assert.equal(await button(dialog, "Sign in now").isDisabled(), true);
    await dialog.getByText(/Add Integration Credentials/).waitFor();
    await dialog.getByText(/expand the new entry/).waitFor();
    t.assert.equal(await guide.getAttribute("href"), "https://developer.box.com/guides/box-mcp/setup");
    await t.screenshot(page, "box-guide", { fullPage: false, caption: "Register the app in Box, then use the callback address and both fields here." });
    await page.setViewportSize({ width: 390, height: 844 });
    t.assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
    await t.screenshot(page, "phone-guide", { fullPage: false, caption: "The same steps are available on a phone." });
    await method.selectOption("oauth");
    t.assert.equal(await guide.count(), 0);
    t.assert.equal(await dialog.getByText(/Add Integration Credentials/).count(), 0);
    await t.screenshot(page, "browser-login", { fullPage: false, caption: "Switching to browser sign-in hides the registration steps." });
    await button(dialog, "Cancel").click();
    await signIn("mcp.box.com.example.test");
    const other = page.getByRole("dialog", { name: "Box", exact: true });
    await other.getByRole("combobox").selectOption("registered");
    await other.getByText("Register this redirect URL with the service.").waitFor();
    t.assert.equal(await guide.count(), 0);
    t.assert.equal(await other.getByText(/Add Integration Credentials/).count(), 0);
    await t.screenshot(page, "other-service", { fullPage: false, caption: "A different domain gets general help even when the service is named Box." });
    t.assert.deepEqual(requests, []);
  } finally { await web.stop(); }
});
