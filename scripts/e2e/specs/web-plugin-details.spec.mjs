import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { visitorPage } from "../analytics-page.mjs";
import { startGateway } from "../fake-gateway.mjs";
import { zipFiles } from "../fake-github.mjs";
import { test } from "../harness.mjs";

async function install(t, web, admin, team, skills = [
  { path: "skills/inbox-review/SKILL.md", data: "---\nname: inbox-review\ndescription: Summarize open cases.\nmetadata:\n  waka-connectors: gmail\n---\n\nCheck requests." },
  { path: "skills/gmail/SKILL.md", data: "---\nname: gmail\ndescription: Talk about Gmail.\n---\n\nNo app declared." },
]) {
  const form = new FormData();
  form.set("zip", new Blob([zipFiles([
    { path: ".claude-plugin/plugin.json", data: JSON.stringify({ name: "helpdesk", version: "1.0.0" }) },
    ...skills,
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
    const alerts = owner.getByRole("region", { name: "Let Setall watch Gmail for you" });
    const ordinary = owner.getByRole("region", { name: "Try in chat" });
    await alerts.getByText("Edit the draft in a new tab. Send the request to set up the alert.").waitFor();
    t.assert.equal(await alerts.getByRole("link").count(), 3);
    t.assert.equal(await ordinary.getByRole("link").count(), 2);
    t.assert.ok((await alerts.boundingBox()).y < (await ordinary.boundingBox()).y);
    const first = alerts.getByRole("link").first();
    const complaint = "Notify me when a customer complaint arrives in Gmail.";
    t.assert.equal(await first.innerText(), complaint);
    const destination = new URL(await first.getAttribute("href"), web.url);
    t.assert.equal(destination.pathname, "/chat");
    t.assert.deepEqual([...destination.searchParams], [["prompt", complaint], ["org", team.id]]);
    await t.screenshot(owner, "two-accounts", { caption: "The administrator's personal and team inboxes appear separately. The related skill names the service, not a specific account." });
    const earlier = "Which orders shipped yesterday?", threadId = `web:${adminId}:chat`;
    await t.query("INSERT INTO chat_state_lists (key_prefix, list_key, value) VALUES ('web', $1, $2)", [
      `msg-history:${threadId}`,
      JSON.stringify({
        id: randomUUID(), threadId, text: earlier, author: { userId: adminId, isMe: false },
        metadata: { dateSent: new Date().toISOString() }, formatted: { type: "root", children: [] },
      }),
    ]);
    const [alertChat] = await Promise.all([owner.context().waitForEvent("page"), first.click()]);
    const request = alertChat.locator("textarea").first();
    await t.waitFor(async () => await request.inputValue() === complaint, { message: "complaint draft", timeout: 60_000 });
    await alertChat.getByRole("button", { name: "Send", exact: true }).waitFor();
    await alertChat.locator(".is-user").filter({ hasText: earlier }).waitFor({ timeout: 15_000 });
    t.assert.equal(await alertChat.locator(".is-user").count(), 1);
    await t.screenshot(alertChat, "complaint-draft", { fullPage: false, caption: "The new tab shows the main chat history and an editable alert draft. No inbox has been selected and no alert has been set up." });
    await request.fill("Edited alert");
    await alertChat.close();
    const history = await t.query("SELECT value::jsonb ->> 'text' AS text FROM chat_state_lists WHERE key_prefix = 'web' AND list_key = $1", [`msg-history:${threadId}`]);
    t.assert.deepEqual(history.map(row => row.text), [earlier]);
    t.assert.deepEqual(await t.query('SELECT id FROM message WHERE "organizationId" = $1 AND parts::text LIKE $2', [team.id, "%" + complaint + "%"]), []);
    t.assert.deepEqual(await t.query('SELECT id FROM event_source WHERE "organizationId" = $1', [team.id]), []);
    t.assert.deepEqual(await t.query('SELECT id FROM reminder WHERE "organizationId" = $1', [team.id]), []);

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
    await t.waitFor(() => clicks().length >= 2, { message: "both draft link intents" });
    t.assert.deepEqual(clicks().map(e => e.properties.destination), ["chat_example", "chat_example"]);
    t.assert.doesNotMatch(JSON.stringify(clicks()), /customer complaint|Which customer emails|Private inbox|Store orders/i);
    t.assert.deepEqual([...page.errors, ...owner.errors], []);
  } finally {
    remove();
    await web?.stop();
    await gateway.stop();
  }
});

test("plugin platforms: open a built-in skill from Google Ads and distinguish Facebook from Meta Ads", async t => {
  const admin = await t.user("Shop Admin"), team = await t.team(admin, "Bookshop"), member = await t.member(admin, team, "Riley");
  const profile = { id: "prf_team", name: "waka-org-" + team.id, isDefault: false, createdAt: "2026-01-01T00:00:00Z" };
  const server = createServer((req, res) => {
    const data = {
      "/apis/v1/social/profiles": [profile],
      "/apis/v1/social/accounts": [{ id: "acc_FB1", platform: "facebook", profileId: profile.id, displayName: "Shop news", status: "active" }],
      "/apis/v1/ads/connections": [{ id: "adc_G1", platform: "google", profileId: profile.id, displayName: "Shop search", status: "active" }],
    }[new URL(req.url, "http://localhost").pathname];
    res.writeHead(data ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify({ data, nextCursor: null }));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  let web;
  try {
    web = await t.stack.startWeb("plugin-platforms", {
      AISA_API_KEY: "e2e-fake-aisa-key", AISA_API_URL: origin, AISA_MCP_URL: origin, WAKA_FLAG_PLUGIN_PREVIEW: team.id,
    });
    const page = await visitorPage(t, member, { viewport: { width: 390, height: 844 } });
    const related = page.getByRole("region", { name: "Skills that use this app" });
    const link = related.getByRole("link").filter({ hasText: "client-report" });
    await page.goto(web.url + "/connector/meta");
    await page.getByRole("listitem").filter({ hasText: "Shop news" }).getByText("Social account").waitFor({ timeout: 60_000 });
    await link.getByText("Ad account").waitFor();
    t.assert.equal(await link.getByText("Social account").count(), 0);
    await t.screenshot(page, "meta", { caption: "Facebook is connected for social posts. The report still needs a separate advertising account." });
    await page.goto(web.url + "/connector/googleads");
    await link.getByText("Ad account").waitFor();
    t.assert.equal(await link.getAttribute("href"), "/skills/client-report?source=managed");
    await t.screenshot(page, "google-ads", { caption: "Google Ads links to the built-in report through its declared requirement." });
    await link.click();
    await page.waitForURL(web.url + "/skills/client-report?source=managed");
    const row = label => page.getByRole("listitem").filter({ has: page.getByText(label, { exact: true }) });
    await row("Google Ads").getByText("Connected").waitFor({ timeout: 60_000 });
    await row("Meta Ads").getByText("Ask an admin").waitFor();
    await t.screenshot(page, "report", { caption: "The report shows Google Ads as connected. The social account does not satisfy Meta Ads." });

    const skill = (name, providers) => ({ path: "skills/" + name + "/SKILL.md",
      data: `---\nname: ${name}\ndescription: Check campaigns.\nmetadata:\n  waka-connectors: ${providers}\n---\n\nReview this week.` });
    const id = await install(t, web, admin, team, [skill("planning", "google_ads facebook"), skill("reporting", "googleads meta_ads")]);
    await page.goto(web.url + "/connector?plugin=" + id);
    const accounts = page.getByRole("list", { name: "Accounts for these skills" });
    await accounts.getByText("Ask an admin").waitFor({ timeout: 60_000 });
    t.assert.equal(await accounts.getByRole("listitem").count(), 3);
    await row("Google Ads").getByText("Connected").waitFor();
    await row("Facebook / Meta").getByText("Connected").waitFor();
    await row("Meta Ads").getByText("Ask an admin").waitFor();
    t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await t.screenshot(page, "plugin-accounts", { caption: "Two skills use Google Ads. It appears once. Facebook and Meta Ads still need separate accounts." });
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web?.stop();
    server.close();
  }
});
