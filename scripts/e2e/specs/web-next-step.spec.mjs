import { once } from "node:events";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

import { visitorPage } from "../analytics-page.mjs";
import { test, waitFor } from "../harness.mjs";

const modelId = "anthropic/claude-sonnet-5.6";
const INTRO = "Hi, I'm Setall.";
const SHORT = "Which of them is overdue?";
const LONG = "Compare the overdue invoices with last month and put the largest three at the top of the list";
const CHINESE = "把逾期的发票按金额从大到小排好，再列出每张的负责人";

const sse = (part) => `data: ${JSON.stringify(part)}\n\n`;
const usage = { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } };
const finish = (reason) => ({ type: "finish", finishReason: { unified: reason }, providerMetadata: { gateway: { cost: "0.000080" } }, usage });
const messageText = ({ content }) => Array.isArray(content) ? content.filter((part) => part.type === "text").map((part) => part.text).join("\n") : String(content ?? "");

test("web chat suggests one next message that Tab or a tap puts in the box", async (t) => {
  const owner = await t.user("Next Step Owner");
  const team = await t.team(owner, "Next Steps");
  /** What the fast model answers next: a text, a status code for a failure, or a promise of either. */
  let answer = SHORT;
  const asked = [], released = [];
  let holdStop;
  const gateway = createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/v1/models/catalog") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.6", contextWindowTokens: 200_000 }] }],
        providerAliases: {},
      }));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method !== "POST" || !req.url?.endsWith("/language-model")) return res.writeHead(404).end();
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (body.providerOptions?.gateway?.tags?.includes("next-step")) {
      asked.push(messageText(body.prompt.at(-1)));
      const said = await answer;
      if (typeof said === "number") return res.writeHead(said, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "Mock model error" } }));
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        content: [{ type: "text", text: said === "NONE" ? said : `Setall, ${said}` }], finishReason: { unified: "stop" }, usage, warnings: [], providerMetadata: { gateway: { cost: "0.000070" } },
      }));
    }
    const said = messageText(body.prompt.findLast((message) => message.role === "user") ?? {});
    res.setHeader("content-type", "text/event-stream");
    if (said.includes("Schedule the morning check") && !JSON.stringify(body.prompt).includes("next-step-schedule")) {
      return res.end(sse({ type: "tool-call", toolCallId: "next-step-schedule", toolName: "schedule_task",
        // The data budget brings the approval card.
        input: JSON.stringify({ title: "Morning check", instruction: "Check the invoices.", kind: "interval", everyMinutes: 60, aisaBudgetUsd: 1 }) }) + sse(finish("tool-calls")));
    }
    const words = said.includes("opened web chat with you for the first time") ? INTRO : `echo: ${said}`;
    res.write(sse({ type: "text-start", id: "r" }) + sse({ type: "text-delta", id: "r", delta: words }));
    if (said.includes("#e2e stop")) await new Promise((resolve) => { holdStop = resolve; });
    res.end(sse({ type: "text-end", id: "r" }) + sse(finish("stop")));
  }).listen(0, "127.0.0.1");
  await once(gateway, "listening");

  const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
  let web;
  try {
    web = await t.stack.startWeb("web-next-step", {
      ...stackEnv, ...t.posthog.env, WAKA_E2E_NEXT_STEP: "1", WAKA_E2E_BASE_SANDBOX: "1", WAKA_AGENT_TRACES_ENDPOINT: "",
      WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${gateway.address().port}`,
      WAKA_MODEL: modelId, AI_GATEWAY_API_KEY: "test-gateway-key", AISA_API_KEY: "", RESEND_API_KEY: "", WAKA_BILLING: "1",
    }, { cleanEnv: true });
    const open = async (options, name = "Message Setall", job) => {
      const page = await visitorPage(t, owner, options);
      await page.goto(web.url + "/chat" + (job ? `?job=${job}` : ""));
      const input = page.getByRole("textbox", { name });
      const suggestion = page.locator("[data-slot=next-step]");
      const replies = page.locator(".is-assistant");
      const post = (request) => request.method() === "POST" && new URL(request.url()).pathname === "/eve/v1/web/next-step";
      return {
        page, input, suggestion, replies,
        sent: () => page.locator(".is-user").count(),
        /** Send, and wait until the page has the answer to its question for a suggestion. */
        send: async (text) => {
          const answered = page.waitForResponse((response) => post(response.request()), { timeout: 60_000 });
          answered.catch(() => {}); // A reply that never comes fails below.
          await input.fill(text);
          await input.press("Enter");
          await replies.filter({ hasText: `echo: ${text}` }).first().waitFor({ timeout: 60_000 });
          return (await answered).status();
        },
      };
    };
    const focused = (locator) => locator.evaluate((element) => element === document.activeElement);

    const { page, input, suggestion, replies, sent, send } = await open();
    await replies.filter({ hasText: INTRO }).waitFor({ timeout: 120_000 });
    await page.getByRole("button", { name: "Send" }).waitFor();
    t.assert.equal(asked.length, 0, "the introduction asks nothing");

    // A screen reader announces it, because the place for its text was there before.
    const announced = page.locator("form span[role=status]");
    t.assert.equal(await announced.textContent(), "");

    // It appears in the empty box, and Enter there still sends nothing.
    await send("Which invoices are open?");
    await suggestion.getByText(SHORT).first().waitFor({ timeout: 10_000 });
    t.assert.match(asked[0], /echo: Which invoices are open\?/);
    t.assert.equal(await input.inputValue(), "");
    t.assert.match(await announced.textContent(), /Which of them is overdue\?/);
    t.assert.equal(await input.getAttribute("aria-describedby"), await announced.getAttribute("id"));
    t.assert.equal(await input.getAttribute("placeholder"), "");
    await suggestion.locator("kbd", { hasText: "Tab" }).waitFor();
    await t.screenshot(page, "desktop", { caption: "Setall finished its reply. The empty box shows one suggested next message with a Tab hint." });
    const before = await sent();
    await input.press("Enter");
    // Shift+Tab leaves the box and the suggestion alone.
    await input.press("Shift+Tab");
    t.assert.equal(await focused(input), false);
    t.assert.equal(await input.inputValue(), "");
    await suggestion.waitFor();
    // A mouse click is for typing, as in any text field.
    await suggestion.click({ position: { x: 20, y: 12 }, force: true });
    t.assert.equal(await focused(input), true);
    t.assert.equal(await input.inputValue(), "");

    // Tab puts it in the box with the caret at the end and does not send it.
    await input.press("Tab");
    t.assert.equal(await input.inputValue(), SHORT);
    await waitFor(() => input.evaluate((element, end) => element === document.activeElement && element.selectionStart === end && element.selectionEnd === end, SHORT.length), { message: "the caret at the end" });
    t.assert.equal(await suggestion.count(), 0);
    await t.screenshot(page, "accepted", { caption: "After Tab it is ordinary text in the box, not sent." });
    t.assert.equal(await sent(), before);
    t.assert.equal(asked.length, 1);
    answer = LONG;
    const edited = page.waitForResponse((response) => response.url().includes("/next-step"));
    await input.pressSequentially(" Only this year.");
    await input.press("Enter");
    await replies.filter({ hasText: `echo: ${SHORT} Only this year.` }).waitFor({ timeout: 60_000 });
    await edited;

    // Escape drops it. Tab moves the focus again.
    await suggestion.getByText(LONG).first().waitFor({ timeout: 10_000 });
    await input.press("Escape");
    t.assert.equal(await suggestion.count(), 0);
    t.assert.equal(await input.getAttribute("placeholder"), "Message Setall");
    t.assert.equal(await focused(input), true);
    await input.press("Tab");
    t.assert.equal(await focused(input), false);
    t.assert.equal(await input.inputValue(), "");

    // The focus does not have to be in the box: after a click on Send, on the page or on a button, Tab still takes it.
    const elsewhere = {
      "a click on Send": async () => {},
      "a click on the page": async () => { await input.focus(); await page.locator(".is-user").last().click(); },
      "a click on a button": async () => { await page.getByRole("button", { name: "Copy", exact: true }).last().click(); },
    };
    for (const [name, leave] of Object.entries(elsewhere)) {
      const answered = page.waitForResponse((response) => response.url().includes("/next-step"), { timeout: 60_000 });
      await input.fill(`After ${name}`);
      await page.getByRole("button", { name: "Send" }).click();
      await replies.filter({ hasText: `echo: After ${name}` }).waitFor({ timeout: 60_000 });
      await answered;
      await suggestion.waitFor({ timeout: 10_000 });
      await leave();
      t.assert.equal(await focused(input), false, name);
      const messages = await sent();
      await page.keyboard.press("Tab");
      t.assert.equal(await input.inputValue(), LONG, name);
      t.assert.equal(await focused(input), true, name);
      t.assert.equal(await sent(), messages, name);
      await input.fill(""); // Accepting and clearing never counts as sent.
    }
    // On a control reached with the keyboard, Tab goes to the next one.
    await send("The keyboard is elsewhere");
    await suggestion.waitFor({ timeout: 10_000 });
    await input.press("Shift+Tab");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    t.assert.equal(await input.inputValue(), "");
    t.assert.equal(await suggestion.count(), 1);

    // Typing hides it for good, and so does a file.
    await send("Typing hides it");
    await suggestion.waitFor();
    await input.pressSequentially("a");
    t.assert.equal(await suggestion.count(), 0);
    await input.press("Backspace");
    t.assert.equal(await input.inputValue(), "");
    t.assert.equal(await suggestion.count(), 0);
    await send("A file hides it");
    await suggestion.waitFor();
    await page.locator("form input[type=file]").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Notes") });
    await waitFor(async () => await suggestion.count() === 0, { message: "the file to take the place of the suggestion" });
    await page.getByRole("button", { name: /Remove.*notes\.txt|Remove/ }).first().click();

    // An answer for an older reply is dropped.
    answer = new Promise((resolve) => released.push(resolve));
    const late = page.waitForResponse((response) => response.url().includes("/next-step"));
    await input.fill("The answer comes late");
    await input.press("Enter");
    await waitFor(() => asked.at(-1)?.includes("echo: The answer comes late"), { message: "the held suggestion", timeout: 60_000 });
    t.assert.equal(await page.getByRole("alert").filter({ hasText: /\S/ }).count(), 0);
    await input.fill("#e2e stop");
    await input.press("Enter");
    await replies.filter({ hasText: "echo: #e2e stop" }).waitFor({ timeout: 60_000 });
    released.pop()(SHORT);
    await late;
    const count = asked.length;
    // A stopped reply asks for none.
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "detached" });
    holdStop();
    await page.waitForTimeout(3_000);
    t.assert.equal(await suggestion.count(), 0);
    t.assert.equal(asked.length, count);

    // A failure and NONE leave the box as it is.
    for (const nothing of [503, "NONE"]) {
      answer = nothing;
      t.assert.equal(await send(`Nothing to suggest ${nothing}`), 200);
      await page.waitForTimeout(500);
      t.assert.equal(await suggestion.count(), 0);
      t.assert.equal(await input.getAttribute("placeholder"), "Message Setall");
      t.assert.equal(await page.getByRole("alert").filter({ hasText: /\S/ }).count(), 0);
    }
    answer = SHORT;

    // An approval card needs an answer first.
    const calls = asked.length;
    await input.fill("Schedule the morning check");
    await input.press("Enter");
    const card = replies.filter({ hasText: "Schedule “Morning check”?" });
    await card.getByRole("button", { name: "Approve", exact: true }).waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Send" }).waitFor();
    await page.waitForTimeout(3_000);
    t.assert.equal(await suggestion.count(), 0);
    t.assert.equal(asked.length, calls);
    await t.screenshot(page, "approval", { caption: "With an approval card open there is no suggestion." });
    const settled = page.waitForResponse((response) => response.url().includes("/next-step"));
    await card.getByRole("button", { name: "Deny", exact: true }).click();
    await settled;
    await suggestion.waitFor({ timeout: 10_000 });

    // Old history gets none on page load.
    const total = asked.length;
    await page.reload();
    await replies.filter({ hasText: "echo: Nothing to suggest NONE" }).waitFor({ timeout: 60_000 });
    await page.waitForTimeout(3_000);
    t.assert.equal(await suggestion.count(), 0);
    t.assert.equal(asked.length, total);

    // On a phone the whole suggestion is readable. A tap on it opens the box to write something else, a tap on the arrow takes it. The desktop page is still open and does not get there first.
    for (const [locale, label, text] of [["en", "Message Setall", CHINESE], ["zh", "给 Setall 发消息", LONG]]) {
      await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', [locale, owner.userId]);
      const width = locale === "zh" ? 390 : 375;
      const phone = await open({ locale, viewport: { width, height: 844 }, touch: true }, label);
      await phone.replies.first().waitFor({ timeout: 60_000 });
      answer = text;
      await phone.send(locale === "en" ? "哪些发票逾期了？" : "Which invoices are open?");
      const button = phone.suggestion.getByRole("button");
      await button.waitFor({ timeout: 10_000 });
      t.assert.ok((await phone.suggestion.innerText()).includes(text));
      const fits = await phone.page.evaluate(() => {
        const ghost = document.querySelector("[data-slot=next-step]"), box = ghost.getBoundingClientRect(), form = ghost.closest("form").getBoundingClientRect();
        return [...ghost.querySelectorAll("span[aria-hidden], button")].map((part) => part.getBoundingClientRect())
          .every((part) => part.left >= box.left && part.right <= box.right + 1 && part.bottom <= form.bottom) && document.documentElement.scrollWidth <= innerWidth;
      });
      t.assert.ok(fits, "nothing is cut off");
      await t.screenshot(phone.page, `phone-${locale}`, { caption: `The suggestion follows the request at ${width} px with the interface set to ${locale}.`, fullPage: false });
      const messages = await phone.sent();
      await phone.suggestion.tap({ position: { x: 20, y: 12 }, force: true });
      await waitFor(() => phone.input.evaluate((el) => el === document.activeElement), { message: "a tap on the text opens the box" });
      t.assert.equal(await phone.input.inputValue(), "");
      t.assert.equal(await phone.suggestion.count(), 1);
      await button.tap();
      await waitFor(async () => await phone.input.inputValue() === text, { message: "the tapped suggestion in the box" });
      t.assert.equal(await phone.suggestion.count(), 0);
      t.assert.equal(await phone.sent(), messages);
      await phone.page.close();
    }

    const chinese = await open({ locale: "zh" }, "给 Setall 发消息");
    await chinese.replies.first().waitFor({ timeout: 60_000 });
    answer = CHINESE;
    await chinese.send("哪些发票逾期了？");
    await chinese.suggestion.waitFor({ timeout: 10_000 });
    await t.screenshot(chinese.page, "desktop-zh", { caption: "The same on desktop in Chinese." });
    await chinese.input.press("Tab");
    await chinese.input.fill("");

    // A job gets the same composer, but its own history, offer and event place.
    const jobId = randomUUID().replaceAll("-", "");
    const started = await fetch(web.url + "/eve/v1/web", {
      method: "POST", headers: { cookie: owner.cookie, "content-type": "application/json" },
      body: JSON.stringify({ id: jobId, messages: [{ id: randomUUID(), role: "user", parts: [{ type: "text", text: "#e2e job invoices" }], metadata: { job: { title: "Invoice review" } } }] }),
    });
    t.assert.equal(started.status, 200);
    await started.text();
    const job = await open({ locale: "zh", viewport: { width: 1280, height: 900 } }, "给 Setall 发消息", jobId);
    await job.replies.first().waitFor({ timeout: 60_000 });
    answer = SHORT;
    await job.send("#e2e compare job invoices");
    await job.suggestion.getByText(SHORT).waitFor({ timeout: 10_000 });
    await t.screenshot(job.page, "job", { caption: "An English suggestion with the Chinese interface at 1280 px." });
    await job.input.press("Tab");
    const unedited = job.page.waitForResponse(response => response.url().includes("/next-step"));
    await job.input.press("Enter");
    await job.replies.filter({ hasText: `echo: ${SHORT}` }).waitFor({ timeout: 60_000 });
    await unedited;
    await job.suggestion.waitFor({ timeout: 10_000 });
    await job.input.press("Tab");
    await job.input.fill("");
    await job.send("#e2e unrelated after clearing");
    await job.suggestion.waitFor({ timeout: 10_000 });
    await job.page.close();

    // The team pays for every answered call, and an admin can stop them.
    const paid = await t.query(`SELECT "costMicrosUsd" FROM message WHERE "organizationId" = $1 AND "costMicrosUsd" = 70`, [team.id]);
    t.assert.ok(paid.length >= asked.length - 2, `${paid.length} charges for ${asked.length} calls`); // One was held back and one failed.
    const settings = await visitorPage(t, owner, { locale: "zh" });
    await settings.goto(web.url + "/members");
    await settings.getByRole("tab", { name: "设置", exact: true }).click();
    const allowed = settings.getByRole("switch", { name: "推荐下一步和快捷按钮" });
    await allowed.waitFor({ timeout: 60_000 });
    t.assert.equal(await allowed.getAttribute("aria-checked"), "true");
    await t.screenshot(settings, "setting-zh", { caption: "The team setting is on by default and says that suggestions use credits." });
    await allowed.click();
    await waitFor(async () => await allowed.getAttribute("aria-checked") === "false", { message: "the switch to turn off" });
    const asks = asked.length;
    await chinese.send("关闭以后还有推荐吗？");
    await chinese.page.waitForTimeout(1_000);
    t.assert.equal(await chinese.suggestion.count(), 0);
    t.assert.equal(asked.length, asks, "nothing is generated while it is off");

    // Product events name what happened and never carry the text.
    const events = await waitFor(() => {
      const found = t.posthog.events.filter((event) => event.event.startsWith("waka_next_step") && event.properties.org_id === team.id);
      return found.filter((event) => event.properties.action === "accepted").length >= 9 &&
        found.filter((event) => event.properties.action === "sent").length >= 2 && found;
    }, { timeout: 30_000, message: "the product events" });
    const of = (event, name) => events.filter((item) => item.event === event).map((item) => item.properties[name]);
    t.assert.deepEqual(of("waka_next_step", "method").filter(Boolean).sort(), [...Array(7).fill("keyboard"), "touch", "touch"]);
    t.assert.equal(of("waka_next_step", "action").filter((action) => action === "dismissed").length, 1);
    t.assert.equal(of("waka_next_step", "action").filter((action) => action === "shown").length, 15);
    t.assert.deepEqual(events.filter(event => event.properties.action === "sent").map(event => ({ place: event.properties.place, edited: event.properties.edited })), [
      { place: "chat", edited: true }, { place: "job", edited: false },
    ]);
    for (const event of events.filter(event => event.event !== "waka_next_step_toggled")) {
      t.assert.equal(event.properties.client, "web");
      t.assert.ok(["chat", "job"].includes(event.properties.place));
    }
    t.assert.equal(events.filter(event => event.event === "waka_next_step_generated" && event.properties.place === "job").length, 3);
    t.assert.equal(of("waka_next_step_generated", "outcome").filter((outcome) => outcome === "failed").length, 1);
    t.assert.equal(of("waka_next_step_generated", "outcome").filter((outcome) => outcome === "none").length, 1);
    t.assert.doesNotMatch(JSON.stringify(events), /overdue|发票/);
    t.assert.ok(!JSON.stringify(events).includes(jobId));
  } finally {
    for (const release of released) release("NONE");
    holdStop?.();
    await web?.stop();
    await new Promise((resolve) => gateway.close(resolve));
  }
}, { timeout: 600_000 });
