// Setup page: a new team puts Waka in its chat app, connects a tool and invites teammates, sees what each step brings, and has Waka do one thing.
import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

import { visitorPage } from "../analytics-page.mjs";
import { startFakeSlack } from "../fake-slack.mjs";
import { test, waitFor } from "../harness.mjs";

const title = "Get Setall working for your team";

function steps(page) {
  return page.getByRole("list", { name: title });
}

function step(page, name) {
  return steps(page).getByRole("listitem").filter({ has: page.getByRole("heading", { name, exact: true }) });
}

/** Cancel the team's tasks so the one-off due in a minute or two does not run in later specs' scheduler ticks. */
async function cancelTasks(t, user, orgId) {
  const { items } = await t.api(user, `/api/orgs/${orgId}/reminders`);
  for (const { id } of items) await t.api(user, `/api/orgs/${orgId}/reminders/${id}`, { method: "DELETE" });
}

/** The setup page reads progress again when the window regains focus. */
async function refocus(page) {
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
}

test("setup: a new team picks WhatsApp, has Setall do one thing in web chat and sees each step done", async (t) => {
  const admin = await t.user("Ana");
  const page = await t.page(admin);
  await page.goto("/onboarding/org");
  // This stack sets up WhatsApp only, so the choices are WhatsApp and web chat; the first offered app is preselected.
  const where = page.getByRole("group", { name: "Where will your team talk to Setall?" });
  await where.waitFor({ timeout: 60_000 });
  t.assert.deepEqual(await where.getByRole("radio").evaluateAll((radios) => radios.map((radio) => [radio.value, radio.checked])),
    [["whatsapp", true], ["web", false]]);
  await page.getByLabel("Team name").fill("Ana Studio");
  await t.screenshot(page, "where", { caption: "Naming the team also picks where it talks to Setall: the chat apps this deployment offers, or web chat for now." });
  await t.createTeamInBrowser(page, "Ana Studio");
  t.assert.equal(new URL(page.url()).searchParams.get("app"), "whatsapp");
  const [team] = await t.query(`select o.id from organization o join member m on m."organizationId" = o.id where m."userId" = $1`, [admin.userId]);

  await page.getByRole("heading", { name: title, exact: true }).waitFor({ timeout: 60_000 });
  const app = step(page, "Link your WhatsApp");
  t.assert.equal(await app.getByRole("link", { name: "Link WhatsApp" }).getAttribute("href"), "/channels?connect=whatsapp");
  t.assert.equal(await steps(page).getByText("Done", { exact: true }).count(), 0);
  await t.screenshot(page, "setup", { caption: "Without a Slack app: link the chosen app, connect a tool, invite teammates, and have Setall do one thing at any time." });

  // With no chat app linked yet, the first task's result comes to web chat, so there is nothing to choose.
  const trial = page.getByRole("region", { name: "Have Setall do one thing" });
  t.assert.equal(await trial.getByRole("combobox", { name: "Send results to" }).count(), 0);
  await trial.getByRole("textbox", { name: "Have Setall do one thing" }).fill("Summarize this week's competitor news.");
  await trial.getByRole("button", { name: "Let Setall do it" }).click();
  await trial.getByText("On it. The result arrives in Web chat in a minute or two.", { exact: true }).waitFor({ timeout: 30_000 });
  await t.screenshot(page, "first-task", { caption: "Let Setall do it starts a one-off task right away; its result comes to web chat like any scheduled result." });
  const { items } = await t.api(admin, `/api/orgs/${team.id}/reminders`);
  t.assert.deepEqual(items.map(({ title: name, instruction, channel, visibility, schedule }) => ({ name, instruction, channel, visibility, kind: schedule.kind })),
    [{ name: "Summarize this week's competitor news.", instruction: "Summarize this week's competitor news.", channel: "web", visibility: "personal", kind: "once" }]);
  const startsIn = Date.parse(items[0].nextRunAt) - Date.now();
  t.assert.ok(startsIn > 0 && startsIn <= 3 * 60_000, `runs within a few minutes: ${items[0].nextRunAt}`);

  // Each step is done from the team's real state.
  await t.query(
    `insert into mcp_server (id, "organizationId", name, url, "createdByUserId", "updatedAt") values ($1, $2, 'Shop', $3, $4, now())`,
    [t.uid("e2e-"), team.id, "https://mcp.example.test/mcp", admin.userId],
  );
  await t.member(admin, { id: team.id }, "Ben");
  await refocus(page);
  for (const name of ["Connect a tool", "Invite your teammates"]) {
    await step(page, name).getByText("Done", { exact: true }).waitFor({ timeout: 30_000 });
  }
  t.assert.equal(await step(page, "Link your WhatsApp").getByText("Done", { exact: true }).count(), 0);
  await t.screenshot(page, "steps-done", { caption: "With a tool connected and a teammate, those steps show Done; WhatsApp is still to link." });

  await page.getByRole("button", { name: "Finish setup" }).click();
  await page.waitForURL((url) => url.pathname === "/chat", { timeout: 60_000 });
  t.assert.deepEqual(page.errors, []);
  await cancelTasks(t, admin, team.id);
}, { timeout: 180_000 });

test("setup card: a member finds the steps left at the bottom of the sidebar until all are done", async (t) => {
  // A team made before the setup page existed: its members never saw it.
  const admin = await t.user("Lia");
  const team = await t.team(admin, "Lia Shop");
  // The sidebar has a ring with the steps, and a click shows the rest.
  const page = await t.page(admin);
  await page.goto("/reminders");
  const card = page.getByRole("button", { name: /^Set up Setall/ });
  await card.waitFor({ timeout: 60_000 });
  t.assert.equal(await card.innerText(), "0/3\nSet up Setall");
  await card.click();
  const details = page.getByRole("dialog", { name: "Set up Setall" });
  await details.getByText("0/3 done", { exact: true }).waitFor();
  // Opened from the keyboard, a second Enter goes on with setup. It must not hide the guide for good.
  await page.keyboard.press("Escape");
  await details.waitFor({ state: "detached" });
  await card.press("Enter");
  await details.waitFor();
  await waitFor(() => details.getByRole("link", { name: "Continue setup" }).evaluate((el) => el === document.activeElement), { timeout: 5_000, message: "the way on has the focus" });
  await t.screenshot(page, "sidebar-card", { caption: "A member of a team with steps left sees Set up Setall at the bottom of the sidebar, with the steps done so far. A click shows the way back to setup." });

  await details.getByRole("link", { name: "Continue setup" }).click();
  await page.getByRole("heading", { name: title, exact: true }).waitFor({ timeout: 60_000 });
  t.assert.equal(await card.count(), 0, "not on the setup page itself");
  await page.getByRole("link", { name: "Automations", exact: true }).click();
  await card.waitFor({ timeout: 30_000 });

  // Hiding it holds for this team in this browser.
  await card.click();
  await details.getByRole("button", { name: "Hide setup guide" }).click();
  t.assert.equal(await card.count(), 0);
  await page.reload();
  await page.getByRole("link", { name: "Automations", exact: true }).waitFor({ timeout: 60_000 });
  t.assert.equal(await card.count(), 0, "stays hidden after a reload");

  // A teammate sees one step done. The card counts their WhatsApp once it is linked, and goes once the last step is done.
  const ben = await t.member(admin, team, "Ben");
  const benPage = await t.page(ben, { appearance: "sidebar=wide" });
  await benPage.goto("/reminders");
  const benCard = benPage.getByRole("link", { name: /^Set up Setall/ });
  await benCard.waitFor({ timeout: 60_000 });
  t.assert.match(await benCard.innerText(), /^Set up Setall\s+1\/3/);
  await t.screenshot(benPage, "sidebar-card-wide", { caption: "The wide sidebar has the same as one card that leads to setup." });
  const [member] = await t.query(`select id from member where "organizationId" = $1 and "userId" = $2`, [team.id, ben.userId]);
  await t.query(`insert into whatsapp_binding ("memberId", "waUserId", "boundAt", "teamNumber") values ($1, $2, now(), $3)`, [member.id, t.uid("wa-"), t.stack.env.WHATSAPP_DISPLAY_NUMBER]);
  await benPage.getByRole("link", { name: "Chat apps", exact: true }).click();
  await waitFor(async () => /^Set up Setall\s+2\/3/.test(await benCard.innerText()), { timeout: 30_000, message: "the card counts the linked chat app" });
  await t.query(
    `insert into mcp_server (id, "organizationId", name, url, "createdByUserId", "updatedAt") values ($1, $2, 'Shop', $3, $4, now())`,
    [t.uid("e2e-"), team.id, "https://mcp.example.test/mcp", admin.userId],
  );
  await benPage.getByRole("link", { name: "Automations", exact: true }).click();
  await waitFor(async () => (await benCard.count()) === 0, { timeout: 30_000, message: "the card goes once every step is done" });
  t.assert.deepEqual(page.errors, []);
  t.assert.deepEqual(benPage.errors, []);
}, { timeout: 180_000 });

test("setup: a new team picks Telegram, links it on the setup page and has Setall reply there", async (t) => {
  const token = "123456:e2e-setup-token";
  const sender = 778899101;
  const botCalls = [];
  const fake = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const input = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    if (!req.url?.startsWith(`/bot${token}/`)) {
      res.writeHead(404).end();
      return;
    }
    const method = req.url.split("/").at(-1);
    const id = botCalls.length + 1000;
    botCalls.push({ method, input });
    const result = method === "getMe" ? { id: 123456, is_bot: true, first_name: "Setall", username: "WakaSetupBot" }
      : method === "sendMessage" ? { message_id: id, date: 1780000000, chat: { type: "private", id: Number(input.chat_id) }, text: input.text }
        : true;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true, result }));
  }).listen(0, "127.0.0.1");
  await once(fake, "listening");
  const fakeOrigin = `http://127.0.0.1:${fake.address().port}`;
  const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
  let web;
  try {
    web = await t.stack.startWeb("web-setup-telegram", { ...stackEnv, TELEGRAM_BOT_TOKEN: token, WAKA_E2E_TELEGRAM_ORIGIN: fakeOrigin }, { cleanEnv: true });
    const secret = createHmac("sha256", stackEnv.BETTER_AUTH_SECRET).update("waka:telegram-webhook:").update(token).digest("hex");

    const admin = await t.user("Tomás");
    const page = await t.page(admin);
    await page.goto(web.url + "/onboarding/org");
    const where = page.getByRole("group", { name: "Where will your team talk to Setall?" });
    await where.waitFor({ timeout: 60_000 });
    t.assert.deepEqual(await where.getByRole("radio").evaluateAll((radios) => radios.map((radio) => radio.value)), ["whatsapp", "telegram", "web"]);
    await where.getByText("Telegram", { exact: true }).click();
    await page.getByLabel("Team name").fill("Tomás Bakery");
    await t.screenshot(page, "pick-telegram", { caption: "On a deployment with Telegram set up, the new team picks Telegram." });
    await t.createTeamInBrowser(page, "Tomás Bakery");
    t.assert.equal(new URL(page.url()).searchParams.get("app"), "telegram");

    // Step 1 is the Telegram link itself: the same dialog as on Chat apps, without leaving setup.
    const app = step(page, "Link your Telegram");
    await app.getByRole("button", { name: "Connect", exact: true }).click({ timeout: 60_000 });
    const dialog = page.getByRole("dialog", { name: "Telegram" });
    const open = dialog.getByRole("link", { name: "Open Telegram" });
    await open.waitFor();
    await dialog.getByRole("img", { name: "Scan to open Setall in Telegram" }).waitFor();
    await t.screenshot(page, "link-telegram", { caption: "Step 1 opens the Telegram link: a button, a QR code for a phone, or a link to copy." });
    const start = `/start ${new URL(await open.getAttribute("href")).searchParams.get("start")}`;
    const update = await fetch(web.url + "/eve/v1/telegram", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret },
      body: JSON.stringify({ update_id: 1, message: {
        message_id: 1, date: 1780000000, chat: { type: "private", id: sender },
        from: { id: sender, is_bot: false, first_name: "Tomás" }, text: start,
      } }),
    });
    t.assert.equal(update.status, 200);
    const welcome = await waitFor(() => botCalls.find(({ method, input }) => method === "sendMessage" && Number(input.chat_id) === sender),
      { timeout: 30_000, message: "the Telegram link welcome" });
    t.assert.match(welcome.input.text, /^Linked to Setall for Tomás Bakery\./);
    await dialog.getByText("Message Setall in Telegram to start chatting.").waitFor({ timeout: 30_000 });
    await page.keyboard.press("Escape");
    await app.getByText("Done", { exact: true }).waitFor({ timeout: 30_000 });

    // Now linked, Telegram is where the first task's result goes by default.
    const trial = page.getByRole("region", { name: "Have Setall do one thing" });
    const target = trial.getByRole("combobox", { name: "Send results to" });
    await waitFor(async () => (await target.count()) === 1 && /Telegram/.test(await target.innerText()), { timeout: 30_000, message: "Telegram as the first task's target" });
    await trial.getByRole("button", { name: "Let Setall do it" }).click();
    await trial.getByText("On it. The result arrives in Telegram in a minute or two.", { exact: true }).waitFor({ timeout: 30_000 });
    await t.screenshot(page, "telegram-linked", { caption: "Telegram is linked and Setall's first task will reply in Telegram." });
    const [team] = await t.query(`select o.id from organization o join member m on m."organizationId" = o.id where m."userId" = $1`, [admin.userId]);
    const { items } = await t.api(admin, `/api/orgs/${team.id}/reminders`);
    t.assert.deepEqual(items.map(({ channel, schedule }) => ({ channel, kind: schedule.kind })), [{ channel: "telegram", kind: "once" }]);
    const [chat] = await t.query(`select c.platform, c."channelId" from reminder r join chat c on c.id = r."chatId" where r.id = $1`, [items[0].id]);
    t.assert.deepEqual(chat, { platform: "telegram", channelId: `telegram:${sender}` });
    t.assert.deepEqual(page.errors, []);
    await cancelTasks(t, admin, team.id);
  } finally {
    await web?.stop();
    fake.close();
  }
}, { timeout: 240_000 });

test("setup: invite before connecting either app without opening the console or awarding credits early", async (t) => {
  const fake = await startFakeSlack();
  let web;
  try {
    web = await t.stack.startWeb("web-setup-invite", { ...fake.env, WAKA_BILLING: "1", WAKA_SETUP_REQUIRED_FROM: "2026-01-01" });
    const admin = await t.user("Ari");
    const team = await t.team(admin, "Willow Studio");
    const page = await t.page(admin);
    await page.goto(web.url + "/setup");
    const invite = step(page, "Invite your teammates").getByRole("button", { name: "Invite", exact: true });
    const dialog = page.getByRole("dialog");
    await step(page, "Add Setall to Slack").waitFor({ timeout: 60_000 });
    t.assert.equal(await invite.count(), 1);
    await invite.click();
    const email = t.uid("e2e-invite-") + "@example.test";
    await dialog.getByRole("textbox", { name: "Emails" }).fill(email);
    await t.screenshot(page, "invite-early", { caption: "The admin can invite a teammate without leaving setup, even before connecting Slack or a tool." });
    await dialog.getByRole("button", { name: "Send invitation" }).click();
    await dialog.getByText(email, { exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Copy link" }).waitFor();
    await dialog.getByRole("button", { name: "Done" }).click();
    await dialog.waitFor({ state: "hidden" });
    t.assert.equal(new URL(page.url()).pathname, "/setup");

    await invite.click();
    await dialog.getByRole("tab", { name: "Invite link" }).click();
    await dialog.getByRole("button", { name: "Create link" }).click();
    const field = dialog.getByRole("textbox", { name: "Invite link" });
    await field.waitFor();
    const link = await field.inputValue();
    // Verify the exact URL passed to the clipboard without changing the system clipboard.
    await page.evaluate(() => { navigator.clipboard.writeText = async (text) => { window.copiedLink = text; }; });
    await dialog.getByRole("button", { name: "Copy link" }).click();
    t.assert.equal(await page.evaluate(() => window.copiedLink), link);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    t.assert.equal(new URL(page.url()).pathname, "/setup");
    const progress = async () => {
      const response = await page.request.get(web.url + `/api/orgs/${team.id}/setup`);
      t.assert.equal(response.status(), 200);
      const { teammates, rewards } = await response.json();
      return [teammates, Boolean(rewards.find((reward) => reward.stage === "team").unlockedAt)];
    };
    t.assert.deepEqual(await progress(), [false, false]);
    for (const destination of ["/members", "/chat", "/goals"]) {
      await page.goto(web.url + destination);
      await page.waitForURL((url) => url.pathname === "/setup", { timeout: 60_000 });
    }

    const colleague = await t.user("Lee");
    await t.query('UPDATE "user" SET "emailVerified" = false WHERE id = $1', [colleague.userId]);
    const other = await t.page(colleague);
    await other.goto(web.url + new URL(link).pathname);
    await other.getByRole("button", { name: "Join team" }).click({ timeout: 60_000 });
    await other.waitForURL((url) => url.pathname === "/chat", { timeout: 60_000 });
    await other.goto(web.url + "/setup");
    const memberStep = step(other, "Invite your teammates");
    await memberStep.waitFor({ timeout: 60_000 });
    t.assert.equal(await memberStep.getByRole("button").count(), 0);
    t.assert.equal(await memberStep.getByRole("link").count(), 0);
    t.assert.deepEqual(await progress(), [true, false]);
    await t.query('UPDATE "user" SET "emailVerified" = true WHERE id IN ($1, $2)', [admin.userId, colleague.userId]);
    t.assert.deepEqual(await progress(), [true, true]);
    await refocus(page);
    await step(page, "Invite your teammates").getByText("Done", { exact: true }).waitFor();
    t.assert.equal(await page.getByRole("button", { name: "Finish setup" }).isDisabled(), true);
    const credits = page.getByRole("region", { name: "Free credits" });
    await waitFor(async () => (await credits.innerText()).replace(/\s+/g, " ") === "5,000 of 10,000 free credits unlocked", { timeout: 30_000, message: "the team reward to finish updating" });
    await t.screenshot(page, "joined-early", { caption: "A teammate has joined. The admin still needs to connect Slack and a tool to finish setup." });
    t.assert.deepEqual(page.errors, []);
    t.assert.deepEqual(other.errors, []);
  } finally {
    await web?.stop();
    fake.close();
  }
}, { timeout: 240_000 });

test("setup: a new team adds Slack, connects a tool, then the console opens and credits arrive on the way", async (t) => {
  const channels = ["general", "sales"].map((name, index) => ({
    id: `CSETUP${index}`, name, is_channel: true, is_private: false, is_shared: false, is_ext_shared: false, is_member: false, num_members: 12, topic: { value: "" },
  }));
  const fake = await startFakeSlack({
    teamId: "TSETUP", appId: "ASETUP", botUserId: "USETUP", botToken: "xoxb-test-setup",
    handleRequest: (req, res) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(
      req.url.endsWith("/conversations.list") ? { ok: true, channels } : { ok: req.url.endsWith("/conversations.join") })),
  });
  let web;
  try {
    web = await t.stack.startWeb("web-setup-slack", { ...fake.env, WAKA_BILLING: "1", WAKA_SETUP_REQUIRED_FROM: "2026-01-01" });
    const admin = await t.user("Maya");
    const page = await visitorPage(t, admin);
    await page.goto(web.url + "/onboarding/org");
    // Every team here starts with Slack, so the page shows what is ahead instead of asking for a chat app.
    const ahead = page.getByRole("list", { name: title });
    await ahead.waitFor({ timeout: 60_000 });
    t.assert.equal(await page.getByRole("radio").count(), 0);
    await page.getByText("1,000 free credits now, 8,000 more to unlock.", { exact: true }).waitFor();
    t.assert.deepEqual(await ahead.getByRole("listitem").allInnerTexts(), [
      "Add Setall to Slack\n+4,000 credits", "Connect a tool\nAnswers from your own data", "Invite your teammates\n+4,000 credits",
    ]);
    await page.getByLabel("Team name").fill("Maya Market");
    await t.screenshot(page, "create-team", { caption: "Creating the team: the three steps ahead, and the free credits each one brings." });
    await page.getByRole("button", { name: "Create and continue" }).click();
    await page.waitForURL((url) => url.pathname === "/setup", { timeout: 90_000 });
    const [team] = await t.query(`select o.id from organization o join member m on m."organizationId" = o.id where m."userId" = $1`, [admin.userId]);

    // Inviting is available before setup. The rest of the console is still locked.
    const credits = page.getByRole("region", { name: "Free credits" });
    const has = (text) => waitFor(async () => (await credits.innerText()).replace(/\s+/g, " ") === text, { timeout: 30_000, message: text });
    await has("1,000 of 10,000 free credits unlocked");
    const slack = step(page, "Add Setall to Slack");
    const invite = step(page, "Invite your teammates");
    await slack.getByText("+4,000 credits", { exact: true }).waitFor();
    await invite.getByRole("button", { name: "Invite", exact: true }).waitFor();
    t.assert.equal(await invite.getByRole("link").count(), 0);
    await page.getByText("Chat, automations, Docs and skills open after steps 1 and 2", { exact: true }).waitFor();
    t.assert.equal(await page.getByRole("button", { name: "Finish setup" }).isDisabled(), true);
    t.assert.equal(await page.getByRole("region", { name: "Have Setall do one thing" }).count(), 0);
    await slack.getByRole("link", { name: "Add to Slack" }).waitFor({ timeout: 60_000 });
    // The conversations wait too, and take their line with them. The other line stays between Chat and what sets things up.
    const talks = page.locator('[data-slot="sidebar-container"]').getByRole("button", { name: /^(Recent|Archived)/ }), lines = page.locator('[data-slot="sidebar-container"] [data-sidebar="separator"]');
    t.assert.deepEqual([await talks.count(), await lines.count()], [0, 1]);
    await t.screenshot(page, "locked", { caption: "A new team's setup: 1,000 credits are in, invites are open, and the console still needs Slack and a tool." });
    await t.query('UPDATE "user" SET locale=$1 WHERE id=$2', ["zh", admin.userId]);
    const phone = await t.page(admin, { locale: "zh", viewport: { width: 390, height: 844 } });
    await phone.goto(web.url + "/setup");
    await phone.getByRole("link", { name: "添加到 Slack" }).waitFor({ timeout: 60_000 });
    await t.screenshot(phone, "phone-zh", { caption: "The same page in Chinese at phone width." });
    await phone.close();
    await t.query('UPDATE "user" SET locale=$1 WHERE id=$2', ["en", admin.userId]);

    // Chat apps offers only Slack: a personal chat app would be a way around the steps, also from a link to its dialog.
    await page.getByRole("link", { name: "Chat apps", exact: true }).click();
    await page.getByRole("region", { name: "Team chat apps" }).getByRole("link", { name: "Add to Slack" }).waitFor({ timeout: 60_000 });
    t.assert.equal(await page.getByRole("region").filter({ hasText: "WhatsApp" }).count(), 0);
    await t.screenshot(page, "slack-only", { caption: "Until both steps are done, Chat apps offers only Slack, so a personal chat app is no way around them." });
    await page.goto(web.url + "/channels?connect=whatsapp");
    await page.waitForURL((url) => url.pathname === "/setup", { timeout: 60_000 });

    // A page they open leads back here, from the sidebar or its address. Hiding the way to setup is not offered.
    await page.getByRole("link", { name: "Chat Opens after setup" }).click();
    await page.waitForURL((url) => url.pathname === "/setup");
    await page.goto(web.url + "/pages?q=report");
    await page.waitForURL((url) => url.pathname === "/setup", { timeout: 60_000 });
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await page.waitForURL((url) => url.pathname === "/team", { timeout: 60_000 });
    await page.getByRole("link", { name: "Members Opens after setup" }).click();
    await page.waitForURL((url) => url.pathname === "/setup", { timeout: 60_000 });
    await page.getByRole("link", { name: "Integrations", exact: true }).click();
    await page.waitForURL((url) => url.pathname === "/connector", { timeout: 60_000 });
    const card = page.getByRole("button", { name: /^Set up Setall/ });
    await card.waitFor({ timeout: 30_000 });
    t.assert.equal(await card.innerText(), "0/3\nSet up Setall");
    await card.click();
    await page.getByRole("dialog", { name: "Set up Setall" }).getByText("9,000 credits to unlock", { exact: true }).waitFor();
    t.assert.equal(await page.getByRole("button", { name: "Hide setup guide" }).count(), 0);
    await page.getByRole("link", { name: "Back to setup" }).click();
    await page.waitForURL((url) => url.pathname === "/setup");

    // Step 1: Slack's approval page returns to setup, which offers Slack channels first and then shows the credits added.
    await slack.getByRole("link", { name: "Add to Slack" }).click({ timeout: 60_000 });
    await page.waitForURL((url) => url.origin === fake.env.WAKA_E2E_SLACK_ORIGIN);
    await page.getByRole("link", { name: "Allow", exact: true }).click();
    await page.waitForURL((url) => url.href === web.url + "/setup", { timeout: 60_000 });
    const picker = page.getByRole("dialog", { name: "Add Setall to channels" });
    await picker.getByRole("checkbox", { name: "#sales" }).check({ timeout: 60_000 });
    t.assert.equal(await credits.count(), 0, "credits wait until the picker closes");
    await t.screenshot(page, "slack-channels", { caption: "Back from Slack, setup first offers the public channels Setall can join. Skipping is fine." });
    await picker.getByRole("button", { name: "Add Setall to 1 channel" }).click();
    await picker.waitFor({ state: "hidden" });
    await slack.getByText("4,000 credits added", { exact: true }).waitFor({ timeout: 30_000 });
    await has("5,000 of 10,000 free credits unlocked");
    await t.screenshot(page, "slack-added", { caption: "Then the step is done and its 4,000 credits are in. A tool is the one thing left before the console opens." });
    t.assert.equal(await page.getByRole("button", { name: "Finish setup" }).isDisabled(), true);

    await invite.getByRole("button", { name: "Invite", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Invite people" });
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.waitFor({ state: "hidden" });
    t.assert.equal(new URL(page.url()).pathname, "/setup");

    // Step 2 opens the console, including the full Members page.
    await step(page, "Connect a tool").getByRole("link", { name: "Browse integrations" }).click();
    await page.waitForURL((url) => url.pathname === "/connector", { timeout: 60_000 });
    await t.query(
      `insert into mcp_server (id, "organizationId", name, url, "createdByUserId", "updatedAt") values ($1, $2, 'Shop', $3, $4, now())`,
      [t.uid("e2e-"), team.id, "https://mcp.example.test/mcp", admin.userId],
    );
    await page.getByRole("link", { name: "Back to setup" }).click();
    await page.getByText("Chat, automations, Docs and skills are open", { exact: true }).waitFor({ timeout: 30_000 });
    await invite.getByRole("link", { name: "Invite" }).waitFor();
    await step(page, "Message Setall from WhatsApp").getByText("+1,000 credits", { exact: true }).waitFor();
    await page.getByRole("link", { name: "Chat", exact: true }).waitFor();
    await talks.waitFor();
    t.assert.equal(await lines.count(), 2);
    await t.screenshot(page, "opened", { caption: "With Slack and a tool connected, everything opens: chat, automations, Docs and skills, Members, and a first task." });

    // Finishing goes on to the page the admin was opening. A teammate who joins later is announced where the admin is.
    await page.getByRole("button", { name: "Finish setup" }).click();
    await page.waitForURL((url) => url.pathname === "/pages" && url.search === "?q=report", { timeout: 60_000 });
    const noor = await t.member(admin, { id: team.id }, "Noor");
    await t.query('UPDATE "user" SET "emailVerified" = true WHERE id IN ($1, $2)', [admin.userId, noor.userId]);
    await page.getByRole("link", { name: "Automations", exact: true }).click();
    const toast = page.getByRole("listitem").filter({ hasText: "For a new teammate or the Team plan" });
    await toast.getByText("+4,000 credits", { exact: true }).waitFor({ timeout: 30_000 });
    await t.screenshot(page, "toast", { caption: "A teammate joined: the credits are announced on whichever page the admin is on, with the next step." });
    await toast.getByRole("button", { name: "Next step" }).click();
    await page.waitForURL((url) => url.pathname === "/setup", { timeout: 60_000 });
    await has("9,000 of 10,000 free credits unlocked");
    await t.screenshot(page, "all-steps", { caption: "All three steps are done. Linking WhatsApp stays as an extra for the last 1,000 credits." });
    t.assert.deepEqual((await t.query(`select source from credit_grant where "organizationId" = $1 order by source`, [team.id])).map(({ source }) => source),
      ["starter", "starter_slack", "starter_team"]);
    t.assert.deepEqual(page.errors, []);

    // Each visit reports the steps done, and each unlocked stage is announced once: on setup, or in a toast elsewhere.
    const sent = (event) => t.posthog.events.filter((item) => item.event === event && item.properties.org_id === team.id).map(({ properties }) => properties);
    await waitFor(() => sent("waka_setup_viewed").some(({ completed_mask }) => completed_mask === 11), { timeout: 20_000, message: "the last setup view" });
    const views = sent("waka_setup_viewed").map(({ required, completed_mask, completed_count }) => ({ required, completed_mask, completed_count }));
    t.assert.deepEqual(views[0], { required: true, completed_mask: 0, completed_count: 0 });
    t.assert.ok(views.some((view) => view.required && view.completed_mask === 1 && view.completed_count === 1));
    t.assert.deepEqual(views.at(-1), { required: false, completed_mask: 11, completed_count: 3 });
    t.assert.deepEqual(sent("waka_starter_reward_shown").map(({ stage, surface }) => ({ stage, surface })), [{ stage: "slack", surface: "setup" }, { stage: "team", surface: "toast" }]);
    t.assert.deepEqual(sent("waka_starter_reward_next_clicked").map(({ stage }) => stage), ["team"]);

    // In chat the announcement comes up from below and stops right above the message box.
    for (const [name, width, height] of [["phone", 390, 844], ["desktop", 1280, 800]]) {
      const chat = await t.page(admin, { viewport: { width, height } });
      await chat.goto(web.url + "/chat");
      const box = chat.getByRole("textbox", { name: "Message Setall" });
      await box.waitFor({ timeout: 60_000 });
      const announced = chat.locator("[data-sonner-toast]").first();
      await announced.waitFor({ timeout: 30_000 });
      let shown;
      await waitFor(async () => {
        const before = shown;
        shown = await announced.boundingBox();
        return before?.y === shown.y;
      }, { timeout: 5_000, interval: 200, message: "the announcement to slide in" });
      t.assert.ok(shown.y + shown.height < (await box.boundingBox()).y, `the ${name} announcement leaves the message box free`);
      t.assert.ok(shown.y > height / 2, `the ${name} announcement leaves the conversation free`);
      await t.screenshot(chat, `chat-toast-${name}`, { fullPage: false, caption: `In chat, credits are announced above the message box (${name}).` });
      await chat.close();
    }

    // The teammate is never held by setup.
    const lee = await t.member(admin, { id: team.id }, "Lee");
    await t.query(`delete from slack_connection where "organizationId" = $1`, [team.id]);
    const leePage = await t.page(lee);
    await leePage.goto(web.url + "/reminders");
    await leePage.getByRole("link", { name: "Skills", exact: true }).waitFor({ timeout: 60_000 });
    t.assert.equal(new URL(leePage.url()).pathname, "/reminders");
  } finally {
    await web?.stop();
    await fake.close();
  }
}, { timeout: 300_000 });

test("setup: a link that opens chat with a request keeps it through the required steps", async (t) => {
  const fake = await startFakeSlack({ teamId: "TLINK", appId: "ALINK", botUserId: "ULINK", botToken: "xoxb-test-link" });
  let web;
  try {
    web = await t.stack.startWeb("web-setup-link", { ...fake.env, WAKA_SETUP_REQUIRED_FROM: "2026-01-01" });
    const request = "/competitor-site-intel Compare example.com with two competitors & rank them";
    const page = await t.page(null);
    const email = t.uid("e2e-") + "@example.test";
    await t.signInInBrowser(page, email, `${web.url}/login?${new URLSearchParams({ next: `/chat?${new URLSearchParams({ prompt: request })}` })}`);

    // The link creates the team; setup comes first and stays until both steps are done.
    await page.waitForURL((url) => url.origin === web.url && url.pathname === "/setup", { timeout: 90_000 });
    const [team] = await t.query(
      `select o.id, u.id as "userId" from organization o join member m on m."organizationId" = o.id join "user" u on u.id = m."userId" where u.email = $1`, [email]);
    await step(page, "Add Setall to Slack").getByRole("link", { name: "Add to Slack" }).click({ timeout: 60_000 });
    await page.waitForURL((url) => url.origin === fake.env.WAKA_E2E_SLACK_ORIGIN);
    await page.getByRole("link", { name: "Allow", exact: true }).click();
    await page.waitForURL((url) => url.origin === web.url && url.pathname === "/setup", { timeout: 60_000 });
    await page.getByRole("button", { name: "Skip for now" }).click({ timeout: 60_000 });
    await step(page, "Add Setall to Slack").getByText("Done", { exact: true }).waitFor({ timeout: 30_000 });
    await t.query(
      `insert into mcp_server (id, "organizationId", name, url, "createdByUserId", "updatedAt") values ($1, $2, 'Shop', $3, $4, now())`,
      [t.uid("e2e-"), team.id, "https://mcp.example.test/mcp", team.userId],
    );
    await refocus(page);
    await page.getByRole("button", { name: "Finish setup" }).click({ timeout: 30_000 });
    await page.waitForURL((url) => url.pathname === "/chat", { timeout: 60_000 });
    const box = page.getByRole("textbox", { name: "Message Setall" });
    await box.waitFor({ timeout: 60_000 });
    t.assert.equal(await box.inputValue(), request);
    await t.screenshot(page, "request-kept", { caption: "The person came from a link with a request. After the two required steps, the request is in the message box, ready to send." });
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web?.stop();
    await fake.close();
  }
}, { timeout: 300_000 });

test("setup: Microsoft Teams does the first required step where the team is offered it", async (t) => {
  const fake = await startFakeSlack({ teamId: "TSETUPBOTH", appId: "ASETUPBOTH", botUserId: "USETUPBOTH", botToken: "xoxb-test-setup-both" });
  // Teams needs an HTTPS deployment, so the browser gets the secure session cookies a TLS terminator would set.
  const origin = "https://localhost";
  let web;
  try {
    web = await t.stack.startWeb("web-setup-teams", {
      ...fake.env, WAKA_BILLING: "1", WAKA_SETUP_REQUIRED_FROM: "2026-01-01",
      BETTER_AUTH_URL: origin, TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: "local-test-password", WAKA_FLAG_TEAMS_CHANNEL: "1",
    });
    const admin = await t.user("Priya");
    const team = await t.team(admin, "Priya Goods");
    const open = async (options) => {
      const page = await t.page(admin, options);
      await page.route("**/api/auth/update-user", async (route) => {
        const response = await route.fetch({ headers: { ...route.request().headers(), origin } });
        await route.fulfill({ response });
      });
      await page.context().addCookies(admin.cookies.map((pair) => {
        const index = pair.indexOf("=");
        return { name: "__Secure-" + pair.slice(0, index), value: pair.slice(index + 1), secure: true, domain: "localhost", path: "/" };
      }));
      return page;
    };
    const page = await open();
    await page.goto(web.url + "/setup");
    const app = step(page, "Add Setall to Slack or Microsoft Teams");
    await app.getByRole("link", { name: "Add to Slack" }).waitFor({ timeout: 60_000 });
    await t.screenshot(page, "slack-or-teams", { caption: "A team that is offered Microsoft Teams picks either app for the first step." });
    const phone = await open({ viewport: { width: 390, height: 844 } });
    await phone.goto(web.url + "/setup");
    await step(phone, "Add Setall to Slack or Microsoft Teams").getByRole("button", { name: "Microsoft Teams" }).waitFor({ timeout: 60_000 });
    t.assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await t.screenshot(phone, "slack-or-teams-phone", { caption: "The same choice at phone width." });
    await phone.close();

    // Picking Teams opens its Microsoft sign-in in the step, beside Slack.
    await app.getByRole("button", { name: "Microsoft Teams" }).click();
    await app.getByRole("button", { name: "Connect Microsoft Teams" }).waitFor({ timeout: 60_000 });
    await app.getByRole("link", { name: "Add to Slack" }).waitFor();
    await t.screenshot(page, "teams-beside-slack", { caption: "Picking Microsoft Teams opens its sign-in inside the step." });

    // Chat apps connects either team chat app too. Personal apps stay away.
    await page.goto(web.url + "/channels");
    await page.getByRole("region", { name: "Microsoft Teams", exact: true }).getByRole("button", { name: "Connect", exact: true }).waitFor({ timeout: 60_000 });
    await page.getByRole("region", { name: "Slack", exact: true }).waitFor();
    t.assert.equal(await page.getByRole("region").filter({ hasText: "WhatsApp" }).count(), 0);
    await t.screenshot(page, "team-apps-only", { caption: "Until both steps are done, Chat apps offers the two team chat apps and nothing else." });

    // Sign-in started on Chat apps returns there, Manage has the app package, and setup counts the step.
    await t.query('insert into teams_connection (id, "organizationId", "teamsTenantId", "createdById") values ($1, $2, $3, $4)',
      [randomUUID(), team.id, randomUUID(), admin.userId]);
    await page.goto(web.url + "/channels?teams=connected");
    await page.getByRole("region", { name: "Microsoft Teams", exact: true }).getByText("· Not installed in Teams yet", { exact: true }).waitFor({ timeout: 60_000 });
    await page.getByRole("link", { name: "Manage", exact: true }).click();
    await page.getByRole("link", { name: "Download package (ZIP)" }).waitFor({ timeout: 60_000 });
    await page.getByRole("link", { name: "Back to setup" }).click();
    await app.getByText("Done", { exact: true }).waitFor({ timeout: 60_000 });
    await app.getByText("4,000 credits added", { exact: true }).waitFor();
    await step(page, "Invite your teammates").getByRole("button", { name: "Invite", exact: true }).waitFor();
    await t.query(
      `insert into mcp_server (id, "organizationId", name, url, "createdByUserId", "updatedAt") values ($1, $2, 'Shop', $3, $4, now())`,
      [t.uid("e2e-"), team.id, "https://mcp.example.test/mcp", admin.userId],
    );
    await refocus(page);
    await page.getByText("Chat, automations, Docs and skills are open", { exact: true }).waitFor({ timeout: 30_000 });
    await t.screenshot(page, "opened-with-teams", { caption: "With Teams and a tool connected, the console opens without Slack." });
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web?.stop();
    await fake.close();
  }
}, { timeout: 240_000 });
