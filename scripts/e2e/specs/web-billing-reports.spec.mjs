import { randomUUID } from "node:crypto";
import { test } from "../harness.mjs";

test("billing: admins generate and regenerate the usage report, members have no Reports tab", async t => {
  const admin = await t.user("Alex Chen");
  const team = await t.team(admin, "Northwind");
  const member = await t.member(admin, team, "Maya Silva");
  const chats = {};
  for (const platform of ["slack", "web", "whatsapp", "telegram"]) {
    chats[platform] = randomUUID();
    await t.query(`INSERT INTO chat (id, "organizationId", platform, "channelId", "chatType") VALUES ($1,$2,$3,$1,'group')`,
      [chats[platform], team.id, platform]);
  }
  const tasks = { "Weekly sales report": "org", "Personal forecast": "personal" };
  for (const [title, visibility] of Object.entries(tasks)) {
    tasks[title] = randomUUID();
    await t.query(`INSERT INTO reminder
      (id, "organizationId", "chatId", "createdByUserId", title, instruction, visibility, kind, "timeZone", "localStart", "updatedAt")
      VALUES ($1,$2,$3,$4,$5,'Summarize sales',$6,'once','UTC',now(),now())`, [tasks[title], team.id, chats.slack, member.userId, title, visibility]);
  }
  // Every run costs 50 credits.
  async function run(daysAgo, platform, task) {
    const turn = randomUUID();
    const at = new Date(Date.now() - daysAgo * 86_400_000 - 2_000).toISOString();
    await t.query(`INSERT INTO message (id, "organizationId", "chatId", role, parts, "turnId", "createdByUserId", "costMicrosUsd", status, "createdAt")
      VALUES ($1,$2,$3,'user','[]',$1,$4,NULL,NULL,$6), ($5,$2,$3,'assistant','[]',$1,NULL,125000,'done',$6)`,
      [turn, team.id, chats[platform], member.userId, randomUUID(), at]);
    if (task) await t.query(`INSERT INTO reminder_occurrence (id, "reminderId", "messageId", "scheduledAt", status)
      VALUES ($1,$2,$3,$4,'executed')`, [randomUUID(), tasks[task], turn, at]);
  }
  // 30 days: 60 Slack, 20 web, 6 WhatsApp, 4 Telegram and 10 scheduled runs.
  for (let day = 0; day < 30; day++) {
    for (let i = 0; i < [2, 3, 1, 4, 2, 0][day % 6]; i++) await run(day, "slack");
    if (day % 3) await run(day, "web");
    if (day % 5 === 1) await run(day, "whatsapp");
    if (day % 8 === 2) await run(day, "telegram");
    if (day % 4 === 0 && day < 28) await run(day, "slack", "Weekly sales report");
    if (day % 10 === 3) await run(day, "slack", "Personal forecast");
  }

  const page = await t.page(admin, { viewport: { width: 1280, height: 900 } });
  await page.goto("/billing");
  await page.getByRole("tab", { name: "Reports" }).click();
  await page.getByText("No report yet.").waitFor();
  t.assert.equal(new URL(page.url()).searchParams.get("tab"), "reports");
  await t.screenshot(page, "empty", { caption: "Reports is empty until an admin generates the first report." });

  // Another admin's run: the page follows it by polling, without a click.
  await t.query(`INSERT INTO workspace_usage_report ("organizationId", status, "updatedAt") VALUES ($1,'generating',now() AT TIME ZONE 'UTC')`, [team.id]);
  await page.reload();
  await page.getByText("Generating the report…").waitFor();
  await t.screenshot(page, "generating", { caption: "The page follows a report that is being generated." });
  await t.query(`UPDATE workspace_usage_report SET status = 'failed' WHERE "organizationId" = $1`, [team.id]);
  await page.getByText("Could not generate the report. Try again.").waitFor();
  await t.screenshot(page, "failed", { caption: "A failed run can be retried." });

  await page.getByRole("button", { name: "Generate report" }).click();
  await page.getByRole("button", { name: "Regenerate" }).waitFor();
  const report = page.getByRole("region", { name: "Reports" });
  const days = report.getByRole("group", { name: /Runs per day/ }).getByRole("button");
  await t.waitFor(async () => await days.count() === 30);
  const text = await report.innerText();
  t.assert.match(text, /Generated /);
  t.assert.match(await report.locator("dl").innerText(), /Runs\s+100\s+Credits used\s+5,000\s+Estimated time saved\s+50 min/);
  t.assert.match(text, /Waka ran “Weekly sales report” 7 times for the team\./);
  t.assert.doesNotMatch(text, /\p{Sc}|USD/u);
  await report.getByRole("img", { name: "Top channels: Slack 60%, Web 20%, Scheduled tasks 10%, Other 10%" }).waitFor();
  const recurring = await report.getByRole("region", { name: "Recurring work" }).innerText();
  t.assert.match(recurring, /Weekly sales report\s+7 runs · 350 credits\s+Private tasks\s+3 runs · 150 credits/);
  t.assert.doesNotMatch(text, /Personal forecast/);
  await t.screenshot(page, "report", { caption: "The report shows 30 days of team runs in credits, with a daily chart and the channel shares." });

  await days.last().hover();
  const today = await days.last().getAttribute("aria-label");
  t.assert.match(today, /Runs: 3 · Credits: 150$/);
  await page.getByRole("tooltip", { name: today, exact: true }).waitFor();
  await t.screenshot(page, "daily", { caption: "Each day shows its runs and credits on hover or focus." });

  // Firefox has no clipboard permission to grant, so the page's own write is recorded.
  await page.evaluate(() => { navigator.clipboard.writeText = async value => { window.copiedReport = value; }; });
  await report.getByRole("button", { name: "Copy" }).click();
  await report.getByRole("button", { name: "Copied" }).waitFor();
  t.assert.match(await page.evaluate(() => window.copiedReport), /^## Workspace impact\n[^]*100 runs · 5,000 credits/);

  const self = await t.page(member);
  await self.goto("/billing?tab=reports");
  await self.getByRole("tab", { name: "Usage" }).waitFor();
  await self.getByRole("heading", { name: "Credits", exact: true }).waitFor();
  t.assert.equal(await self.getByRole("tab", { name: "Reports" }).count(), 0);
  t.assert.equal(await self.getByText("Workspace impact").count(), 0);

  await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', ["zh", admin.userId]);
  const mobile = await t.page(admin, { locale: "zh", viewport: { width: 375, height: 812 } });
  await mobile.goto("/billing?tab=reports");
  await mobile.getByRole("button", { name: "重新生成" }).click();
  await mobile.getByRole("heading", { name: "团队使用概览" }).waitFor();
  t.assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await t.screenshot(mobile, "mobile-zh", { caption: "Regenerating replaces the report, here in Chinese on a phone." });
  for (const screen of [page, self, mobile]) t.assert.deepEqual(screen.errors, []);
}, { billing: true });
