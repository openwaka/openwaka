import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { test } from "../harness.mjs";

const directory = "/tmp/openwaka-proactive-updates-screenshots";

test("web: system routines, absence cover and usage reports respect team roles", async t => {
  const admin = await t.user("Alex Chen");
  const team = await t.team(admin, "Northwind");
  const member = await t.member(admin, team, "Maya Silva");
  const page = await t.page(admin, { viewport: { width: 1280, height: 860 } });
  await mkdir(directory, { recursive: true });
  async function shot(screen, name, caption) {
    await screen.evaluate(() => document.fonts.ready);
    await t.screenshot(screen, name, { caption });
    await screen.screenshot({ path: directory + "/" + name + ".png", animations: "disabled", fullPage: true });
  }
  const routines = async (screen, zh = false) => {
    await screen.goto("/reminders");
    await screen.getByRole("tab", { name: zh ? "系统例行任务" : "System routines" }).click();
    await screen.getByRole("button", { name: zh ? "心跳检查" : "Heartbeat" }).waitFor();
    await screen.getByRole("button", { name: zh ? "发现工作流" : "Workflow Discovery" }).waitFor();
    t.assert.equal(await screen.getByRole("button", { name: /edit|delete/i }).count(), 0);
  };
  await routines(page);
  await shot(page, "routines", "Two fixed routines have separate controls and no editable instructions.");
  await page.getByRole("button", { name: "Heartbeat" }).click();
  const dialog = page.getByRole("dialog");
  t.assert.equal(await dialog.getByRole("button", { name: /edit|delete/i }).count(), 0);
  await dialog.getByRole("button", { name: "Pause" }).click();
  await dialog.getByRole("button", { name: "Resume" }).waitFor();
  await shot(page, "paused", "An admin paused Heartbeat without changing Workflow Discovery.");
  await routines(page);
  await page.getByRole("button", { name: "Resume" }).click();
  await t.waitFor(async () => await page.getByRole("button", { name: "Pause", exact: true }).count() === 2);
  await page.goto("/members");
  const toggle = screen => screen.getByRole("switch", { name: "Cover for out-of-office teammates" });
  await t.waitFor(() => toggle(page).isEnabled());
  t.assert.equal(await toggle(page).isChecked(), false);
  await toggle(page).click();
  await t.waitFor(() => toggle(page).isChecked());
  await page.reload();
  await t.waitFor(() => toggle(page).isChecked());
  await shot(page, "cover", "The team setting persists after a reload.");

  const chat = randomUUID();
  await t.query(`INSERT INTO chat (id, "organizationId", platform, "channelId", "chatType") VALUES ($1,$2,'slack',$1,'group')`, [chat, team.id]);
  const task = randomUUID();
  await t.query(`INSERT INTO reminder
    (id, "organizationId", "chatId", "createdByUserId", title, instruction, visibility, kind, "timeZone", "localStart", "updatedAt")
    VALUES ($1,$2,$3,$4,'Weekly sales report','Summarize sales','org','once','UTC',now(),now())`,
  [task, team.id, chat, admin.userId]);
  for (let i = 0; i < 8; i++) {
    const turn = randomUUID();
    await t.query(`INSERT INTO message (id,"organizationId","chatId",role,parts,"turnId","createdByUserId","costMicrosUsd",status)
      VALUES ($1,$2,$3,'user','[]',$1,$4,NULL,NULL),($5,$2,$3,'assistant','[]',$1,NULL,12500,'done')`,
    [turn, team.id, chat, member.userId, randomUUID()]);
    if (i < 3) await t.query(`INSERT INTO reminder_occurrence (id,"reminderId","messageId","scheduledAt",status)
      VALUES ($1,$2,$3,$4,'executed')`, [randomUUID(), task, turn, new Date(Date.now() - i * 86_400_000)]);

  }
  await page.goto("/billing?tab=reports");
  await page.getByText("No report yet.").waitFor();
  await shot(page, "empty", "Reports stay empty until an admin requests the first summary.");
  const request = Promise.withResolvers();
  await page.route("**/billing/report", async route => {
    if (route.request().method() === "POST") await request.promise;
    await route.continue();
  });
  await page.getByRole("button", { name: "Generate report" }).click();
  await page.getByText("A new usage report is being generated — this may take a few minutes.").waitFor();
  await shot(page, "generating", "The report stays in progress while the server prepares the snapshot.");
  request.resolve();
  await page.getByRole("button", { name: "Regenerate" }).waitFor();
  const report = page.getByRole("region", { name: "Reports" });
  t.assert.match(await report.innerText(), /8 runs/);
  t.assert.match(await report.innerText(), /Waka ran “Weekly sales report” 3 times for the team/);
  t.assert.match(await report.innerText(), /15 min/);
  t.assert.doesNotMatch(await report.innerText(), /\$|USD/);
  await shot(page, "report", "A 30-day report uses team runs and credits.");
  const self = await t.page(member);
  await routines(self);
  await self.getByText("Team admins manage system routines.").waitFor();
  t.assert.equal(await self.getByRole("button", { name: /^(Pause|Resume)$/ }).count(), 0);
  await self.goto("/members");
  await self.getByText("Ask a team admin to let Waka cover questions aimed at out-of-office teammates.").waitFor();
  await t.waitFor(() => toggle(self).isChecked());
  t.assert.ok(await toggle(self).isDisabled());
  await shot(self, "member", "A member sees the setting and who can change it.");
  await self.goto("/billing?tab=reports");
  await self.getByRole("tab", { name: "Usage" }).waitFor();
  t.assert.equal(await self.getByRole("tab", { name: "Reports" }).count(), 0);
  t.assert.equal(await self.getByText("Workspace impact").count(), 0);
  await t.query('UPDATE "user" SET locale=$1 WHERE id=$2', ["zh", admin.userId]);
  const mobile = await t.page(admin, { locale: "zh", viewport: { width: 375, height: 812 } });
  const fit = async () => t.assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await routines(mobile, true);
  await fit();
  t.assert.ok(await mobile.getByRole("tab", { name: "系统例行任务" }).evaluate(tab => {
    const bounds = tab.getBoundingClientRect();
    const list = tab.closest('[role="tablist"]').getBoundingClientRect();
    return bounds.left >= list.left && bounds.right <= list.right && bounds.bottom <= list.bottom;
  }), "the selected filter must be fully visible");
  await shot(mobile, "mobile-routines", "System routines at 375 pixels in Chinese.");
  await mobile.goto("/members");
  await t.waitFor(() => mobile.getByRole("switch", { name: "为休假中的同事代答" }).isChecked());
  await fit();
  await shot(mobile, "mobile-cover", "The absence setting fits the phone layout.");
  await mobile.goto("/billing?tab=reports");
  await mobile.getByRole("button", { name: "重新生成" }).click();
  await mobile.getByRole("heading", { name: "团队使用概览" }).waitFor();
  await fit();
  await shot(mobile, "mobile-report", "Regenerating replaces the latest report in Chinese.");
  for (const screen of [page, self, mobile]) t.assert.deepEqual(screen.errors, []);
}, { billing: true, timeout: 240_000 });
