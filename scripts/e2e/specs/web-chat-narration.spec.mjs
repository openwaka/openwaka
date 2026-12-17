// Web chat shows a reply without the narration Waka writes before it calls a tool, the same while it streams as after
// a reload (history keeps the reply only).
import { createServer } from "node:http";
import { once } from "node:events";

import { test, waitFor } from "../harness.mjs";

const modelId = "anthropic/claude-sonnet-5.5";
const sse = (part) => `data: ${JSON.stringify(part)}\n\n`;
const finish = (toolCalls) => ({
  type: "finish",
  finishReason: { unified: toolCalls ? "tool-calls" : "stop" },
  providerMetadata: { gateway: { cost: "0.000080" } },
  usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } },
});
const text = (id, value) => sse({ type: "text-start", id }) + sse({ type: "text-delta", id, delta: value }) + sse({ type: "text-end", id });
const reply = (id, value) => text(id, value) + sse(finish(false));
const narrateAndCall = (id, value, toolCallId, toolName, input) =>
  text(id, value) + sse({ type: "tool-call", toolCallId, toolName, input: JSON.stringify(input) }) + sse(finish(true));

function lastUserText(prompt) {
  const user = prompt.filter((message) => message.role === "user").at(-1);
  const content = Array.isArray(user?.content) ? user.content : [{ type: "text", text: String(user?.content ?? "") }];
  return content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
}

/** Whether the tool call has a result in this turn, after the latest user message. */
function answered(prompt, id) {
  const start = prompt.findLastIndex((message) => message.role === "user");
  return prompt.slice(start + 1).some((message) => message.role === "tool" && message.content.some((part) => part.toolCallId === id));
}

const INTRO = "Hi, I'm Waka.";
const NARRATION_1 = "Found the manual tool, which I should have used first.";
const NARRATION_2 = "Checking which chat apps this team can use.";
const REPLY = "你们团队可以在网页、Slack、WhatsApp 和 Telegram 里和我聊天。";

test("web chat drops the narration before tool calls from a reply, while it streams and after a reload", async (t) => {
  const owner = await t.user("Narration Reader");
  await t.team(owner, "Narration Team");

  const gateway = createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/v1/models/catalog") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200_000 }] }],
        providerAliases: {},
      }));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method !== "POST" || !req.url?.endsWith("/language-model")) return void res.writeHead(404).end();
    const input = JSON.parse(Buffer.concat(chunks).toString());
    const said = lastUserText(input.prompt);
    res.setHeader("content-type", "text/event-stream");
    if (said.includes("opened web chat with you for the first time")) return void res.end(reply("intro", INTRO));
    if (!said.includes("#e2e narration")) return void res.end(reply("other", "OK."));
    // Two tool steps, each with a line of narration before the call, then the reply.
    if (!answered(input.prompt, "narration-list")) {
      return void res.end(narrateAndCall("n1", NARRATION_1, "narration-list", "manual", { action: "list" }));
    }
    if (!answered(input.prompt, "narration-get")) {
      return void res.end(narrateAndCall("n2", NARRATION_2, "narration-get", "manual", { action: "get", topics: ["web-chat"] }));
    }
    res.end(reply("final", REPLY));
  });
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");

  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-narration", {
      ...stackEnv,
      WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${gateway.address().port}`,
      WAKA_MODEL: modelId,
      AI_GATEWAY_API_KEY: "test-gateway-key",
      RESEND_API_KEY: "",
    }, { cleanEnv: true });

    const page = await t.page(owner);
    await page.goto(web.url + "/chat");
    const input = page.getByRole("textbox", { name: "Message Waka" });
    const replies = page.locator(".is-assistant");
    await replies.filter({ hasText: INTRO }).waitFor({ timeout: 90_000 });
    await page.getByRole("button", { name: "Send" }).waitFor();

    // Record every text the page shows for the assistant while the reply streams, to catch narration left behind.
    await page.evaluate(() => {
      window.__assistantTexts = [];
      new MutationObserver(() => {
        const last = [...document.querySelectorAll(".is-assistant")].at(-1);
        if (last) window.__assistantTexts.push(last.innerText);
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await input.fill("我可以在哪些地方和你聊天？ #e2e narration");
    await input.press("Enter");
    const answer = replies.filter({ hasText: REPLY });
    await answer.waitFor({ timeout: 60_000 });
    await waitFor(async () => (await page.getByRole("button", { name: "Send" }).count()) === 1, { timeout: 30_000, message: "the reply to finish" });

    const live = await answer.innerText();
    t.assert.ok(!live.includes(NARRATION_1) && !live.includes(NARRATION_2), `the finished reply has no narration: ${live}`);
    t.assert.ok(!live.includes("waka-text") && !live.includes("waka-narration"), "no marker shows");
    const seen = await page.evaluate(() => window.__assistantTexts);
    t.assert.ok(!seen.some((value) => value.includes(NARRATION_1) && value.includes(REPLY)),
      "narration never shows next to the reply");
    await t.screenshot(page, "narration-live", { caption: "回复结束后只剩最终回复，没有调用工具前的过程说明。" });

    // Copy takes the reply only.
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: web.url });
    await answer.getByRole("button", { name: "Copy", exact: true }).click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    t.assert.equal(copied.trim(), REPLY);

    await page.reload();
    const reloaded = replies.filter({ hasText: REPLY });
    await reloaded.waitFor({ timeout: 30_000 });
    t.assert.equal((await reloaded.innerText()).trim(), live.trim(), "the reply reads the same after a reload");
    await t.screenshot(page, "narration-reloaded", { caption: "刷新后读取历史，回复和刷新前一致。" });
  } finally {
    await web?.stop();
    gateway.closeAllConnections();
    await new Promise((resolve) => gateway.close(resolve));
  }
});
