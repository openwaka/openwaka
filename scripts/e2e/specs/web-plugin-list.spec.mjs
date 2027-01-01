import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";

import { listedPlugins } from "../../../apps/web/lib/plugin-list.ts";
import { visitorPage } from "../analytics-page.mjs";
import { zipFiles } from "../fake-github.mjs";
import { test } from "../harness.mjs";

const marketing = listedPlugins.find(plugin => plugin.id === "marketing");
const skill = (name, text) => "---\nname: " + name + "\ndescription: " + text + "\n---\n" + text;
/** The listed package in its own folder, as GitHub serves it, with one line to tell versions apart. */
const contents = line => Object.fromEntries(Object.entries({
  ".claude-plugin/plugin.json": JSON.stringify({ name: marketing.packageName, version: "1.2.0", author: { name: marketing.author }, license: marketing.license }),
  ".mcp.json": JSON.stringify({ mcpServers: Object.fromEntries(marketing.services.map(({ name, domain }) => [name.toLowerCase(), { type: "http", url: "https://" + domain + "/mcp" }])) }),
  ...Object.fromEntries(marketing.skills.map(name => ["skills/" + name + "/SKILL.md", skill(name, name + " " + line)])),
}).map(([path, data]) => [marketing.directory + "/" + path, data]));
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const card = (page, name) => page.getByRole("listitem", { name, exact: true });
const cards = page => page.getByRole("region", { name: /^More plugins/ }).locator("> ul > li[aria-label]");
const expand = async (page, name) => {
  const details = card(page, name).locator("> details");
  await details.waitFor({ timeout: 60_000 });
  if (!await details.evaluate(el => el.open)) await details.locator("> summary").click();
};
const fits = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

test("recommended plugins: browse, search, install the checked version, and ask an admin as a member", async t => {
  const admin = await t.user("Shop Admin"), team = await t.team(admin, "Studio"), member = await t.member(admin, team, "Shop Member");
  const page = await visitorPage(t, admin);
  await page.goto("/connector");
  await button(page, "Add custom").waitFor({ timeout: 60_000 });
  t.assert.equal(await page.getByText(/More plugins/).count(), 0, "a team without the switch sees nothing new");

  const web = await t.stack.startWeb("web-skills", { WAKA_FLAG_PLUGIN_PREVIEW: team.id });
  try {
    const url = web.url + "/api/orgs/" + team.id + "/plugins", headers = { cookie: admin.cookie };
    const installed = async () => (await (await fetch(url, { headers })).json()).plugins;
    const dialog = page.getByRole("dialog"), search = page.getByPlaceholder("Search plugins");
    const outside = [];
    page.on("request", request => { if (!["127.0.0.1", "localhost"].includes(new URL(request.url()).hostname)) outside.push(request.url()); });
    const requests = t.github.rest.requests.length;
    await page.goto(web.url + "/connector");
    await card(page, "Marketing").waitFor({ timeout: 60_000 });
    t.assert.equal(await cards(page).count(), listedPlugins.length);
    await expand(page, "Amazon seller");
    await button(card(page, "Amazon seller"), "Install").waitFor();
    await page.getByRole("link", { name: /E2E Shop/ }).waitFor();
    await t.screenshot(page, "list", { caption: "An admin sees the recommended plugins among the apps, each with one sentence, its skills and services." });

    await search.fill("klaviyo");
    await t.waitFor(async () => await cards(page).count() === 1, { message: "search by service" });
    t.assert.match(await page.getByRole("tab", { name: /^All/ }).innerText(), /\b1$/, "the tab counts the plugin that matches");
    t.assert.equal(await page.getByText("No matching integrations").count(), 0, "a plugin was found");
    await expand(page, "Marketing");
    await card(page, "Marketing").getByText("mcp.klaviyo.com", { exact: true }).waitFor();
    const searchOpen = await t.waitFor(() => t.posthog.events.find(e => e.event === "waka_catalog_item_opened" &&
      e.properties.catalog === "plugins" && e.properties.entry_point === "search" && e.properties.org_id === team.id),
    { message: "an expanded recommendation counts as an open" });
    t.assert.doesNotMatch(JSON.stringify(searchOpen), /klaviyo|Marketing|Shop Admin/i);
    await card(page, "Marketing").getByText("Apache-2.0", { exact: true }).waitFor();
    await t.screenshot(page, "search", { caption: "Search finds a plugin by a service it uses. The details name every skill, every service address and the licence." });
    await search.fill("");
    const categories = page.getByRole("group", { name: "Categories" });
    t.assert.match(await categories.getByRole("button", { name: /^Finance/ }).innerText(), /\b1$/, "a category that only a plugin has counts it");
    await categories.getByRole("button", { name: /^Finance/ }).click();
    await t.waitFor(async () => (await cards(page).evaluateAll(items => items.map(item => item.getAttribute("aria-label")))).join() === "Finance", { message: "category" });
    await categories.getByRole("button", { name: /^All/ }).click();
    t.assert.equal(t.github.rest.requests.length, requests, "the list never asks GitHub");
    t.assert.deepEqual(outside, [], "no page load reaches another server");

    // GitHub is limiting requests. The list stays, and only the preview says so.
    t.github.rest.limited = true;
    await expand(page, "Marketing");
    await button(card(page, "Marketing"), "Install").click();
    await dialog.getByRole("alert").filter({ hasText: "GitHub is limiting requests. Try again later." }).waitFor();
    await t.screenshot(page, "github-limited", { fullPage: false, caption: "When GitHub is limiting requests, only the preview says so. The list stays usable." });
    t.github.rest.limited = false;
    await button(dialog, "Retry").click();
    await dialog.getByRole("alert").filter({ hasText: "Could not load this plugin from GitHub. Try again later." }).waitFor();

    t.github.revision(marketing.repository, marketing.commit, marketing.commit, contents("checked"));
    t.github.revision(marketing.repository, "HEAD", "a".repeat(40), contents("not checked"));
    await button(dialog, "Retry").click();
    await dialog.getByText("mcp.klaviyo.com", { exact: true }).waitFor();
    await dialog.getByText("https://github.com/" + marketing.repository + "/tree/" + marketing.commit + "/" + marketing.directory).waitFor();
    await dialog.getByText(/This is the version we checked/).waitFor();
    t.assert.equal(await dialog.getByRole("textbox").count(), 0, "no address to fill in");
    t.assert.deepEqual(await installed(), []);
    await t.screenshot(page, "preview", { fullPage: false, caption: "Install opens the existing preview on exactly the listed commit. Nothing is installed yet." });
    const skillName = marketing.skills[0];
    const reader = page.getByRole("dialog", { name: skillName, exact: true });
    t.github.rest.limited = true;
    await button(dialog, "Read skill " + skillName).click();
    await reader.getByRole("alert").filter({ hasText: "GitHub is limiting requests" }).waitFor();
    t.github.rest.limited = false;
    await button(reader, "Retry").click();
    await reader.getByText(skillName + " checked", { exact: true }).first().waitFor();
    await page.keyboard.press("Escape");
    await reader.waitFor({ state: "hidden" });
    t.assert.deepEqual(await installed(), []);
    await button(dialog, "Install").click();
    const setup = page.getByRole("dialog", { name: "Installation complete" });
    await button(setup, "Sign in now").first().waitFor();
    t.assert.equal(await button(setup, "Sign in now").count(), marketing.services.length);
    for (const { domain } of marketing.services) await setup.getByText(domain, { exact: true }).first().waitFor();
    t.assert.ok(await fits(page));
    t.assert.ok(await setup.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await t.screenshot(page, "setup-phone", { fullPage: false, caption: "Each service has a separate sign-in. The admin can leave all services off." });
    await button(setup, "Not now").click();
    await dialog.waitFor({ state: "hidden" });
    const [plugin] = await installed();
    t.assert.deepEqual([plugin.name, plugin.commit, plugin.branch, plugin.listed], [marketing.packageName, marketing.commit, null, "marketing"]);
    const installedCard = view => view.getByRole("region", { name: /^Added/ }).locator('a[href="/connector?plugin=' + plugin.id + '"]');
    const link = installedCard(page);
    await link.waitFor();
    t.assert.equal(await card(page, "Marketing").count(), 0, "an installation replaces only its matching recommendation");
    t.assert.equal(await link.getAttribute("href"), "/connector?plugin=" + plugin.id);
    t.assert.equal(await button(card(page, "Marketing"), "Install").count(), 0);

    // A package of the same name that an admin added by hand.
    const form = new FormData();
    form.set("zip", new Blob([zipFiles([{ path: ".claude-plugin/plugin.json", data: JSON.stringify({ name: "canva" }) },
      { path: "skills/poster/SKILL.md", data: skill("poster", "Make a poster.") }])]), "canva.zip");
    const viewed = await (await fetch(url + "/preview", { method: "POST", headers, body: form })).json();
    form.set("directory", "");
    form.set("fingerprint", viewed.plugins[0].fingerprint);
    t.assert.equal((await fetch(url, { method: "POST", headers, body: form })).status, 201);
    await page.reload();
    await expand(page, "Canva");
    await card(page, "Canva").getByText("Your team added a plugin named canva separately.").waitFor({ timeout: 60_000 });
    t.assert.equal(await button(card(page, "Canva"), "Install").count(), 0);
    await t.screenshot(page, "installed", { caption: "An installed plugin links to its page. One of the same name that was added by hand is named as such." });

    await link.click();
    await page.getByText(/This is the version we checked/).waitFor();
    t.assert.equal(await button(page, "Check for updates").count(), 0);
    // An installation from an earlier commit of the list. The app only knows the current one, so the saved record is set back.
    const index = join(t.stack.env.WAKA_LOCAL_BLOB_DIR, "objects", createHash("sha256").update(team.id + "/meta/plugins.json").digest("hex"));
    await writeFile(index, (await readFile(index, "utf8")).replaceAll(marketing.commit, "0".repeat(40)));
    t.github.revision(marketing.repository, marketing.commit, marketing.commit, contents("checked again"));
    await page.reload();
    await page.getByText("A newer version that we checked is available.").waitFor({ timeout: 60_000 });
    await button(page, "Review changes").click();
    await dialog.getByText("Contents changed").waitFor();
    await dialog.getByText("GitHub · " + marketing.commit.slice(0, 12)).waitFor();
    await t.screenshot(page, "newer", { fullPage: false, caption: "When the list names another commit, the admin reviews the changes before the plugin moves to it." });
    await button(dialog, "Approve and update").click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByText(/This is the version we checked/).waitFor();
    const updated = (await installed()).find(item => item.id === plugin.id);
    t.assert.deepEqual([updated.commit, updated.branch, updated.listed], [marketing.commit, null, "marketing"]);
    t.assert.notEqual(updated.fingerprint, plugin.fingerprint);

    const phone = await visitorPage(t, member, { viewport: { width: 390, height: 844 } });
    await phone.goto(web.url + "/connector");
    await card(phone, "Finance").waitFor({ timeout: 60_000 });
    await installedCard(phone).waitFor();
    t.assert.equal(await cards(phone).count(), listedPlugins.length - 1);
    t.assert.equal(await button(phone, "Install").count(), 0);
    await expand(phone, "Amazon seller");
    t.assert.equal(await button(phone, "Install").count(), 0);
    await expand(phone, "Finance");
    await button(card(phone, "Amazon seller"), "Ask an admin to install").waitFor();
    const beforeCopy = t.mail.cursor();
    // Capture the actual browser clipboard write without replacing the developer's clipboard.
    await phone.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async value => { window.copiedPlugin = value; },
    } }));
    await button(card(phone, "Finance"), "Copy link").click();
    const copied = await phone.evaluate(() => window.copiedPlugin);
    t.assert.equal(copied, web.url + "/connector?q=Finance&listed=finance&org=" + team.id);
    await page.goto(copied);
    await button(card(page, "Finance"), "Install").waitFor({ timeout: 60_000 });
    t.assert.equal(t.mail.cursor(), beforeCopy);
    t.assert.equal(await dialog.count(), 0, "following a link never starts installation");
    t.assert.ok(await fits(phone));
    await t.screenshot(phone, "member-copy", { fullPage: false, caption: "Copying an individual recommendation sends no email. An admin opens the same team and sees the expanded card." });
    t.mail.rejected.add(admin.email);
    await button(card(phone, "Finance"), "Ask an admin to install").click();
    await card(phone, "Finance").getByText("The request was not sent. Ask a team admin (Shop Admin) directly.").waitFor();
    t.mail.rejected.delete(admin.email);
    const since = t.mail.cursor();
    await button(card(phone, "Finance"), "Ask an admin to install").click();
    await card(phone, "Finance").getByText("Emailed Shop Admin").waitFor();
    const mail = await t.mail.waitFor(message => message.to === admin.email, { since });
    t.assert.match(mail.subject, /Shop Member asks for the plugin Finance/);
    t.assert.ok(mail.text.includes("/connector?q=Finance&org=" + team.id));
    t.assert.ok(await fits(phone));
    await card(phone, "Finance").scrollIntoViewIfNeeded();
    await t.screenshot(phone, "member-asked", { fullPage: false, caption: "A member cannot install. One press emails the admins and says who got it." });
    await phone.reload();
    await expand(phone, "Finance");
    await button(card(phone, "Finance"), "Ask an admin to install").click();
    await card(phone, "Finance").getByText(/You just asked for this plugin/).waitFor();
    t.assert.equal(t.mail.messages.slice(since).filter(message => message.to === admin.email).length, 1);

    const sent = name => t.posthog.events.filter(event => event.event === name && event.properties.org_id === team.id);
    await t.waitFor(() => sent("waka_plugin_request_sent").length === 3, { message: "three requests" });
    t.assert.deepEqual(sent("waka_plugin_request_sent").map(event => event.properties.outcome).sort(), ["email_failed", "rate_limited", "sent"]);
    t.assert.doesNotMatch(JSON.stringify([...sent("waka_plugin_request_sent"), ...sent("waka_plugin_changed")]), /marketing|canva|Shop Admin/i);

    // Every look: both roles, both widths, both themes.
    for (const [role, user] of [["admin", admin], ["member", member]]) for (const [width, viewport] of [["desktop", { width: 1440, height: 1000 }], ["phone", { width: 390, height: 844 }]]) {
      const view = await visitorPage(t, user, { viewport });
      for (const theme of ["light", "dark"]) {
        await view.context().addCookies([{ name: "waka_appearance", value: "theme=" + theme, url: web.url }]);
        await view.goto(web.url + "/connector");
        await installedCard(view).waitFor({ timeout: 60_000 });
        t.assert.equal(await view.evaluate(() => document.documentElement.classList.contains("dark")), theme === "dark");
        t.assert.ok(await fits(view));
        await t.screenshot(view, [role, width, theme].join("-"), { caption: "The list for " + (role === "admin" ? "an admin" : "a member") + " on a " + width + " in the " + theme + " theme." });
      }
      t.assert.deepEqual(view.errors, []);
      await view.close();
    }
    for (const [locale, marked, ask] of [
      ["de", "Verkäufe, Bestand", "Admin um Installation bitten"],
      ["pt-BR", "anúncios da sua conta", "Pedir a um administrador"],
      ["zh", "亚马逊卖家账号", "请管理员安装"],
    ]) {
      const view = await visitorPage(t, await t.member(admin, team, "Reader " + locale), { viewport: { width: 390, height: 844 }, locale });
      await view.goto(web.url + "/connector?q=amazon");
      await expand(view, "Amazon seller");
      await view.getByRole("listitem", { name: "Amazon seller", exact: true }).getByText(marked).waitFor({ timeout: 60_000 });
      await view.getByRole("button", { name: ask, exact: true }).waitFor();
      t.assert.ok(await fits(view));
      await t.screenshot(view, "member-phone-" + locale, { caption: "Search on a phone in " + locale + "." });
      // The list belongs to the app, so an outage of the connector catalog leaves it in place.
      await view.route(/\/api\/orgs\/[^/]+\/connectors(\?|$)/, route => route.fulfill({ status: 503, json: { error: "connector_failed" } }));
      await view.reload();
      await view.getByRole("alert").first().waitFor();
      await expand(view, "Amazon seller");
      await view.getByRole("listitem", { name: "Amazon seller", exact: true }).getByText(marked).waitFor();
      await view.close();
    }
    t.assert.deepEqual(page.errors, []);
    t.assert.deepEqual(phone.errors.filter(error => !/502|429/.test(error)), []);
  } finally {
    t.github.rest.limited = false;
    await web.stop();
  }
}, { timeout: 300_000 });
