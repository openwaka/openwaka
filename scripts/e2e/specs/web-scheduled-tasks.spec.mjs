// Scheduled tasks: internal memory tasks stay hidden from task pages and direct operations.
import { visitorPage } from "../analytics-page.mjs";
import { test } from "../harness.mjs";

const daily = { kind: "weekly", time: "09:00", weekdays: [1, 2, 3, 4, 5, 6, 7] };

/** Add user to team as a regular member and make it their active team. */
async function joinAsMember(t, user, team) {
  await t.query(`insert into member (id, "organizationId", "userId", role) values ($1, $2, $3, 'member')`, [t.uid("m-"), team.id, user.userId]);
  await t.api(user, "/api/auth/organization/set-active", { method: "POST", body: { organizationId: team.id } });
}

test("web: internal memory tasks stay hidden from task pages and direct operations", async (t) => {
  const admin = await t.user("Memory Admin");
  const team = await t.team(admin, "Shared Knowledge");
  const member = await t.user("Memory Member");
  await joinAsMember(t, member, team);
  const chatId = t.uid("memory-chat-");
  const taskId = t.uid("memory-task-");
  const turnId = t.uid("memory-turn-");
  const secret = "RESTRICTED_GROUP_TRANSCRIPT";
  await t.query(`insert into chat (id, "organizationId", platform, "channelId", "chatType") values ($1, $2, 'whatsapp', $3, 'group')`, [chatId, team.id, t.uid("whatsapp:e2e:")]);
  await t.query(`insert into reminder (id, "organizationId", "chatId", visibility, "executionMode", title, instruction, "timeZone", kind, "localStart", "everyMinutes", weekdays, status, "updatedAt")
    values ($1, $2, $3, 'org', 'memory', 'Group knowledge', 'Consolidate shared knowledge', 'Asia/Shanghai', 'interval', now(), 360, '{}', 'active', now())`, [taskId, team.id, chatId]);
  await t.query(`update reminder set "nextRunAt" = now() - interval '1 hour' where id = $1`, [taskId]);
  await t.query(`insert into message (id, "turnId", "organizationId", "chatId", role, parts) values ($1, $1, $2, $3, 'user', '[]')`, [turnId, team.id, chatId]);
  await t.query(`insert into message (id, "turnId", "organizationId", "chatId", role, parts, status, "finishedAt") values ($1, $2, $3, $4, 'assistant', $5::jsonb, 'done', now())`, [t.uid("segment-"), turnId, team.id, chatId, JSON.stringify([
    { type: "tool-fetch_messages", toolCallId: "history", state: "output-available", input: {}, output: { messages: [secret] } },
    { type: "text", text: "MEMORY_REVIEW_COMPLETE" },
  ])]);
  await t.query(`insert into reminder_occurrence (id, "reminderId", "scheduledAt", "executedAt", status, "messageId") values ($1, $2, now(), now(), 'executed', $3)`, [t.uid("occurrence-"), taskId, turnId]);
  const ordinaryId = t.uid("ordinary-task-");
  await t.query(`insert into reminder (id, "organizationId", "chatId", visibility, title, instruction, "timeZone", kind, "localStart", "everyMinutes", weekdays, status, "updatedAt")
    values ($1, $2, $3, 'org', 'Customer report', 'Prepare the customer report', 'Asia/Shanghai', 'interval', now(), 360, '{}', 'paused', now())`, [ordinaryId, team.id, chatId]);
  for (const viewer of [admin, member]) {
    const tasks = await t.api(viewer, `/api/orgs/${team.id}/reminders`);
    t.assert.deepEqual(tasks.items.map((item) => item.id), [ordinaryId]);
    t.assert.ok(!JSON.stringify(tasks).includes(secret));
    t.assert.equal((await t.request(`/api/orgs/${team.id}/reminders/${taskId}`, { cookie: viewer.cookie })).status, 404);
    t.assert.equal((await t.request(`/api/orgs/${team.id}/reminders/${taskId}`, { method: "PATCH", body: { status: "paused" }, cookie: viewer.cookie })).status, 404);
    t.assert.equal((await t.request(`/api/orgs/${team.id}/reminders/${taskId}`, { method: "DELETE", cookie: viewer.cookie })).status, 404);
    t.assert.equal((await t.request(`/api/orgs/${team.id}/reminders/${taskId}/run`, { method: "POST", cookie: viewer.cookie })).status, 404);
  }
  for (const [locale, calendar, missing] of [["en", "Calendar", "Automation not found"], ["zh", "日历", "找不到这个自动任务"]]) {
    await t.query(`update "user" set locale = $1 where id = $2`, [locale, admin.userId]);
    const page = await t.page(admin, { locale });
    await page.goto("/reminders");
    await page.getByRole("button", { name: locale === "zh" ? "打开「Customer report」" : "Open Customer report", exact: true }).waitFor({ timeout: 60_000 });
    t.assert.ok(!(await page.locator("body").innerText()).includes("Group knowledge"));
    await t.screenshot(page, `memory-hidden-list-${locale}`, { caption: "定时任务列表仅显示用户任务；自动记忆整理任务及其运行次数不出现在页面中。" });
    await page.getByRole("tab", { name: calendar, exact: true }).click();
    t.assert.ok(!(await page.locator("body").innerText()).includes("Group knowledge"));
    await t.screenshot(page, `memory-hidden-calendar-${locale}`, { caption: "日历也不展示内部记忆整理任务。" });
    await page.goto(`/reminders/${taskId}`);
    await page.getByText(missing, { exact: true }).waitFor();
    t.assert.equal(await page.getByRole("button", { name: locale === "zh" ? "立即运行" : "Run now", exact: true }).count(), 0);
    t.assert.ok(!(await page.locator("body").innerText()).includes(secret));
    await t.screenshot(page, `memory-hidden-detail-${locale}`, { caption: "即使管理员直接访问内部任务地址，也只得到任务不存在，无法编辑或立即运行。" });
    t.assert.deepEqual(page.errors, []);
  }
  const [task] = await t.query('select status from reminder where id = $1', [taskId]);
  t.assert.equal(task.status, "active", "user operations did not change the internal task");
  const [count] = await t.query('select count(*)::int as count from reminder_occurrence where "reminderId" = $1', [taskId]);
  t.assert.equal(count.count, 1, "hidden memory tasks cannot be manually enqueued");
}, { timeout: 120_000 });

test("web: a member without WhatsApp creates a web-chat task from the console", async (t) => {
  const owner = await t.user("Console Web Owner");
  const team = await t.team(owner, "Console Web Tasks");
  const page = await t.page(owner);
  await page.goto("/reminders");
  await page.getByRole("button", { name: "New automation", exact: true }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Title").waitFor();
  t.assert.equal(await dialog.getByText("Send results to", { exact: true }).count(), 0);
  t.assert.equal(await dialog.getByText("Who can see it", { exact: true }).count(), 0);
  t.assert.equal(await dialog.getByText("How it runs", { exact: true }).count(), 0);
  t.assert.equal(await dialog.getByText("Link your WhatsApp", { exact: false }).count(), 0);
  await dialog.getByLabel("Title").fill("Weekly digest");
  await dialog.getByLabel("What should Waka do?").fill("Summarize this week's team updates.");
  await t.screenshot(page, "create-web-task", { caption: "With no WhatsApp linked, Send to is hidden and a new task goes to web chat." });
  await dialog.getByRole("button", { name: "Create automation" }).click();
  await page.getByRole("button", { name: "Open Weekly digest", exact: true }).waitFor({ timeout: 30_000 });
  const { items } = await t.api(owner, `/api/orgs/${team.id}/reminders`);
  t.assert.equal(items.length, 1);
  t.assert.equal(items[0].channel, "web");
  t.assert.equal(items[0].chatType, "p2p");
  t.assert.equal(items[0].visibility, "personal");
  t.assert.equal(items[0].contextMode, "task");
  await t.screenshot(page, "web-task-list", { caption: "The task list shows the web-chat target." });
  // The member's own web chat is managed like any console task: the instruction can change and Run now works.
  const edited = await t.request(`/api/orgs/${team.id}/reminders/${items[0].id}`, {
    method: "PATCH", body: { instruction: "Summarize this week's team updates in three bullets." }, cookie: owner.cookie,
  });
  t.assert.equal(edited.status, 200);
  await page.getByRole("button", { name: "Open Weekly digest", exact: true }).click();
  await page.getByRole("button", { name: "Run now", exact: true }).waitFor();
  t.assert.equal(await page.getByRole("button", { name: "Run now", exact: true }).isEnabled(), true);
  t.assert.ok(!(await page.locator("body").innerText()).includes("private chat"));
  t.assert.deepEqual(page.errors, []);

  await t.query(`update "user" set locale = 'zh' where id = $1`, [owner.userId]);
  const zh = await t.page(owner, { locale: "zh" });
  await zh.goto("/reminders");
  await zh.getByText("网页聊天", { exact: true }).waitFor();
  await zh.getByRole("button", { name: "新建任务", exact: true }).first().click();
  const zhDialog = zh.getByRole("dialog");
  await zhDialog.getByLabel("标题").waitFor();
  t.assert.equal(await zhDialog.getByText("结果发到", { exact: true }).count(), 0);
  t.assert.equal(await zhDialog.getByText("谁能看到", { exact: true }).count(), 0);
  t.assert.equal(await zhDialog.getByText("运行方式", { exact: true }).count(), 0);
  await t.screenshot(zh, "create-web-task-zh", { caption: "中文界面：仅网页聊天时隐藏发送渠道选项，新建任务默认发到网页聊天。" });
  t.assert.deepEqual(zh.errors, []);
}, { timeout: 120_000 });

test("web: the task list keeps an old running task and notes that older finished ones are hidden", async (t) => {
  const admin = await t.user("History Admin");
  const team = await t.team(admin, "Long History");
  // A recurring task from a month ago, then 101 finished tasks created after it.
  await t.query(`insert into reminder (id, "organizationId", visibility, title, instruction, "timeZone", kind, "localStart", "everyMinutes", weekdays, status, "createdAt", "updatedAt")
    values ($1, $2, 'org', 'Weekly digest', 'Send the digest', 'UTC', 'interval', now(), 360, '{}', 'active', now() - interval '30 days', now())`, [t.uid("task-"), team.id]);
  await t.query(`insert into reminder (id, "organizationId", visibility, title, instruction, "timeZone", kind, "localStart", "everyMinutes", weekdays, status, "createdAt", "updatedAt")
    select $2 || n, $1, 'org', 'Done ' || n, 'x', 'UTC', 'interval', now(), 360, '{}', 'cancelled', now() - n * interval '1 minute', now() from generate_series(1, 101) n`, [team.id, t.uid("done-")]);
  const list = await t.api(admin, `/api/orgs/${team.id}/reminders`);
  t.assert.equal(list.hasMore, true);
  t.assert.equal(list.items.length, 101);
  t.assert.ok(list.items.some((item) => item.title === "Weekly digest"));

  const page = await t.page(admin);
  await page.goto("/reminders");
  await page.getByText("Older finished automations are not shown.").waitFor({ timeout: 60_000 });
  await page.getByRole("searchbox", { name: "Search automations" }).fill("Weekly");
  await page.getByText("Weekly digest").first().waitFor();
  await t.screenshot(page, "older-hidden", { caption: "任务很多时：一个月前建的运行中任务仍在列表里，列表下方注明更早的已结束任务未显示。" });
  t.assert.deepEqual(page.errors.filter((e) => !/\/api\/me\/context/.test(e)), []);
}, { timeout: 120_000 });

test("web: console accepts 10-minute interval tasks and rejects shorter intervals with the active floor", async (t) => {
  const owner = await t.user("Interval Owner");
  const team = await t.team(owner, "Interval Team");
  const initial = await t.api(owner, `/api/orgs/${team.id}/reminders`);
  t.assert.equal(initial.minIntervalMinutes, 10);

  const page = await visitorPage(t, owner);
  await page.goto("/reminders");
  await page.getByRole("button", { name: "New automation", exact: true }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Title").fill("Fast pulse");
  await dialog.getByLabel("What should Waka do?").fill("Check build status and alert on failures.");
  await dialog.getByRole("combobox", { name: "Repeat" }).click();
  await page.getByRole("option", { name: "Every N minutes", exact: true }).click();
  const everyInput = dialog.getByLabel("Every N minutes (at least 10)");
  await everyInput.waitFor();
  t.assert.equal(await everyInput.getAttribute("min"), "10");

  // 9 minutes is rejected in the form with our localized error (not blocked by native browser bubbles) and by the API.
  await everyInput.fill("9");
  await dialog.getByRole("button", { name: "Create automation" }).click();
  await dialog.getByRole("alert").filter({ hasText: "The shortest interval is 10 minutes." }).waitFor();
  const tooShort = await t.request(`/api/orgs/${team.id}/reminders`, {
    method: "POST",
    body: { title: "Too fast", instruction: "Check", platform: "web", schedule: { kind: "interval", everyMinutes: 9 } },
    cookie: owner.cookie,
  });
  t.assert.equal(tooShort.status, 400);
  t.assert.equal(tooShort.json?.error, "interval_too_short");

  // Submitting 10 minutes clears the error, succeeds, and appears in the task list.
  await everyInput.fill("10");
  t.assert.equal(await dialog.getByRole("alert").filter({ hasText: "The shortest interval is 10 minutes." }).count(), 0);
  await dialog.getByRole("button", { name: "Create automation" }).click();
  await page.getByRole("button", { name: "Open Fast pulse", exact: true }).waitFor({ timeout: 30_000 });
  const after = await t.api(owner, `/api/orgs/${team.id}/reminders`);
  t.assert.equal(after.items.length, 1);
  t.assert.equal(after.items[0].schedule.kind, "interval");
  t.assert.equal(after.items[0].schedule.everyMinutes, 10);
  const taskEvents = () => t.posthog.events.filter(event => event.properties.org_id === team.id);
  await t.waitFor(() => taskEvents().some(event => event.event === "waka_schedule_save_failed"), { timeout: 20_000 });
  const opens = taskEvents().filter(event => event.event === "waka_schedule_form_opened");
  t.assert.deepEqual(opens.map(event => [event.properties.mode, event.properties.entry_point]), [["create", "task_list"]]);
  const failures = taskEvents().filter(event => event.event === "waka_schedule_save_failed");
  t.assert.deepEqual(failures.map(event => [event.properties.phase, event.properties.reason, event.properties.schedule_kind]), [["validation", "schedule", "interval"]]);
  t.assert.deepEqual(page.errors, []);

  // Chinese locale reflects the 10-minute label, input floor, and localized inline error.
  await t.query(`update "user" set locale = 'zh' where id = $1`, [owner.userId]);
  const zh = await t.page(owner, { locale: "zh" });
  await zh.goto("/reminders");
  await zh.getByRole("button", { name: "新建任务", exact: true }).first().click();
  const zhDialog = zh.getByRole("dialog");
  await zhDialog.getByLabel("标题").fill("快速巡检");
  await zhDialog.getByLabel("要 Waka 做什么").fill("检查服务健康状态");
  await zhDialog.getByRole("combobox", { name: "重复" }).click();
  await zh.getByRole("option", { name: "每隔一段时间", exact: true }).click();
  const zhEvery = zhDialog.getByLabel("每隔几分钟（至少 10）");
  await zhEvery.waitFor();
  t.assert.equal(await zhEvery.getAttribute("min"), "10");
  await zhEvery.fill("5");
  await zhDialog.getByRole("button", { name: "创建任务" }).click();
  await zhDialog.getByRole("alert").filter({ hasText: "最短间隔是 10 分钟。" }).waitFor();
  t.assert.deepEqual(zh.errors, []);

  // Simulated Vercel Hobby floor (minIntervalMinutes: 30) shows the 15-minute polling note up front and on submit.
  const hobby = await t.page(owner, { locale: "zh" });
  await hobby.route(`**/api/orgs/${team.id}/reminders`, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const json = await response.json();
    await route.fulfill({ response, json: { ...json, minIntervalMinutes: 30 } });
  });
  await hobby.goto("/reminders");
  await hobby.getByRole("button", { name: "新建任务", exact: true }).first().click();
  const hobbyDialog = hobby.getByRole("dialog");
  await hobbyDialog.getByLabel("标题").fill("Hobby 巡检");
  await hobbyDialog.getByLabel("要 Waka 做什么").fill("检查数据");
  await hobbyDialog.getByRole("combobox", { name: "重复" }).click();
  await hobby.getByRole("option", { name: "每隔一段时间", exact: true }).click();
  const hobbyEvery = hobbyDialog.getByLabel("每隔几分钟（至少 30）");
  await hobbyEvery.waitFor();
  await hobbyDialog.getByText("当前 Vercel Hobby 免费版每 15 分钟轮询一次，因此最短间隔为 30 分钟。", { exact: true }).waitFor();
  await hobbyEvery.fill("20");
  await hobbyDialog.getByRole("button", { name: "创建任务" }).click();
  await hobbyDialog.getByRole("alert").filter({ hasText: "最短间隔是 30 分钟（当前 Vercel Hobby 免费版每 15 分钟轮询一次）。" }).waitFor();
  t.assert.deepEqual(hobby.errors, []);
}, { timeout: 120_000 });

test("web: the creator edits the instruction of a Slack channel task, an admin must be able to open the channel, and one in a private chat stays locked for admins", async (t) => {
  const admin = await t.user("Slack Lock Admin");
  const team = await t.team(admin, "Slack Lock Team");
  const creator = await t.user("Slack Task Creator");
  await joinAsMember(t, creator, team);

  const chatId = t.uid("slack-chat-");
  const taskId = t.uid("slack-task-");
  await t.query(
    `insert into chat (id, "organizationId", platform, "channelId", "chatType") values ($1, $2, 'slack', $3, 'group')`,
    [chatId, team.id, t.uid("slack:C-e2e:")],
  );
  await t.query(
    `insert into reminder (id, "organizationId", "createdByUserId", "chatId", visibility, title, instruction, "timeZone", kind, "localStart", "everyMinutes", weekdays, status, "updatedAt")
     values ($1, $2, $3, $4, 'org', 'Apartment viewing', 'Remind me about Tuesday 3pm viewing.', 'Asia/Shanghai', 'interval', now(), 120, '{}', 'paused', now())`,
    [taskId, team.id, creator.userId, chatId],
  );

  // Creator opens Edit in the console: detail page uses creator-specific chat-app note (not "someone's private chat"),
  // instruction textarea is enabled, private-chat lock note is absent, and saving works.
  const creatorPage = await t.page(creator);
  await creatorPage.goto(`/reminders/${taskId}`);
  await creatorPage.getByText("This automation was created in a chat app:", { exact: false }).waitFor();
  t.assert.equal(await creatorPage.getByText("someone's private chat", { exact: false }).count(), 0);
  await creatorPage.getByRole("button", { name: "Edit", exact: true }).click();
  const creatorDialog = creatorPage.getByRole("dialog");
  const creatorInstruction = creatorDialog.getByLabel("What should Waka do?");
  await creatorInstruction.waitFor();
  t.assert.equal(await creatorInstruction.isDisabled(), false);
  t.assert.equal(await creatorDialog.getByText("someone's private chat", { exact: false }).count(), 0);
  await creatorInstruction.fill("Remind me about Wednesday 10am viewing.");
  await Promise.all([
    creatorPage.waitForResponse((res) => res.url().endsWith(`/reminders/${taskId}`) && res.request().method() === "PATCH" && res.status() === 200),
    creatorDialog.getByRole("button", { name: "Save automation" }).click(),
  ]);
  await creatorDialog.waitFor({ state: "hidden", timeout: 15_000 });
  await creatorPage.getByText("Remind me about Wednesday 10am viewing.", { exact: true }).waitFor({ timeout: 30_000 });
  const afterEdit = (await t.api(creator, `/api/orgs/${team.id}/reminders/${taskId}`)).reminder;
  t.assert.equal(afterEdit.instruction, "Remind me about Wednesday 10am viewing.");
  t.assert.deepEqual(creatorPage.errors, []);

  // Slack is not connected here, so nothing confirms that this admin can open the channel. The rest of the form still saves.
  const adminPage = await t.page(admin);
  await adminPage.goto(`/reminders/${taskId}`);
  await adminPage.getByText("Its creator, and admins who can open that conversation, can edit the instruction.", { exact: false }).waitFor();
  await adminPage.getByRole("button", { name: "Edit", exact: true }).click();
  const adminDialog = adminPage.getByRole("dialog");
  const adminInstruction = adminDialog.getByLabel("What should Waka do?");
  await adminDialog.getByText("an admin who can open its channel or group, can change the instruction.", { exact: false }).waitFor({ timeout: 15_000 });
  t.assert.equal(await adminInstruction.isDisabled(), true);
  t.assert.equal(await adminInstruction.inputValue(), "Remind me about Wednesday 10am viewing.");
  await t.screenshot(adminPage, "slack-admin-outside", { caption: "For an admin who cannot open the channel, the instruction is locked and a note says why." });
  await adminDialog.getByLabel("Title").fill("Viewing reminder");
  await adminDialog.getByRole("button", { name: "Save automation" }).click();
  await adminDialog.waitFor({ state: "hidden", timeout: 15_000 });
  await adminPage.getByRole("heading", { name: "Viewing reminder" }).waitFor();
  t.assert.equal((await t.api(creator, `/api/orgs/${team.id}/reminders/${taskId}`)).reminder.instruction, "Remind me about Wednesday 10am viewing.");

  // A run in the creator's private chat can use their personal accounts, so its instruction stays locked.
  await t.query(`update chat set "chatType" = 'p2p' where id = $1`, [chatId]);
  await adminPage.reload();
  await adminPage.getByText("someone's private chat", { exact: false }).waitFor();
  await adminPage.getByRole("button", { name: "Edit", exact: true }).click();
  await adminInstruction.waitFor();
  t.assert.equal(await adminInstruction.isDisabled(), true);
  await adminDialog.getByText("someone's private chat", { exact: false }).waitFor();
  t.assert.deepEqual(adminPage.errors, []);
}, { timeout: 120_000 });

test("web: Teams tasks name their destination and preserve shared chat restrictions", async t => {
  const admin = await t.user("Morgan Lee");
  const team = await t.team(admin, "Northwind");
  const creator = await t.user("Alex Chen");
  await joinAsMember(t, creator, team);
  const chatId = t.uid("teams-chat-"), taskId = t.uid("teams-task-"), turnId = t.uid("teams-run-");
  const address = "private-routing-identifier";
  const secret = "private-message-content";
  await t.query(`insert into chat (id, "organizationId", platform, "channelId", "chatType") values ($1,$2,'teams',$3,'group')`,
    [chatId, team.id, address]);
  await t.query(`insert into reminder (id,"organizationId","createdByUserId","chatId",visibility,title,instruction,"timeZone",kind,"localStart","everyMinutes",weekdays,status,"updatedAt")
    values ($1,$2,$3,$4,'org','Project digest','Summarize project milestones and highlight blockers.','UTC','interval',now(),360,'{}','active',now())`,
    [taskId, team.id, creator.userId, chatId]);
  await t.query(`insert into message (id,"turnId","organizationId","chatId",role,parts) values ($1,$1,$2,$3,'user','[]')`, [turnId, team.id, chatId]);
  await t.query(`insert into message (id,"turnId","organizationId","chatId",role,parts,status,"finishedAt") values ($1,$2,$3,$4,'assistant',$5,'done',now())`,
    [t.uid("part-"), turnId, team.id, chatId, JSON.stringify([{ type: "tool-post_message", toolCallId: "posted", state: "output-available", input: { text: secret }, output: { ok: true } }])]);
  await t.query(`insert into reminder_occurrence (id,"reminderId","scheduledAt","executedAt",status,"messageId") values ($1,$2,now(),now(),'executed',$3)`,
    [t.uid("occurrence-"), taskId, turnId]);
  const path = `/api/orgs/${team.id}/reminders/${taskId}`;
  for (const viewer of [creator, admin]) {
    const { reminder } = await t.api(viewer, path);
    t.assert.equal(reminder.channel, "teams");
    t.assert.equal(reminder.runs.length, 1);
    t.assert.equal(reminder.runs[0].channel, "teams");
    for (const hidden of [secret, address]) t.assert.ok(!JSON.stringify(reminder).includes(hidden));
  }
  // The result would go to someone else's chat, so an admin cannot run it.
  const run = await t.request(path + "/run", { method: "POST", cookie: admin.cookie });
  t.assert.equal(run.status, 400);
  t.assert.equal(run.json.error, "private_chat_task");
  const change = await t.request(path, { method: "PATCH", cookie: creator.cookie, body: { visibility: "personal", instruction: "Keep this private" } });
  t.assert.equal(change.status, 400);
  t.assert.equal(change.json.error, "visibility_invalid");
  const page = await t.page(admin);
  await page.goto("/reminders");
  await page.getByRole("button", { name: "Open Project digest", exact: true }).waitFor({ timeout: 60_000 });
  await page.getByText("Microsoft Teams", { exact: true }).first().waitFor();
  await t.screenshot(page, "teams-list", { caption: "An existing Teams task shows its original destination on the task list." });
  await page.getByRole("button", { name: "Open Project digest", exact: true }).click();
  await page.getByText("This automation stays in its original Slack or Teams conversation.", { exact: false }).waitFor();
  t.assert.ok(await page.getByRole("button", { name: "Run now", exact: true }).isDisabled());
  await t.screenshot(page, "teams-detail", { caption: "Run now is disabled for an admin. The note says that only the creator can run it." });
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("an admin who can open its channel or group, can change the instruction.", { exact: false }).waitFor();
  t.assert.ok(await dialog.getByLabel("What should Waka do?").isDisabled());
  await t.screenshot(page, "teams-admin", { caption: "Teams does not confirm that this admin is in the conversation, so the instruction is locked." });
  t.assert.deepEqual(page.errors, []);
  for (const [locale, text, runNow] of [["zh", "任务会发回原来的 Slack 或 Teams 会话", "立即运行"], ["pt-BR", "A automação permanece na conversa original do Slack ou do Teams", "Executar agora"],
    ["de", "Die Automatisierung bleibt in ihrer ursprünglichen Slack- oder Teams-Unterhaltung", "Jetzt ausführen"]]) {
    await t.query('UPDATE "user" SET locale=$1 WHERE id=$2', [locale, creator.userId]);
    const mobile = await t.page(creator, { locale, viewport: { width: 390, height: 880 } });
    await mobile.goto(`/reminders/${taskId}`);
    await mobile.getByText(text, { exact: false }).waitFor();
    t.assert.ok(await mobile.getByRole("button", { name: runNow, exact: true }).isEnabled());
    t.assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await t.screenshot(mobile, "teams-task-" + locale, { caption: "The creator can run the task now. The note names the remaining limits (" + locale + ")." });
    t.assert.deepEqual(mobile.errors, []);
  }
}, { timeout: 150_000 });

test("web: a task's page shows its approved steps and revokes one", async (t) => {
  const creator = await t.user("Approvals Creator");
  const team = await t.team(creator, "Approvals Team");
  const member = await t.user("Approvals Member");
  await joinAsMember(t, member, team);
  const chatId = t.uid("approvals-chat-"), taskId = t.uid("approvals-task-"), plainId = t.uid("approvals-plain-"), accountId = t.uid("approvals-account-");
  await t.query(`insert into chat (id, "organizationId", platform, "channelId", "chatType") values ($1, $2, 'whatsapp', $3, 'group')`, [chatId, team.id, t.uid("whatsapp:e2e:")]);
  for (const [id, title] of [[taskId, "Weekly sales email"], [plainId, "Daily summary"]]) {
    await t.query(`insert into reminder (id, "organizationId", "createdByUserId", "chatId", visibility, "contextMode", title, instruction, "timeZone", kind, "minuteOfDay", weekdays, status, "nextRunAt", "updatedAt")
      values ($1, $2, $3, $4, 'org', 'task', $5, 'Read last week''s orders and email a short summary to my boss.', 'UTC', 'weekly', 540, '{1}', 'active', now() + interval '3 days', now())`, [id, team.id, creator.userId, chatId, title]);
  }
  await t.query(`insert into connection (id, "organizationId", provider, "accountLabel", status, "connectedAccountId", "remoteProjectId", "providerConfigId", "remoteUserId", "updatedAt")
    values ($1, $2, 'gmail', 'sales@harbor.example', 'active', 'grant-1', 'e2e', 'e2e', $2, now())`, [accountId, team.id]);
  for (const [to, grant] of [["boss@harbor.example", "grant-1"], ["finance@harbor.example", "grant-before-reconnect"]]) {
    await t.query(`insert into reminder_tool_consent (id, "organizationId", "reminderId", "connectionId", "connectedAccountId", "actionId", fixed, variable, "approvedByUserId", "approvedAt")
      values ($1, $2, $3, $4, $5, 'gmail.send_email', $6::jsonb, '{body}', $7, '2026-12-21T09:00:00Z')`,
    [t.uid("consent-"), team.id, taskId, accountId, grant, JSON.stringify({ to, subject: "Weekly sales summary" }), creator.userId]);
  }

  const opsId = t.uid("approvals-ops-");
  await t.query(`insert into connection (id, "organizationId", provider, "accountLabel", status, "connectedAccountId", "remoteProjectId", "providerConfigId", "remoteUserId", "updatedAt")
    values ($1, $2, 'gmail', 'ops@harbor.example', 'active', 'grant-ops', 'e2e', 'e2e', $2, now())`, [opsId, team.id]);
  await t.query(`insert into connection_tool_policy ("connectionId", "actionId", mode) values ($1, 'gmail.send_email', 'auto')`, [opsId]);
  const approveOps = () => t.query(`insert into reminder_tool_consent (id, "organizationId", "reminderId", "connectionId", "connectedAccountId", "actionId", fixed, variable, "approvedByUserId", "approvedAt")
    values ($1, $2, $3, $4, 'grant-ops', 'gmail.send_email', '{"to":"ops@harbor.example"}', '{subject,body}', $5, '2026-12-22T09:00:00Z')`, [t.uid("consent-ops-"), team.id, taskId, opsId, creator.userId]);
  await approveOps();

  const page = await t.page(creator);
  let failing = true;
  await page.route("**/approvals", (route) => failing ? route.fulfill({ status: 500, json: { error: "internal" } }) : route.continue());
  await page.goto(`/reminders/${taskId}`);
  await page.getByText("The approved steps could not be loaded.").waitFor({ timeout: 60_000 });
  failing = false;
  await page.getByRole("button", { name: "Retry" }).click();
  const steps = page.getByRole("region", { name: "Approved steps" });
  await steps.waitFor({ timeout: 60_000 });
  t.assert.equal(await steps.getByRole("listitem").count(), 3);
  const [boss, finance, ops] = ["boss", "finance", "To: ops"].map((name) => steps.getByRole("listitem").filter({ hasText: `${name}@harbor.example` }));
  t.assert.match(await boss.innerText(), /Gmail · Send an email · sales@harbor\.example \(team\)\s+To: boss@harbor\.example\s+Subject: Weekly sales summary\s+Waka fills in on each run: Message\s+Approved by Approvals Creator on /);
  t.assert.ok(!(await boss.innerText()).includes("no longer counts"));
  t.assert.match(await finance.innerText(), /no longer counts/, "the account was connected again after this approval");
  t.assert.match(await ops.innerText(), /set to Auto, so runs take this step with or without the approval/);
  await t.screenshot(page, "approved-steps", { caption: "The task page lists the approved steps: account, recipient, what stays the same, who approved it and when. One no longer counts, because the account was connected again. Another runs in any case, because its tool is set to Auto." });

  const approvalMode = (metadata) => t.query("update organization set metadata = $1 where id = $2", [metadata, team.id]);
  await approvalMode('{"approvalMode":"manual"}');
  await page.reload();
  await boss.getByText("Your team uses Manual approval mode, so runs skip this step or ask each time.", { exact: false }).waitFor();
  t.assert.match(await finance.innerText(), /no longer counts/);
  t.assert.match(await ops.innerText(), /set to Auto, so runs take this step/);
  await t.screenshot(page, "approved-steps-manual", { caption: "On Manual, an approval given earlier is paused. A tool set to Auto still runs." });
  await approvalMode("{}");
  await page.reload();
  await boss.waitFor();
  t.assert.ok(!(await boss.innerText()).includes("Manual"), "the approval counts again in another mode");

  await boss.getByRole("button", { name: /^Revoke/ }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByText("Revoke this approval?").waitFor();
  t.assert.match(await dialog.innerText(), /To: boss@harbor\.example/, "the dialog names the step");
  await t.screenshot(page, "revoke-approved-step", { caption: "Revoking says what happens: runs skip the step or ask first, and the rest of the task goes on." });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  t.assert.equal(await steps.getByRole("listitem").count(), 3);
  await boss.getByRole("button", { name: /^Revoke/ }).click();
  await dialog.getByRole("button", { name: "Revoke", exact: true }).click();
  await boss.waitFor({ state: "detached" });
  t.assert.equal(await steps.getByRole("listitem").count(), 2);
  await page.getByText("Approval revoked").waitFor();

  // Approved again in chat while this page was open, so the page holds an approval that is gone.
  await t.query(`delete from reminder_tool_consent where "connectionId" = $1`, [opsId]);
  await approveOps();
  await ops.getByRole("button", { name: /^Revoke/ }).click();
  await dialog.getByText("runs still take the step", { exact: false }).waitFor();
  await t.screenshot(page, "revoke-automatic-step", { caption: "For a tool set to Auto, the dialog says that revoking does not stop the step and where to change that." });
  await dialog.getByRole("button", { name: "Revoke", exact: true }).click();
  await page.getByText("was not revoked. Check the updated list.", { exact: false }).waitFor();
  t.assert.equal(await steps.getByRole("listitem").count(), 2, "still approved");
  await ops.getByRole("button", { name: /^Revoke/ }).click();
  await dialog.getByRole("button", { name: "Revoke", exact: true }).click();
  await ops.waitFor({ state: "detached" });
  const left = await t.query(`select fixed->>'to' as "to" from reminder_tool_consent where "reminderId" = $1`, [taskId]);
  t.assert.deepEqual(left.map((row) => row.to), ["finance@harbor.example"]);

  const reader = await t.page(member, { locale: "zh", viewport: { width: 390, height: 844 } });
  await reader.goto(`/reminders/${taskId}`);
  const zh = reader.getByRole("region", { name: "已批准的步骤" });
  await zh.waitFor({ timeout: 60_000 });
  t.assert.match(await zh.innerText(), /发送给：finance@harbor\.example[\s\S]*Approvals Creator 于 .* 批准/);
  t.assert.equal(await zh.getByRole("button").count(), 0, "a member who does not manage the task only reads");
  t.assert.ok(await reader.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), "no horizontal scroll at 390px");
  await t.screenshot(reader, "approved-steps-phone-zh", { caption: "手机上的中文页面。不能管理这个任务的成员只能看，没有“撤销”按钮。" });

  await page.goto(`/reminders/${plainId}`);
  await page.getByText("Read last week's orders", { exact: false }).waitFor();
  await page.waitForLoadState("networkidle");
  t.assert.equal(await page.getByRole("heading", { name: "Approved steps" }).count(), 0, "a task without approvals shows nothing");
  t.assert.deepEqual([...page.errors.filter((error) => !/^HTTP 500 .*\/approvals$/.test(error)), ...reader.errors], []);
}, { timeout: 240_000 });
