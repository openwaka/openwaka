import { once } from "node:events";
import { createServer } from "node:http";

import { visitorPage } from "../analytics-page.mjs";
import { test, waitFor } from "../harness.mjs";

const modelId = "anthropic/claude-sonnet-5.6";
const INTRO = "Hi, I'm Setall.";

const sse = (part) => `data: ${JSON.stringify(part)}\n\n`;
const usage = { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } };
const finish = (reason) => ({
  type: "finish",
  finishReason: { unified: reason },
  providerMetadata: { gateway: { cost: "0.000080" } },
  usage,
});
const messageText = ({ content }) =>
  Array.isArray(content) ? content.filter((part) => part.type === "text").map((part) => part.text).join("\n") : String(content ?? "");

test("web chat next-step action buttons: prompt click, schedule click + reload, paid confirm/deny, and save failure", async (t) => {
  const owner = await t.user("Action Button Owner");
  const team = await t.team(owner, "Action Buttons");
  await t.query('UPDATE "user" SET locale = $1, "timeZone" = $2 WHERE id = $3', ["zh", "Asia/Shanghai", owner.userId]);
  await t.query('UPDATE organization SET "timeZone" = $1 WHERE id = $2', ["Asia/Shanghai", team.id]);

  let nextStepPayload = null;
  const askedNextStep = [];
  const gateway = createServer(async (req, res) => {
    const json = (body) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (req.method === "GET" && req.url === "/v1/models/catalog") {
      return json({
        models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.6", contextWindowTokens: 200_000 }] }],
        providerAliases: {},
      });
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method !== "POST") return res.writeHead(404).end();
    const body = JSON.parse(Buffer.concat(chunks).toString());

    // Fake AIsa MCP endpoint so aisa_run completes cleanly (triggers usedPaidData=true).
    if (req.url === "/mcp") {
      const { name } = body.params ?? {};
      const data = name === "batch_quote"
        ? { currency: "USD", estimated_cost_micros_usd: 10_000, may_exceed_estimate: false }
        : { answer: "paid-market-brief-data" };
      return json({
        jsonrpc: "2.0",
        id: body.id,
        result: { structuredContent: { results: [{ call_id: "c1", successful: true, data }] } },
      });
    }

    if (!req.url?.endsWith("/language-model")) return res.writeHead(404).end();

    // Fast-model next-step call.
    if (body.providerOptions?.gateway?.tags?.includes("next-step")) {
      askedNextStep.push(messageText(body.prompt.at(-1)));
      const replyJson = nextStepPayload ?? { suggestion: null, actions: [] };
      return json({
        content: [{ type: "text", text: JSON.stringify(replyJson) }],
        finishReason: { unified: "stop" },
        usage,
        warnings: [],
        providerMetadata: { gateway: { cost: "0.000070" } },
      });
    }

    const promptStr = JSON.stringify(body.prompt);
    const said = body.prompt
      .filter((m) => m.role === "user")
      .map(messageText)
      .filter((t) => !t.startsWith("Grounding check"))
      .at(-1) ?? "";
    res.setHeader("content-type", "text/event-stream");

    if (said.includes("opened web chat with you for the first time")) {
      return res.end(sse({ type: "text-start", id: "r" }) + sse({ type: "text-delta", id: "r", delta: INTRO }) + sse({ type: "text-end", id: "r" }) + sse(finish("stop")));
    }

    // Case 1 & 2: Morning brief trial -> runs a real tool (list_scheduled_tasks) so didWork=true, then asks "schedule it".
    if (said.includes("行业早报二次试跑") && !promptStr.includes("tool-morning-2")) {
      return res.end(sse({ type: "tool-call", toolCallId: "tool-morning-2", toolName: "list_scheduled_tasks", input: "{}" }) + sse(finish("tool-calls")));
    }
    if (said.includes("行业早报试跑") && !promptStr.includes("tool-morning-1")) {
      return res.end(sse({ type: "tool-call", toolCallId: "tool-morning-1", toolName: "list_scheduled_tasks", input: "{}" }) + sse(finish("tool-calls")));
    }
    if (said.includes("行业早报试跑") || said.includes("行业早报二次试跑")) {
      const text = "今天的行业早报已整理好：\n1. AI 基础设施动态\n2. SaaS 财报摘要\n\n如果满意，回复“设成定时”我就按工作日 11 点发给你。";
      return res.end(sse({ type: "text-start", id: "r" }) + sse({ type: "text-delta", id: "r", delta: text }) + sse({ type: "text-end", id: "r" }) + sse(finish("stop")));
    }

    // Case 2: Clicked prompt button "再加上三家同行".
    if (said.includes("再加上三家同行")) {
      const text = "已补充三家同行动态：竞品 A、竞品 B、竞品 C。";
      return res.end(sse({ type: "text-start", id: "r" }) + sse({ type: "text-delta", id: "r", delta: text }) + sse({ type: "text-end", id: "r" }) + sse(finish("stop")));
    }

    // Case 3: Clicked free schedule button -> calls schedule_task matching Mon-Fri 11:00.
    if (said.includes("按每个工作日 11:00 设成定时") && !promptStr.includes("tool-save-free")) {
      return res.end(sse({
        type: "tool-call",
        toolCallId: "tool-save-free",
        toolName: "schedule_task",
        input: JSON.stringify({
          title: "行业早报",
          instruction: "整理 AI 基础设施与 SaaS 行业早报并发送到这里。",
          kind: "weekly",
          weekdays: [1, 2, 3, 4, 5],
          time: "11:00",
        }),
      }) + sse(finish("tool-calls")));
    }
    if (said.includes("按每个工作日 11:00 设成定时")) {
      return res.end(sse({ type: "text-start", id: "r" }) + sse({ type: "text-delta", id: "r", delta: "已为你设置好每个工作日 11:00 的行业早报定时任务。" }) + sse({ type: "text-end", id: "r" }) + sse(finish("stop")));
    }

    // Case 4: Paid AIsa data trial -> quotes and runs aisa_run so usedPaidData=true.
    const aisaCalls = [{
      tool: "post_dataforseo_labs_google_keyword_overview_live",
      arguments: { body: [{ keywords: ["saas"], location_name: "United States", language_code: "en" }] },
    }];
    if (said.includes("付费竞品数据试跑") && !promptStr.includes("tool-paid-quote")) {
      return res.end(sse({
        type: "tool-call",
        toolCallId: "tool-paid-quote",
        toolName: "aisa_quote",
        input: JSON.stringify({ calls: aisaCalls }),
      }) + sse(finish("tool-calls")));
    }
    if (said.includes("付费竞品数据试跑") && !promptStr.includes("tool-paid-1")) {
      return res.end(sse({
        type: "tool-call",
        toolCallId: "tool-paid-1",
        toolName: "aisa_run",
        input: JSON.stringify({ calls: aisaCalls }),
      }) + sse(finish("tool-calls")));
    }
    if (said.includes("付费竞品数据试跑")) {
      return res.end(sse({ type: "text-start", id: "r" }) + sse({ type: "text-delta", id: "r", delta: "已拉取付费竞品数据：核心关键词热度上涨 12%。" }) + sse({ type: "text-end", id: "r" }) + sse(finish("stop")));
    }

    // Case 5: Clicked paid schedule button -> calls schedule_task WITH aisaBudgetUsd (triggers approval card!).
    if (said.includes("按每周一 09:00 设成付费定时") && !promptStr.includes("tool-save-paid")) {
      return res.end(sse({
        type: "tool-call",
        toolCallId: "tool-save-paid",
        toolName: "schedule_task",
        input: JSON.stringify({
          title: "付费竞品监测",
          instruction: "每周一拉取竞品关键词数据并汇总。",
          kind: "weekly",
          weekdays: [1],
          time: "09:00",
          aisaBudgetUsd: 1,
        }),
      }) + sse(finish("tool-calls")));
    }
    if (said.includes("按每周一 09:00 设成付费定时") || said.includes("拒绝") || said.includes("Deny")) {
      return res.end(sse({ type: "text-start", id: "r" }) + sse({ type: "text-delta", id: "r", delta: "好的，已取消设置该付费定时任务。" }) + sse({ type: "text-end", id: "r" }) + sse(finish("stop")));
    }

    // Case 6: Forced save failure trial -> runs list_scheduled_tasks so buttons appear, then clicking schedule button returns plain text WITHOUT calling schedule_task!
    if (said.includes("失败测试试跑") && !promptStr.includes("tool-fail-1")) {
      return res.end(sse({ type: "tool-call", toolCallId: "tool-fail-1", toolName: "list_scheduled_tasks", input: "{}" }) + sse(finish("tool-calls")));
    }
    if (said.includes("失败测试试跑")) {
      return res.end(sse({ type: "text-start", id: "r" }) + sse({ type: "text-delta", id: "r", delta: "首次巡检结果正常。" }) + sse({ type: "text-end", id: "r" }) + sse(finish("stop")));
    }
    if (said.includes("按每天 10:00 设成定时")) {
      return res.end(sse({ type: "text-start", id: "r" }) + sse({ type: "text-delta", id: "r", delta: "抱歉，刚才未能保存定时任务。" }) + sse({ type: "text-end", id: "r" }) + sse(finish("stop")));
    }

    res.end(sse({ type: "text-start", id: "r" }) + sse({ type: "text-delta", id: "r", delta: `echo: ${said}` }) + sse({ type: "text-end", id: "r" }) + sse(finish("stop")));
  }).listen(0, "127.0.0.1");
  await once(gateway, "listening");

  const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
  const origin = `http://127.0.0.1:${gateway.address().port}`;
  let web;
  try {
    web = await t.stack.startWeb("web-next-step-actions", {
      ...stackEnv,
      ...t.posthog.env,
      WAKA_E2E_NEXT_STEP: "1",
      WAKA_E2E_BASE_SANDBOX: "1",
      WAKA_AGENT_TRACES_ENDPOINT: "",
      WAKA_E2E_GATEWAY_ORIGIN: origin,
      WAKA_MODEL: modelId,
      AI_GATEWAY_API_KEY: "test-gateway-key",
      AISA_API_KEY: "test-aisa-key",
      AISA_MCP_URL: origin + "/mcp",
      WAKA_AISA_TURN_USD_LIMIT: "1.00",
      RESEND_API_KEY: "",
      WAKA_BILLING: "1",
    }, { cleanEnv: true });

    const page = await visitorPage(t, owner, { locale: "zh", viewport: { width: 1280, height: 900 } });
    await page.goto(web.url + "/chat");
    const input = page.getByRole("textbox", { name: "给 Setall 发消息" });
    const replies = page.locator(".is-assistant");
    const actionsBox = page.locator("[data-slot=next-step-actions]");
    const scheduleStatus = page.locator("[data-slot=next-step-schedule-status]");

    await replies.filter({ hasText: INTRO }).waitFor({ timeout: 120_000 });
    await page.getByRole("button", { name: "发送" }).waitFor({ timeout: 30_000 });

    const sendAndWaitActions = async (text, expectedReply) => {
      const post = page.waitForResponse(
        (res) => res.request().method() === "POST" && new URL(res.url()).pathname === "/eve/v1/web/next-step",
        { timeout: 60_000 },
      );
      post.catch(() => {});
      await input.fill(text);
      await input.press("Enter");
      await replies.filter({ hasText: expectedReply }).first().waitFor({ timeout: 60_000 });
      t.assert.equal((await post).status(), 200);
    };

    // 1. Morning brief trial -> schedule button + prompt button appear, survive reload!
    nextStepPayload = {
      suggestion: "Setall，再加上三家同行",
      actions: [
        {
          kind: "schedule",
          cadence: "weekly",
          weekdays: [1, 2, 3, 4, 5],
          time: "11:00",
          timeZone: null,
          explicitSchedule: true,
          explicitClockTime: true,
          message: "Setall，按每个工作日 11:00 设成定时",
        },
        {
          kind: "prompt",
          label: "再加上三家同行",
          message: "Setall，再加上三家同行",
        },
      ],
    };
    await sendAndWaitActions("每个工作日 11 点给我发行业早报试跑", "今天的行业早报已整理好");
    await actionsBox.waitFor({ timeout: 15_000 });
    const schedBtn = actionsBox.getByRole("button", { name: "每个工作日 11:00 发到这里" });
    const promptBtn = actionsBox.getByRole("button", { name: "再加上三家同行" });
    await schedBtn.waitFor({ timeout: 10_000 });
    await promptBtn.waitFor({ timeout: 10_000 });
    await t.screenshot(page, "actions-desktop-zh", { caption: "Desktop ZH: clickable schedule + follow-up buttons below task result." });

    const shownEvents = () => t.posthog.events.filter((e) =>
      e.event === "waka_next_step_action" && e.properties.org_id === team.id && e.properties.channel === "web" && e.properties.action === "shown");
    await waitFor(() => shownEvents().length === 1, { timeout: 15_000, message: "initial web buttons emit exactly 1 shown event" });

    // Mobile 390px check (no horizontal overflow) — opening same already-shown buttons in another viewport must NOT double-count shown.
    const mobile = await visitorPage(t, owner, { locale: "zh", viewport: { width: 390, height: 844 }, touch: true });
    await mobile.goto(web.url + "/chat");
    await mobile.locator("[data-slot=next-step-actions]").waitFor({ timeout: 30_000 });
    const fitsMobile = await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    t.assert.ok(fitsMobile, "mobile 390px layout has no horizontal overflow");
    await t.screenshot(mobile, "actions-mobile-zh", { caption: "Mobile 390px ZH: action buttons wrap cleanly with zero overflow.", fullPage: false });
    await mobile.close();

    // Reload desktop page -> buttons MUST survive reload and NOT emit a duplicate shown event!
    await page.reload();
    await actionsBox.getByRole("button", { name: "每个工作日 11:00 发到这里" }).waitFor({ timeout: 30_000 });
    await page.waitForTimeout(500);
    t.assert.equal(shownEvents().length, 1, "reloading already-shown buttons does not double-count shown");

    // 1b. Saved-but-never-shown action set -> 0 shown before reload, +1 shown on first render after reload, +0 on second reload.
    const [activeRow] = await t.query(
      "SELECT cache_key, value FROM chat_state_cache WHERE key_prefix = 'openwaka:next-step-active' AND cache_key LIKE $1 LIMIT 1",
      [`${team.id}:%:web:%`],
    );
    const [actionRow] = await t.query(
      "SELECT cache_key, value FROM chat_state_cache WHERE key_prefix = 'openwaka:next-step-actions' AND cache_key LIKE $1 LIMIT 1",
      [`${team.id}:%`],
    );
    t.assert.ok(activeRow && actionRow, "saved web action set exists in cache");
    const savedAction = JSON.parse(actionRow.value);
    const unseenToken = `unseen${savedAction.token.slice(6)}`;
    const unseenAction = { ...savedAction, token: unseenToken, shownTracked: undefined };
    delete unseenAction.shownTracked;
    const unseenActionKey = actionRow.cache_key.slice(0, actionRow.cache_key.lastIndexOf(":") + 1) + unseenToken;
    await t.query(
      "INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at) VALUES ('openwaka:next-step-actions', $1, $2, now() + interval '1 day')",
      [unseenActionKey, JSON.stringify(unseenAction)],
    );
    const nextActivePtr = { ...JSON.parse(activeRow.value), token: unseenToken };
    await t.query(
      "UPDATE chat_state_cache SET value = $1 WHERE key_prefix = 'openwaka:next-step-active' AND cache_key = $2",
      [JSON.stringify(nextActivePtr), activeRow.cache_key],
    );
    // Saved on server without rendering yet -> still 1 shown event.
    t.assert.equal(shownEvents().length, 1, "saving an unseen action set does not count as shown before render");

    // Reload -> first time unseen buttons actually render on page -> shown increments from 1 to 2!
    await page.reload();
    await actionsBox.getByRole("button", { name: "每个工作日 11:00 发到这里" }).waitFor({ timeout: 30_000 });
    await waitFor(() => shownEvents().length === 2, { timeout: 15_000, message: "unseen saved buttons emit 1 shown event on first render after reload" });

    // Second reload -> already shown -> stays at 2!
    await page.reload();
    await actionsBox.getByRole("button", { name: "每个工作日 11:00 发到这里" }).waitFor({ timeout: 30_000 });
    await page.waitForTimeout(500);
    t.assert.equal(shownEvents().length, 2, "second reload after first render does not double-count shown");

    // Click prompt button -> dispatches directly without typing & shows reply!
    nextStepPayload = { suggestion: null, actions: [] };
    await actionsBox.getByRole("button", { name: "再加上三家同行" }).click();
    await replies.filter({ hasText: "已补充三家同行动态" }).first().waitFor({ timeout: 60_000 });
    t.assert.equal(await actionsBox.count(), 0, "open buttons clear after prompt button click");

    // 2. Schedule button click -> creates 1 scheduled task in DB & shows confirmed status with timezone + link, survives reload!
    // Reset per-conversation anti-nag pointer between independent scenarios (anti-nagging is also verified in unit tests).
    await t.query("DELETE FROM chat_state_cache WHERE key_prefix = 'openwaka:next-step-active'");
    nextStepPayload = {
      suggestion: null,
      actions: [
        {
          kind: "schedule",
          cadence: "weekly",
          weekdays: [1, 2, 3, 4, 5],
          time: "11:00",
          timeZone: null,
          explicitSchedule: true,
          explicitClockTime: true,
          message: "Setall，按每个工作日 11:00 设成定时",
        },
      ],
    };
    await sendAndWaitActions("每个工作日 11 点行业早报二次试跑", "今天的行业早报已整理好");
    await actionsBox.getByRole("button", { name: "每个工作日 11:00 发到这里" }).waitFor({ timeout: 15_000 });
    nextStepPayload = { suggestion: null, actions: [] };
    await actionsBox.getByRole("button", { name: "每个工作日 11:00 发到这里" }).click();

    await waitFor(async () => (await scheduleStatus.getAttribute("data-state")) === "scheduled", {
      timeout: 60_000,
      message: "schedule status reaches scheduled",
    });
    const statusText = await scheduleStatus.innerText();
    t.assert.match(statusText, /已设好：每个工作日 11:00（北京时间）发到这里/);
    const manageLink = scheduleStatus.getByRole("link", { name: "查看或取消" });
    await manageLink.waitFor({ timeout: 5_000 });
    const href = await manageLink.getAttribute("href");
    t.assert.match(href ?? "", /^\/reminders\//);
    await scheduleStatus.scrollIntoViewIfNeeded();
    await t.screenshot(page, "schedule-confirmed-zh", { caption: "Schedule button confirmed with timezone and View or cancel link." });

    const tasksAfterFree = await t.query('SELECT id, title FROM reminder WHERE "organizationId" = $1', [team.id]);
    t.assert.equal(tasksAfterFree.length, 1, "exactly 1 scheduled task created");

    // Reload -> confirmed status persists!
    await page.reload();
    await scheduleStatus.waitFor({ timeout: 30_000 });
    t.assert.equal(await scheduleStatus.getAttribute("data-state"), "scheduled");

    // 3. Paid AIsa lookup -> schedule button shows confirm spend, clicking opens approval card, denying -> denied status & 0 new DB tasks!
    await t.query("DELETE FROM chat_state_cache WHERE key_prefix = 'openwaka:next-step-active'");
    nextStepPayload = {
      suggestion: null,
      actions: [
        {
          kind: "schedule",
          cadence: "weekly",
          weekdays: [1],
          time: "09:00",
          timeZone: null,
          explicitSchedule: true,
          explicitClockTime: true,
          message: "Setall，按每周一 09:00 设成付费定时",
        },
      ],
    };
    await sendAndWaitActions("每周一 9 点做付费竞品数据试跑", "已拉取付费竞品数据");
    const paidBtn = actionsBox.getByRole("button", { name: "每周一 09:00 发到这里（需确认花费）" });
    await paidBtn.waitFor({ timeout: 15_000 });
    nextStepPayload = { suggestion: null, actions: [] };
    await paidBtn.click();

    // Waiting confirmation status + approval card appear.
    await waitFor(async () => (await scheduleStatus.getAttribute("data-state")) === "waiting_confirmation", {
      timeout: 30_000,
      message: "schedule status reaches waiting_confirmation",
    });
    const denyBtn = page.getByRole("button", { name: "拒绝", exact: true }).last();
    await denyBtn.waitFor({ timeout: 30_000 });
    await t.screenshot(page, "schedule-paid-confirm-zh", { caption: "Paid schedule button opens spend approval card and shows waiting state." });
    await denyBtn.click();

    await waitFor(async () => (await scheduleStatus.getAttribute("data-state")) === "denied", {
      timeout: 60_000,
      message: "schedule status reaches denied after rejecting approval",
    });
    t.assert.match(await scheduleStatus.innerText(), /没有设好：你没有同意/);
    const tasksAfterDeny = await t.query('SELECT id FROM reminder WHERE "organizationId" = $1', [team.id]);
    t.assert.equal(tasksAfterDeny.length, 1, "declined paid schedule creates no extra task");

    // 4. Forced save failure -> shows failed ("没有设好"), NEVER "已设好".
    await t.query("DELETE FROM chat_state_cache WHERE key_prefix = 'openwaka:next-step-active'");
    nextStepPayload = {
      suggestion: null,
      actions: [
        {
          kind: "schedule",
          cadence: "weekly",
          weekdays: [1, 2, 3, 4, 5, 6, 7],
          time: "10:00",
          timeZone: null,
          explicitSchedule: true,
          explicitClockTime: true,
          message: "Setall，按每天 10:00 设成定时",
        },
      ],
    };
    await sendAndWaitActions("每天 10 点做失败测试试跑", "首次巡检结果正常");
    const failSchedBtn = actionsBox.getByRole("button", { name: "每天 10:00 发到这里" });
    await failSchedBtn.waitFor({ timeout: 15_000 });
    nextStepPayload = { suggestion: null, actions: [] };
    await failSchedBtn.click();

    await waitFor(async () => (await scheduleStatus.getAttribute("data-state")) === "failed", {
      timeout: 60_000,
      message: "schedule status reaches failed when task was not saved",
    });
    const failText = await scheduleStatus.innerText();
    t.assert.match(failText, /没有设好/);
    t.assert.doesNotMatch(failText, /已设好/);

    // 5. Analytics events emitted without leaking prompt/button text (5 unique shown sets: initial + unseen-on-reload + free sched + paid sched + fail sched).
    const actionEvents = await waitFor(() => {
      const found = t.posthog.events.filter((e) => e.event === "waka_next_step_action" && e.properties.org_id === team.id);
      return found.some((e) => e.properties.action === "schedule_created") &&
        found.filter((e) => e.properties.action === "clicked").length >= 4 &&
        found.filter((e) => e.properties.action === "shown").length === 5 && found;
    }, { timeout: 30_000, message: "waka_next_step_action analytics events" });
    t.assert.equal(shownEvents().length, 5, "exact shown count across all 5 unique rendered web button sets");
    t.assert.doesNotMatch(JSON.stringify(actionEvents), /行业早报|同行|竞品/);
  } finally {
    await web?.stop();
    await new Promise((resolve) => gateway.close(resolve));
  }
}, { timeout: 600_000 });
