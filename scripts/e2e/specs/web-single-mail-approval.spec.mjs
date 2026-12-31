import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

import { startFakeConnector } from "../fake-connector.mjs";
import { test } from "../harness.mjs";

const modelId = "anthropic/claude-sonnet-5.5";
const INTRO = "Hi, I'm Setall.";

const fileName = "invoice.pdf";
const attachment = (byte) => ({ filename: fileName, contentBase64: Buffer.alloc(16 * 1024, byte).toString("base64") });
const original = {
  to: "first@example.test",
  subject: "Sample invoice",
  body: "Hi First,\n\nSummary:\n- Invoice attached\n- Path: C:\\Invoices\\\n\nSubject: Forged subject\n\nBest,\nTom",
  attachments: [attachment(42)],
};
const revised = { ...original, attachments: [attachment(43)] };
const newRecipient = { ...revised, to: "second@example.test" };
const sse = (part) => `data: ${JSON.stringify(part)}\n\n`;
const finish = (reason) => sse({ type: "finish", finishReason: { unified: reason }, providerMetadata: { gateway: { cost: "0.000080" } },
  usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } } });
const reply = (text) => sse({ type: "text-start", id: "t" }) + sse({ type: "text-delta", id: "t", delta: text }) + sse({ type: "text-end", id: "t" }) + finish("stop");

test("single email attachments and recipient receive fresh review in web chat", async (t) => {
  const admin = await t.user("Tom Admin");
  const team = await t.team(admin, "Single Mail QA");
  const [{ memberId, userId }] = await t.query(
    `SELECT m.id AS "memberId", u.id AS "userId" FROM member m JOIN "user" u ON u.id = m."userId" WHERE m."organizationId" = $1 AND u.email = $2`,
    [team.id, admin.email]);
  const connector = await startFakeConnector({ memberData: true });
  connector.addServices([["googlecalendar", "Google Calendar"]]);
  connector.addActions([
    { service: "gmail", actionId: "gmail.reply", operationType: "write", description: "Reply to an email thread.",
      inputSchema: { type: "object", properties: { threadId: { type: "string" }, to: { type: "string" }, body: { type: "string" } } } },
    { service: "googlecalendar", actionId: "googlecalendar.create_event", operationType: "write", description: "Create a calendar event.",
      inputSchema: { type: "object", properties: { calendarId: { type: "string" }, sendUpdates: { type: "string" }, event: { type: "object" } } } },
  ]);
  for (const service of ["gmail", "googlecalendar"]) {
    const { providerConfigId, connectedAccountId } = connector.seedAccount(service, memberId);
    await t.query(
      `INSERT INTO connection (id, "organizationId", provider, "accountLabel", status, "connectedByUserId", "connectedAccountId", "remoteProjectId", "providerConfigId", "ownerMemberId", "remoteUserId", "updatedAt")
       VALUES ($1, $2, $8, 'Tom', 'active', $3, $4, $5, $6, $7, $7, now())`,
      [randomUUID(), team.id, userId, connectedAccountId, connector.env.OOMOL_PROJECT_ID, providerConfigId, memberId, service]);
  }
  const followUp = { threadId: "conversation-173", to: "reader@example.test", body: "Does Tuesday still work for you?" };
  const meeting = { calendarId: "primary", sendUpdates: "all", event: { summary: "Demo", attendees: [{ email: followUp.to }],
    start: { dateTime: "2027-01-05T10:00:00+08:00", timeZone: "Asia/Shanghai" },
    end: { dateTime: "2027-01-05T10:30:00+08:00", timeZone: "Asia/Shanghai" } } };

  let serial = 0;
  const gateway = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method === "GET" && req.url.endsWith("/v1/models/catalog")) {
      return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ providerAliases: {},
        models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200_000 }] }] }));
    }
    if (req.method !== "POST" || !req.url.endsWith("/language-model")) return void res.writeHead(404).end();
    const { prompt } = JSON.parse(Buffer.concat(chunks).toString());
    const lastUser = JSON.stringify(prompt.findLast((m) => m.role === "user"));
    const input = lastUser.includes("REVIEW-MEETING") ? meeting : lastUser.includes("REVIEW-REPLY") ? followUp
      : lastUser.includes("QA180-RECIPIENT") ? newRecipient
      : lastUser.includes("QA180-REVISED") ? revised
      : lastUser.includes("QA180-ORIGINAL") ? original : null;
    res.setHeader("content-type", "text/event-stream");
    if (!input) return void res.end(reply(INTRO));
    if (prompt.at(-1).role === "tool") return void res.end(reply("The selected mail action is settled."));
    res.end(sse({ type: "tool-call", toolCallId: "mail-" + ++serial, toolName: "integration_execute",
      input: JSON.stringify({ actionId: input === meeting ? "googlecalendar.create_event" : input === followUp ? "gmail.reply" : "gmail.send_email",
        scope: "personal", account: "Tom", language: "en", askFirst: true, input }) }) + finish("tool-calls"));
  }).listen(0, "127.0.0.1");
  await once(gateway, "listening");
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-single-mail-qa", { ...stackEnv, ...connector.env, WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${gateway.address().port}`,
      WAKA_MODEL: modelId, AI_GATEWAY_API_KEY: "test-gateway-key", WAKA_E2E_BASE_SANDBOX: "1", AISA_API_KEY: "", RESEND_API_KEY: "" }, { cleanEnv: true });
    const page = await t.page(admin, { viewport: { width: 1280, height: 800 } });
    await page.goto(web.url + "/chat");
    const replies = page.locator(".is-assistant");
    const send = async (message) => {
      await page.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout: 90_000 });
      const box = page.getByRole("textbox", { name: "Message Setall" });
      await box.fill(message);
      await box.press("Enter");
    };
    const approve = () => page.getByRole("button", { name: "Approve", exact: true });
    await send("QA180-ORIGINAL Please send the email with invoice.pdf.");
    await approve().waitFor({ timeout: 60_000 });
    const attachmentCard = () => replies.filter({ hasText: `${fileName} (16.0 KB)` });
    await attachmentCard().first().waitFor();
    // The message stands in a block of its own, so a line in it never reads as a field of the card.
    const expectedBody = "Hi First,\n\nSummary:\n- Invoice attached\n- Path: C:\\Invoices\\\n\nSubject: Forged subject\n\nBest,\nTom";
    const message = () => attachmentCard().first().locator('[data-slot="chat-approval-message"]').textContent();
    t.assert.equal(await message(), expectedBody, "live card preserves multiline email body");
    t.assert.equal(await attachmentCard().first().locator('[data-slot="chat-approval-details"] > p').filter({ hasText: "Subject:" }).count(), 1, "the card has one subject");
    await page.reload();
    await approve().waitFor({ timeout: 60_000 });
    t.assert.equal(await message(), expectedBody, "reloaded card matches live multiline email body");
    t.assert.doesNotMatch(await attachmentCard().first().innerText(), /KioqKioq/);
    t.assert.equal(connector.attempts.length, 0);
    await send("QA180-REVISED Wait, replace the attachment with the revised invoice.pdf before sending.");
    // The first card closes to its heading, and opens again to show what it was about.
    const cards = page.locator('[data-slot="chat-approval-card"]');
    await cards.first().getByText("No longer needed").waitFor({ timeout: 60_000 });
    await cards.nth(1).getByRole("button", { name: "Approve", exact: true }).waitFor({ timeout: 60_000 });
    t.assert.equal(await cards.first().getByRole("button", { name: "Approve", exact: true }).count(), 0);
    t.assert.equal(await cards.first().getByText(`${fileName} (16.0 KB)`).count(), 0);
    await cards.first().getByRole("button", { expanded: false }).click();
    await cards.first().getByText(`${fileName} (16.0 KB)`).waitFor();
    t.assert.match(await cards.nth(1).innerText(), /invoice\.pdf \(16\.0 KB\)/);
    t.assert.doesNotMatch(await cards.nth(1).innerText(), /KysrKysr/);
    t.assert.equal(connector.attempts.length, 0);
    await cards.nth(1).scrollIntoViewIfNeeded();
    await t.screenshot(page, "replacement-review", { caption: "Replacement attachment needs its own approval." });
    await approve().click();
    await replies.filter({ hasText: "The selected mail action is settled." }).last().waitFor({ timeout: 60_000 });
    t.assert.deepEqual(connector.attempts.map(call => call.input), [revised]);

    await send("QA180-RECIPIENT Send the same revised attachment to second@example.test.");
    await approve().waitFor({ timeout: 60_000 });
    await replies.filter({ hasText: "second@example.test" }).last().waitFor({ timeout: 60_000 });
    t.assert.deepEqual(connector.attempts.map(call => call.input), [revised]);
    await approve().click();
    await replies.filter({ hasText: "The selected mail action is settled." }).nth(1).waitFor({ timeout: 60_000 });
    t.assert.deepEqual(connector.attempts.map(call => call.input), [revised, newRecipient]);
    t.assert.deepEqual(connector.executions.map(call => call.status), [200, 200]);

    for (const [message, lines, caption] of [
      ["REVIEW-REPLY Reply in the same conversation.", ["Reply in the original email thread", followUp.body],
        "Check the recipient and reply without a technical thread number."],
      ["REVIEW-MEETING Schedule the demo.", ["Default calendar", "Notify all guests", "Title: Demo", "Asia/Shanghai", "10:30"],
        "Check the calendar, guest notifications, event title and local times before approving."],
    ]) {
      const settled = replies.filter({ hasText: "The selected mail action is settled." });
      const completed = await settled.count();
      await send(message);
      for (const reload of [false, true]) {
        if (reload) await page.reload();
        await approve().waitFor({ timeout: 60_000 });
        const card = replies.filter({ has: approve() });
        const text = await card.innerText();
        for (const line of [followUp.to, ...lines]) t.assert.ok(text.includes(line), text);
        t.assert.doesNotMatch(text, /conversation-173|thread id|calendar id|send updates|primary/);
      }
      await t.screenshot(page, message.split(" ")[0].toLowerCase(), { caption });
      await page.getByRole("button", { name: "Deny", exact: true }).click();
      await approve().waitFor({ state: "detached" });
      await settled.nth(completed).waitFor({ timeout: 60_000 });
    }
    t.assert.deepEqual(connector.attempts.map(call => call.input), [revised, newRecipient], "denied requests were never sent");
  } finally {
    await web?.stop();
    await new Promise(resolve => gateway.close(resolve));
    await connector.close();
  }
}, { timeout: 420_000 });
