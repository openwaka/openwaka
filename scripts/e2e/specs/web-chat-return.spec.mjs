import { createServer } from "node:http";
import { once } from "node:events";

import { visitorPage } from "../analytics-page.mjs";
import { test } from "../harness.mjs";

const modelId = "anthropic/claude-sonnet-5.5";
const INTRO = "Hi, I'm Setall, your team's AI coworker.";
const START = "The first half of the report. ";
const END = "The second half.";

const sse = (part) => `data: ${JSON.stringify(part)}\n\n`;
const usage = { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } };
const finish = (unified = "stop") => sse({ type: "finish", finishReason: { unified }, providerMetadata: { gateway: { cost: "0.00008" } }, usage });
const open = (text) => sse({ type: "text-start", id: "r" }) + sse({ type: "text-delta", id: "r", delta: text });
const close = sse({ type: "text-end", id: "r" }) + finish();

function lastUserText(prompt) {
  const content = prompt.filter((message) => message.role === "user").at(-1)?.content ?? [];
  return content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
}

/** A fake AI Gateway. A message with `#hold` is answered only once the test releases it, and `#half` first streams some text. */
async function startGateway() {
  const holds = new Map();
  const hold = (said) => {
    if (!holds.has(said)) holds.set(said, { asked: Promise.withResolvers(), released: Promise.withResolvers() });
    return holds.get(said);
  };
  const server = createServer(async (req, res) => {
    if (req.url === "/v1/models/catalog") {
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200_000 }] }],
        providerAliases: {},
      }));
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method !== "POST" || !req.url.endsWith("/language-model")) return res.writeHead(404).end();
    const { prompt } = JSON.parse(Buffer.concat(chunks).toString());
    const said = lastUserText(prompt);
    if (said.includes("#fail")) {
      return res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "Bad request", type: "invalid_request_error" } }));
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (said.includes("opened web chat")) return res.end(open(INTRO) + close);
    if (said.includes("#ask") && !JSON.stringify(prompt).includes("tool-result")) {
      return res.end(sse({ type: "tool-call", toolCallId: "ask", toolName: "ask_question", input: JSON.stringify({
        question: "Which region?", options: [{ label: "Europe", description: "European sales." }, { label: "Asia", description: "Asian sales." }],
      }) }) + finish("tool-calls"));
    }
    if (!said.includes("#hold")) return res.end(open(`echo: ${said}`) + close);
    if (said.includes("#half")) res.write(open(START));
    hold(said).asked.resolve();
    await hold(said).released.promise;
    res.end(said.includes("#half") ? sse({ type: "text-delta", id: "r", delta: END }) + close : open(`Done: ${said}`) + close);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    asked: (said) => hold(said).asked.promise,
    release: (said) => hold(said).released.resolve(),
    async stop() {
      for (const { released } of holds.values()) released.resolve();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** The conversation scrolls smoothly to its end. Wait for it before a screenshot. */
const atBottom = (page) => page.waitForFunction(() => {
  let box = document.querySelector(".is-assistant")?.parentElement;
  while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
  return box && box.scrollHeight - box.scrollTop - box.clientHeight < 2;
}, null, { timeout: 10_000 });

/** Cut the next reply right after its first words, as a dropped connection does, or as a proxy that ends the response early. */
const cutNextStream = (page, how) => page.evaluate((how) => {
  const original = window.fetch;
  window.fetch = async (...args) => {
    const response = await original(...args);
    if (args[1]?.method !== "POST" || !response.url.endsWith("/eve/v1/web")) return response;
    window.fetch = original;
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let words = false;
    return new Response(new ReadableStream({
      async pull(controller) {
        if (words) {
          await new Promise((resolve) => setTimeout(resolve, 500)); // An error drops words the page has not read yet.
          return how === "error" ? controller.error(new TypeError("network error")) : controller.close();
        }
        const { value } = await reader.read();
        controller.enqueue(new TextEncoder().encode(value));
        words = value.includes("report.");
        if (words) void reader.cancel();
      },
    }), { headers: response.headers });
  };
}, how);

test("web chat still says Setall is working after a reload, on another device and after a cut stream, until the turn ends", async (t) => {
  const owner = await t.user("Returning Owner");
  const team = await t.team(owner, "Returning Team");
  const gateway = await startGateway();
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-chat-return", {
      ...stackEnv, WAKA_E2E_GATEWAY_ORIGIN: gateway.origin, WAKA_MODEL: modelId, AI_GATEWAY_API_KEY: "test-gateway-key", WAKA_E2E_BASE_SANDBOX: "1",
    }, { cleanEnv: true });
    const page = await visitorPage(t, owner, { viewport: { width: 1280, height: 900 } });
    await page.goto(web.url + "/chat");
    const input = page.getByRole("textbox", { name: "Message Setall" });
    const stop = page.getByRole("button", { name: "Stop", exact: true });
    const replies = page.locator(".is-assistant");
    const working = page.getByText("Still working…");
    const dots = page.locator(".chat-typing-dot");
    const reply = (text) => replies.filter({ hasText: text });
    const send = async (text) => { await input.fill(text); await input.press("Enter"); };
    const history = async () => (await page.request.get(web.url + "/eve/v1/web")).json();
    const ended = () => t.waitFor(async () => !(await history()).running, { message: "the turn to end" });
    const quiet = async (why) => {
      t.assert.equal(await dots.count(), 0, why);
      t.assert.equal(await working.count(), 0, why);
      t.assert.equal(await stop.count(), 0, why);
    };
    /** Make the running turn look older. */
    const age = async (ms) => {
      const rows = await t.query(`UPDATE chat_state_cache SET value = jsonb_set(value::jsonb, '{since}', to_jsonb((value::jsonb ->> 'since')::bigint - $2::bigint))::text
        WHERE key_prefix = 'web' AND cache_key = (SELECT 'active:web:' || id || ':chat' FROM member WHERE "organizationId" = $1) RETURNING cache_key`, [team.id, ms]);
      t.assert.equal(rows.length, 1);
    };
    await reply(INTRO).waitFor({ timeout: 90_000 });
    await page.getByRole("button", { name: "Send", exact: true }).waitFor();

    // An ordinary short reply: the dots come once and go once, and nothing else claims to be working.
    await page.evaluate(() => {
      const seen = window.__seen = [];
      new MutationObserver(() => {
        const now = `${document.querySelectorAll(".chat-typing-dot").length / 3}${document.body.innerText.includes("Still working…") ? " still" : ""}`;
        if (seen.at(-1) !== now) seen.push(now);
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await send("Quick question");
    await reply("echo: Quick question").waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Send", exact: true }).waitFor();
    await ended();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.waitForTimeout(1_000);
    t.assert.deepEqual((await page.evaluate(() => window.__seen)).filter((now, i) => i || now !== "0"), ["1", "0"]);

    // Reload while Waka works. Later reads are blocked, so only the first one can bring the indicator back.
    const report = "Prepare the report #hold";
    await send(report);
    await gateway.asked(report);
    const later = /\/eve\/v1\/web\?watch=/;
    await page.route(later, (route) => route.abort());
    await page.reload();
    await working.waitFor({ timeout: 15_000 });
    t.assert.equal(await dots.count(), 3, "one indicator");
    await stop.waitFor();
    await page.unroute(later);
    await t.screenshot(page, "return-desktop", { caption: "After a reload while Setall works: the message, the indicator and Stop are there." });
    const phone = await t.page(owner, { viewport: { width: 390, height: 844 }, touch: true });
    await phone.goto(web.url + "/chat");
    await phone.getByText("Still working…").waitFor({ timeout: 30_000 });
    await phone.getByRole("button", { name: "Stop", exact: true }).waitFor();
    await t.screenshot(phone, "return-phone", { caption: "The same conversation opened on a phone during that turn." });
    gateway.release(report);
    for (const device of [page, phone]) {
      await device.locator(".is-assistant", { hasText: `Done: ${report}` }).waitFor({ timeout: 20_000 });
      await device.getByText("Still working…").waitFor({ state: "hidden" });
      t.assert.equal(await device.locator(".is-assistant", { hasText: `Done: ${report}` }).count(), 1);
    }
    await quiet("the reply is there");
    await t.screenshot(page, "return-finished", { caption: "The reply arrived by itself and the indicator is gone." });
    const recovered = (method) => t.waitFor(() => t.posthog.events.find((e) => e.event === "waka_reply_stream_recovered" &&
      e.properties.org_id === team.id && e.properties.recovery_method === method), { message: `a ${method} event`, timeout: 20_000 });
    t.assert.ok(!JSON.stringify(await recovered("return")).includes("Prepare the report"));

    // Stop from the reloaded page. The phone is still open and learns of the turn at its next ordinary read.
    const unwanted = "Prepare the wrong report #hold";
    await send(unwanted);
    await gateway.asked(unwanted);
    await age(60_000);
    await phone.evaluate(() => window.dispatchEvent(new Event("focus")));
    await phone.getByText("Still working…").waitFor({ timeout: 10_000 });
    await page.reload();
    await working.waitFor({ timeout: 30_000 });
    const stopped = page.waitForResponse((response) => response.request().method() === "DELETE");
    await stop.click();
    t.assert.equal((await stopped).status(), 202);
    await working.waitFor({ state: "hidden" });
    await ended();
    await phone.getByText("Still working…").waitFor({ state: "hidden", timeout: 10_000 });
    t.assert.equal(await phone.getByRole("alert").filter({ hasText: "wasn't sent" }).count(), 0);
    await page.reload();
    await page.locator(".is-user", { hasText: unwanted }).waitFor({ timeout: 30_000 });
    await quiet("the turn was stopped");

    // The stream is cut once some text has arrived. The text stays, and the whole reply replaces it when the turn ends.
    for (const how of ["error", "close"]) {
      const said = `Write it, then ${how} #half #hold`;
      await cutNextStream(page, how);
      await send(said);
      await reply(START.trim()).last().waitFor({ timeout: 60_000 });
      await working.waitFor({ timeout: 5_000 });
      await stop.waitFor();
      await page.waitForResponse((response) => response.request().method() === "GET" && response.url().includes("watch="), { timeout: 10_000 });
      await page.waitForTimeout(6_000);
      t.assert.equal(await dots.count(), 3, "still one indicator after another read");
      t.assert.equal(await reply(START.trim()).count(), how === "error" ? 1 : 2, "the first words stay after another read");
      t.assert.equal(await page.getByRole("alert").filter({ hasText: "wasn't sent" }).count(), 0);
      if (how === "error") await t.screenshot(page, "stream-cut", { caption: "The connection dropped after the first words. They stay, and the page says Setall is still working." });
      gateway.release(said);
      await page.waitForFunction((text) => [...document.querySelectorAll(".is-assistant")].at(-1)?.textContent.includes(text), END, { timeout: 20_000 });
      await working.waitFor({ state: "hidden" });
      await quiet("the whole reply is there");
      t.assert.equal(await reply(START.trim()).count(), how === "error" ? 1 : 2, "the partial text is not left behind");
      t.assert.equal(await input.inputValue(), "", "the message is not returned as unsent");
    }

    await recovered("history");

    // A question waits for the person: its card, and nothing that says Waka is working. Their answer starts it again.
    const ask = "Compare the regions #ask #hold";
    await send(ask);
    const card = reply("Which region?");
    const choice = card.getByRole("button", { name: "Europe" });
    await choice.waitFor({ timeout: 60_000 });
    await page.reload();
    await choice.waitFor({ timeout: 30_000 });
    t.assert.ok(await choice.isEnabled());
    await quiet("Setall waits for an answer");
    await atBottom(page);
    await t.screenshot(page, "return-question", { caption: "Coming back to a question: the card is open and nothing says Setall is working." });
    await choice.click();
    await gateway.asked(ask);
    await page.reload();
    await working.waitFor({ timeout: 30_000 });
    await page.waitForResponse((response) => response.request().method() === "GET" && response.url().includes("watch="), { timeout: 10_000 });
    await page.waitForTimeout(500);
    t.assert.equal(await working.count(), 1, "the answered card is not taken for the reply");
    gateway.release(ask);
    await reply(`Done: ${ask}`).waitFor({ timeout: 20_000 });
    await quiet("the answered turn ended");

    // A failed turn leaves its notice.
    await send("Break this #fail");
    // Until the message itself is saved, the last reply in the history is the previous one.
    const notice = await t.waitFor(async () => {
      const [message, answer] = (await history()).messages.slice(-2);
      return message.parts[0].text === "Break this #fail" && answer.role === "assistant" && answer.parts[0].text;
    }, { timeout: 60_000, message: "the failure notice" });
    await page.reload();
    t.assert.match(notice, /^I hit an error/, "chat apps and the history keep the words of the server");
    await page.locator("[data-slot=chat-reply-failed]").filter({ hasText: "Setall hit an error and couldn't finish this reply." }).waitFor({ timeout: 30_000 });
    await quiet("the turn failed");
    await atBottom(page);
    await t.screenshot(page, "return-failed", { caption: "Coming back to a failed turn: its notice, and nothing that says Setall is working." });

    // A long draft takes room from the conversation. The end of the conversation stays in sight, and so does the next reply.
    const lines = "First line\nSecond line\nThird line\nFourth line\nFifth line\nSixth line";
    await input.fill(lines);
    await page.waitForTimeout(500);
    await atBottom(page);
    await t.screenshot(page, "long-draft", { caption: "A long draft in the composer: the end of the conversation is still above it." });
    await send(lines);
    await reply("echo: First line").waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Send", exact: true }).waitFor();
    await atBottom(page);
    // Someone who reads further up is not moved.
    const top = () => page.evaluate(() => {
      let box = document.querySelector(".is-assistant").parentElement;
      while (!/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
      return box.scrollTop;
    });
    await page.locator(".is-assistant").last().hover();
    await page.mouse.wheel(0, -400);
    await page.waitForTimeout(500);
    const reading = await top();
    await input.fill(lines);
    await page.waitForTimeout(500);
    t.assert.equal(await top(), reading);
    await input.fill("");

    // A run that died records no ending, so its mark is still there. After the longest wait the page no longer believes it.
    const dead = "Prepare the last report #hold";
    await send(dead);
    await gateway.asked(dead);
    await page.reload();
    await working.waitFor({ timeout: 30_000 });
    await age(30 * 60_000);
    await page.reload();
    await page.locator(".is-user", { hasText: dead }).waitFor({ timeout: 30_000 });
    await quiet("the run is too old to be alive");
    // When the server no longer knows the message, the page stops waiting. Waka had it, so it does not come back as unsent.
    await age(-30 * 60_000);
    await page.reload();
    await working.waitFor({ timeout: 30_000 });
    await t.query(`DELETE FROM chat_state_cache WHERE key_prefix = 'web' AND cache_key LIKE 'receipt:%'
      AND cache_key LIKE (SELECT '%web:' || id || ':chat%' FROM member WHERE "organizationId" = $1)`, [team.id]);
    await working.waitFor({ state: "hidden", timeout: 15_000 });
    await quiet("nothing is known to run");
    t.assert.equal(await page.getByRole("alert").filter({ hasText: "wasn't sent" }).count(), 0);
    t.assert.equal(await page.locator(".is-user", { hasText: dead }).count(), 1);
    t.assert.equal(await input.inputValue(), "");
    t.assert.deepEqual([...page.errors, ...phone.errors], []);
  } finally {
    await gateway.stop();
    await web?.stop();
  }
}, { timeout: 420_000 });

test("web chat keeps waiting for a message that is still queued, even when a card of its turn is in the history", async (t) => {
  const owner = await t.user("Queued Owner");
  await t.team(owner, "Queued Team");
  const page = await t.page(owner);
  const message = (id, role, text) => ({ id, role, parts: [{ type: "text", text }] });
  const asked = message("queued", "user", "Send the report");
  let history = { messages: [asked], running: { messageId: "queued", elapsedMs: 1_000 } };
  await page.route(/\/eve\/v1\/web(\?|$)/, (route) => route.request().method() === "GET" ? route.fulfill({ json: history }) : route.abort());
  await page.goto(t.stack.webUrl + "/chat");
  const working = page.getByText("Still working…");
  await working.waitFor({ timeout: 60_000 });
  const card = message("reply:queued:card", "assistant", "The draft is approved.");
  history = { messages: [asked, card], pending: ["queued"], handled: [] };
  await page.getByText("The draft is approved.").waitFor({ timeout: 15_000 });
  await page.waitForTimeout(500);
  t.assert.equal(await working.count(), 1, "the message is still queued");
  history = { messages: [asked, card], pending: [], handled: ["queued"] };
  await working.waitFor({ state: "hidden", timeout: 15_000 });
});
