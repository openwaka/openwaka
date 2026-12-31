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

  const filter = page.getByRole("button", { name: /^Filter/ });
  const pick = async (box, option) => {
    await filter.click();
    await page.getByRole("combobox", { name: box }).click();
    await page.getByRole("option", { name: option, exact: true }).click();
    await page.keyboard.press("Escape");
    await page.getByRole("combobox", { name: box }).waitFor({ state: "hidden" });
  };
  const tab = name => page.getByRole("tab", { name });
  for (const [name, count] of [["All", 5], ["Active", 4], ["Failing", 1], ["Paused", 1], ["Cancelled", 0]]) await tab(`${name} ${count}`).waitFor();
  await tab("Failing 1").click();
  t.assert.deepEqual(await titles(page), ["Ticket triage"]);
  await tab("All 5").click();

  await filter.click();
  await page.getByRole("combobox", { name: "Filter by trigger" }).click();
  await page.getByRole("option", { name: "System routines" }).waitFor();
  await shot(t, page, "filter-en-1280", "One menu for what starts an automation, who made it and the order.");
  await page.getByRole("option", { name: "On an event", exact: true }).click();
  // The rest of the page can be used at once: the menu is not in the way.
  t.assert.deepEqual(await titles(page), ["Customer email alert", "Refund mentions", "Ticket triage"]);
  await tab("All 3").waitFor();
  await tab("Cancelled 0").click();
  await page.getByText("No matching automations").waitFor();
  await page.getByRole("button", { name: "Clear filters" }).click();
  t.assert.deepEqual(await titles(page), all);
  await page.getByRole("button", { name: "Filter", exact: true }).waitFor();
  await pick("Filter by trigger", "On a schedule");
  t.assert.deepEqual(await titles(page), ["Daily revenue report", "Weekly competitor digest"]);
  await page.getByRole("button", { name: "Filter, 1 set" }).waitFor();
  await shot(t, page, "filter-set-en-1280", "What is set stays in view, and one press takes it away.");
  await page.getByRole("button", { name: "Remove filter: On a schedule" }).click();
  t.assert.deepEqual(await titles(page), all);

  await page.getByRole("searchbox", { name: "Search automations" }).fill("gmail");
  t.assert.deepEqual(await titles(page), ["Customer email alert"]);
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  t.assert.deepEqual(await titles(page), all);
  await pick("Filter by creator", "Kim");
  t.assert.deepEqual(await titles(page), ["Weekly competitor digest"]);
  await pick("Filter by creator", "Anyone's automations");
  await pick("Sort", "Title");
  t.assert.deepEqual(await titles(page), [...all].sort());
  await pick("Sort", "Next run");
  t.assert.deepEqual((await titles(page)).slice(2), ["Customer email alert", "Refund mentions", "Ticket triage"]);

  // Only schedules have planned times. Advance to next week so Sunday runs after 10:00 UTC still have upcoming slots.
  await tab("Calendar").click();
  await page.getByRole("button", { name: "Next week" }).click();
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
  await page.getByText("Couldn't load automations that start on an event.", { exact: false }).waitFor({ timeout: 60_000 });
  await page.getByText("Daily revenue report").waitFor();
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
  await form.getByLabel("What should Setall do?").fill("List the deals that did not move this week.");
  await form.getByRole("tab", { name: "On a schedule", selected: true }).waitFor();
  await shot(t, page, "form-schedule-en-1280", "The schedule side of the form.");
  await form.getByRole("button", { name: "Create automation" }).click();
  await page.getByRole("button", { name: "Open Pipeline review", exact: true }).waitFor();

  await start();
  await form.getByLabel("Title").fill("Large order alert");
  await form.getByLabel("What should Setall do?").fill("Send me the customer and the amount of orders over $500.");
  await form.getByRole("tab", { name: "Webhook" }).click();
  // Switching sides keeps what was typed.
  t.assert.equal(await form.getByLabel("Title").inputValue(), "Large order alert");
  await form.getByText("To watch Gmail, a Slack channel or another app, ask Setall in chat.").waitFor();
  await form.getByText("Everyone on your team can see this automation and its instructions.").waitFor();
  await shot(t, page, "form-event-en-1280", "The event side of the same form.");
  await form.getByRole("tab", { name: "Script" }).click();
  // Nothing is asked of Waka when a script handles the event.
  t.assert.equal(await form.getByLabel("What does the script do?").inputValue(), "Send me the customer and the amount of orders over $500.");
  await form.getByLabel("What does the script do?").fill("");
  await form.getByRole("button", { name: "Create automation" }).click();
  await form.getByText("Enter a script").waitFor();
  await form.getByText("Describe what the script does (at most 2000 characters)").waitFor();
  await form.getByLabel("Title").scrollIntoViewIfNeeded();
  await shot(t, page, "form-script-en-1280", "With Script chosen, the form asks what the script does.");
  await form.getByRole("tab", { name: "Agent" }).click();
  t.assert.equal(await form.getByText("Describe what the script does (at most 2000 characters)").count(), 0);
  await form.getByLabel("What should Setall do?").fill("Send me the customer and the amount of orders over $500.");
  await form.getByRole("button", { name: "Create automation" }).click();
  await page.getByRole("link", { name: "Open setup link" }).waitFor();
  t.assert.equal((await titles(page))[0], "Large order alert");
  // The closing form still shows the same words.
  await page.getByRole("list", { name: "Automations" }).getByText("When a webhook arrives").waitFor();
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

  const link = page.getByRole("link", { name: "Open setup link" });
  const first = await link.getAttribute("href");
  await act("Large order alert", "New setup link");
  await page.waitForFunction(href => ![...document.querySelectorAll("a")].some(a => a.getAttribute("href") === href), first);
  const newest = await link.getAttribute("href");
  // The link is shown once, so hiding the row must not lose it.
  await page.getByRole("searchbox", { name: "Search automations" }).fill("Pipeline");
  await link.waitFor({ state: "detached" });
  await page.getByRole("searchbox", { name: "Search automations" }).fill("");
  t.assert.equal(await link.getAttribute("href"), newest);

  await act("Large order alert", "Delete");
  // The dialog closes once the automation is deleted, even while the list still loads. A second click cannot send again.
  const deleted = Promise.withResolvers();
  const listed = Promise.withResolvers();
  let requests = 0;
  await page.route("**/event-triggers/handlers/*", async route => { requests++; await deleted.promise; await route.continue(); });
  await page.route(`**/api/orgs/${team.id}/event-triggers`, async route => { await listed.promise; await route.continue(); });
  const confirm = page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true });
  await confirm.click();
  await confirm.and(page.locator(":disabled")).waitFor();
  deleted.resolve();
  await page.getByRole("alertdialog").waitFor({ state: "hidden" });
  t.assert.equal(await page.getByRole("button", { name: "Open Large order alert", exact: true }).count(), 1);
  listed.resolve();
  await page.getByRole("button", { name: "Open Large order alert", exact: true }).waitFor({ state: "detached" });
  t.assert.equal(requests, 1);
  t.assert.equal(await saved(), undefined);

  // From the event filter the form starts on the event side, and a schedule saved there still shows up in the list.
  await page.getByRole("button", { name: "Filter" }).click();
  await page.getByRole("combobox", { name: "Filter by trigger" }).click();
  await page.getByRole("option", { name: "On an event", exact: true }).click();
  await start();
  await form.getByRole("tab", { name: "Webhook", selected: true }).waitFor();
  await form.getByRole("tab", { name: "On a schedule" }).click();
  await form.getByLabel("Title").fill("Renewal check");
  await form.getByLabel("What should Setall do?").fill("List the contracts that end this month.");
  await form.getByRole("button", { name: "Create automation" }).click();
  await page.getByRole("button", { name: "Open Renewal check", exact: true }).waitFor();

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
    en: { filter: "Filter", trigger: "Filter by trigger", row: "Open Ticket triage", create: "New automation", event: "Webhook", close: "Close" },
    zh: { filter: "筛选", trigger: "按触发方式筛选", row: "打开「Ticket triage」", create: "新建任务", event: "Webhook", close: "关闭" },
  };
  for (const locale of ["en", "zh"]) {
    const c = copy[locale];
    await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', [locale, owner.userId]);
    for (const [size, viewport] of [["1280", undefined], ["390", PHONE]]) {
      const page = await open({ locale, viewport });
      const name = part => `${part}-${locale}-${size}`;
      await shot(t, page, name("list"), "One list.");
      await page.getByRole("button", { name: c.filter, exact: true }).click();
      await page.getByRole("combobox", { name: c.trigger }).click();
      await page.getByRole("option").first().waitFor();
      await shot(t, page, name("filter"), "The filter menu with what can start an automation.");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await page.getByRole("combobox", { name: c.trigger }).waitFor({ state: "hidden" });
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

test("a channel that is still loading or gone is never shown by its ID or saved", async t => {
  const { team, open } = await seed(t);
  const [{ id: handler }] = await t.query(`SELECT id FROM event_handler WHERE title = 'Refund mentions' AND "organizationId" = $1`, [team.id]);
  const page = await open();
  const answers = [];
  await page.route("**/event-triggers?view=destinations", async route => {
    const { promise, resolve } = Promise.withResolvers();
    answers.push(resolve);
    await route.fulfill({ json: { slackConnected: true, apps: [], channels: await promise } });
  });
  await page.route(`**/api/orgs/${team.id}/event-triggers`, async route => {
    const response = await route.fetch();
    const body = await response.json();
    const items = body.items.map(item => item.id === handler ? { ...item, isCreator: true, deliveryChannel: "chat", deliveryPlatform: "slack", deliverySlackChannel: "C0GONE" } : item);
    await route.fulfill({ response, json: { ...body, items } });
  });
  await page.reload();
  await menu(page, "Refund mentions").click();
  await page.getByRole("menuitem", { name: "Change destination", exact: true }).click();
  const channel = page.getByRole("combobox", { name: "Slack channel" });
  const save = page.getByRole("button", { name: "Save", exact: true });
  await channel.filter({ hasText: "Loading channels…" }).waitFor();
  t.assert.ok(await save.isDisabled());
  await shot(t, page, "channel-loading", "The channel's name is not known yet, so it cannot be saved.");
  for (const answer of answers) answer([{ id: "CDEALS", name: "deals" }]);
  await channel.filter({ hasText: "Choose a channel" }).waitFor();
  t.assert.ok(await save.isDisabled());
  t.assert.equal(await page.getByText("C0GONE").count(), 0);
  await shot(t, page, "channel-gone", "A channel Setall can no longer use has to be chosen again.");
  await channel.click();
  await page.getByRole("option", { name: "#deals" }).click();
  t.assert.ok(await save.isEnabled());
}, { timeout: 120_000 });

test("existing Teams results remain visible when editing without an available destination", async t => {
  const { team, open } = await seed(t);
  const page = await open();
  await page.route(`**/api/orgs/${team.id}/event-triggers`, async route => {
    const response = await route.fetch();
    const body = await response.json();
    const items = body.items.map(item => item.title === "Refund mentions" ? { ...item, isCreator: true, deliveryChannel: "chat", deliveryPlatform: "teams", deliverySlackChannel: null } : item);
    await route.fulfill({ response, json: { ...body, items } });
  });
  await page.reload();
  await page.getByRole("button", { name: "Open Refund mentions", exact: true }).click();
  await page.getByText("Send results to · Microsoft Teams").waitFor();
  await shot(t, page, "teams-destination", "The automation says that its results go to Microsoft Teams.");
  await page.keyboard.press("Escape");
  await menu(page, "Refund mentions").click();
  await page.getByRole("menuitem", { name: "Change destination", exact: true }).click();
  const target = page.getByRole("combobox", { name: "Send results to" });
  const save = page.getByRole("button", { name: "Save", exact: true });
  await target.filter({ hasText: "Microsoft Teams" }).waitFor();
  t.assert.ok(await save.isDisabled());
  await target.click();
  await page.getByRole("option", { name: "Slack DM" }).waitFor();
  t.assert.equal(await page.getByRole("option", { name: "Microsoft Teams" }).count(), 0);
  await page.getByRole("option", { name: "Web chat" }).click();
  t.assert.ok(await save.isEnabled());
}, { timeout: 120_000 });

test("the page title and the buttons beside it never overlap", async t => {
  const { open, owner } = await seed(t);
  for (const locale of ["en", "de"]) {
    await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', [locale, owner.userId]);
    const page = await open({ locale, viewport: { width: 1280, height: 720 } });
    for (const width of [1280, 1024, 820, 768, 640, 360]) {
      await page.setViewportSize({ width, height: 720 });
      if (width < 768) {
        // On a phone the bar has the name of the page, so the title leaves its place to the buttons.
        await page.locator("header").getByText(locale === "de" ? "Automatisierungen" : "Automations", { exact: true }).waitFor();
        t.assert.ok((await page.getByRole("heading", { level: 1 }).boundingBox()).width <= 1, `${locale} ${width}: the title shows once`);
        await shot(t, page, `header-${locale}-${width}`, "The bar has the title, and the buttons stand alone.");
        continue;
      }
      const gap = await page.getByRole("heading", { level: 1 }).evaluate(title => {
        const text = document.createRange();
        text.selectNodeContents(title);
        const a = text.getBoundingClientRect();
        const b = title.parentElement.nextElementSibling.getBoundingClientRect();
        return Math.max(b.left - a.right, b.top - a.bottom);
      });
      t.assert.ok(gap >= 8, `${locale} ${width}: ${gap}px between the title and the buttons`);
      await shot(t, page, `header-${locale}-${width}`, "The title keeps clear of the buttons.");
    }
    await page.getByRole("button", { name: locale === "de" ? "Neue Automatisierung" : "New automation", exact: true }).click();
    const sides = page.getByRole("dialog").getByRole("tablist").last();
    const [inner, outer] = await sides.evaluate(list => [list.scrollWidth, list.parentElement.clientWidth]);
    t.assert.ok(inner <= outer, `${locale}: the schedule and event choice is ${inner}px wide in ${outer}px`);
    await shot(t, page, `form-${locale}-360`, "The choice between a schedule and an event fits a 360 px screen.");
  }
}, { timeout: 180_000 });

test("a site that supplies its own webhook needs no setup guide", async t => {
  const { owner, team } = await seed(t);
  const page = await t.page(owner);
  await page.route(`**/api/orgs/${team.id}/event-triggers`, async route => {
    const response = await route.fetch();
    const data = await response.json();
    const items = data.items.map(item => item.title === "Refund mentions" ? {
      ...item, source: { ...item.source, id: "site_example", kind: "webhook", canManage: true, lastEventAt: null },
    } : item);
    await route.fulfill({ response, json: { ...data, items } });
  });
  await page.goto("/reminders");
  await page.getByRole("button", { name: "Open Refund mentions", exact: true }).click();
  await page.getByText("Tell me who wrote and what they need.", { exact: true }).waitFor();
  t.assert.equal(await page.getByRole("button", { name: "Refresh status" }).count(), 0);
  t.assert.equal(await page.getByText("Waiting for the first request").count(), 0);
});

test("new webhook Teams choices load on demand, retry partial results and keep the chosen channel", async t => {
  const { owner } = await seed(t);
  const page = await t.page(owner);
  let reads = 0;
  const channel = { id: "a".repeat(64), name: "Sales › Deals", personal: false };
  await page.route("**/event-triggers?view=destinations", route => route.fulfill({ json: {
    teamsConnected: true, slackConnected: false, channels: [], apps: [],
  } }));
  await page.route("**/event-triggers?view=teams", route => {
    reads++;
    return route.fulfill({ json: { partial: reads === 1, options: reads === 1 ? [] :
      [channel, { id: "b".repeat(64), name: "", personal: true }] } });
  });
  await page.goto("/reminders");
  await page.getByRole("button", { name: "New automation" }).click();
  const form = page.getByRole("dialog");
  await form.getByRole("tab", { name: "Webhook" }).click();
  await form.getByRole("button", { name: "Use example" }).click();
  const teams = form.getByRole("button", { name: "Microsoft Teams", exact: true });
  await teams.waitFor();
  t.assert.equal(reads, 0);
  await teams.click();
  t.assert.equal(await form.getByRole("link", { name: "Connect Slack first" }).count(), 0);
  await form.getByText("Some Teams destinations could not be checked.").waitFor();
  await shot(t, page, "teams-incomplete", "A partial directory can be checked again.");
  await form.getByRole("button", { name: "Retry" }).click();
  await form.getByRole("button", { name: "Teams private chat" }).click();
  await form.getByRole("searchbox", { name: "Search Teams channels" }).fill("deals");
  await form.getByRole("button", { name: channel.name }).click();
  await form.getByText("Webhook → Sales › Deals").waitFor();
  await shot(t, page, "teams-new-post", "Results go to a new channel post. No old posts are listed.");
  await page.setViewportSize(PHONE);
  await form.getByRole("button", { name: channel.name }).scrollIntoViewIfNeeded();
  await shot(t, page, "teams-phone", "The channel and its audience remain visible on a phone.");
  const submitted = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith("/event-triggers"));
  await form.getByRole("button", { name: "Create automation" }).click();
  const body = (await submitted).postDataJSON();
  t.assert.deepEqual([body.deliveryChannel, body.deliveryPlatform, body.deliveryTeamsTarget], ["chat", "teams", channel.id]);
  // The real API has no installation in this test team. It must reject the fabricated target.
  await form.getByRole("button", { name: "Create automation" }).waitFor();
  await t.waitFor(async () => await form.getByRole("button", { name: "Create automation" }).isEnabled());
  t.assert.equal(await form.getByLabel("Title").inputValue(), "Order notifications");
}, { timeout: 120_000 });
