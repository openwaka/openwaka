import { startFakeSlack } from "../fake-slack.mjs";
import { test } from "../harness.mjs";

test("One switch turns on Slack replies without an @mention in all internal channels, and a channel can differ", async t => {
  const admin = await t.user("Alex");
  const team = await t.team(admin, "Northwind");
  const room = (id, name, extra) => ({ id, name, is_channel: true, is_private: false, is_archived: false, is_member: true, ...extra });
  const rooms = [
    room("CSUPPORT", "support"), room("CFINANCE", "finance", { is_private: true }), room("CLAUNCH", "launch"),
    room("CPARTNERS", "acme-partners", { is_shared: true, is_ext_shared: true }),
  ];
  const fake = await startFakeSlack({ workspaceName: "Northwind", teamId: "TREPLIES", handleRequest: async (req, res) => {
    res.writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify(req.url.endsWith("/conversations.list") ? { ok: true, channels: rooms } : { ok: false, error: "unknown_method" }));
  } });
  const saved = async () => {
    const [connection] = await t.query('SELECT reply_without_mention AS replies FROM slack_connection WHERE "organizationId" = $1', [team.id]);
    const policies = await t.query("SELECT slack_channel_id AS id, reply_without_mention AS replies FROM slack_channel_policy WHERE organization_id = $1 ORDER BY 1", [team.id]);
    return [connection.replies, Object.fromEntries(policies.map(row => [row.id, row.replies]))];
  };
  let web;
  try {
    web = await t.stack.startWeb("slack-configured", { ...fake.env, WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: team.id });
    const page = await t.page(admin, { viewport: { width: 1280, height: 900 } });
    await page.goto(web.url + "/channels");
    await page.getByRole("link", { name: "Add to Slack", exact: true }).click({ timeout: 60_000 });
    await page.getByRole("link", { name: "Allow" }).click();
    await page.waitForURL(/channels\?slack=connected|\/channels$/, { timeout: 60_000 });

    const open = async (target, all) => {
      await target.goto(web.url + "/channels/slack");
      await target.getByRole("tab", { name: all }).click({ timeout: 60_000 });
    };
    const save = async target => {
      const response = target.waitForResponse(r => r.request().method() === "PATCH" && r.url().endsWith("/channels/slack/channels"));
      await target.getByRole("button", { name: "Save changes", exact: true }).click();
      t.assert.equal((await response).status(), 200);
      await target.getByRole("button", { name: "Discard" }).waitFor({ state: "hidden" });
    };
    const row = name => page.getByRole("row", { name });
    const everywhere = page.getByRole("switch", { name: "Reply without an @mention in all internal channels", exact: true });
    const inChannel = page.getByRole("dialog").getByRole("switch", { name: "Reply without an @mention", exact: true });
    await open(page, /^All/);
    t.assert.equal(await everywhere.isChecked(), false);
    t.assert.equal(await page.getByText("Exception", { exact: true }).count(), 0);
    await t.screenshot(page, "replies-off", { caption: "The switch is at the top of Slack channels and starts off.", fullPage: false });

    // One channel on while the switch is off is an exception.
    await row(/support/).getByRole("button", { name: "Edit" }).click();
    t.assert.equal(await inChannel.isChecked(), false);
    await page.getByText(/Every other new message uses credits, even when Waka decides not to reply/).waitFor();
    await inChannel.click();
    await page.getByRole("button", { name: "Apply" }).click();
    await row(/support.*Exception.*Internal · No @mention needed/).waitFor();
    await save(page);
    t.assert.deepEqual(await saved(), [false, { CSUPPORT: true }]);

    // With the switch on every internal channel replies, and finance is left out.
    await everywhere.click();
    t.assert.equal(await page.getByText(/Internal · No @mention needed/).filter({ visible: true }).count(), 3);
    t.assert.equal(await page.getByText("Exception", { exact: true }).count(), 0);
    await row(/acme-partners.*External · Needs an @mention/).waitFor();
    await row(/finance/).getByRole("button", { name: "Edit" }).click();
    t.assert.equal(await inChannel.isChecked(), true, "the channel shows what applies");
    await inChannel.click();
    await page.getByRole("button", { name: "Apply" }).click();
    await row(/finance.*Exception.*Internal · Needs an @mention/).waitFor();
    await page.getByText("2 unsaved changes").waitFor();
    await page.locator("[data-sonner-toast]").first().waitFor({ state: "hidden" });
    await t.screenshot(page, "replies-on-desktop", { caption: "On for all internal channels. #finance is an exception and #acme-partners has outside people.", fullPage: false });
    await save(page);
    t.assert.deepEqual(await saved(), [true, { CFINANCE: false, CSUPPORT: true }]);
    await open(page, /^All/);
    t.assert.equal(await everywhere.isChecked(), true);
    await row(/finance.*Exception/).waitFor();
    t.assert.equal(await page.getByText("Exception", { exact: true }).filter({ visible: true }).count(), 1);

    // Discard returns to what is saved.
    await everywhere.click();
    await page.getByRole("button", { name: "Discard" }).click();
    t.assert.equal(await everywhere.isChecked(), true);

    // Turning finance back on makes it follow the switch again.
    const phone = await t.page(admin, { viewport: { width: 390, height: 844 } });
    await open(phone, /^All/);
    await phone.getByText("Exception", { exact: true }).filter({ visible: true }).waitFor();
    const fits = target => target.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    t.assert.ok(await fits(phone), "no horizontal scroll at 390px");
    await t.screenshot(phone, "replies-on-390", { caption: "The same page at 390 pixels." });
    await phone.getByRole("listitem").filter({ hasText: "finance" }).getByRole("button", { name: "Edit" }).click();
    const phoneChannel = phone.getByRole("dialog").getByRole("switch", { name: "Reply without an @mention", exact: true });
    t.assert.equal(await phoneChannel.isChecked(), false);
    await phoneChannel.click();
    await t.screenshot(phone, "replies-channel-390", { caption: "A channel keeps a plain on/off switch.", fullPage: false });
    await phone.getByRole("button", { name: "Apply" }).click();
    await save(phone);
    t.assert.deepEqual(await saved(), [true, { CFINANCE: null, CSUPPORT: true }]);

    for (const [locale, all, title, exception] of [
      ["zh", /^全部/, "所有内部频道无需 @ 也能回复", "单独设置"],
      ["pt-BR", /^Todos/, "Responder sem @menção em todos os canais internos", "Exceção"],
      ["de", /^Alle/, "In allen internen Kanälen ohne @Erwähnung antworten", "Ausnahme"],
    ]) {
      await t.api(admin, "/api/auth/update-user", { method: "POST", body: { locale } });
      const translated = await t.page(admin, { locale, viewport: { width: 390, height: 844 } });
      await open(translated, all);
      const toggle = translated.getByRole("switch", { name: title, exact: true });
      t.assert.equal(await toggle.isChecked(), true);
      await toggle.click();
      await translated.getByText(exception, { exact: true }).filter({ visible: true }).waitFor();
      t.assert.ok(await fits(translated), locale + " fits at 390px");
      await t.screenshot(translated, "replies-" + locale + "-390", { caption: "Turned off before saving: #support keeps its own setting." });
      t.assert.deepEqual(translated.errors, []);
    }
    await everywhere.click();
    await save(page);
    t.assert.deepEqual(await saved(), [false, { CFINANCE: null, CSUPPORT: true }]);
    t.assert.deepEqual([...page.errors, ...phone.errors], []);
  } finally {
    await web?.stop();
    await fake.close();
  }
}, { timeout: 240_000 });
