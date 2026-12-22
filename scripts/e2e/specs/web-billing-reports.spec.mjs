import { randomUUID } from "node:crypto";
import { test } from "../harness.mjs";

test("billing: admins generate and regenerate the usage report, members have no Reports tab", async t => {
  const admin = await t.user("Alex Chen");
  const team = await t.team(admin, "Northwind");
  const member = await t.member(admin, team, "Maya Silva");
  const chat = randomUUID();
  await t.query(`INSERT INTO chat (id, "organizationId", platform, "channelId", "chatType") VALUES ($1,$2,'slack',$1,'group')`, [chat, team.id]);
  const task = randomUUID();
  await t.query(`INSERT INTO reminder
    (id, "organizationId", "chatId", "createdByUserId", title, instruction, visibility, kind, "timeZone", "localStart", "updatedAt")
    VALUES ($1,$2,$3,$4,'Weekly sales report','Summarize sales','org','once','UTC',now(),now())`, [task, team.id, chat, admin.userId]);
  for (let i = 0; i < 8; i++) {
    const turn = randomUUID();
    await t.query(`INSERT INTO message (id, "organizationId", "chatId", role, parts, "turnId", "createdByUserId", "costMicrosUsd", status)
      VALUES ($1,$2,$3,'user','[]',$1,$4,NULL,NULL), ($5,$2,$3,'assistant','[]',$1,NULL,125000,'done')`,
      [turn, team.id, chat, member.userId, randomUUID()]);
    if (i < 3) await t.query(`INSERT INTO reminder_occurrence (id, "reminderId", "messageId", "scheduledAt", status)
      VALUES ($1,$2,$3,$4,'executed')`, [randomUUID(), task, turn, new Date(Date.now() - i * 86_400_000)]);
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
  const text = await page.getByRole("region", { name: "Reports" }).innerText();
  t.assert.match(text, /Generated /);
  t.assert.match(text, /8 runs · \d+ credits/);
  t.assert.match(text, /Waka ran “Weekly sales report” 3 times for the team\./);
  t.assert.match(text, /15 min/);
  t.assert.doesNotMatch(text, /\p{Sc}|USD/u);
  await t.screenshot(page, "report", { caption: "The report covers 30 days of team runs in credits." });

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
