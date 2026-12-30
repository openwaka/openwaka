// An automation nobody reacts to: the question on its page, the weekly pace, and the way back to its schedule.
import { copyFile, mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { test } from "../harness.mjs";

const SHOTS = "/tmp/openwaka-unread-automations-screenshots";
const DAY = 86_400_000;
const PHONE = { width: 375, height: 812 };

async function shot(t, page, name, caption, fullPage = false) {
  await mkdir(SHOTS, { recursive: true });
  await page.evaluate(() => document.fonts.ready.then(() => true));
  t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + " scrolls sideways");
  await copyFile(await t.screenshot(page, name, { caption, fullPage }), `${SHOTS}/${name}.png`);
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
  return { owner, id, open, row, day: offset => day(new Date(slot.getTime() + offset * DAY)), deadline: day(new Date(asked.getTime() + 7 * DAY)) };
}

const banner = page => page.getByRole("status").filter({ has: page.getByRole("button") });
const dark = (page, on) => page.evaluate(value => document.documentElement.classList.toggle("dark", value), on);

test("a question about an unread automation is answered on its page", async t => {
  const { open, row, deadline } = await seed(t, 2);
  const page = await open();
  await banner(page).getByText(`I can’t tell whether anyone reads this. Should it stay as it is? If I don’t hear back by ${deadline}, I’ll run it once a week.`).waitFor();
  t.assert.deepEqual(await banner(page).getByRole("button").allTextContents(), ["Keep", "Pause"]);
  await shot(t, page, "asked-en-1280", "Nobody reacted for a week. The page asks once, with the date from which it would run weekly.");
  await dark(page, true);
  await shot(t, page, "asked-dark-1280", "The question in the dark theme.");
  await dark(page, false);
  const phone = await open({ locale: "zh", viewport: PHONE });
  await banner(phone).getByRole("button", { name: "保持不变" }).waitFor();
  await shot(t, phone, "asked-zh-375", "The question on a phone, in Chinese.");

  await banner(page).getByRole("button", { name: "Keep" }).click();
  await banner(page).waitFor({ state: "detached" });
  t.assert.equal((await row()).status, "active");
  await page.reload();
  await page.getByText("Daily revenue report").first().waitFor();
  t.assert.equal(await banner(page).count(), 0);
  await shot(t, page, "kept-en-1280", "Keep ends the question, and the schedule stays.");
}, { timeout: 180_000 });

test("an unread automation can be paused from the question", async t => {
  const { open, row } = await seed(t, 2);
  const page = await open();
  await banner(page).getByRole("button", { name: "Pause" }).click();
  await page.getByText("This automation is paused and won't run.").waitFor();
  t.assert.equal(await banner(page).getByRole("button", { name: "Keep" }).count(), 0);
  t.assert.equal((await row()).status, "paused");
}, { timeout: 120_000 });

test("without an answer the page, the list and the calendar show the weekly run, and one button brings the schedule back", async t => {
  const { open, row, day: on } = await seed(t, 9);
  const page = await open();
  await banner(page).getByText("I didn’t hear back, so this now runs once a week.").waitFor();
  t.assert.deepEqual(await banner(page).getByRole("button").allTextContents(), ["Back to the usual schedule"]);
  await shot(t, page, "weekly-en-1280", "It runs once a week now, and one button brings the usual schedule back.");
  await dark(page, true);
  await shot(t, page, "weekly-dark-1280", "The weekly pace in the dark theme.");
  await dark(page, false);
  for (const [locale, button] of [["zh", "恢复原来的时间"], ["de", "Zurück zum bisherigen Zeitplan"], ["pt-BR", "Voltar à programação de antes"]]) {
    const phone = await open({ locale, viewport: PHONE });
    await banner(phone).getByRole("button", { name: button }).waitFor();
    if (locale === "zh") await dark(phone, true);
    await shot(t, phone, `weekly-${locale}-375`, "The weekly pace on a phone.");
    await phone.close();
  }

  const list = await open();
  await list.goto("/reminders");
  const item = list.getByRole("listitem").filter({ hasText: "Daily revenue report" });
  // Phones and desktops each have their own line for the next run.
  const next = date => item.getByText(date).filter({ visible: true });
  await next(on(7)).waitFor();
  t.assert.equal(await next(on(1)).count(), 0);
  await shot(t, list, "weekly-list-1280", "The list shows the next run that will really happen.");
  await list.getByRole("tab", { name: "Calendar" }).click();
  const planned = async () => {
    await list.getByRole("button", { name: "Next week" }).waitFor();
    return list.getByText("Daily revenue report").count();
  };
  const thisWeek = await planned();
  await list.getByRole("button", { name: "Next week" }).click();
  await list.getByText("Daily revenue report").first().waitFor();
  t.assert.equal(await planned(), 1, "one run next week");
  t.assert.ok(thisWeek <= 2, "at most the last run and one more this week");
  await shot(t, list, "weekly-calendar-1280", "The calendar has no entries for the slots that are passed over.");

  await banner(page).getByRole("button", { name: "Back to the usual schedule" }).click();
  await banner(page).waitFor({ state: "detached" });
  await shot(t, page, "restored-en-1280", "One tap ends the weekly pace.");
  t.assert.equal((await row()).status, "active");
  await list.goto("/reminders");
  await list.getByRole("tab", { name: "List" }).click();
  await next(on(1)).waitFor();
  await shot(t, list, "restored-list-1280", "The next run is tomorrow again.");
  await list.getByRole("tab", { name: "Calendar" }).click();
  await list.getByRole("button", { name: "Next week" }).click();
  await list.waitForFunction(() => document.body.innerText.split("Daily revenue report").length > 7);
  await shot(t, list, "restored-calendar-1280", "Every day is back in the calendar.");
  t.assert.deepEqual([page.errors, list.errors], [[], []]);
}, { timeout: 240_000 });
