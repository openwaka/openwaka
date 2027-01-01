import { visitorPage } from "../analytics-page.mjs";
import { startGateway } from "../fake-gateway.mjs";
import { zipFiles } from "../fake-github.mjs";
import { test } from "../harness.mjs";

const skill = "restock-alert";
const url = (web, id, name = skill) => web.url + "/skills/" + name + "?source=plugin&installation=" + id;
async function install(t, web, admin, team, plugin, name = skill, service = false) {
  const files = [
    { path: ".claude-plugin/plugin.json", data: JSON.stringify({ name: plugin, version: "1.2.0" }) },
    { path: "skills/" + name + "/SKILL.md", data: "---\nname: " + name + "\ndescription: List items to reorder in each store.\nmetadata:\n  waka-connectors: gmail\n---\n\n## Stock review\nRead the internal checklist." },
  ];
  if (service) files.push({ path: ".mcp.json", data: JSON.stringify({ mcpServers: { inventory: { type: "http", url: "https://catalog.example.test/mcp" } } }) });
  const form = new FormData();
  form.append("zip", new Blob([zipFiles(files)]), "store-tools.zip");
  const send = path => fetch(web.url + "/api/orgs/" + team.id + "/plugins" + path, { method: "POST", body: form, headers: { cookie: admin.cookie } });
  const { plugins: [item] } = await (await send("/preview")).json();
  form.set("directory", item.directory ?? "");
  form.set("fingerprint", item.fingerprint);
  const res = await send("");
  t.assert.equal(res.status, 201, await res.clone().text());
  return (await res.json()).plugin.id;
}

test("installed skill: the right plugin command opens an unsent draft for the current team", async t => {
  const admin = await t.user("Dana"), team = await t.team(admin, "North shop"), member = await t.member(admin, team, "Ada");
  const gateway = await startGateway({});
  const remove = t.connector.addServices([["gmail", "Gmail"]]);
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...env } = t.stack.env;
    web = await t.stack.startWeb("plugin-skill", { ...env, ...gateway.env, WAKA_FLAG_PLUGIN_PREVIEW: team.id }, { cleanEnv: true });
    const id = await install(t, web, admin, team, "store-tools");
    const other = await install(t, web, admin, team, "warehouse");
    const page = await visitorPage(t, member);
    const first = await page.context().newPage();
    await first.goto(web.url + "/chat");
    const draft = first.locator("textarea").first();
    await draft.fill("Keep my weekly review", { timeout: 60_000 });
    await page.goto(web.url + "/skills");
    const row = page.getByRole("link", { name: /restock-alert.*store-tools/ });
    await row.waitFor({ timeout: 60_000 });
    await t.screenshot(page, "directory", { fullPage: false, caption: "Two plugins provide a skill with the same name. Each entry names its source." });
    await row.click();
    await page.waitForURL(url(web, id));
    await page.getByRole("heading", { name: skill, level: 1 }).waitFor();
    await page.getByRole("list", { name: "Accounts for this skill" }).getByText("Gmail", { exact: true }).waitFor();
    await page.getByText("/store-tools--restock-alert", { exact: true }).waitFor();
    t.assert.equal(await page.getByRole("tree").count(), 0);
    t.assert.equal(await page.getByRole("button", { name: /Edit|Turn off|Copy as team skill|Uninstall/ }).count(), 0);
    t.assert.doesNotMatch(await page.locator("main").innerText(), /internal checklist|SKILL.md/);
    await t.screenshot(page, "overview", { caption: "The skill shows its source, version, declared account and actual chat command. No package files or editing controls are exposed." });
    const trial = page.getByRole("link", { name: "Try in chat" });
    const link = new URL(await trial.getAttribute("href"), web.url);
    t.assert.equal(link.searchParams.get("org"), team.id);
    t.assert.equal(link.searchParams.get("prompt"), "/store-tools--restock-alert ");
    const [chat] = await Promise.all([page.context().waitForEvent("page"), trial.click()]);
    await t.waitFor(async () => (await chat.locator("textarea").first().inputValue()).trim() === "/store-tools--restock-alert", { timeout: 60_000, message: "the plugin command in the new tab" });
    await chat.getByRole("button", { name: "Send", exact: true }).waitFor();
    t.assert.equal(await draft.inputValue(), "Keep my weekly review");
    t.assert.equal(await chat.locator(".is-user").count(), 0);
    t.assert.deepEqual(await t.query('SELECT id FROM message WHERE "organizationId" = $1 AND parts::text LIKE $2', [team.id, "%/store-tools--restock-alert%"]), []);
    await t.screenshot(chat, "draft", { fullPage: false, caption: "The command is editable in a new tab. No description, instructions or message were sent." });
    await chat.close();
    await first.close();
    await page.getByRole("link", { name: "store-tools", exact: true }).click();
    await page.waitForURL(web.url + "/connector?plugin=" + id);
    await page.getByRole("link", { name: /restock-alert/ }).click();
    await page.waitForURL(url(web, id));
    await page.goto(url(web, other));
    await page.getByText("/warehouse--restock-alert", { exact: true }).waitFor();
    t.assert.equal(new URL(await trial.getAttribute("href"), web.url).searchParams.get("prompt"), "/warehouse--restock-alert ");
    const clicks = () => t.posthog.events.filter(event => event.event === "waka_plugin_link_clicked" && event.properties.destination === "chat");
    await t.waitFor(() => clicks().length > 0, { message: "a plugin trial event" });
    t.assert.equal(clicks().length, 1);
    t.assert.doesNotMatch(JSON.stringify(clicks()[0].properties), /restock-alert|store-tools|internal checklist/);
    t.assert.deepEqual(page.errors, []);
    await page.close();
  } finally {
    await web?.stop();
    await gateway.stop();
    remove();
  }
}, { timeout: 240_000 });

test("installed skill: phone layout, shortened commands and unavailable installations", async t => {
  const admin = await t.user("Dana"), team = await t.team(admin, "North shop"), member = await t.member(admin, team, "Ada");
  const remove = t.connector.addServices([["gmail", "Gmail"]]);
  const web = await t.stack.startWeb("plugin-skill-status", { WAKA_FLAG_PLUGIN_PREVIEW: team.id });
  try {
    const name = "store-inventory-checklist-for-the-next-five-days";
    const id = await install(t, web, admin, team, "retail-warehouse-stock-levels", name);
    const blocked = await install(t, web, admin, team, "store-tools", skill, true);
    const base = web.url + "/api/orgs/" + team.id + "/plugins";
    const catalog = async () => (await (await fetch(base + "/catalog", { headers: { cookie: member.cookie } })).json()).plugins;
    const list = await catalog();
    const entry = list.find(plugin => plugin.id === id).skills[0];
    t.assert.deepEqual(Object.keys(entry).sort(), ["command", "connectors", "description", "name"]);
    t.assert.match(entry.command, /^retail-.*--store-.*-[0-9a-f]{12}$/);
    t.assert.ok(entry.command.length <= 64);
    t.assert.equal(list.find(plugin => plugin.id === blocked).skills[0].command, undefined);
    const page = await t.page(member, { viewport: { width: 390, height: 844 } });
    const trial = page.getByRole("link", { name: "Try in chat" });
    await page.goto(url(web, id, name));
    await trial.waitFor({ timeout: 60_000 });
    await page.getByText("/" + entry.command, { exact: true }).waitFor();
    t.assert.equal(new URL(await trial.getAttribute("href"), web.url).searchParams.get("prompt"), "/" + entry.command + " ");
    t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await t.screenshot(page, "phone", { caption: "A long skill name wraps. The command matches the shortened name used in chat." });
    await page.goto(url(web, blocked));
    await page.getByText("Service off", { exact: true }).waitFor();
    t.assert.equal(await trial.count(), 0);
    await t.screenshot(page, "service", { caption: "When a plugin service is off, the member can see its status without a trial link." });
    const res = await fetch(base, { method: "PATCH", headers: { cookie: admin.cookie, "content-type": "application/json" }, body: JSON.stringify({ id, enabled: false }) });
    t.assert.equal(res.status, 200);
    await page.goto(url(web, id, name));
    await page.getByText("This plugin is off. You can try the skill when it is back on.").waitFor();
    t.assert.equal(await trial.count(), 0);
    t.assert.equal(await page.locator("main aside code").count(), 0);
    await t.screenshot(page, "paused", { caption: "A paused plugin keeps its overview and source link. The command and trial are hidden." });
    for (const href of [url(web, "missing"), url(web, id, "missing"), url({ url: t.base }, id, name)]) {
      await page.goto(href);
      await page.getByText("Skill not found", { exact: true }).waitFor();
      t.assert.equal(await trial.count(), 0);
    }
    t.assert.deepEqual(page.errors, []);
    await page.close();
  } finally {
    await web.stop();
    remove();
  }
}, { timeout: 180_000 });
