// Automations: schedules and events share one list, one filter bar and one form.
import { copyFile, mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { test } from "../harness.mjs";

const SHOTS = "/tmp/openwaka-automations-screenshots";
const PHONE = { width: 390, height: 844 };

async function shot(t, page, name, caption, fullPage = false) {
  await mkdir(SHOTS, { recursive: true });
  await page.evaluate(() => document.fonts.ready.then(() => true));
  t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + " scrolls sideways");
  await copyFile(await t.screenshot(page, name, { caption, fullPage }), `${SHOTS}/${name}.png`);
}

/** The database stores UTC without a zone, so a Date would be saved in this machine's own time. */
const ago = days => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, -1);

/** Two schedules and three events of a small team, one of them in trouble. */
async function seed(t) {
  const owner = await t.user("Robin");
  const team = await t.team(owner, "Sales");
  const kim = await t.member(owner, team, "Kim");
  const [{ id: member }] = await t.query('SELECT id FROM member WHERE "userId" = $1 AND "organizationId" = $2', [owner.userId, team.id]);
  await t.query(`INSERT INTO slack_connection (id, "organizationId", "slackTeamId", "slackTeamName", "appId", "botUserId", "botTokenSealed", "updatedAt")
    VALUES ($1, $2, $3, 'Sales', 'AAPP', 'UBOT', 'sealed', now())`, [randomUUID(), team.id, "T" + randomUUID()]);
  const reminder = async (title, weekdays, time, age, by = owner) => {
    await t.api(owner, `/api/orgs/${team.id}/reminders`, { method: "POST", body: { title, instruction: "Send the numbers and what changed.", platform: "web", timeZone: "UTC", schedule: { kind: "weekly", time, weekdays } } });
    await t.query(`UPDATE reminder SET visibility = 'org', "contextMode" = 'task', "createdByUserId" = $1, "createdAt" = now() - $2::interval WHERE title = $3 AND "organizationId" = $4`, [by.userId, age, title, team.id]);
  };
  await reminder("Daily revenue report", [1, 2, 3, 4, 5, 6, 7], "10:00", "2 days");
  await reminder("Weekly competitor digest", [1], "09:00", "4 days", kim);
  const event = async (title, source, handler, age) => {
    const id = t.uid("e-");
    const insert = (table, values) => t.query(`INSERT INTO ${table} (${Object.keys(values).map(key => `"${key}"`)}) VALUES (${Object.keys(values).map((_, i) => "$" + (i + 1))})`, Object.values(values));
    await insert("event_source", { id, organizationId: team.id, createdByUserId: owner.userId, lastEventAt: ago(1 / 24), ...source });
    await insert("event_handler", { id, organizationId: team.id, sourceId: id, title, instruction: "Tell me who wrote and what they need.", visibility: "org",
      createdByUserId: owner.userId, lastRunAt: ago(1 / 24), createdAt: ago(age), ...handler });
    return id;
  };
  await event("Customer email alert", { kind: "app", name: "Gmail · Support", ownerMemberId: member, appTriggerId: "gmail.on_message_received", appTriggerConfig: "{}", appSubscriptionId: t.uid("sub-") },
    { deliveryChannel: "slack_dm" }, 1);
  await event("Refund mentions", { kind: "slack_channel", name: "#support", ownerMemberId: member, slackTeamId: "TSALES", slackChannelId: "CSUPPORT", slackEventTypes: '["message"]' }, {}, 3);
  await event("Ticket triage", { kind: "app", name: "Linear · Customer care", ownerMemberId: member, appTriggerId: "linear.on_issue_created", appTriggerConfig: "{}" }, {}, 5);
  // The seeded Slack connection has a placeholder token, so answer the one request that asks Slack about its channels.
  const open = async (options = {}) => {
    const page = await t.page(owner, options);
    await page.route("**/event-triggers?view=destinations", route => route.fulfill({ json: { slackConnected: true, channels: [], apps: [] } }));
    await page.goto("/reminders");
    await page.getByText("Refund mentions").waitFor({ timeout: 60_000 });
    return page;
  };
  return { owner, team, open };
}

const titles = page => page.getByRole("list", { name: "Automations", exact: true }).locator(":scope > li").evaluateAll(rows =>
  rows.map(row => row.querySelector("button").getAttribute("aria-label").replace(/^Open /, "")));
const menu = (page, title) => page.getByRole("listitem").filter({ has: page.getByRole("button", { name: "Open " + title, exact: true }) }).getByRole("button", { name: "More actions" });

test("schedules and events share one list, its filters, search and sort", async t => {
  const { open } = await seed(t);
  const page = await open();
  const all = ["Customer email alert", "Daily revenue report", "Refund mentions", "Weekly competitor digest", "Ticket triage"];
  t.assert.deepEqual(await titles(page), all);
  for (const line of ["Every day 10:00", "When Gmail gets a new email", "When Slack #support gets a message", "When something new happens in Linear", "Source error"]) {
    await page.getByText(line, { exact: false }).first().waitFor();
  }
  await shot(t, page, "list-en-1280", "Schedules and events in one list: what starts it, where it sends, and its next or last run.");

  const pick = async (box, option) => {
    await page.getByRole("combobox", { name: box }).click();
    await page.getByRole("option", { name: option, exact: true }).click();
  };
  const tab = name => page.getByRole("tab", { name });
  for (const [name, count] of [["All", 5], ["Active", 4], ["Failing", 1], ["Paused", 1], ["Cancelled", 0]]) await tab(`${name} ${count}`).waitFor();
  await tab("Failing 1").click();
  t.assert.deepEqual(await titles(page), ["Ticket triage"]);
  await tab("All 5").click();

  await page.getByRole("combobox", { name: "Filter by trigger" }).click();
  await page.getByRole("option", { name: "System routines" }).waitFor();
  await shot(t, page, "filter-en-1280", "One filter for what starts an automation.");
  await page.getByRole("option", { name: "On an event", exact: true }).click();
  t.assert.deepEqual(await titles(page), ["Customer email alert", "Refund mentions", "Ticket triage"]);
  await tab("All 3").waitFor();
  await pick("Filter by trigger", "On a schedule");
  t.assert.deepEqual(await titles(page), ["Daily revenue report", "Weekly competitor digest"]);
  await pick("Filter by trigger", "All triggers");

  await page.getByRole("searchbox", { name: "Search automations" }).fill("gmail");
  t.assert.deepEqual(await titles(page), ["Customer email alert"]);
  await page.getByRole("searchbox", { name: "Search automations" }).fill("");
  await pick("Filter by creator", "Kim");
  t.assert.deepEqual(await titles(page), ["Weekly competitor digest"]);
  await pick("Filter by creator", "Anyone's automations");
  await pick("Sort", "Title");
  t.assert.deepEqual(await titles(page), [...all].sort());
  await pick("Sort", "Next run");
  t.assert.deepEqual((await titles(page)).slice(2), ["Customer email alert", "Refund mentions", "Ticket triage"]);

  // Only schedules have planned times.
  await tab("Calendar").click();
  await page.getByText("Daily revenue report").first().waitFor();
  t.assert.equal(await page.getByText("Refund mentions").count(), 0);
  await tab("List").click();
  await page.getByText("Refund mentions").waitFor();
  t.assert.equal(await page.getByRole("button", { name: "Run Refund mentions now" }).count(), 0);
  t.assert.equal(await page.getByRole("button", { name: "Run Daily revenue report now" }).count(), 1);
  t.assert.deepEqual(page.errors, []);
}, { timeout: 180_000 });

test("one failing list does not hide the other", async t => {
  const { open, team } = await seed(t);
  const page = await open();
  await page.route(`**/api/orgs/${team.id}/event-triggers`, route => route.fulfill({ status: 500, json: { error: "internal_error" } }));
  await page.reload();
  await page.getByText(/Couldn’t load automations that start on an event/).waitFor({ timeout: 60_000 });
  t.assert.deepEqual(await titles(page), ["Daily revenue report", "Weekly competitor digest"]);
  await shot(t, page, "one-list-failed", "Schedules stay usable when the events cannot be loaded.");
  await page.unroute(`**/api/orgs/${team.id}/event-triggers`);
  await page.getByRole("button", { name: "Retry" }).click();
  await page.getByText("Refund mentions").waitFor();
}, { timeout: 120_000 });

test("one form creates a schedule and an event, and an event can be paused, resumed, redirected and deleted", async t => {
  const { open, owner, team } = await seed(t);
  const page = await open();
  const form = page.getByRole("dialog");
  const start = () => page.getByRole("button", { name: "New automation", exact: true }).click();
  await start();
  await form.getByRole("button", { name: "Create automation" }).click();
  await form.getByText("Enter a title (at most 60 characters)").waitFor();
  await form.getByLabel("Title").fill("Pipeline review");
  await form.getByLabel("What should Waka do?").fill("List the deals that did not move this week.");
  await form.getByRole("tab", { name: "On a schedule", selected: true }).waitFor();
  await shot(t, page, "form-schedule-en-1280", "The schedule side of the form.");
  await form.getByRole("button", { name: "Create automation" }).click();
  await page.getByRole("button", { name: "Open Pipeline review", exact: true }).waitFor();

  await start();
  await form.getByLabel("Title").fill("Large order alert");
  await form.getByLabel("What should Waka do?").fill("Send me the customer and the amount of orders over $500.");
  await form.getByRole("tab", { name: "When something happens" }).click();
  // Switching sides keeps what was typed.
  t.assert.equal(await form.getByLabel("Title").inputValue(), "Large order alert");
  await form.getByText("To watch Gmail, a Slack channel or another app, ask Waka in chat.").waitFor();
  await shot(t, page, "form-event-en-1280", "The event side of the same form.");
  await form.getByRole("tab", { name: "Script" }).click();
  await form.getByRole("button", { name: "Create automation" }).click();
  await form.getByText("Enter a script").waitFor();
  await form.getByRole("tab", { name: "Agent" }).click();
  await form.getByRole("button", { name: "Create automation" }).click();
  await page.getByRole("link", { name: "Open setup link" }).waitFor();
  t.assert.equal((await titles(page))[0], "Large order alert");
  await page.getByText("When a webhook arrives").waitFor();
  await shot(t, page, "event-created-en-1280", "The new automation opens at the top of the list with its setup link.");

  const act = async (title, action) => {
    await menu(page, title).click();
    await page.getByRole("menuitem", { name: action, exact: true }).click();
  };
  const saved = async () => (await t.api(owner, `/api/orgs/${team.id}/event-triggers`)).items.find(item => item.title === "Large order alert");
  await act("Large order alert", "Pause");
  await page.getByText("Paused “Large order alert”").waitFor();
  t.assert.equal((await saved()).status, "paused");
  await page.getByRole("tab", { name: "Paused 2" }).waitFor();
  await act("Large order alert", "Resume");
  await page.getByText("Resumed “Large order alert”").waitFor();
  t.assert.equal((await saved()).status, "active");

  await act("Large order alert", "Change destination");
  await page.getByRole("combobox", { name: "Send results to" }).click();
  await page.getByRole("option", { name: "Slack DM" }).click();
  await shot(t, page, "event-destination-en-1280", "Changing where results go, inside the row.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText("Send results to · Slack DM").waitFor();
  t.assert.equal((await saved()).deliveryChannel, "slack_dm");

  await act("Large order alert", "New setup link");
  await page.getByRole("link", { name: "Open setup link" }).waitFor();
  await act("Large order alert", "Delete");
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: "Open Large order alert", exact: true }).waitFor({ state: "detached" });
  t.assert.equal(await saved(), undefined);

  // A schedule keeps its own actions.
  await act("Pipeline review", "Pause");
  await page.getByText("Paused “Pipeline review”").waitFor();
  await act("Pipeline review", "Resume");
  await page.getByText("Resumed “Pipeline review”").waitFor();
  t.assert.deepEqual(page.errors, []);
}, { timeout: 240_000 });

test("the list, its filter, an event's details and both sides of the form fit a phone and Chinese", async t => {
  const { open, owner } = await seed(t);
  const copy = {
    en: { trigger: "Filter by trigger", row: "Open Ticket triage", create: "New automation", event: "When something happens", close: "Close" },
    zh: { trigger: "按触发方式筛选", row: "打开「Ticket triage」", create: "新建任务", event: "有事件时", close: "关闭" },
  };
  for (const locale of ["en", "zh"]) {
    const c = copy[locale];
    await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', [locale, owner.userId]);
    for (const [size, viewport] of [["1280", undefined], ["390", PHONE]]) {
      const page = await open({ locale, viewport });
      const name = part => `${part}-${locale}-${size}`;
      await shot(t, page, name("list"), "One list.");
      await page.getByRole("combobox", { name: c.trigger }).click();
      await page.getByRole("option").first().waitFor();
      await shot(t, page, name("filter"), "The trigger filter.");
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: c.row, exact: true }).click();
      await page.getByText("Linear · Customer care").waitFor();
      await page.getByRole("button", { name: c.row, exact: true }).scrollIntoViewIfNeeded();
      await shot(t, page, name("event-details"), "An event opens in place with its source, last event and what went wrong.", true);
      await page.getByRole("button", { name: c.create, exact: true }).click();
      const form = page.getByRole("dialog");
      await form.getByRole("textbox").first().waitFor();
      await shot(t, page, name("form-schedule"), "The schedule side of the form.");
      await form.getByRole("tab", { name: c.event }).click();
      await shot(t, page, name("form-event"), "The event side of the form.");
      await form.getByRole("button", { name: c.close }).click();
    }
  }
}, { timeout: 240_000 });
