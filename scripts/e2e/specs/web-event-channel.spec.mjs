import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startFakeSlack } from "../fake-slack.mjs";
import { test } from "../harness.mjs";

test("send an event to a joined Slack channel and change it to the creator's private chat", async t => {
  const owner = await t.user("Robin");
  const team = await t.team(owner, "Sales");
  const [{ id }] = await t.query('SELECT id FROM member WHERE "organizationId" = $1 AND "userId" = $2', [team.id, owner.userId]);
  await t.query('INSERT INTO telegram_binding ("memberId", "telegramUserId", "boundAt") VALUES ($1, $2, now())', [id, "50012030"]);
  const channel = { id: "CSALES", name: "sales", is_member: true, is_channel: true, is_private: false, is_shared: false, is_archived: false };
  const user = { id: "UCREATOR", team_id: "TEVENT", is_restricted: false, profile: { email: owner.email } };
  const fake = await startFakeSlack({ teamId: "TEVENT", handleRequest: async (req, res) => {
    if (req.url.includes("/bot")) return res.writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ ok: true, result: { id: 1, username: "event_test_bot" } }));
    const responses = {
      "conversations.list": { channels: [channel] }, "conversations.info": { channel },
      "conversations.members": { members: [user.id, "UBOT"] }, "users.info": { user },
      "users.lookupByEmail": { user }, "users.list": { members: [user] },
    };
    const data = responses[req.url.split("/").at(-1)];
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: !!data, ...data }));
  } });
  const directory = join(tmpdir(), "event-destinations");
  await mkdir(directory, { recursive: true });
  const shot = async (page, name, caption) => {
    t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const file = await t.screenshot(page, name, { caption, fullPage: false });
    await copyFile(file, join(directory, name + ".png"));
  };
  let web;
  try {
    web = await t.stack.startWeb("event-destinations", { ...fake.env, TELEGRAM_BOT_TOKEN: "123:fake", WAKA_E2E_TELEGRAM_ORIGIN: fake.env.WAKA_E2E_SLACK_ORIGIN });
    const page = await t.page(owner);
    await page.goto(web.url + "/channels");
    await page.getByRole("link", { name: "Add to Slack", exact: true }).click({ timeout: 60_000 });
    await page.getByRole("link", { name: "Allow" }).click();
    await page.getByText("#sales", { exact: true }).first().waitFor({ timeout: 60_000 });
    async function openEvents(page) {
      await page.goto(web.url + "/reminders");
      await page.getByRole("tab", { name: "Calendar" }).click();
      await page.getByRole("button", { name: "Filter", exact: true }).click();
      await page.getByRole("combobox", { name: "Filter by trigger", exact: true }).click();
      await page.getByRole("option", { name: "On an event" }).click();
      await page.keyboard.press("Escape");
      await page.getByRole("tab", { name: "List", selected: true }).waitFor();
    }
    // Without automations there is nothing to filter yet.
    await page.goto(web.url + "/reminders");
    await page.getByRole("button", { name: "New automation" }).click();
    const form = page.getByRole("dialog");
    await form.getByRole("tab", { name: "Webhook" }).click();
    await form.getByLabel("Title").fill("Deal won");
    await form.getByLabel("What should Setall do?").fill("Summarize each new deal and its next steps.");
    await form.getByRole("button", { name: "Slack", exact: true }).click();
    await form.getByRole("tab", { name: "Slack channel" }).click();
    await form.getByRole("searchbox", { name: "Search Slack channels" }).fill("sale");
    await form.getByRole("button", { name: "#sales" }).click();
    await form.getByText("Everyone in the channel can read the result.").waitFor();
    await shot(page, "desktop", "The approval warning and destination appear together before saving.");
    await form.getByRole("button", { name: "Create automation" }).click();
    await page.getByText("Created “Deal won”", { exact: true }).waitFor();
    // Only the events tell that this team has an automation. Until they arrive, the calendar neither says that there is none nor closes the filter.
    const slow = await t.page(owner), arrived = Promise.withResolvers();
    await slow.route(/\/api\/orgs\/[^/]+\/event-triggers$/, async route => { await arrived.promise; await route.continue(); });
    const schedules = slow.waitForResponse(response => /\/api\/orgs\/[^/]+\/reminders$/.test(response.url()));
    await slow.goto(web.url + "/reminders");
    await slow.getByRole("tab", { name: "Calendar" }).click();
    await slow.getByRole("button", { name: "Filter", exact: true }).click();
    const byTrigger = slow.getByRole("combobox", { name: "Filter by trigger", exact: true });
    await byTrigger.waitFor();
    await (await schedules).finished();
    await slow.waitForTimeout(1_000);
    t.assert.equal(await slow.getByText("No automations yet").count(), 0);
    t.assert.ok(await byTrigger.isVisible());
    arrived.resolve();
    await slow.getByText("Nothing runs this week.").waitFor();
    t.assert.ok(await byTrigger.isVisible(), "the filter stays open");
    await slow.close();
    const mobile = await t.page(owner, { viewport: { width: 390, height: 844 } });
    await openEvents(mobile);
    await mobile.getByRole("button", { name: "Open Deal won", exact: true }).click();
    await mobile.getByText("Send results to · #sales", { exact: true }).waitFor();
    await mobile.getByRole("button", { name: "More actions" }).click();
    await mobile.getByRole("menuitem", { name: "Change destination" }).click();
    await mobile.getByRole("combobox", { name: "Send results to" }).click();
    await mobile.getByRole("option", { name: "Telegram" }).waitFor();
    await shot(mobile, "mobile-390", "Only the creator’s linked chats and eligible channels are offered.");
    await mobile.getByRole("option", { name: "Telegram" }).click();
    await mobile.getByRole("button", { name: "Save", exact: true }).click();
    await mobile.getByText("Send results to · Telegram", { exact: true }).waitFor();
    await shot(mobile, "saved-390", "The list shows where the next event result will go.");
  } finally {
    await web?.stop();
    await fake.close();
  }
}, { timeout: 240_000 });
