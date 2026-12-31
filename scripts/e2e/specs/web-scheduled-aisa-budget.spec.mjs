// Scheduled tasks with a pre-approved per-run AIsa data budget run paid lookups above the default $0.30 automatically,
// block calls that exceed the budget, keep unbudgeted tasks on the default gate, and show the budget in chat approval.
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
const reply = (id, text) => sse({ type: "text-start", id }) + sse({ type: "text-delta", id, delta: text }) + sse({ type: "text-end", id }) + sse(finish(false));
const toolCall = (id, name, input) => sse({ type: "tool-call", toolCallId: id, toolName: name, input: JSON.stringify(input) }) + sse(finish(true));

function messageText(message) {
  const content = Array.isArray(message?.content) ? message.content : [{ type: "text", text: String(message?.content ?? "") }];
  return content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
}

function lastUserText(prompt) {
  // Mid-turn harness announcements (such as the research grounding check) arrive as trailing user messages.
  const user = prompt.filter((message) => message.role === "user" && !messageText(message).includes("Grounding check for this research turn")).at(-1);
  return user ? messageText(user) : "";
}

function hasToolResult(prompt, toolCallId) {
  return prompt.some((message) => message.role === "tool" && message.content.some((part) => part.toolCallId === toolCallId));
}

function toolResultText(prompt, toolCallId) {
  for (const message of prompt) {
    if (message.role !== "tool") continue;
    for (const part of message.content) {
      if (part.toolCallId === toolCallId) return JSON.stringify(part.output ?? part);
    }
  }
  return "";
}

const INTRO = "Hi, I'm Setall.";
const BUDGETED_INSTRUCTION = "Run competitor-site-intel on example.com and check extra report.";
const UNBUDGETED_INSTRUCTION = "Check the extra report for example.com without a budget.";
const SCHEDULE_REQUEST = "Schedule a monthly competitor check for example.com with a $0.50 AIsa budget.";
const BUDGETED_DONE = "Budgeted run delivered: Similarweb 120k visits; extra $0.45 blocked.";
const UNBUDGETED_DONE = "Unbudgeted run blocked as expected.";
const SCHEDULED_DONE = "Scheduled Monthly Competitor Check with a US$0.50 per-run budget.";

const FIRST_BATCH = {
  calls: [
    { tool: "get_similarweb_traffic_engagement", arguments: { domain: "example.com", start_date: "2026-11", end_date: "2026-11", metrics: "visits" } },
    { tool: "get_semrush_domain_overview", arguments: { domain: "example.com", database: "us" } },
  ],
};
const OVER_BUDGET_BATCH = {
  calls: [
    { tool: "premium_extra_report", arguments: { domain: "example.com" } },
  ],
};
const UNBUDGETED_BATCH = OVER_BUDGET_BATCH;

test("web: scheduled tasks honor pre-approved AIsa per-run budget, block over-budget and unbudgeted calls, and disclose budget in chat approval", async (t) => {
  const owner = await t.user("AIsa Budget Owner");
  const team = await t.team(owner, "AIsa Budget Team");

  const aisaPriceByTool = {
    get_similarweb_traffic_engagement: 125_000,
    get_semrush_domain_overview: 25_000,
    premium_extra_report: 450_000,
  };
  const aisaBatchUses = [];

  const aisaServer = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const { name, arguments: args } = body.params;
    const calls = args.calls ?? [];
    if (name === "batch_use") aisaBatchUses.push(calls.map((c) => c.tool));
    const results = calls.map((c) => {
      const amount = aisaPriceByTool[c.tool] ?? 10_000;
      if (name === "batch_quote") {
        return {
          call_id: c.call_id,
          successful: true,
          data: { currency: "USD", estimate_kind: "exact", estimated_cost_micros_usd: amount, max_cost_micros_usd: amount, may_exceed_estimate: false },
        };
      }
      return {
        call_id: c.call_id,
        successful: true,
        customer_cost_micros_usd: amount,
        data: c.tool === "get_similarweb_traffic_engagement" ? { visits: 120_000 } : { organic_traffic: 45_000 },
      };
    });
    res.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { structuredContent: { results } } }),
    );
  }).listen(0, "127.0.0.1");
  await once(aisaServer, "listening");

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

    if (said.includes(BUDGETED_INSTRUCTION)) {
      if (!hasToolResult(input.prompt, "q-first")) return void res.end(toolCall("q-first", "aisa_quote", FIRST_BATCH));
      if (!hasToolResult(input.prompt, "r-first")) return void res.end(toolCall("r-first", "aisa_run", FIRST_BATCH));
      if (!hasToolResult(input.prompt, "q-over")) return void res.end(toolCall("q-over", "aisa_quote", OVER_BUDGET_BATCH));
      if (!hasToolResult(input.prompt, "r-over")) return void res.end(toolCall("r-over", "aisa_run", OVER_BUDGET_BATCH));
      const firstOk = toolResultText(input.prompt, "r-first").includes("120000");
      const overBlocked = /Blocked before spending|denied/i.test(toolResultText(input.prompt, "r-over"));
      return void res.end(reply("budgeted-done", firstOk && overBlocked ? BUDGETED_DONE : `Unexpected budgeted run state: first=${firstOk} overBlocked=${overBlocked}`));
    }

    if (said.includes(UNBUDGETED_INSTRUCTION)) {
      if (!hasToolResult(input.prompt, "q-unb")) return void res.end(toolCall("q-unb", "aisa_quote", UNBUDGETED_BATCH));
      if (!hasToolResult(input.prompt, "r-unb")) return void res.end(toolCall("r-unb", "aisa_run", UNBUDGETED_BATCH));
      const blocked = /no pre-approved AIsa budget|denied/i.test(toolResultText(input.prompt, "r-unb"));
      return void res.end(reply("unbudgeted-done", blocked ? UNBUDGETED_DONE : "Unexpected unbudgeted run succeeded."));
    }

    if (said.includes(SCHEDULE_REQUEST)) {
      if (!hasToolResult(input.prompt, "sched-budget")) {
        return void res.end(toolCall("sched-budget", "schedule_task", {
          kind: "monthly",
          dayOfMonth: 1,
          time: "09:00",
          title: "Monthly Competitor Check",
          instruction: "Run competitor-site-intel on example.com.",
          contextMode: "task",
          aisaBudgetUsd: 0.5,
        }));
      }
      const saved = toolResultText(input.prompt, "sched-budget").includes("Monthly Competitor Check");
      return void res.end(reply("sched-done", saved ? SCHEDULED_DONE : "Schedule failed."));
    }

    res.end(reply("echo", `echo: ${said}`));
  }).listen(0, "127.0.0.1");
  await once(gateway, "listening");

  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-aisa-budget", {
      ...stackEnv,
      WAKA_E2E_BASE_SANDBOX: "1",
      WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${gateway.address().port}`,
      WAKA_MODEL: modelId,
      AI_GATEWAY_API_KEY: "test-gateway-key",
      AISA_API_KEY: "e2e-fake-aisa-key",
      AISA_MCP_URL: `http://127.0.0.1:${aisaServer.address().port}`,
      RESEND_API_KEY: "",
    }, { cleanEnv: true });

    const page = await t.page(owner);
    const replies = page.locator(".is-assistant");
    const tasksPath = `/api/orgs/${team.id}/reminders`;

    // 1. Open web chat first so the intro settles cleanly.
    await page.goto(web.url + "/chat");
    await replies.filter({ hasText: INTRO }).waitFor({ timeout: 90_000 });

    // 2. Console: create a scheduled task with $0.50 AIsa per-run budget.
    await page.goto(web.url + "/reminders");
    await page.getByRole("button", { name: "New automation", exact: true }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Title").fill("Competitor Monthly");
    await dialog.getByLabel("What should Setall do?").fill(BUDGETED_INSTRUCTION);
    t.assert.equal(await dialog.getByLabel("AIsa data budget per run (USD, optional)").getAttribute("placeholder"), "Default (US$0.30/run)");
    await dialog.getByLabel("AIsa data budget per run (USD, optional)").fill("0.50");
    await t.screenshot(page, "form-aisa-budget", { caption: "新建定时任务表单：设置单次 AIsa 数据预算 US$0.50。" });
    await dialog.getByRole("button", { name: "Create automation" }).click();
    await page.getByRole("button", { name: "Open Competitor Monthly", exact: true }).waitFor({ timeout: 30_000 });

    const budgetedTask = (await t.api(owner, tasksPath)).items.find((item) => item.title === "Competitor Monthly");
    t.assert.equal(budgetedTask.aisaBudgetMicros, 500_000);
    t.assert.equal(budgetedTask.contextMode, "task");
    t.assert.equal(budgetedTask.visibility, "personal");

    // Inspect detail page and trigger Run now.
    await page.goto(`${web.url}/reminders/${budgetedTask.id}`);
    await page.getByText("AIsa budget: US$0.50/run", { exact: true }).waitFor({ timeout: 15_000 });
    await t.screenshot(page, "detail-aisa-budget", { caption: "定时任务详情页：头部元信息展示预批准预算 AIsa budget: US$0.50/run。" });
    await Promise.all([
      page.waitForResponse((res) => res.url().endsWith(`/reminders/${budgetedTask.id}/run`) && res.status() === 201),
      page.getByRole("button", { name: "Run now", exact: true }).click(),
    ]);
    const tick1 = await fetch(web.url + "/eve/v1/dev/schedules/reminders", { method: "POST" });
    t.assert.equal(tick1.status, 200, await tick1.text());
    await waitFor(async () => {
      const runs = (await t.api(owner, tasksPath)).items.find((item) => item.id === budgetedTask.id)?.runs ?? [];
      return runs.length === 1 && runs[0].status === "delivered";
    }, { timeout: 90_000, message: "budgeted scheduled run to be delivered" });

    // Upstream AIsa received ONLY the first batch ($0.15 including $0.125 Similarweb); over-budget $0.45 was blocked.
    t.assert.deepEqual(aisaBatchUses, [["get_similarweb_traffic_engagement", "get_semrush_domain_overview"]]);

    // 3. Control group: create a scheduled task with NO AIsa budget and trigger Run now.
    await page.goto(web.url + "/reminders");
    await page.getByRole("button", { name: "New automation", exact: true }).first().click();
    const controlDialog = page.getByRole("dialog");
    await controlDialog.getByLabel("Title").fill("Unbudgeted Control");
    await controlDialog.getByLabel("What should Setall do?").fill(UNBUDGETED_INSTRUCTION);
    await controlDialog.getByRole("button", { name: "Create automation" }).click();
    await page.getByRole("button", { name: "Open Unbudgeted Control", exact: true }).waitFor({ timeout: 30_000 });

    const controlTask = (await t.api(owner, tasksPath)).items.find((item) => item.title === "Unbudgeted Control");
    t.assert.equal(controlTask.aisaBudgetMicros, null);
    t.assert.equal(controlTask.contextMode, "task");
    await page.goto(`${web.url}/reminders/${controlTask.id}`);
    await Promise.all([
      page.waitForResponse((res) => res.url().endsWith(`/reminders/${controlTask.id}/run`) && res.status() === 201),
      page.getByRole("button", { name: "Run now", exact: true }).click(),
    ]);
    const tick2 = await fetch(web.url + "/eve/v1/dev/schedules/reminders", { method: "POST" });
    t.assert.equal(tick2.status, 200, await tick2.text());
    await waitFor(async () => {
      const runs = (await t.api(owner, tasksPath)).items.find((item) => item.id === controlTask.id)?.runs ?? [];
      return runs.length === 1 && runs[0].status === "delivered";
    }, { timeout: 90_000, message: "unbudgeted control run to be delivered" });

    // Zero additional upstream batch_use calls were dispatched for the unbudgeted $0.45 report.
    t.assert.equal(aisaBatchUses.length, 1);

    // 4. Verify delivered scheduled results in /chat, then test chat schedule_task approval card disclosing the budget.
    await page.goto(web.url + "/chat");
    await replies.filter({ hasText: BUDGETED_DONE }).waitFor({ timeout: 30_000 });
    await replies.filter({ hasText: UNBUDGETED_DONE }).waitFor({ timeout: 30_000 });
    await t.screenshot(page, "chat-scheduled-results", { caption: "聊天页：带 $0.50 预算任务自动执行 Similarweb 成功并拦截超限调用；无预算对照组自动拒绝 $0.45 调用。" });

    const chatInput = page.getByRole("textbox", { name: "Message Setall" });
    await chatInput.fill(SCHEDULE_REQUEST);
    await chatInput.press("Enter");
    await page.getByText("AIsa data budget: up to US$0.50 per run").waitFor({ timeout: 60_000 });
    await t.screenshot(page, "chat-schedule-approval-card", { caption: "对话侧创建定时任务审批卡片明确展示：AIsa data budget: up to US$0.50 per run。" });
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await replies.filter({ hasText: SCHEDULED_DONE }).waitFor({ timeout: 60_000 });

    const chatTask = (await t.api(owner, tasksPath)).items.find((item) => item.title === "Monthly Competitor Check");
    t.assert.ok(chatTask, "chat-created task was saved after approval");
    t.assert.equal(chatTask.aisaBudgetMicros, 500_000);
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web?.stop();
    gateway.closeAllConnections();
    aisaServer.closeAllConnections();
    await Promise.all([
      new Promise((resolve) => gateway.close(resolve)),
      new Promise((resolve) => aisaServer.close(resolve)),
    ]);
  }
}, { timeout: 300_000 });
