// Failed reads must end in an error with Retry: the account read, the workbench's first load (Scheduled tasks and a
// task page) and the team invite link. Failures are injected in the browser: an aborted request (offline) or a proxy's HTML 502.
import { test } from "../harness.mjs";

const daily = { kind: "weekly", time: "09:00", weekdays: [1, 2, 3, 4, 5, 6, 7] };
const offline = (route) => route.abort("internetdisconnected");
const proxyError = (route) => route.fulfill({ status: 502, contentType: "text/html", body: "<html><body><h1>502 Bad Gateway</h1></body></html>" });

test("workbench: a failed first load shows Retry instead of skeletons", async (t) => {
  const ada = await t.user("Ada");
  const team = await t.team(ada, "Ada Team");
  // A task needs a linked WhatsApp to send to.
  await t.query(`insert into whatsapp_binding ("memberId", "waUserId", "boundAt") select id, $1, now() from member where "organizationId" = $2 and "userId" = $3`, [t.uid("wa-"), team.id, ada.userId]);
  const task = (await t.api(ada, `/api/orgs/${team.id}/reminders`, {
    method: "POST",
    body: { title: "Check prices", instruction: "Check competitor prices", schedule: daily },
  })).reminder;
  // Only the workbench's task list read fails; a task's own detail read (/reminders/:id) still works.
  const list = new RegExp(`/api/orgs/${team.id}/reminders$`);
  const page = await t.page(ada);

  await page.route(list, proxyError);
  await page.goto("/reminders");
  await page.getByRole("alert").filter({ hasText: "Couldn't load this page. Try again in a moment." }).waitFor({ timeout: 60_000 });
  // Nothing was read, so no tab says that there are 0.
  await page.getByRole("tab", { name: "Active", exact: true }).waitFor();
  await t.screenshot(page, "reminders-proxy-error", { caption: "定时任务页：代理返回 HTML 的 502（不是 JSON）时同样显示错误和「Retry」。" });
  await page.unroute(list, proxyError);
  await page.getByRole("button", { name: "Retry" }).click();
  await page.getByText("Check prices").first().waitFor({ timeout: 30_000 });
  await t.screenshot(page, "reminders-retried", { caption: "点「Retry」后任务列表出来了。" });

  await page.route(list, offline);
  await page.goto(`/reminders/${task.id}`);
  await page.getByRole("alert").filter({ hasText: "Couldn't load this page. Can't reach the server." }).waitFor({ timeout: 60_000 });
  await t.screenshot(page, "task-offline", { caption: "任务详情页：工作台第一次读取失败时显示错误和「Retry」，不再一直是骨架。" });
  await page.unroute(list, offline);
  await page.getByRole("button", { name: "Retry" }).click();
  await page.getByRole("heading", { level: 1, name: "Check prices" }).waitFor({ timeout: 30_000 });
  await t.screenshot(page, "task-retried", { caption: "点「Retry」后任务详情正常显示。" });

  // The account's saved language wins over the page's: the Chinese page belongs to a user who starts in Chinese.
  const lin = await t.user("Lin");
  const linTeam = await t.team(lin, "Lin Team");
  const zh = await t.page(lin, { locale: "zh" });
  await zh.route(new RegExp(`/api/orgs/${linTeam.id}/reminders$`), offline);
  await zh.goto("/reminders");
  await zh.getByRole("alert").filter({ hasText: "页面没有加载出来。连不上服务器" }).waitFor({ timeout: 60_000 });
  await zh.getByRole("button", { name: "重试" }).waitFor();
  await t.screenshot(zh, "reminders-offline-zh", { caption: "中文：「页面没有加载出来。连不上服务器，请检查网络后再试。」和「重试」。" });

  // The 502 is the injected proxy error; nothing else may fail on the pages.
  t.assert.deepEqual(page.errors.filter((e) => !/\/api\/me\/context|HTTP 502 \/api\/orgs\/[^/]+\/reminders$/.test(e)), []);
  t.assert.deepEqual(zh.errors.filter((e) => !/\/api\/me\/context/.test(e)), []);
}, { timeout: 150_000 });

test("workbench: a failed account read says why in words and offers Retry", async (t) => {
  const ada = await t.user("Ada");
  await t.team(ada, "Ada Team");
  const context = /\/api\/me\/context(\?|$)/;
  const serverError = (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "internal_error" }) });
  const page = await t.page(ada);
  await page.route(context, serverError);
  await page.goto("/skills");
  await page.getByRole("heading", { level: 1, name: "Could not load your account" }).waitFor({ timeout: 60_000 });
  await page.getByRole("alert").filter({ hasText: "Something went wrong on our side." }).waitFor();
  t.assert.equal(await page.getByText("HTTP 500").count(), 0);
  await t.screenshot(page, "account-error", { caption: "读账号接口返回 500：显示一句说明和「Retry」，不再只有「(HTTP 500)」。" });

  await page.unroute(context, serverError);
  await page.getByRole("button", { name: "Retry" }).click();
  await page.getByRole("heading", { level: 1, name: "Skills" }).waitFor({ timeout: 30_000 });
  t.assert.equal(await page.getByRole("heading", { name: "Could not load your account" }).count(), 0);
  await t.screenshot(page, "account-retried", { caption: "点「Retry」后工作台正常加载。" });
  t.assert.deepEqual(page.errors.filter((e) => !/\/api\/me\/context/.test(e)), []);
}, { timeout: 120_000 });

test("chat apps: a failed channel refresh shows when, in the viewer's own time zone", async (t) => {
  const ada = await t.user("Ada");
  const team = await t.team(ada, "Ada Team");
  const timeZone = "America/Sao_Paulo";
  const page = await t.page(ada);
  // The harness has no per-page time zone; Chrome's DevTools protocol sets one for this page.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTimezoneOverride", { timezoneId: timeZone });
  const channels = new RegExp(`/api/orgs/${team.id}/channels$`);
  const firstRead = page.waitForResponse((res) => channels.test(new URL(res.url()).pathname) && res.status() === 200, { timeout: 60_000 });
  await page.goto("/channels");
  await page.getByRole("heading", { level: 1, name: "Chat apps" }).waitFor({ timeout: 60_000 });
  await firstRead;
  t.assert.equal(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone), timeZone);

  // The next refresh fails: the page keeps the last view and says since when.
  await page.route(channels, offline);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const banner = page.locator('[data-channel-stale="true"]');
  await banner.waitFor({ timeout: 30_000 });
  const clock = (zone) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
  const local = clock(timeZone);
  const shanghai = clock("Asia/Shanghai");
  t.assert.match(await banner.innerText(), /^Status could not be refreshed · \d\d:\d\d$/);
  await t.screenshot(page, "channels-stale-sao-paulo", {
    caption: `浏览器时区设为 ${timeZone}（此刻约 ${local}，上海是 ${shanghai}）：渠道状态刷新失败的横幅「· HH:MM」按浏览器时区显示，不再固定用上海时间。`,
  });
  await page.unroute(channels, offline);
  t.assert.deepEqual(page.errors.filter((e) => !/\/api\/me\/context/.test(e)), []);
}, { timeout: 120_000 });

test("members: a failed invite-link read offers Retry, not Create", async (t) => {
  const ada = await t.user("Ada");
  const team = await t.team(ada, "Ada Team");
  // A live link that people may already have.
  const { token } = await t.api(ada, `/api/orgs/${team.id}/invite-link`, { method: "POST" });
  const linkApi = new RegExp(`/api/orgs/${team.id}/invite-link$`);
  const writes = [];
  const failRead = (route) => {
    if (route.request().method() === "GET") return route.abort("internetdisconnected");
    writes.push(route.request().method());
    return route.continue();
  };
  const page = await t.page(ada);
  await page.route(linkApi, failRead);
  await page.goto("/members");
  await page.getByRole("button", { name: "Invite people" }).first().click({ timeout: 60_000 });
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("tab", { name: "Invite link" }).click();
  await dialog.getByRole("alert").filter({ hasText: "Couldn't load the invite link. Can't reach the server." }).waitFor({ timeout: 30_000 });
  t.assert.equal(await dialog.getByRole("button", { name: "Create link" }).count(), 0);
  await page.waitForTimeout(400);
  await t.screenshot(page, "invite-link-offline", { caption: "读邀请链接时断网：显示错误和「Retry」，没有「Create link」。之前当成没有链接，点「Create link」会把已经发出去的链接换掉。" });

  await page.unroute(linkApi, failRead);
  await dialog.getByRole("button", { name: "Retry" }).click();
  const field = dialog.getByRole("textbox", { name: "Invite link" });
  await field.waitFor({ timeout: 30_000 });
  t.assert.ok((await field.inputValue()).endsWith(`/join/${token}`), "the existing link is shown");
  await t.screenshot(page, "invite-link-retried", { caption: "点「Retry」后显示原来的链接，令牌没变。" });
  const [org] = await t.query(`select "inviteToken" from organization where id = $1`, [team.id]);
  t.assert.equal(org.inviteToken, token);
  t.assert.deepEqual(writes, []);

  // The account's saved language wins over the page's: the Chinese page belongs to a user who starts in Chinese.
  const lin = await t.user("Lin");
  const linTeam = await t.team(lin, "Lin Team");
  const zh = await t.page(lin, { locale: "zh" });
  await zh.route(new RegExp(`/api/orgs/${linTeam.id}/invite-link$`), failRead);
  await zh.goto("/members");
  await zh.getByRole("button", { name: "邀请成员" }).first().click({ timeout: 60_000 });
  await zh.getByRole("dialog").getByRole("tab", { name: "邀请链接" }).click();
  await zh.getByRole("dialog").getByRole("alert").filter({ hasText: "没能读取邀请链接。连不上服务器" }).waitFor({ timeout: 30_000 });
  await t.screenshot(zh, "invite-link-offline-zh", { caption: "中文：邀请链接读取失败时是「没能读取邀请链接。连不上服务器…」和「重试」。" });
  t.assert.deepEqual(writes, []);
  for (const each of [page, zh]) t.assert.deepEqual(each.errors.filter((e) => !/\/api\/me\/context/.test(e)), []);
}, { timeout: 120_000 });
