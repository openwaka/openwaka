// Setup page: a new team names where it talks to Waka, links that chat app, has Waka do one thing, and sees each step done.
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

import { test, waitFor } from "../harness.mjs";

const title = "Get Waka working for your team";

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

test("setup: a new team picks WhatsApp, has Waka do one thing in web chat and sees each step done", async (t) => {
  const admin = await t.user("Ana");
  const page = await t.page(admin);
  await page.goto("/onboarding/org");
  // This stack sets up WhatsApp only, so the choices are WhatsApp and web chat; the first offered app is preselected.
  const where = page.getByRole("group", { name: "Where will your team talk to Waka?" });
  await where.waitFor({ timeout: 60_000 });
  t.assert.deepEqual(await where.getByRole("radio").evaluateAll((radios) => radios.map((radio) => [radio.value, radio.checked])),
    [["whatsapp", true], ["web", false]]);
  await page.getByLabel("Team name").fill("Ana Studio");
  await t.screenshot(page, "where", { caption: "Naming the team also picks where it talks to Waka: the chat apps this deployment offers, or web chat for now." });
  await t.createTeamInBrowser(page, "Ana Studio");
  t.assert.equal(new URL(page.url()).searchParams.get("app"), "whatsapp");
  const [team] = await t.query(`select o.id from organization o join member m on m."organizationId" = o.id where m."userId" = $1`, [admin.userId]);

  await page.getByRole("heading", { name: title, exact: true }).waitFor({ timeout: 60_000 });
  const app = step(page, "Link your WhatsApp");
  t.assert.equal(await app.getByRole("link", { name: "Link WhatsApp" }).getAttribute("href"), "/channels?connect=whatsapp");
  t.assert.equal(await steps(page).getByText("Done", { exact: true }).count(), 0);
  await t.screenshot(page, "setup", { caption: "The setup page: link the chosen app, connect a tool and have Waka do one thing, make it a routine, invite teammates." });

  // With no chat app linked yet, the first task's result comes to web chat, so there is nothing to choose.
  const tools = step(page, "Connect a tool");
  t.assert.equal(await tools.getByRole("combobox", { name: "Send to" }).count(), 0);
  await tools.getByRole("textbox", { name: "Have Waka do one thing" }).fill("Summarize this week's competitor news.");
  await tools.getByRole("button", { name: "Let Waka do it" }).click();
  await tools.getByText("On it. The result arrives in Web chat in a minute or two.", { exact: true }).waitFor({ timeout: 30_000 });
  await t.screenshot(page, "first-task", { caption: "Let Waka do it starts a one-off task right away; its result comes to web chat like any scheduled result." });
  const { items } = await t.api(admin, `/api/orgs/${team.id}/reminders`);
  t.assert.deepEqual(items.map(({ title: name, instruction, channel, visibility, schedule }) => ({ name, instruction, channel, visibility, kind: schedule.kind })),
    [{ name: "Summarize this week's competitor news.", instruction: "Summarize this week's competitor news.", channel: "web", visibility: "personal", kind: "once" }]);
  const startsIn = Date.parse(items[0].nextRunAt) - Date.now();
  t.assert.ok(startsIn > 0 && startsIn <= 3 * 60_000, `runs within a few minutes: ${items[0].nextRunAt}`);
  // A one-off task is not a routine yet.
  t.assert.equal(await step(page, "Make it a routine").getByText("Done", { exact: true }).count(), 0);

  // Each step is done from the team's real state.
  await t.api(admin, `/api/orgs/${team.id}/reminders`, {
    method: "POST",
    body: { title: "Weekly competitor news", instruction: "Summarize this week's competitor news.", schedule: { kind: "weekly", time: "09:00", weekdays: [1] }, platform: "web" },
  });
  await t.query(
    `insert into mcp_server (id, "organizationId", name, url, "createdByUserId", "updatedAt") values ($1, $2, 'Shop', $3, $4, now())`,
    [t.uid("e2e-"), team.id, "https://mcp.example.test/mcp", admin.userId],
  );
  await t.member(admin, { id: team.id }, "Ben");
  await refocus(page);
  for (const name of ["Connect a tool", "Make it a routine", "Invite your teammates"]) {
    await step(page, name).getByText("Done", { exact: true }).waitFor({ timeout: 30_000 });
  }
  t.assert.equal(await step(page, "Link your WhatsApp").getByText("Done", { exact: true }).count(), 0);
  await t.screenshot(page, "steps-done", { caption: "With a tool connected, a weekly task and a teammate, those steps show Done; WhatsApp is still to link." });

  await page.getByRole("link", { name: "Finish setup" }).click();
  await page.waitForURL((url) => url.pathname === "/chat", { timeout: 60_000 });
  t.assert.deepEqual(page.errors, []);
  await cancelTasks(t, admin, team.id);
}, { timeout: 180_000 });

test("setup card: a member who has not linked a chat app finds setup at the bottom of the sidebar", async (t) => {
  // A team made before the setup page existed: its members never saw it.
  const admin = await t.user("Lia");
  const team = await t.team(admin, "Lia Shop");
  const page = await t.page(admin);
  await page.goto("/reminders");
  const card = page.getByRole("link", { name: /^Set up Waka/ });
  await card.waitFor({ timeout: 60_000 });
  t.assert.equal(await card.innerText(), "Set up Waka\n0/4");
  await t.screenshot(page, "sidebar-card", { caption: "A member with no chat app linked sees Set up Waka at the bottom of the sidebar, with the setup steps done so far." });

  await card.click();
  await page.getByRole("heading", { name: title, exact: true }).waitFor({ timeout: 60_000 });
  t.assert.equal(await card.count(), 0, "not on the setup page itself");
  await page.getByRole("link", { name: "Scheduled tasks", exact: true }).click();
  await card.waitFor({ timeout: 30_000 });

  // Hiding it holds for this team in this browser.
  await page.getByRole("button", { name: "Hide setup guide" }).click();
  t.assert.equal(await card.count(), 0);
  await page.reload();
  await page.getByRole("link", { name: "Scheduled tasks", exact: true }).waitFor({ timeout: 60_000 });
  t.assert.equal(await card.count(), 0, "stays hidden after a reload");

  // A teammate sees one step done, and the card goes once their WhatsApp is linked.
  const ben = await t.member(admin, team, "Ben");
  const benPage = await t.page(ben);
  await benPage.goto("/reminders");
  const benCard = benPage.getByRole("link", { name: /^Set up Waka/ });
  await benCard.waitFor({ timeout: 60_000 });
  t.assert.equal(await benCard.innerText(), "Set up Waka\n1/4");
  const [member] = await t.query(`select id from member where "organizationId" = $1 and "userId" = $2`, [team.id, ben.userId]);
  await t.query(`insert into whatsapp_binding ("memberId", "waUserId", "boundAt", "teamNumber") values ($1, $2, now(), $3)`, [member.id, t.uid("wa-"), t.stack.env.WHATSAPP_DISPLAY_NUMBER]);
  await benPage.getByRole("link", { name: "Chat apps", exact: true }).click();
  await waitFor(async () => (await benCard.count()) === 0, { timeout: 30_000, message: "the card goes once a chat app is linked" });
  t.assert.deepEqual(page.errors, []);
  t.assert.deepEqual(benPage.errors, []);
}, { timeout: 180_000 });

test("setup: a new team picks Telegram, links it on the setup page and has Waka reply there", async (t) => {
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
    const result = method === "getMe" ? { id: 123456, is_bot: true, first_name: "Waka", username: "WakaSetupBot" }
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
    const where = page.getByRole("group", { name: "Where will your team talk to Waka?" });
    await where.waitFor({ timeout: 60_000 });
    t.assert.deepEqual(await where.getByRole("radio").evaluateAll((radios) => radios.map((radio) => radio.value)), ["whatsapp", "telegram", "web"]);
    await where.getByText("Telegram", { exact: true }).click();
    await page.getByLabel("Team name").fill("Tomás Bakery");
    await t.screenshot(page, "pick-telegram", { caption: "On a deployment with Telegram set up, the new team picks Telegram." });
    await t.createTeamInBrowser(page, "Tomás Bakery");
    t.assert.equal(new URL(page.url()).searchParams.get("app"), "telegram");

    // Step 1 is the Telegram link itself: the same dialog as on Chat apps, without leaving setup.
    const app = step(page, "Link your Telegram");
    await app.getByRole("button", { name: "Link Telegram", exact: true }).click({ timeout: 60_000 });
    const dialog = page.getByRole("dialog", { name: "Telegram" });
    const open = dialog.getByRole("link", { name: "Open Telegram" });
    await open.waitFor();
    await dialog.getByRole("img", { name: "Scan to open Waka in Telegram" }).waitFor();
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
    t.assert.match(welcome.input.text, /^Linked to Waka for Tomás Bakery\./);
    await dialog.getByText("Message Waka in Telegram to start chatting.").waitFor({ timeout: 30_000 });
    await page.keyboard.press("Escape");
    await app.getByText("Done", { exact: true }).waitFor({ timeout: 30_000 });

    // Now linked, Telegram is where the first task's result goes by default.
    const tools = step(page, "Connect a tool");
    const target = tools.getByRole("combobox", { name: "Send to" });
    await waitFor(async () => (await target.count()) === 1 && /Telegram/.test(await target.innerText()), { timeout: 30_000, message: "Telegram as the first task's target" });
    await tools.getByRole("button", { name: "Let Waka do it" }).click();
    await tools.getByText("On it. The result arrives in Telegram in a minute or two.", { exact: true }).waitFor({ timeout: 30_000 });
    await t.screenshot(page, "telegram-linked", { caption: "Telegram is linked and Waka's first task will reply in Telegram." });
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
