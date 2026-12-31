import { randomUUID } from "node:crypto";
import { visitorPage } from "../analytics-page.mjs";
import { startGateway } from "../fake-gateway.mjs";
import { zipFiles } from "../fake-github.mjs";
import { test } from "../harness.mjs";

async function install(t, web, admin, team) {
  const form = new FormData();
  form.set("zip", new Blob([zipFiles([
    { path: ".claude-plugin/plugin.json", data: JSON.stringify({ name: "helpdesk", version: "1.0.0" }) },
    { path: "skills/inbox-review/SKILL.md", data: "---\nname: inbox-review\ndescription: Summarize open cases.\nmetadata:\n  waka-connectors: gmail\n---\n\nCheck requests." },
    { path: "skills/gmail/SKILL.md", data: "---\nname: gmail\ndescription: Talk about Gmail.\n---\n\nNo app declared." },
  ])]), "helpdesk.zip");
  const send = path => fetch(web.url + "/api/orgs/" + team.id + "/plugins" + path, { method: "POST", body: form, headers: { cookie: admin.cookie } });
  const { plugins: [item] } = await (await send("/preview")).json();
  form.set("directory", item.directory ?? "");
  form.set("fingerprint", item.fingerprint);
  const result = await send("");
  t.assert.equal(result.status, 201);
  return (await result.json()).plugin.id;
}

test("plugin details: declared skills, private and team accounts and a separate editable example", async t => {
  const admin = await t.user("Shop Admin"), team = await t.team(admin, "Bookshop"), member = await t.member(admin, team, "Riley");
  const remove = t.connector.addServices([["gmail", "Gmail"]]);
  const gateway = await startGateway({});
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("plugin-details", { ...stackEnv, ...gateway.env, WAKA_FLAG_PLUGIN_PREVIEW: team.id }, { cleanEnv: true });
    const id = await install(t, web, admin, team);
    const adminId = (await t.query('SELECT id FROM member WHERE "organizationId" = $1 AND "userId" = $2', [team.id, admin.userId]))[0].id;
    for (const [label, owner] of [["Store orders", null], ["Private inbox", adminId]]) {
      await t.query(`INSERT INTO connection (id, "organizationId", provider, "accountLabel", status, "connectedByUserId", "connectedAccountId",
        "remoteProjectId", "providerConfigId", "remoteUserId", "ownerMemberId", "updatedAt")
        VALUES ($1, $2, 'gmail', $3, 'active', $4, $5, 'proj-e2e', 'pc_mail', $6, $7, now())`,
      [randomUUID(), team.id, label, admin.userId, "ca_" + randomUUID(), owner ?? team.id, owner]);
    }
    const gmail = web.url + "/connector/gmail", plugin = web.url + "/connector?plugin=" + id;
    const owner = await visitorPage(t, admin);
    await owner.goto(gmail);
    await owner.getByText("Store orders", { exact: true }).waitFor({ timeout: 60_000 });
    await owner.getByText("Private inbox", { exact: true }).waitFor();
    await owner.getByRole("link", { name: "inbox-review" }).waitFor();
    await t.screenshot(owner, "two-accounts", { caption: "The administrator's personal and team inboxes appear separately. The related skill names the service, not a specific account." });
    const page = await visitorPage(t, member, { viewport: { width: 390, height: 844 } });
    const original = await page.context().newPage();
    await original.goto(web.url + "/chat");
    const draft = original.locator("textarea").first();
    await draft.waitFor({ timeout: 60_000 });
    await draft.fill("Keep my first draft");
    const accounts = page.waitForResponse(r => r.url().endsWith("/connectors/gmail/accounts"));
    await page.goto(gmail);
    await page.getByText("Store orders", { exact: true }).waitFor({ timeout: 60_000 });
    t.assert.deepEqual((await (await accounts).json()).accounts.map(row => row.label), ["Store orders"]);
    t.assert.equal(await page.getByText("Private inbox").count(), 0);
    const related = page.getByRole("region", { name: "Skills that use this app" });
    const link = related.getByRole("link", { name: "inbox-review" });
    await link.waitFor();
    t.assert.equal(await related.getByRole("link", { name: "gmail", exact: true }).count(), 0);
    t.assert.equal(await page.getByRole("button", { name: "Connection settings" }).count(), 0);
    const add = page.getByRole("button", { name: "Add my account" });
    await add.waitFor();
    await t.screenshot(page, "member-account", { caption: "A member sees only the team account, with an option to add a private one." });
    await add.click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("Private", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    const example = page.getByRole("link", { name: /^Which customer emails/ });
    const question = await example.innerText();
    const [chat] = await Promise.all([page.context().waitForEvent("page"), example.click()]);
    const composer = chat.locator("textarea").first();
    await t.waitFor(async () => (await composer.inputValue()) === question, { message: "example appears in a new draft", timeout: 60_000 });
    await chat.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout: 60_000 });
    t.assert.equal(await draft.inputValue(), "Keep my first draft");
    t.assert.equal(await chat.locator(".is-user").count(), 0);
    await t.screenshot(chat, "new-draft", { fullPage: false, caption: "The example opens as an editable, unsent question in its own tab. The first tab keeps the previous draft." });
    await composer.fill("My edited example");
    await chat.close();
    await original.close();
    t.assert.deepEqual(await t.query('SELECT id FROM message WHERE "organizationId" = $1 AND parts::text LIKE $2', [team.id, "%" + question + "%"]), []);
    await link.click();
    await page.waitForURL(plugin);
    await page.getByRole("list", { name: "Accounts for these skills" }).getByText("Connected", { exact: true }).waitFor();
    await page.getByRole("link", { name: /^Show me two examples/ }).waitFor();
    t.assert.equal(await page.getByRole("button", { name: /Remove plugin|Turn off plugin|Check for updates/ }).count(), 0);
    t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await t.screenshot(page, "plugin", { caption: "The member sees the declared account and examples, without installation controls." });
    await t.waitFor(() => t.posthog.events.some(e => e.event === "waka_catalog_item_opened" && e.properties.org_id === team.id &&
      e.properties.catalog === "plugins" && e.properties.entry_point === "browse"), { message: "open related plugin" });
    const clicks = () => t.posthog.events.filter(e => e.event === "waka_plugin_link_clicked" && e.properties.org_id === team.id);
    await t.waitFor(() => clicks().length > 0, { message: "draft link intent" });
    t.assert.deepEqual(clicks().map(e => e.properties.destination), ["chat_example"]);
    t.assert.doesNotMatch(JSON.stringify(clicks()), /Which customer emails|Private inbox|Store orders/i);
    t.assert.deepEqual([...page.errors, ...owner.errors], []);
  } finally {
    remove();
    await web?.stop();
    await gateway.stop();
  }
});
