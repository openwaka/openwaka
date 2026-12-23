import { createServer } from "node:http";
import { once } from "node:events";

import { test } from "../harness.mjs";

const modelId = "anthropic/claude-sonnet-5.5";
const sse = (part) => `data: ${JSON.stringify(part)}\n\n`;
const finish = (reason) => sse({
  type: "finish",
  finishReason: { unified: reason },
  providerMetadata: { gateway: { cost: "0.000080" } },
  usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } },
});

test("a batch of eight subagents runs five at a time, and rate-limited quotes pause for all of them", async (t) => {
  const owner = await t.user("Batch Requester");
  await t.team(owner, "Batch Research");
  const task = "#e2e research eight cities with one agent each";
  const done = "All eight cities are covered.";
  const items = [1, 2, 3, 4, 5, 6, 7, 8];
  const working = new Set();
  const refused = [];
  const quotes = [];
  let mostWorking = 0;
  let limitedAt = 0;
  const gateway = createServer(async (req, res) => {
    const json = (body) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (req.url === "/v1/models/catalog") {
      return json({ models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200_000 }] }], providerAliases: {} });
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method !== "POST") return res.writeHead(404).end();
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (req.url === "/mcp") {
      const { name, arguments: { calls } } = body.params;
      if (name !== "batch_quote") return res.writeHead(400).end();
      // The first quotes are refused together, as AIsa does when many subagents ask at once.
      const limited = !limitedAt || Date.now() - limitedAt < 1_000;
      if (!limitedAt) limitedAt = Date.now();
      quotes.push({ at: Date.now() - limitedAt, limited, city: calls[0].arguments.city });
      return json({ jsonrpc: "2.0", id: body.id, result: { structuredContent: { results: calls.map(({ call_id }) => limited
        ? { call_id, successful: false, error: { type: "rate_limit", status: 429, message: "Too many requests" } }
        : { call_id, successful: true, data: { currency: "USD", estimated_cost_micros_usd: 100, may_exceed_estimate: false } }) } } });
    }
    if (!req.url.endsWith("/language-model")) return res.writeHead(404).end();
    res.setHeader("content-type", "text/event-stream");
    const say = (text) => res.end(sse({ type: "text-start", id: "r" }) + sse({ type: "text-delta", id: "r", delta: text }) + sse({ type: "text-end", id: "r" }) + finish("stop"));
    const use = (calls) => res.end(calls.map(([toolCallId, toolName, input]) => sse({ type: "tool-call", toolCallId, toolName, input: JSON.stringify(input) })).join("") + finish("tool-calls"));

    const users = JSON.stringify(body.prompt.filter((message) => message.role === "user"));
    const prompt = JSON.stringify(body.prompt);
    const city = !users.includes(task) && users.match(/Quote the forecast for city-(\d)/)?.[1];
    if (city) {
      working.add(city);
      mostWorking = Math.max(mostWorking, working.size);
      if (!prompt.includes(`quote-${city}`)) return use([[`quote-${city}`, "aisa_quote", { calls: [{ tool: "forecast", arguments: { city } }] }]]);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      working.delete(city);
      return say(prompt.includes("priceUsd") ? `Priced city-${city}.` : `Failed city-${city}.`);
    }
    if (!users.includes(task)) return say("Hi.");
    const results = body.prompt.filter((message) => message.role === "tool").flatMap((message) => message.content);
    const start = (item, attempt) => [`city-${item}-try-${attempt}`, "agent", { message: `Quote the forecast for city-${item}` }];
    if (results.length > 60) return say("Too many steps.");
    if (!results.length) return use(items.map((item) => start(item, 1)));
    // Start the refused cities again after each finished one, and otherwise wait.
    const again = [];
    for (const item of items) {
      const tries = results.filter((result) => result.toolCallId?.startsWith(`city-${item}-try-`));
      const last = JSON.stringify(tries.at(-1) ?? "");
      if (!last.includes("already working")) continue;
      if (tries.length === 1) refused.push(last);
      again.push(start(item, tries.length + 1));
    }
    const finished = items.filter((item) => new RegExp(`(Priced|Failed) city-${item}`).test(prompt));
    if (finished.length === items.length) return say(done);
    const waits = results.filter((result) => result.toolName === "eve__task_wait").length;
    const last = results.at(-1);
    if (again.length && last.toolName === "eve__task_wait") return use(again);
    return use([[`wait-${waits + 1}-${results.length}`, "eve__task_wait", {}]]);
  }).listen(0, "127.0.0.1");
  await once(gateway, "listening");
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    const origin = `http://127.0.0.1:${gateway.address().port}`;
    web = await t.stack.startWeb("web-subagents", {
      ...stackEnv,
      WAKA_E2E_GATEWAY_ORIGIN: origin,
      WAKA_MODEL: modelId,
      AI_GATEWAY_API_KEY: "test-gateway-key",
      AISA_API_KEY: "test-aisa-key",
      AISA_MCP_URL: origin + "/mcp",
      RESEND_API_KEY: "",
    }, { cleanEnv: true });
    const page = await t.page(owner, { viewport: { width: 1280, height: 900 } });
    await page.goto(web.url + "/chat");
    const replies = page.locator(".is-assistant");
    await replies.first().waitFor({ timeout: 60_000 });
    await page.getByRole("textbox", { name: "Message Waka" }).fill(task);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await replies.filter({ hasText: done }).waitFor({ timeout: 90_000 });

    t.assert.equal(mostWorking, 5, "at most five subagents work at once");
    t.assert.ok(new Set(refused).size >= 3, "the other three are refused, then started again");
    const allowed = quotes.filter((quote) => !quote.limited);
    t.assert.deepEqual(allowed.map((quote) => quote.city).sort(), items.map(String), "every city gets a price");
    t.assert.ok(allowed.every((quote) => quote.at >= 4_900), "no quote is sent during the pause: " + JSON.stringify(quotes));
    t.assert.ok(quotes.length <= items.length + 5, "a refused quote is sent once more: " + JSON.stringify(quotes));
  } finally {
    await web?.stop();
    gateway.closeAllConnections();
    await new Promise((resolve) => gateway.close(resolve));
  }
}, { timeout: 300_000 });
