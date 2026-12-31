// Web chat keeps the turn's first line (the acknowledgment Waka writes before slow work) and drops the later narration
// it writes before each tool call. History keeps the reply only, so after a reload the acknowledgment is gone too.
// The CRM is excluded from full-content traces: its turn and every later one export without content.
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
const toolCall = (toolCallId, toolName, input) => sse({ type: "tool-call", toolCallId, toolName, input: JSON.stringify(input) }) + sse(finish(true));
const narrateAndCall = (id, value, toolCallId, toolName, input) => text(id, value) + toolCall(toolCallId, toolName, input);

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

const INTRO = "Hi, I'm Setall.";
const ACK = "我先查一下手册。";
const NARRATION = "Found the manual tool, which I should have used first. Checking which chat apps this team can use.";
const REPLY = "你们团队可以在网页、Slack、WhatsApp 和 Telegram 里和我聊天。";
const QUIET_NARRATION = "Found the model lister, which I should have used first. Checking which models are available.";
const QUIET_REPLY = "手册里没有视频生成的说明。";

test("web chat keeps the acknowledgment and drops later narration before tool calls", async (t) => {
  const owner = await t.user("Narration Reader");
  const team = await t.team(owner, "Narration Team");
  const release = Promise.withResolvers(), finishReply = Promise.withResolvers();
  const answerText = "当前连接的是演示账号。";
  let executing = false;
  t.connector.actionHolds.set(team.id, () => {
    executing = true;
    return release.promise;
  });
  const accountName = "Trace Canary", laterQuestion = "Unrelated question after the account lookup";
  const firstSpan = t.otel.spans.length;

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
    // A first step that calls a tool without any text: the narration after the call is not an acknowledgment.
    if (said.includes("#e2e quiet")) {
      if (!answered(input.prompt, "quiet-list")) return void res.end(toolCall("quiet-list", "manual", { action: "list" }));
      if (!answered(input.prompt, "quiet-get")) {
        return void res.end(narrateAndCall("q1", QUIET_NARRATION, "quiet-get", "manual", { action: "get", topics: ["web-chat"] }));
      }
      return void res.end(reply("quiet-final", QUIET_REPLY));
    }
    if (said.includes("当前连接的是哪个 CRM 账号")) {
      if (!answered(input.prompt, "describe")) return void res.end(toolCall("describe", "integration_describe", { actionIds: ["attio.get_account"] }));
      if (!answered(input.prompt, "account")) return void res.end(toolCall("account", "integration_execute", {
        actionId: "attio.get_account", scope: "team", language: "zh", input: {},
      }));
      await finishReply.promise;
      return void res.end(reply("account-final", answerText));
    }
    if (!said.includes("#e2e narration")) return void res.end(reply("other", "OK."));
    // Two tool steps: the acknowledgment before the first call, narration before the second, then the reply.
    if (!answered(input.prompt, "narration-list")) {
      return void res.end(narrateAndCall("n1", ACK, "narration-list", "manual", { action: "list" }));
    }
    if (!answered(input.prompt, "narration-get")) {
      return void res.end(narrateAndCall("n2", NARRATION, "narration-get", "manual", { action: "get", topics: ["web-chat"] }));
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
      WAKA_TRACE_CONTENT: "full",
      WAKA_TRACE_EXCLUDED_SERVICES: "attio",
      WAKA_AGENT_TRACES_ENDPOINT: t.otel.origin + "/agent/v1/traces",
      WAKA_AGENT_TRACES_HEADERS: "Authorization=Bearer%20test-token",
    }, { cleanEnv: true });

    const page = await t.page(owner);
    await page.goto(web.url + "/chat");
    const input = page.getByRole("textbox", { name: "Message Setall" });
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
    t.assert.ok(live.includes(ACK), `the acknowledgment stays: ${live}`);
    t.assert.ok(!live.includes(NARRATION), `the later narration is dropped: ${live}`);
    t.assert.ok(live.indexOf(ACK) < live.indexOf(REPLY), "the acknowledgment comes first");
    t.assert.ok(!live.includes("waka-text") && !live.includes("waka-narration"), "no marker shows");
    const seen = await page.evaluate(() => window.__assistantTexts);
    t.assert.ok(!seen.some((value) => value.includes(NARRATION) && value.includes(REPLY)),
      "the later narration never shows next to the reply");
    await t.screenshot(page, "narration-live", { caption: "回复结束后保留第一句开场白和最终回复，中途调用工具前的过程说明已收掉。" });

    // Copy takes the reply only.
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: web.url });
    await answer.getByRole("button", { name: "Copy", exact: true }).click();
    let copied = "";
    await waitFor(async () => (copied = await page.evaluate(() => navigator.clipboard.readText())), { message: "the copied reply" });
    t.assert.equal(copied.trim(), `${ACK}\n\n${REPLY}`);

    await page.reload();
    const reloaded = replies.filter({ hasText: REPLY });
    await reloaded.waitFor({ timeout: 30_000 });
    const after = await reloaded.innerText();
    t.assert.ok(!after.includes(ACK) && !after.includes(NARRATION), `history keeps the reply only: ${after}`);
    await t.screenshot(page, "narration-reloaded", { caption: "刷新后读取历史，只剩最终回复（开场白不进历史）。" });

    // No acknowledgment: the first step calls a tool at once, so the narration after it is dropped.
    await page.getByRole("button", { name: "Send" }).waitFor();
    await input.fill("能生成视频吗？ #e2e quiet");
    await input.press("Enter");
    const quiet = replies.filter({ hasText: QUIET_REPLY });
    await quiet.waitFor({ timeout: 60_000 });
    await waitFor(async () => (await page.getByRole("button", { name: "Send" }).count()) === 1, { timeout: 30_000, message: "the second reply to finish" });
    const quietText = await quiet.innerText();
    t.assert.ok(!quietText.includes(QUIET_NARRATION), `narration after a tool call is dropped: ${quietText}`);
    await t.screenshot(page, "narration-after-tool", { caption: "第一步直接调用工具、没有开场白时，工具返回后的过程说明也被收掉。" });

    await t.api(owner, `/api/orgs/${team.id}/connectors/attio/api-key`, {
      method: "POST", body: { scope: "team", apiKey: "fixture", label: "Main account" },
    });
    const [{ connectedAccountId }] = await t.query('SELECT "connectedAccountId" FROM connection WHERE "organizationId" = $1', [team.id]);
    t.connector.outputs.set(connectedAccountId, { name: accountName });
    await t.api(owner, "/api/auth/update-user", { method: "POST", body: { locale: "zh" } });
    const zh = await t.page(owner, { locale: "zh", viewport: { width: 1280, height: 880 } });
    await zh.goto(web.url + "/chat");
    const composer = zh.getByRole("textbox", { name: "给 Setall 发消息" });
    await composer.fill("当前连接的是哪个 CRM 账号？");
    await composer.press("Enter");
    async function capture(step, caption) {
      for (const width of [1280, 390]) {
        await zh.setViewportSize({ width, height: 844 });
        await t.screenshot(zh, `progress-${step}-${width}`, { caption });
      }
    }
    await waitFor(() => executing, { message: "the account read to reach the connector" });
    const step = zh.getByRole("status").filter({ hasText: "正在查 Attio…" });
    await step.waitFor();
    t.assert.equal(await step.count(), 1);
    const line = await step.elementHandle();
    await capture("read", "Waiting for the connected CRM to return the account.");
    release.resolve();
    await zh.getByRole("status").filter({ hasText: "思考中…" }).waitFor();
    t.assert.equal(await line.innerText(), "思考中…");
    await capture("compose", "Preparing the answer after the CRM responds.");
    finishReply.resolve();
    await zh.getByText(answerText).waitFor();
    await zh.getByRole("button", { name: "发送", exact: true }).waitFor();
    t.assert.equal(await line.evaluate(node => node.isConnected), false);
    await capture("reply", "Only the answer remains.");
    await zh.reload();
    await zh.getByText(answerText).waitFor();
    t.assert.equal(await zh.getByText(/正在查 Attio|正在使用已连接的服务|思考中|integration_execute|attio/).count(), 0);
    t.assert.equal(t.connector.executions.filter(e => e.userId === team.id && e.actionId === "attio.get_account").length, 1);
    await composer.fill(laterQuestion);
    await composer.press("Enter");
    await zh.locator(".is-assistant").filter({ hasText: "OK." }).waitFor();
    await zh.getByRole("button", { name: "发送", exact: true }).waitFor();
    const spans = () => t.otel.spans.slice(firstSpan).filter((span) => span.path === "/agent/v1/traces");
    const roots = () => spans().filter((span) => span.name.startsWith("invoke_agent"));
    await waitFor(() => roots().length >= 5, { timeout: 30_000, message: "the traces of all five turns" });
    const byTurn = roots().map((root) => spans().filter((span) => span.traceId === root.traceId));
    const [, answered1, answered2, lookedUp, later] = byTurn;
    for (const span of [...answered1, ...answered2]) t.assert.equal(span.attributes["waka.content_excluded"], undefined, span.name);
    t.assert.ok(JSON.stringify(answered1).includes(REPLY) && JSON.stringify(answered2).includes(QUIET_REPLY), "other turns keep their content");
    t.assert.ok(answered1.some((span) => span.name === "execute_tool manual" && span.attributes["gen_ai.tool.call.result"]));
    const exported = JSON.stringify(spans());
    for (const content of [accountName, answerText, "get_account", laterQuestion]) t.assert.ok(!exported.includes(content), `exported: ${content}`);
    for (const span of later) t.assert.equal(span.attributes["waka.content_excluded"], "true", span.name);
    t.assert.ok(lookedUp.some((span) => span.name === "execute_tool integration_execute" && span.attributes["session.id"]));
    t.assert.ok(later.some((span) => span.name.startsWith("chat ") && span.attributes["gen_ai.usage.input_tokens"] === 10));
    t.assert.deepEqual(zh.errors, []);
  } finally {
    release.resolve();
    finishReply.resolve();
    t.connector.actionHolds.delete(team.id);
    t.connector.outputs.clear();
    await web?.stop();
    gateway.closeAllConnections();
    await new Promise((resolve) => gateway.close(resolve));
  }
}, { timeout: 360_000 });
