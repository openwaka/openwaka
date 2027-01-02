// An old question cannot change a daily automation, its list entry or its calendar.
import { randomUUID } from "node:crypto";
import { test } from "../harness.mjs";

const DAY = 86_400_000;
const PHONE = { width: 375, height: 812 };

async function shot(t, page, name, caption, fullPage = false) {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + " scrolls sideways");
  await t.screenshot(page, name, { caption, fullPage });
}

/** The database stores UTC without a zone, so a Date would be saved in this machine's own time. */
const utc = date => date.toISOString().slice(0, -1);
/** As the pages write a day: with the year only when it is another one. */
const day = date => date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC", ...(date.getUTCFullYear() === new Date().getUTCFullYear() ? {} : { year: "numeric" }) });

/** A daily team report in Slack that was asked about some days ago and ran an hour ago. */
async function seed(t, askedDaysAgo) {
  const owner = await t.user("Robin");
  const team = await t.team(owner, "Sales");
  const [{ id: member }] = await t.query('SELECT id FROM member WHERE "userId" = $1 AND "organizationId" = $2', [owner.userId, team.id]);
  await t.query(`INSERT INTO slack_connection (id, "organizationId", "slackTeamId", "slackTeamName", "appId", "botUserId", "botTokenSealed", "updatedAt")
    VALUES ($1, $2, $3, 'Sales', 'AAPP', 'UBOT', 'sealed', now())`, [randomUUID(), team.id, "T" + randomUUID()]);
  const chat = randomUUID();
  await t.query(`INSERT INTO chat (id, "organizationId", platform, "channelId", "chatType", "threadRootId") VALUES ($1, $2, 'slack', 'CSALES', 'group', $3)`, [chat, team.id, member]);
  // The pages show times in the member's own zone.
  await t.query('UPDATE "user" SET "timeZone" = $1 WHERE id = $2', ["UTC", owner.userId]);
  // Its slot is an hour ago, so the next one is tomorrow whenever this runs.
  const now = new Date(), slot = new Date(Math.floor(now / 60_000) * 60_000 - 3_600_000);
  const time = slot.toISOString().slice(11, 16);
  const { id } = await t.api(owner, `/api/orgs/${team.id}/reminders`, { method: "POST", body: { title: "Daily revenue report", instruction: "Send the numbers and what changed.", platform: "web", timeZone: "UTC", schedule: { kind: "weekly", time, weekdays: [1, 2, 3, 4, 5, 6, 7] } } })
    .then(created => created.reminder ?? created);
  await t.query(`UPDATE reminder SET "chatId" = $1, visibility = 'org', "contextMode" = 'task', "updatedAt" = now() - interval '60 days' WHERE id = $2`, [chat, id]);
  await t.query(`INSERT INTO reminder_occurrence (id, "reminderId", "scheduledAt", status) VALUES ($1, $2, $3, 'executed')`, [randomUUID(), id, utc(slot)]);
  const asked = new Date(now - askedDaysAgo * DAY);
  await t.query("INSERT INTO chat_state_cache (key_prefix, cache_key, value) VALUES ('openwaka:quiet-task', $1, $2)", [id, asked.toISOString()]);
  const open = async (options = {}) => {
    await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', [options.locale ?? "en", owner.userId]);
    const page = await t.page(owner, options);
    await page.goto("/reminders/" + id);
    await page.getByText("Daily revenue report").first().waitFor({ timeout: 60_000 });
    return page;
  };
  const row = () => t.query(`SELECT status, "nextRunAt" FROM reminder WHERE id = $1`, [id]).then(([found]) => found);
  return { owner, id, open, row, day: offset => day(new Date(slot.getTime() + offset * DAY)) };
}

const banner = page => page.getByRole("status").filter({ has: page.getByRole("button") });
const dark = (page, on) => page.evaluate(value => document.documentElement.classList.toggle("dark", value), on);

for (const days of [2, 9]) {
  test(`a ${days}-day-old question has no controls and leaves the task active`, async t => {
    const { open, row } = await seed(t, days);
    const page = await open();
    t.assert.equal(await banner(page).count(), 0);
    t.assert.equal((await row()).status, "active");
    await shot(t, page, `daily-${days}-en-1280`, "The original daily schedule remains active, with no response required.");
    await dark(page, true);
    await shot(t, page, `daily-${days}-dark-1280`, "The same daily task in the dark theme.");
    for (const locale of ["zh", "de", "pt-BR"]) {
      const phone = await open({ locale, viewport: PHONE });
      t.assert.equal(await banner(phone).count(), 0);
      if (locale === "zh") await dark(phone, true);
      await shot(t, phone, `daily-${days}-${locale}-375`, "The task keeps its schedule on a phone.");
      await phone.close();
    }
    await page.reload();
    await page.getByText("Daily revenue report").first().waitFor();
    t.assert.equal(await banner(page).count(), 0);
    t.assert.deepEqual(page.errors, []);
  }, { timeout: 180_000 });
}

test("the list and calendar show the original daily schedule even after an unanswered question", async t => {
  const { open, row, day: on } = await seed(t, 9);
  const list = await open();
  await list.goto("/reminders");
  const item = list.getByRole("listitem").filter({ hasText: "Daily revenue report" });
  // Phones and desktops each have their own line for the next run.
  const next = date => item.getByText(date).filter({ visible: true });
  t.assert.equal((await row()).status, "active");
  await next(on(1)).waitFor();
  t.assert.equal(await next(on(7)).count(), 0);
  await shot(t, list, "restored-list-1280", "The next run is tomorrow again.");
  await list.getByRole("tab", { name: "Calendar" }).click();
  await list.getByRole("button", { name: "Next week" }).click();
  await list.waitForFunction(() => document.body.innerText.split("Daily revenue report").length > 7);
  await shot(t, list, "restored-calendar-1280", "Every day is back in the calendar.");
  t.assert.deepEqual(list.errors, []);
}, { timeout: 240_000 });
