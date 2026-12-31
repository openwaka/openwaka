// Several personal emails in one web approval card: each keeps its paragraphs, and only the ticked ones are sent, as written.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

import { startFakeConnector } from "../fake-connector.mjs";
import { test } from "../harness.mjs";

const modelId = "anthropic/claude-sonnet-5.5";
const INTRO = "Hi, I'm Setall.";
const people = [
  ["Ana", "the reusable cup samples", "You mentioned that the lids leaked on the first set, so the new ones have a thicker seal and went through two days of testing."],
  ["Bruno", "the opening of your Porto store", "Your team was still choosing between oak and steel shelves, and the photos you shared made both look like a good fit for the space."],
  ["Chen", "the spring price list", "You asked for prices per carton instead of per piece, so the list now shows both, with the carton price first on every line."],
  ["Dora", "the delivery that arrived late", "The carrier confirmed that the truck was held for a day at the border, and I have asked them to warn us earlier next time."],
  ["Emil", "the training day in March", "Eleven people have signed up so far, which leaves four places, and two of them asked whether the afternoon part can be recorded."],
];
const emails = people.map(([name, topic, fact], i) => ({ actionId: "gmail.send_email", input: {
  to: `${name.toLowerCase()}@customer${i + 1}.example.test`, subject: `Following up on ${topic}`,
  body: `Hi ${name},\n\nIt was good to talk last week about ${topic}. I wanted to write while it is still fresh and keep the next step small.\n\n${fact}\n\n` +
    "Would Tuesday or Wednesday morning work for a short call? Twenty minutes is enough, and I can send the notes beforehand so you have time to read them.\n\nBest regards,\nTom",
} }));
// These lines look like another card, an item, a choice and a line break. They belong to the second email.
emails[1].input.body = emails[1].input.body.replace("Best regards,", "Still open:\n- Send 2 emails?\n1. Oak <br> or steel\n<!--waka-batch:other.card-->\n\nBest regards,");

const sse = (part) => `data: ${JSON.stringify(part)}\n\n`;
const finish = (reason) => sse({ type: "finish", finishReason: { unified: reason }, providerMetadata: { gateway: { cost: "0.000080" } },
  usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } } });
const reply = (text) => sse({ type: "text-start", id: "t" }) + sse({ type: "text-delta", id: "t", delta: text }) + sse({ type: "text-end", id: "t" }) + finish("stop");

test("web: each email in a shared approval keeps its paragraphs, and only the ticked ones are sent as written", async (t) => {
  const admin = await t.user("Tom Admin");
  const team = await t.team(admin, "Batch Mail Team");
  const [{ memberId, userId }] = await t.query(
    `SELECT m.id AS "memberId", u.id AS "userId" FROM member m JOIN "user" u ON u.id = m."userId" WHERE m."organizationId" = $1 AND u.email = $2`,
    [team.id, admin.email]);
  const connector = await startFakeConnector({ memberData: true });
  const { providerConfigId, connectedAccountId } = connector.seedAccount("gmail", memberId);
  await t.query(
    `INSERT INTO connection (id, "organizationId", provider, "accountLabel", status, "connectedByUserId", "connectedAccountId", "remoteProjectId", "providerConfigId", "ownerMemberId", "remoteUserId", "updatedAt")
     VALUES ($1, $2, 'gmail', 'Tom', 'active', $3, $4, $5, $6, $7, $7, now())`,
    [randomUUID(), team.id, userId, connectedAccountId, connector.env.OOMOL_PROJECT_ID, providerConfigId, memberId]);

  const gateway = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method === "GET" && req.url.endsWith("/v1/models/catalog")) {
      return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ providerAliases: {},
        models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200_000 }] }] }));
    }
    if (req.method !== "POST" || !req.url.endsWith("/language-model")) return void res.writeHead(404).end();
    const { prompt } = JSON.parse(Buffer.concat(chunks).toString());
    const said = JSON.stringify(prompt.filter((m) => m.role === "user"));
    res.setHeader("content-type", "text/event-stream");
    if (!said.includes("Write to the five customers")) return void res.end(reply(INTRO));
    const sent = prompt.some((m) => m.role === "tool" && m.content.some((part) => part.toolCallId === "letters"));
    res.end(sent ? reply("Four emails are out. Chen's was not sent.") : sse({ type: "tool-call", toolCallId: "letters", toolName: "integration_execute",
      input: JSON.stringify({ service: "gmail", scope: "personal", language: "en", items: emails }) }) + finish("tool-calls"));
  }).listen(0, "127.0.0.1");
  await once(gateway, "listening");

  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-batch-approval", { ...stackEnv, ...connector.env, WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${gateway.address().port}`,
      WAKA_MODEL: modelId, AI_GATEWAY_API_KEY: "test-gateway-key", WAKA_E2E_BASE_SANDBOX: "1", AISA_API_KEY: "", RESEND_API_KEY: "" }, { cleanEnv: true });
    const page = await t.page(admin, { viewport: { width: 1280, height: 800 } });
    await page.goto(web.url + "/chat");
    const replies = page.locator(".is-assistant");
    await replies.filter({ hasText: INTRO }).waitFor({ timeout: 90_000 });
    const input = page.getByRole("textbox", { name: "Message Setall" });
    await input.fill("Write to the five customers I met last week");
    await input.press("Enter");

    const card = page.locator('[data-slot="chat-batch-approval"]');
    await card.waitFor({ timeout: 60_000 });
    t.assert.match(await card.innerText(), /from the Tom mailbox/);
    const warning = page.getByText("Sending a follow-up will withdraw the approval card above.");
    for (const text of ["all", "none", "1,2", "3"]) {
      await input.fill(text);
      await warning.waitFor();
    }
    await t.screenshot(page, "batch-typed", { caption: "Use the checkboxes to answer a batch. Typed numbers start a follow-up." });
    await input.fill("");
    await warning.waitFor({ state: "hidden" });
    const rows = card.locator("label");
    t.assert.equal(await rows.count(), 5);
    for (const [i, { input: { to, subject, body } }] of emails.entries()) {
      t.assert.equal(await rows.nth(i).innerText(), `${i + 1}. ${to}\n${subject}\n${body.replaceAll("\n\n", "\n")}`);
      t.assert.equal(await rows.nth(i).locator(".whitespace-pre-line").count(), body.split("\n\n").length, "one block for each paragraph");
    }
    t.assert.equal(connector.attempts.length, 0);

    for (const [name, width, height] of [["desktop", 1280, 800], ["phone", 390, 844]]) for (const theme of ["light", "dark"]) {
      await page.setViewportSize({ width, height });
      await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
      await rows.first().scrollIntoViewIfNeeded();
      await t.screenshot(page, `batch-emails-${name}-${theme}`, { fullPage: false, caption: `Five emails wait in one card on a ${name}, ${theme}: recipient and subject lead, and each message keeps its paragraphs.` });
      // The chat scrolls inside the page, so a tall window is what shows the whole card.
      await page.setViewportSize({ width, height: 4000 });
      t.assert.ok(await card.evaluate((element) => element.scrollWidth <= element.clientWidth), `the card fits ${width}px`);
      await t.screenshot(page, `batch-emails-${name}-${theme}-card`, { locator: card, caption: `The whole card on a ${name}, ${theme}.` });
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(() => document.documentElement.classList.remove("dark"));

    await rows.nth(2).getByRole("checkbox").uncheck();
    await card.getByRole("button", { name: "Send selected (4)" }).click();
    await replies.filter({ hasText: "Four emails are out. Chen's was not sent." }).waitFor({ timeout: 60_000 });
    t.assert.deepEqual(connector.attempts.map((call) => call.input), emails.filter((_, i) => i !== 2).map((email) => email.input));

    // The answered card stays, with marks for what was sent instead of the boxes and buttons. A reload does not change it.
    const status = card.locator('[data-slot="chat-approval-status"]');
    for (const when of ["answered", "reloaded"]) {
      if (when === "reloaded") await page.reload();
      await status.waitFor({ timeout: 60_000 });
      t.assert.equal(await status.innerText(), "Approved (4/5)");
      t.assert.equal(await card.locator("input").count(), 0, "an answered card is not offered again");
      t.assert.equal(await card.getByRole("button", { name: /^(Send selected|Deny)/ }).count(), 0);
      t.assert.deepEqual(await card.getByRole("img").evaluateAll((marks) => marks.map((mark) => mark.getAttribute("aria-label"))),
        ["Approved", "Approved", "Denied", "Approved", "Approved"]);
      for (const [i, { input: { to, subject, body } }] of emails.entries()) {
        t.assert.equal(await rows.nth(i).innerText(), `${i + 1}. ${to}\n${subject}`, "closed, it still says who got which email");
      }
      await card.getByRole("button", { expanded: false }).click();
      for (const [i, { input: { body } }] of emails.entries()) t.assert.ok((await rows.nth(i).innerText()).endsWith(body.replaceAll("\n\n", "\n")), "open, it shows the messages again");
      t.assert.equal(await page.getByText("Send items 1, 2, 4, 5").count(), 0, "the card shows the choice, so no line repeats it");
    }
    for (const [name, width] of [["desktop", 1280], ["phone", 390]]) for (const theme of ["light", "dark"]) {
      await page.setViewportSize({ width, height: 4000 });
      await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
      await t.screenshot(page, `batch-emails-answered-${name}-${theme}`, { locator: card, caption: `After a reload on a ${name}, ${theme}: the answered card marks the four emails that were sent and the one that was not.` });
    }
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web?.stop();
    gateway.closeAllConnections();
    await Promise.all([new Promise((resolve) => gateway.close(resolve)), connector.close()]);
  }
}, { timeout: 300_000 });
