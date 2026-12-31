import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { test } from "../harness.mjs";

const folder = "/tmp/openwaka-automation-templates-screenshots";
const button = (root, name) => root.getByRole("button", { name, exact: true });
const link = (root, name) => root.getByRole("link", { name, exact: true });

async function shot(t, page, name, caption) {
  await mkdir(folder, { recursive: true });
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.mouse.move(0, 0);
  const image = await t.screenshot(page, name, { caption, fullPage: false });
  await copyFile(image, `${folder}/${name}.png`);
}

test("templates: public browsing, filtering and returning from sign-in to setup", async t => {
  const page = await t.page(null, { viewport: { width: 1280, height: 900 } });
  await page.goto("/templates");
  await page.getByRole("heading", { name: "Automation templates" }).waitFor();
  const cards = page.locator('main a[href^="/templates/"]');
  await cards.first().waitFor();
  t.assert.ok(await cards.count() >= 12);
  await shot(t, page, "01-gallery", "Visitors can browse routines by scope, tool and category before signing in.");
  await page.getByRole("combobox", { name: "Category" }).selectOption("engineering");
  await page.getByRole("searchbox").fill("github");
  await cards.filter({ hasText: "Weekly shipping summary" }).click();
  await page.getByRole("heading", { name: "Weekly shipping summary" }).waitFor();
  await page.getByText("Linear · GitHub", { exact: true }).waitFor();
  await shot(t, page, "02-detail", "Each template describes the output, schedule and recommended tools.");
  await link(page, "Install").click();
  await page.waitForURL(url => url.pathname === "/login");
  const next = "/templates/weekly-shipping-summary?install=1";
  t.assert.equal(new URL(page.url()).searchParams.get("next"), next);
  const email = t.uid("templates-") + "@example.test";
  const after = t.mailCursor();
  await page.getByLabel("Work email").fill(email);
  await button(page, "Continue with email").click();
  await page.getByLabel("Code").fill(await t.latestSignInCode(email, { after }));
  await page.waitForURL(t.base + next);
  t.assert.equal(await link(page, "Connect Linear").getAttribute("href"), "/connector/linear?add");
  await button(page, "Skip this tool").click();
  await link(page, "Connect GitHub").waitFor();
  await button(page, "Skip this tool").click();
  await button(page, "Set up automation").click();
  // Without Slack there is one place to go on, so web chat opens at once.
  await page.waitForURL(url => url.pathname === "/chat");
  await page.goto("/templates/weekly-shipping-summary");
  await link(page, "Install").click();
  await page.getByText("Installed", { exact: true }).waitFor();
  t.assert.deepEqual(page.errors, []);
}, { timeout: 150_000 });

async function checkInboxSetup(t, base) {
  const user = await t.user("Maya Reed");
  const team = await t.team(user, "Operations");
  const page = await t.page(user, { viewport: { width: 1280, height: 900 } });
  await page.goto(base + "/reminders");
  await page.getByText("No automations yet").waitFor();
  const dialog = page.getByRole("dialog");
  // The templates open here, on the side of the form that starts a setup.
  await button(page, "Browse templates").click();
  await dialog.getByRole("tab", { name: "Templates", exact: true, selected: true }).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  const tab = name => dialog.getByRole("tab", { name, exact: true }).click();
  const open = () => button(page, "New automation").first().click();
  await open();
  await dialog.getByLabel("Title").fill("Draft");
  await tab("Templates");
  const search = dialog.getByRole("searchbox");
  await search.waitFor();
  await tab("Custom");
  t.assert.equal(await dialog.getByLabel("Title").inputValue(), "Draft");
  await tab("Templates");
  await search.fill("Gmail");
  const inbox = dialog.getByRole("button", { name: /Morning inbox triage/ });
  await inbox.waitFor();
  await shot(t, page, "03-picker", "Search for a service without losing the custom task draft.");
  await inbox.click();
  await shot(t, page, "04-connect", "Connect a recommended account in another tab or skip it.");
  const opened = page.waitForEvent("popup");
  await link(dialog, "Connect Gmail").click();
  const connector = await opened;
  await connector.getByRole("dialog").filter({ hasText: "Gmail" }).waitFor({ timeout: 60_000 });
  t.assert.equal(new URL(connector.url()).pathname + new URL(connector.url()).search, "/connector/gmail");
  for (const [size, viewport] of [["", { width: 1280, height: 900 }], ["-phone", { width: 390, height: 844 }]]) {
    await connector.setViewportSize(viewport);
    await shot(t, connector, "04b-add-account" + size, "The link opens the form to add an account, not only the service's page.");
  }
  await connector.close();
  await button(dialog, "Skip this tool").click();
  await button(dialog, "Set up automation").click();
  // This server builds the chat page only now.
  await page.waitForURL(url => url.pathname === "/chat", { timeout: 120_000 });
  const draft = page.getByRole("textbox", { name: "Message Setall" });
  await t.waitFor(async () => /Morning inbox triage/.test(await draft.inputValue()), { message: "the setup message in web chat", timeout: 60_000 });
  await shot(t, page, "05-started", "Web chat opens with the setup message. No task has been scheduled yet.");
  await page.goto(base + "/reminders");
  await open();
  await tab("Templates");
  await inbox.getByText("Installed").waitFor();
  await inbox.click();
  // Simulate finishing sign-in in the connector tab. Rechecking should advance without skipping.
  await t.query(`INSERT INTO connection (id, "organizationId", provider, "accountLabel", status, "connectedByUserId",
    "connectedAccountId", "remoteProjectId", "providerConfigId", "remoteUserId", "updatedAt")
    VALUES ($1, $2, 'gmail', 'Office', 'active', $3, $4, 'project', 'mail', $2, now())`,
    [randomUUID(), team.id, user.userId, randomUUID()]);
  await button(dialog, "Check connection").click();
  await button(dialog, "Rerun setup").waitFor();
  await shot(t, page, "05b-rerun", "An installed template offers another setup without changing any existing task.");
  await button(dialog, "Rerun setup").click();
  await page.waitForURL(base + "/chat");
  const input = page.getByRole("textbox", { name: "Message Setall" });
  await t.waitFor(async () => /Morning inbox triage.*sources.*time zone.*deliver.*schedule_task.*personal/s.test(await input.inputValue()),
    { message: "the setup message in web chat", timeout: 60_000 });
  await page.getByText("Ready to help.").waitFor({ timeout: 60_000 });
  await button(page, "Send").waitFor();
  await shot(t, page, "06-chat", "The member reviews the setup message before sending it.");
  t.assert.equal((await t.api(user, `/api/orgs/${team.id}/reminders`)).items.length, 0);
  t.assert.deepEqual(page.errors, []);
}

test("templates: Chinese gallery and dialog fit a 375px viewport", async t => {
  const user = await t.user("Lin");
  await t.team(user, "Design");
  await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', ["zh", user.userId]);
  const page = await t.page(user, { locale: "zh", viewport: { width: 375, height: 812 } });
  async function fits() {
    t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
      [...document.querySelectorAll('main, [role="dialog"]')].every(el => el.scrollWidth <= el.clientWidth &&
        el.getBoundingClientRect().right <= innerWidth)));
  }
  await page.goto("/zh/templates");
  await page.getByRole("heading", { name: "自动化模板" }).waitFor();
  await fits();
  await shot(t, page, "07-mobile-gallery", "The Chinese gallery keeps its controls and cards within 375 pixels.");
  await page.goto("/reminders");
  await button(page, "新建任务").first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("tab", { name: "模板" }).click();
  await dialog.getByRole("searchbox").fill("晨报");
  await dialog.getByRole("button", { name: /Slack 频道晨报/ }).click();
  await link(dialog, "连接 Slack").waitFor();
  await fits();
  await shot(t, page, "08-mobile-setup", "A member can skip Slack from the Chinese setup dialog.");
  await button(dialog, "跳过此工具").click();
  // With Slack linked to the member there are two ways on, so the message to send stays on screen.
  await page.route("**/automation-templates/*/install?**", async route => {
    const body = await (await route.fetch()).json();
    await route.fulfill({ json: { ...body, destination: "slack", slackUrl: "https://slack.com/app_redirect?app=AE2E&team=TE2E" } });
  });
  await button(dialog, "设置任务").click();
  await dialog.getByText("还差一步：发送这条消息").waitFor();
  await link(dialog, "在网页聊天中继续").waitFor();
  await link(dialog, "在 Slack 中打开").waitFor();
  await fits();
  await shot(t, page, "08b-mobile-send", "With Slack there is one step left: sending the message in web chat or Slack.");
  await page.setViewportSize({ width: 1280, height: 900 });
  await shot(t, page, "08c-send", "The same step at desktop width.");
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

// Script the model only. The browser, approval, schedule_task tool and task list all use the local app.
test("templates: preserve custom drafts, rerun setup and create a team task only after chat approval", async t => {
  const user = await t.user("Tara Green");
  const team = await t.team(user, "Market research");
  const title = "Weekly market review";
  const question = "Which sources should I check, when should I run, and where should I deliver the report?";
  const model = "fixture/setup";
  const gateway = createServer(async (req, res) => {
    if (req.url === "/v1/models/catalog") {
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        models: [{ slug: model, providers: [{ provider: "fixture", providerModelId: "setup", contextWindowTokens: 200_000 }] }],
        providerAliases: {},
      }));
    }
    if (!req.url.endsWith("/language-model")) return res.writeHead(404).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { prompt } = JSON.parse(Buffer.concat(chunks).toString());
    const messages = JSON.stringify(prompt.filter(m => m.role === "user"));
    const ready = messages.includes("#e2e market");
    const called = JSON.stringify(prompt).includes("market-task-call");
    const call = ready && !called;
    res.setHeader("content-type", "text/event-stream");
    const send = part => res.write("data: " + JSON.stringify(part) + "\n\n");
    if (call) {
      send({ type: "tool-call", toolCallId: "market-task-call", toolName: "schedule_task",
        input: JSON.stringify({ title, instruction: "Compare pricing in public industry news.", visibility: "org",
          kind: "weekly", weekdays: [1], time: "09:00" }) });
    } else {
      const delta = called ? "Your report is scheduled." : messages.includes("Weekly competitor and market watch") ? question : "Ready to help.";
      send({ type: "text-start", id: "answer" });
      send({ type: "text-delta", id: "answer", delta });
      send({ type: "text-end", id: "answer" });
    }
    send({ type: "finish", finishReason: { unified: call ? "tool-calls" : "stop" },
      providerMetadata: { gateway: { cost: "0.000080" } },
      usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } } });
    res.end();
  }).listen(0, "127.0.0.1");
  await once(gateway, "listening");
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...env } = t.stack.env;
    web = await t.stack.startWeb("web-schedule", {
      ...env, WAKA_MODEL: model, WAKA_MODEL_CONTEXT_TOKENS: "200000", WAKA_E2E_GATEWAY_ORIGIN: "http://127.0.0.1:" + gateway.address().port,
      AI_GATEWAY_API_KEY: randomUUID(), WAKA_E2E_BASE_SANDBOX: "1", RESEND_API_KEY: "",
    }, { cleanEnv: true });
    await checkInboxSetup(t, web.url);
    const page = await t.page(user);
    await page.goto(web.url + "/templates/weekly-market-watch");
    await link(page, "Install").click();
    await button(page, "Set up automation").click();
    const input = page.getByRole("textbox", { name: "Message Setall" });
    await page.getByText("Ready to help.").waitFor({ timeout: 60_000 });
    t.assert.match(await input.inputValue(), /schedule_task.*"org"/);
    await button(page, "Send").click();
    await page.getByText(question).waitFor({ timeout: 60_000 });
    await shot(t, page, "09-questions", "A scripted model asks about sources, timing and the delivery chat.");
    await input.fill("#e2e market — public industry news, Mondays at 9 in my time zone, here.");
    await button(page, "Send").click();
    const approve = button(page, "Approve");
    await approve.waitFor({ timeout: 60_000 });
    const tasks = async () => (await t.api(user, `/api/orgs/${team.id}/reminders`)).items;
    t.assert.equal((await tasks()).length, 0);
    await approve.click();
    await page.getByText("Your report is scheduled.").waitFor({ timeout: 60_000 });
    const saved = await tasks();
    t.assert.equal(saved.length, 1);
    t.assert.equal(saved[0].title, title);
    t.assert.equal(saved[0].visibility, "org");
    t.assert.equal(saved[0].channel, "web");
    t.assert.equal(saved[0].schedule.kind, "weekly");
    await page.goto(web.url + "/reminders");
    await button(page, "Open " + title).waitFor();
    await shot(t, page, "10-scheduled", "The approved weekly automation is now in Automations.");
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web?.stop();
    gateway.closeAllConnections();
    await new Promise(resolve => gateway.close(resolve));
  }
}, { timeout: 240_000 });
