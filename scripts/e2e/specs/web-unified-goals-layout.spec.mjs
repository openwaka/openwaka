// Goals with WAKA_FLAG_UNIFIED_GOALS on, beside the rest of the console: the same column,
// empty places, load errors and phone bar, times in the viewer's zone, and a refused Run now told beside its button.
import { randomUUID } from "node:crypto";

import { test } from "../harness.mjs";

const PHONE = { width: 390, height: 844 };
const proxyError = (route) => route.fulfill({ status: 502, contentType: "text/html", body: "<html><body><h1>502 Bad Gateway</h1></body></html>" });
/** What a reader can see: text that is only there for a screen reader is one pixel large. */
const seen = (locator) => locator.evaluateAll((all) => all.filter((el) => { const box = el.getBoundingClientRect(); return box.width > 1 && box.height > 1; }).length);

test("unified goals: the same column, empty places, load errors and phone bar as the other pages", async (t) => {
  const ada = await t.user("Ada");
  const team = await t.team(ada, "Ada Team");
  const bea = await t.member(ada, team, "Bea");
  await t.query(`update "user" set "timeZone" = 'UTC' where id = $1`, [ada.userId]);
  // 09:00 in Tokyo is 00:00 for Ada. The results go to her web chat.
  const [{ id: member }] = await t.query('select id from member where "organizationId" = $1 and "userId" = $2', [team.id, ada.userId]);
  const task = randomUUID(), chat = randomUUID();
  await t.query(`insert into chat (id, "organizationId", platform, "channelId", "chatType", "threadRootId") values ($1, $2, 'web', $3, 'p2p', $4)`, [chat, team.id, `web:${member}:task-${task}`, member]);
  await t.query(`insert into reminder (id, "organizationId", "createdByUserId", "chatId", title, instruction, kind, "minuteOfDay", weekdays, "timeZone", status, "nextRunAt", visibility, "contextMode", "updatedAt")
    values ($1, $2, $3, $4, 'Check prices', 'Check competitor prices', 'weekly', 540, '{1,2,3,4,5,6,7}', 'Asia/Tokyo', 'active', date_trunc('day', now() at time zone 'UTC') at time zone 'UTC' + interval '1 day', 'personal', 'task', now())`, [task, team.id, ada.userId, chat]);

  // Once, at 09:00 on a day in Tokyo.
  const once = randomUUID(), onceChat = randomUUID();
  await t.query(`insert into chat (id, "organizationId", platform, "channelId", "chatType", "threadRootId") values ($1, $2, 'web', $3, 'p2p', $4)`, [onceChat, team.id, `web:${member}:task-${once}`, member]);
  await t.query(`insert into reminder (id, "organizationId", "createdByUserId", "chatId", title, instruction, kind, "localStart", "timeZone", status, "nextRunAt", visibility, "contextMode", "updatedAt")
    values ($1, $2, $3, $4, 'Renew the domain', 'Remind me to renew the domain', 'once', '2099-03-02 09:00', 'Asia/Tokyo', 'active', '2099-03-02 00:00', 'personal', 'task', now())`, [once, team.id, ada.userId, onceChat]);

  const web = await t.stack.startWeb("unified-goals-layout", { WAKA_FLAG_UNIFIED_GOALS: "1", WAKA_BILLING: "1" });
  try {
    const page = await t.page(ada, { viewport: { width: 1440, height: 900 }, timezoneId: "UTC" });
    const open = async (path, heading, on = page) => {
      await on.goto(`${web.url}${path}`);
      await on.getByRole("heading", { level: 1, name: heading, exact: true }).waitFor({ state: "attached", timeout: 120_000 });
    };
    const row = page.getByRole("button", { name: /Check prices/ }).first();
    const empty = page.locator('[data-slot="empty-state"]');

    // One column on every page.
    const left = () => page.getByRole("heading", { level: 1 }).evaluate((el) => Math.round(el.getBoundingClientRect().left));
    await open("/files", "Files");
    const column = await left();
    await open("/goals", "Goals");
    await row.waitFor({ timeout: 60_000 });
    t.assert.equal(await left(), column, "Goals begins where the other pages begin");
    await t.screenshot(page, "goals", { caption: "开关打开：「目标」页和其他页面同宽，标题在同一位置。", fullPage: false });

    // 09:00 in Tokyo, read in UTC.
    await page.getByRole("button", { name: /Renew the domain/ }).first().filter({ hasText: /Mar 2.* 00:00/ }).waitFor();
    await row.click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("Every day 09:00 Asia/Tokyo", { exact: true }).waitFor({ timeout: 30_000 });
    await dialog.getByText(/ 00:00$/).waitFor();

    // A run that did not start says why where it was asked for, and the next try clears it.
    const runs = `**/api/orgs/${team.id}/reminders/${task}/run`;
    await page.route(runs, (route) => route.fulfill({ status: 409, json: { error: "not_runnable" } }));
    await dialog.getByRole("button", { name: "Run now" }).click();
    await dialog.getByRole("alert").filter({ hasText: /^Not run\. / }).waitFor({ timeout: 30_000 });
    t.assert.equal(await dialog.getByText("Running…").count(), 0, "nothing is shown as running");
    await t.screenshot(page, "run-refused", { caption: "弹窗里点「立即运行」没跑成：原因写在按钮下面。", fullPage: false });
    await page.unroute(runs);
    // Within a minute the server gives back the run that just ended.
    await page.route(runs, (route) => route.fulfill({ status: 200, json: { occurrenceId: randomUUID(), status: "delivered", reused: true } }));
    await dialog.getByRole("button", { name: "Run now" }).click();
    await dialog.getByRole("status").filter({ hasText: "Ran less than a minute ago. Wait a moment to run it again." }).waitFor({ timeout: 30_000 });
    t.assert.equal(await dialog.getByRole("alert").count(), 0, "the earlier reason is gone");
    t.assert.equal(await dialog.getByText("Running…").count(), 0, "a run that is over is not shown as running");
    await page.unroute(runs);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });

    await page.getByRole("tab", { name: "Team" }).click();
    await empty.filter({ hasText: "Goals teammates share with you will appear here" }).waitFor({ timeout: 30_000 });
    await t.screenshot(page, "team-empty", { caption: "「团队」没有内容：和其他页面同一种空状态。", fullPage: false });

    // A teammate's search in the shared goals that finds nothing offers Clear.
    await t.query(`update reminder set visibility = 'org' where id = $1`, [task]);
    const other = await t.page(bea, { viewport: { width: 1440, height: 900 }, timezoneId: "UTC" });
    await other.goto(`${web.url}/goals?tab=team`);
    const shared = other.getByRole("button", { name: /Check prices/ }).first();
    await shared.waitFor({ timeout: 60_000 });
    await other.getByRole("searchbox").fill("nothing like this");
    await other.locator('[data-slot="empty-state"]').getByRole("button", { name: "Clear" }).click();
    await shared.waitFor();

    // What did not load says why, and is never told as empty.
    const events = new RegExp(`/api/orgs/${team.id}/event-triggers$`);
    const tasks = new RegExp(`/api/orgs/${team.id}/reminders$`);
    await page.route(events, proxyError);
    await page.goto(`${web.url}/goals`);
    const alert = page.getByRole("alert").filter({ hasText: "Couldn't load" });
    await alert.filter({ hasText: "Couldn't load automations that start on an event. Try again in a moment." }).waitFor({ timeout: 60_000 });
    await row.waitFor({ timeout: 60_000 });
    await t.screenshot(page, "goals-events-failed", { caption: "事件任务没加载出来：原因写成一句话，其余任务照常显示。", fullPage: false });
    await page.route(tasks, proxyError);
    await page.goto(`${web.url}/goals?tab=team`);
    await alert.filter({ hasText: "Couldn't load this page. Try again in a moment." }).waitFor({ timeout: 60_000 });
    t.assert.equal(await alert.count(), 1, "one error for the page");
    t.assert.equal(await empty.count(), 0, "a failed read is not told as an empty team");
    await t.screenshot(page, "goals-failed", { caption: "「目标」没加载出来：一条提示和「重试」，不再同时说「没有内容」。", fullPage: false });
    await page.unroute(events);
    await page.unroute(tasks);
    await alert.getByRole("button", { name: "Retry" }).click();
    await alert.waitFor({ state: "detached", timeout: 60_000 });

    await page.goto(`${web.url}/reminders/unknown`);
    await empty.filter({ hasText: "Automation not found" }).getByRole("link").waitFor({ timeout: 60_000 });
    await t.screenshot(page, "not-found", { caption: "找不到的任务：同一种空状态，带返回「目标」的路径。", fullPage: false });

    // On a phone the bar names the page, once.
    const phone = await t.page(ada, { viewport: PHONE, touch: true, timezoneId: "UTC" });
    const bar = phone.locator("header").first();
    await open("/goals", "Goals", phone);
    await phone.getByRole("button", { name: /Check prices/ }).waitFor({ timeout: 60_000 });
    await t.screenshot(phone, "goals-phone", { caption: "手机：标题只在顶栏出现一次。", fullPage: false });
    await bar.getByText("Goals", { exact: true }).waitFor();
    t.assert.equal(await seen(phone.getByRole("heading", { level: 1 })), 0, "the bar has the name of the page");
    const create = await phone.getByRole("button", { name: "New goal" }).boundingBox();
    const tab = await phone.getByRole("tab", { name: "Team" }).boundingBox();
    t.assert.ok(create.x > tab.x + tab.width, "New goal stands at the right of the tabs");
    t.assert.ok(Math.abs(create.y + create.height / 2 - tab.y - tab.height / 2) <= 2, "New goal is on the line of the tabs");

    await phone.evaluate(() => document.documentElement.classList.add("dark"));
    await phone.getByRole("button", { name: /Check prices/ }).click();
    await phone.getByRole("dialog").getByRole("button", { name: "Run now" }).waitFor({ timeout: 30_000 });
    await t.screenshot(phone, "task-phone-dark", { caption: "手机暗色：任务弹窗。", fullPage: false });

    t.assert.deepEqual([...page.errors, ...phone.errors, ...other.errors].filter((e) => !/502|409|404/.test(e)), []);
  } finally {
    await web.stop();
  }
}, { timeout: 420_000 });
