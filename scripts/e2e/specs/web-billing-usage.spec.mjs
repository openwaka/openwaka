import { randomUUID } from "node:crypto";
import { copyFile, mkdir } from "node:fs/promises";

import { test } from "../harness.mjs";
import { setCredits } from "../top-up.mjs";

const directory = "/tmp/usage-parity-shots";
/** Usage is in credits only. */
const CURRENCY = /\p{Sc}|\b(?:USD|EUR|BRL|dollars?|euros?|reais)\b|美元|欧元|雷亚尔/iu;

test("billing and profile: team and personal usage, date ranges and the mobile layout", async t => {
  await mkdir(directory, { recursive: true });
  const capture = async (page, name, caption) => copyFile(await t.screenshot(page, name, { caption }), `${directory}/${name}.png`);
  const noCurrency = async page => t.assert.doesNotMatch(await page.locator("main").innerText(), CURRENCY);
  const admin = await t.user("Alex Chen");
  const team = await t.team(admin, "Studio");
  const member = await t.member(admin, team, "Maya Silva");

  /** `task` names a scheduled task, or an event handler with `event`. */
  async function seed(user, platform, task, event) {
    const chat = randomUUID();
    const automation = randomUUID();
    const visibility = user === admin ? "org" : "personal";
    const [{ id: memberId }] = await t.query('SELECT id FROM member WHERE "organizationId" = $1 AND "userId" = $2', [team.id, user.userId]);
    // The member's own web chat has a fixed ID, so its activity links to Chat.
    await t.query(`INSERT INTO chat (id, "organizationId", platform, "channelId", "chatType") VALUES ($1,$2,$3,$4,'p2p')`,
      [chat, team.id, platform, platform === "web" && !task ? `web:${memberId}:chat` : chat]);
    if (event) {
      await t.query(`INSERT INTO event_source (id, "organizationId", kind, name, "createdByUserId", "webhookAuthMode", "webhookSecretSealed")
        VALUES ($1,$2,'webhook','CRM',$3,'shared_token','sealed')`, [automation, team.id, user.userId]);
      await t.query(`INSERT INTO event_handler (id, "organizationId", "sourceId", title, instruction, visibility, "createdByUserId")
        VALUES ($1,$2,$1,$3,'Tell me about it',$4,$5)`, [automation, team.id, task, visibility, user.userId]);
    } else if (task) await t.query(`INSERT INTO reminder
      (id, "organizationId", "chatId", "createdByUserId", title, instruction, visibility, kind, "timeZone", "localStart", "updatedAt")
      VALUES ($1,$2,$3,$4,$5,'Update report',$6,'once','UTC',now(),now())`,
      [automation, team.id, chat, user.userId, task, visibility]);
    for (let i = 0; i < 30; i++) {
      if (task ? i % 7 !== 0 : i % 4 === 1) continue;
      const turn = randomUUID();
      const anchor = task ? "eve-" + turn : turn;
      const at = new Date(Date.now() - (i * 86_400_000 + 2_000)).toISOString();
      if (task) {
        await t.query(`INSERT INTO message (id, "organizationId", "chatId", role, parts, "turnId", "createdAt")
          VALUES ($1,$2,$3,'user','[]',$1,$4)`, [turn, team.id, chat, at]);
        await t.query(event
          ? `INSERT INTO event_handler_run (id, "organizationId", "handlerId", "sourceId", "turnMessageId", "createdAt", status)
            VALUES ($1,$5,$2,$2,$3,$4,'completed')`
          : `INSERT INTO reminder_occurrence (id, "reminderId", "messageId", "scheduledAt", status)
            VALUES ($1,$2,$3,$4,'executed')`, [randomUUID(), automation, turn, at, ...event ? [team.id] : []]);
      }
      const cost = (5 + (i * 17 + platform.length * 7) % 31) * (user === admin ? 5000 : 2500);
      await t.query(`INSERT INTO message (id, "organizationId", "chatId", role, parts, "turnId", "createdAt", "createdByUserId")
        VALUES ($1,$2,$3,'user','[]',$1,$4,$5)`, [anchor, team.id, chat, at, task && user === admin ? null : user.userId]);
      const model = i > 20 ? null : i % 3 ? "anthropic/claude-sonnet-5.5" : "openai/gpt-6-luna";
      const tokens = model && 100;
      await t.query(`INSERT INTO message
        (id, "organizationId", "chatId", role, parts, "turnId", "createdAt", status, "costMicrosUsd", model, "inputTokens", "cachedInputTokens", "outputTokens")
        VALUES ($1,$2,$3,'assistant','[]',$4,$5,'done',$6,$7,$8,$8,$8)`, [randomUUID(), team.id, chat, anchor, at, cost, model, tokens]);
    }
  }

  await seed(admin, "slack");
  await seed(admin, "web");
  await seed(member, "web");
  await seed(admin, "web", "Weekly sales report");
  await seed(member, "web", "Personal forecast");
  await seed(admin, "web", "New lead alert", true);
  await seed(member, "web", "Personal mail sorter", true);

  const page = await t.page(admin, { viewport: { width: 1440, height: 1100 } });
  const requests = [];
  page.on("request", req => {
    if (new URL(req.url()).pathname.endsWith("/billing")) requests.push(req.url());
  });
  await page.goto("/billing");
  await page.getByRole("heading", { name: "Credits", exact: true }).waitFor();
  t.assert.equal(await page.getByRole("tab", { name: "Reports" }).count(), 0);
  const initialReads = requests.length;
  await page.getByRole("tab", { name: "Usage" }).click();
  await page.getByRole("heading", { name: "Team usage" }).waitFor();
  t.assert.equal(new URL(page.url()).searchParams.get("tab"), "usage");
  t.assert.equal(requests.length, initialReads);
  // An old link to the removed Reports tab opens Usage.
  await page.goto("/billing?tab=reports");
  await page.getByRole("heading", { name: "Team usage" }).waitFor();
  await page.reload();

  const views = page.getByRole("tablist", { name: "Usage" });
  await views.waitFor();
  t.assert.deepEqual(await views.getByRole("tab").allInnerTexts(), ["Overview", "Team", "Activity", "Automations"]);
  await page.getByRole("region", { name: "By channel" }).getByText("Slack").waitFor();
  await page.getByRole("region", { name: "By model" }).getByText("Claude Sonnet 5.5").waitFor();
  const metrics = page.locator("dl");
  t.assert.deepEqual(await metrics.locator("dt").allInnerTexts(), ["Credits used", "Runs", "Automation runs", "Active days", "Team balance"]);
  const bars = page.getByRole("group", { name: /Daily credits/ }).getByRole("button");
  await t.waitFor(async () => await bars.count() === 30);
  await t.waitFor(async () => !await metrics.getByText("—").count());
  await noCurrency(page);
  await capture(page, "billing-overview", "Usage starts with the team's figures, daily credits, and the split by channel and model.");

  await views.getByRole("tab", { name: "Team" }).click();
  await page.getByRole("region", { name: "By member" }).getByText("Maya Silva").waitFor();
  await noCurrency(page);
  await capture(page, "billing-team", "Team shows each member's share.");

  await views.getByRole("tab", { name: "Activity" }).click();
  const activity = page.getByRole("region", { name: "Recent activity" });
  await activity.getByText("Private chat").first().waitFor();
  await activity.getByText("Private automation").first().waitFor();
  await activity.getByText("Weekly sales report").first().waitFor();
  t.assert.equal(await activity.getByRole("row").count(), 31); // The header and the 30 latest rows.
  t.assert.equal(await activity.getByRole("row").filter({ hasText: /Private (chat|automation)/ }).getByRole("link").count(), 0);
  t.assert.equal(await activity.getByRole("link", { name: "Open chat" }).first().getAttribute("href"), "/chat");
  t.assert.match(await activity.getByRole("link", { name: "Open automation" }).first().getAttribute("href"), /^\/reminders\//);
  // An event automation is named, without a page to open.
  t.assert.equal(await activity.getByRole("row").filter({ hasText: "New lead alert" }).first().getByRole("link").count(), 0);
  t.assert.equal(await page.getByText(/Personal (forecast|mail sorter)/).count(), 0);
  await noCurrency(page);
  await capture(page, "billing-activity", "Activity links to what you can open. Other members' private chats and automations have no name or link.");

  await views.getByRole("tab", { name: "Automations" }).click();
  for (const title of ["Weekly sales report", "New lead alert"]) await page.getByRole("region", { name: "By automation" }).getByText(title).waitFor();
  t.assert.equal(await page.getByText(/Personal (forecast|mail sorter)/).count(), 0);
  await noCurrency(page);
  await capture(page, "billing-routines", "Automations lists each automation that used credits. Other members' personal ones share one row.");

  // The open view survives another date range.
  await page.getByRole("button", { name: "7d", exact: true }).click();
  await page.getByRole("region", { name: "By automation" }).waitFor();
  await views.getByRole("tab", { name: "Overview" }).click();
  await t.waitFor(async () => await bars.count() === 7);
  await bars.first().focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  t.assert.ok(await bars.nth(2).evaluate(el => el === document.activeElement));
  const focusedDay = await bars.nth(2).getAttribute("aria-label");
  t.assert.match(focusedDay, /credits/);
  await page.getByRole("tooltip", { name: focusedDay, exact: true }).waitFor();
  await capture(page, "billing-7d-focus", "Keyboard focus shows the date and daily cost for the seven-day view.");
  await bars.last().hover();
  await page.getByRole("tooltip", { name: await bars.last().getAttribute("aria-label"), exact: true }).waitFor();
  await page.getByRole("button", { name: "30d", exact: true }).click();
  await t.waitFor(async () => await bars.count() === 30);
  await page.getByRole("button", { name: "90d", exact: true }).click();
  await t.waitFor(async () => await bars.count() === 90);
  await page.getByRole("button", { name: "Current cycle" }).click();
  await page.getByText("No current billing cycle. Showing the last 30 days.").waitFor();
  await page.getByRole("tab", { name: "Overview" }).first().click();
  await page.getByRole("heading", { name: "Credits", exact: true }).waitFor();
  t.assert.equal(new URL(page.url()).searchParams.has("tab"), false);

  // Profile: an admin's own usage has nothing of the team's.
  await page.goto("/account");
  await page.getByRole("tab", { name: "Profile", selected: true }).waitFor();
  await page.getByRole("tab", { name: "Usage" }).click();
  await page.getByRole("heading", { name: "Your usage" }).waitFor();
  t.assert.equal(new URL(page.url()).searchParams.get("tab"), "usage");
  const hours = page.getByRole("figure").filter({ hasText: "When you work" });
  await t.waitFor(async () => await hours.getByRole("button").count() === 24);
  await page.getByRole("region", { name: "Models" }).getByText("Claude Sonnet 5.5").waitFor();
  t.assert.deepEqual(await metrics.locator("dt").allInnerTexts(), ["Credits used", "Runs", "Automation runs", "Active days"]);
  t.assert.doesNotMatch(await page.locator("main").innerText(), /Maya Silva|By member|Private chat/);
  await noCurrency(page);
  await capture(page, "profile-usage", "Profile has your own usage: figures, daily credits, the hours you work and the models used.");

  const self = await t.page(member);
  await self.goto("/billing?tab=usage");
  await self.getByRole("heading", { name: "Your usage" }).waitFor();
  const ownViews = self.getByRole("tablist", { name: "Usage" });
  await ownViews.waitFor();
  t.assert.deepEqual(await ownViews.getByRole("tab").allInnerTexts(), ["Overview", "Activity", "Automations"]);
  await t.waitFor(async () => !await self.locator("dl").getByText("—").count());
  for (const name of ["Activity", "Automations"]) {
    await ownViews.getByRole("tab", { name }).click();
    for (const title of ["Personal forecast", "Personal mail sorter"]) await self.getByText(title).first().waitFor();
    t.assert.doesNotMatch(await self.locator("body").innerText(), /By member|Alex Chen|Weekly sales report|New lead alert/);
    await noCurrency(self);
  }
  await capture(self, "member-routines", "Members see their own costs and the names of their personal automations alongside the shared balance.");
  // A video still being made holds 400 of the team's 5,000 credits.
  await t.query(`INSERT INTO aisa_async_job ("jobId", "organizationId", status, "heldMicros") VALUES ($1,$2,'pending',1000000)`, [randomUUID(), team.id]);
  await self.goto("/billing");
  await self.getByText("You can use 4,600 now.").waitFor();
  await noCurrency(self);
  await capture(self, "billing-on-hold", "Billing says what is left to use while an unfinished job holds credits.");
  await self.goto("/account?tab=usage");
  await self.getByRole("heading", { name: "When you work" }).waitFor();
  await self.getByRole("region", { name: "Models" }).waitFor();
  await noCurrency(self);

  await t.query('UPDATE "user" SET locale=$1 WHERE id=$2', ["zh", admin.userId]);
  const mobile = await t.page(admin, { locale: "zh", viewport: { width: 375, height: 812 } });
  const fits = () => mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth &&
    [...document.querySelectorAll("figure, section, table, main [role=tablist]")].every(el => el.getBoundingClientRect().right <= window.innerWidth));
  await mobile.goto("/billing?tab=usage");
  await mobile.getByRole("heading", { name: "团队用量" }).waitFor();
  await mobile.getByRole("heading", { name: "按渠道" }).waitFor();
  t.assert.ok(await fits());
  await t.waitFor(async () => !await mobile.locator("dl").getByText("—").count());
  await capture(mobile, "mobile-zh-overview", "The Chinese usage page stacks the breakdowns at 375 pixels.");
  await mobile.getByRole("tab", { name: "动态" }).click();
  await mobile.getByText("Weekly sales report").first().waitFor();
  t.assert.ok(await fits());
  await noCurrency(mobile);
  await capture(mobile, "mobile-zh-activity", "Activity at 375 pixels.");
  await mobile.goto("/account?tab=usage");
  await mobile.getByRole("heading", { name: "你的用量" }).waitFor();
  await mobile.locator("figure").nth(1).waitFor();
  t.assert.ok(await fits());
  await noCurrency(mobile);
  await capture(mobile, "mobile-zh-profile", "Your own usage in Chinese at 375 pixels.");
  for (const screen of [page, self, mobile]) t.assert.deepEqual(screen.errors, []);
}, { billing: true, timeout: 240_000 });

test("billing: a request that credits stopped leads back to its conversation, and colleagues see only a number", async t => {
  const admin = await t.user("Alex Chen");
  const team = await t.team(admin, "Studio");
  const member = await t.member(admin, team, "Maya Silva");
  const page = await t.page(admin, { viewport: { width: 1280, height: 900 } });
  const stopped = target => target.getByRole("region", { name: "Stopped requests" });
  // The first visit gives the team its starter credits.
  await page.goto("/billing");
  await page.getByRole("heading", { name: "Credits", exact: true }).waitFor();
  t.assert.equal(await stopped(page).count(), 0);
  await setCredits(t, team, "empty");
  const ask = async (target, request) => {
    await target.goto("/chat");
    const replies = target.locator(".is-assistant");
    await replies.filter({ hasText: "Your team has no credits right now" }).waitFor({ timeout: 90_000 });
    await target.getByRole("textbox", { name: "Message Setall" }).fill(request);
    await target.getByRole("button", { name: "Send", exact: true }).click();
    await replies.filter({ hasText: "I will start on my own if credits arrive within 24 hours." }).waitFor({ timeout: 60_000 });
  };
  const own = "Compare our three suppliers", theirs = "Plan the surprise for Alex";
  await ask(page, own);
  const self = await t.page(member, { viewport: { width: 390, height: 844 } });
  await ask(self, theirs);
  for (const [target, mine, other, name] of [[page, own, theirs, "admin"], [self, theirs, own, "member-390"]]) {
    await target.goto("/billing");
    await stopped(target).getByText(mine, { exact: true }).waitFor({ timeout: 60_000 });
    await stopped(target).getByText("1 more from other members").waitFor();
    t.assert.equal(await stopped(target).getByRole("link").count(), 1);
    t.assert.ok(!(await target.locator("body").innerText()).includes(other), "nobody reads what a colleague asked for");
    t.assert.ok(await target.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await t.screenshot(target, "stopped-requests-" + name, { caption: "Billing lists the reader's own stopped request with a button to its conversation. A colleague's is only counted." });
  }
  await stopped(page).getByRole("link", { name: "Open conversation: " + own }).click();
  await page.waitForURL("**/chat");
  await page.locator(".is-user").filter({ hasText: own }).waitFor({ timeout: 60_000 });
  for (const target of [page, self]) t.assert.deepEqual(target.errors, []);
}, { billing: true, timeout: 240_000 });
