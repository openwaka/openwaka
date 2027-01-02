import { createServer } from "node:http";
import { once } from "node:events";

import { test } from "../harness.mjs";

const modelId = "anthropic/claude-sonnet-5.5";
const INTRO = "Hi, I'm Setall, your team's AI coworker.";
const PROMPT = "Setall paused this conversation as a safety check";

const sse = (part) => `data: ${JSON.stringify(part)}\n\n`;

/** The latest user text in an AI Gateway language-model request. */
function lastUserText(prompt) {
  const user = prompt.filter((message) => message.role === "user").at(-1);
  const content = Array.isArray(user?.content) ? user.content : [{ type: "text", text: String(user?.content ?? "") }];
  return content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
}

/**
 * A fake AI Gateway. `plan(said, prompt, tools)` returns { tool, cost, delayMs } for a tool call, or { text, cost }
 * for the reply. Every language-model request is recorded with the member text it answers.
 */
async function startGateway(plan) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const json = (body) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (req.url === "/v1/models/catalog") {
      return json({ models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200_000 }] }], providerAliases: {} });
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method !== "POST" || !req.url.endsWith("/language-model")) return res.writeHead(404).end();
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const said = lastUserText(body.prompt);
    requests.push(said);
    const step = said.includes("opened web chat") ? { text: INTRO, cost: "0.000080" } : plan(said, JSON.stringify(body.prompt), (body.tools ?? []).map((tool) => tool.name));
    if (step.hold) return; // Eve interrupts this request when the next message arrives.
    if (step.delayMs) await new Promise((resolve) => setTimeout(resolve, step.delayMs));
    const usage = { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } };
    const parts = step.text ? [{ type: "text-start", id: "r" }, { type: "text-delta", id: "r", delta: step.text }, { type: "text-end", id: "r" }] : [];
    if (step.tool) parts.push({ type: "tool-call", toolCallId: step.tool, toolName: step.name ?? "manual", input: JSON.stringify(step.input ?? { action: "list" }) });
    parts.push({ type: "finish", finishReason: { unified: step.tool ? "tool-calls" : "stop" }, providerMetadata: { gateway: { cost: step.cost } }, usage });
    res.writeHead(200, { "content-type": "text/event-stream" }).end(parts.map(sse).join(""));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    requests,
    calls: (text) => requests.filter((said) => said === text).length,
    async stop() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function startTurnLimitWeb(t, gateway, limits) {
  const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
  return t.stack.startWeb("web-turn-limits", {
    ...stackEnv,
    WAKA_E2E_GATEWAY_ORIGIN: gateway.origin,
    WAKA_MODEL: modelId,
    AI_GATEWAY_API_KEY: "test-gateway-key",
    WAKA_E2E_BASE_SANDBOX: "1",
    // Keep the session-wide limit out of the way: only the turn limits may ask.
    WAKA_SESSION_USD_LIMIT: "100",
    RESEND_API_KEY: "",
    ...limits,
  }, { cleanEnv: true });
}

async function openChat(t, web, owner) {
  const page = await t.page(owner, { viewport: { width: 1280, height: 900 } });
  await page.goto(web.url + "/chat");
  const replies = page.locator(".is-assistant");
  await replies.filter({ hasText: INTRO }).waitFor({ timeout: 90_000 });
  const send = async (text) => {
    await page.getByRole("textbox", { name: "Message Setall" }).fill(text);
    await page.getByRole("button", { name: "Send", exact: true }).click();
  };
  return { page, replies, send };
}

test("a turn pauses once it spends its own limit, continues on Approve, and the next turn starts a fresh count", async (t) => {
  const owner = await t.user("Turn Spend Owner");
  await t.team(owner, "Turn Spend");
  const task = "#e2e costly loop";
  const followUp = "#e2e one more question";
  // Three US$0.40 tool steps, then the reply: the check before the fourth call sees US$1.20 spent in this turn.
  const gateway = await startGateway((said, prompt) => {
    if (said === task) {
      for (const id of ["loop-1", "loop-2", "loop-3"]) if (!prompt.includes(id)) return { tool: id, cost: "0.40" };
      return { text: "Loop finished.", cost: "0.40" };
    }
    return { text: "Fresh turn answered.", cost: "0.40" };
  });
  let web;
  try {
    web = await startTurnLimitWeb(t, gateway, { WAKA_TURN_USD_LIMIT: "1", WAKA_TURN_MINUTES_LIMIT: "0" });
    const { page, replies, send } = await openChat(t, web, owner);
    await send(task);
    const prompt = replies.filter({ hasText: PROMPT });
    await prompt.getByRole("button", { name: "Approve", exact: true }).waitFor({ timeout: 60_000 });
    t.assert.equal(gateway.calls(task), 3, "the turn pauses before its fourth model call");
    await t.screenshot(page, "turn-spend-paused", { caption: "With a custom US$1 limit, Setall pauses after three US$0.40 steps." });

    await prompt.getByRole("button", { name: "Approve", exact: true }).click();
    await replies.filter({ hasText: "Loop finished." }).waitFor({ timeout: 30_000 });
    t.assert.equal(gateway.calls(task), 4);

    // The session has now spent US$1.60, but the new turn has spent nothing yet.
    await send(followUp);
    await replies.filter({ hasText: "Fresh turn answered." }).waitFor({ timeout: 30_000 });
    t.assert.equal(await replies.filter({ hasText: PROMPT }).count(), 1, "a new turn does not inherit the earlier turn's spend");
    await t.screenshot(page, "turn-spend-approved", { caption: "Approving finishes the task. The next message starts a fresh per-turn count." });
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web?.stop();
    await gateway.stop();
  }
}, { timeout: 300_000 });

for (const decision of ["Continue", "Stop here", "Timeout", "Typed"]) test("scheduled limit: " + decision + " settles the same run once", async (t) => {
  const owner = await t.user("Scheduled Limit Owner");
  const team = await t.team(owner, "Scheduled Limit");
  const instruction = "#e2e slow scheduled check";
  const toolsPerCall = [];
  // Cross the limit in one slow step, or enter the warning window first to check the save instruction.
  const checkSave = decision === "Timeout";
  const progress = "Checked plan A. Plan B still needs review.";
  let warned = false;
  const gateway = await startGateway((said, prompt, tools) => {
    if (!prompt.includes(instruction)) return { text: "Unexpected message.", cost: "0.0001" };
    toolsPerCall.push(tools);
    if (checkSave && !prompt.includes("first-step")) {
      return { tool: "first-step", name: "list_docs", input: {}, cost: "0.0001", delayMs: 25_000 };
    }
    if (checkSave && !prompt.includes("limit-step")) warned = prompt.includes("Save finished work now");
    return prompt.includes("limit-step")
      ? { text: prompt.includes("reached its limit") ? "Checked: plan A. Not checked: plan B, the run reached its limit." : "Finished both checks.", cost: "0.0001" }
      : { text: progress, tool: "limit-step", name: "list_docs", input: {}, cost: "0.0001", delayMs: 8_000 };
  });
  let web;
  try {
    web = await startTurnLimitWeb(t, gateway, { WAKA_TURN_USD_LIMIT: "0", WAKA_TURN_MINUTES_LIMIT: checkSave ? "0.5" : "0.1" });
    const path = `/api/orgs/${team.id}/reminders`;
    const { reminder } = await t.api(owner, path, {
      method: "POST",
      body: { title: "Digest", instruction, schedule: { kind: "interval", everyMinutes: 60 }, platform: "web",
        ...(decision === "Typed" && { contextMode: "conversation" }) },
    });
    await t.api(owner, `${path}/${reminder.id}/run`, { method: "POST" });
    const tick = await fetch(web.url + "/eve/v1/dev/schedules/reminders", { method: "POST" });
    t.assert.equal(tick.status, 200, await tick.text());
    const history = async () => (await t.api(owner, "/eve/v1/web")).messages;
    const [card] = await t.waitFor(async () => {
      const messages = await history();
      return messages.length && messages;
    }, { timeout: 60_000, message: "scheduled budget prompt" });
    t.assert.match(JSON.stringify(card.parts), /Continue/);
    t.assert.ok(JSON.stringify(card.parts).includes(progress), JSON.stringify(card.parts));
    t.assert.equal(toolsPerCall.length, checkSave ? 2 : 1);
    if (checkSave) {
      t.assert.ok(warned, "the model saw the save instruction before the pause");
      t.assert.deepEqual(toolsPerCall[1], toolsPerCall[0], "the save instruction kept all tools");
    }
    const currentRun = async () => (await t.api(owner, path)).items.find(item => item.id === reminder.id).runs[0];
    const paused = await currentRun();
    t.assert.equal(paused.status, "awaiting_continuation");
    if (decision === "Timeout") {
      await t.query("UPDATE chat_state_cache SET expires_at = now() - interval '1 second' WHERE key_prefix = 'scheduled-budget' AND cache_key = $1", [card.id]);
      const expiry = await fetch(web.url + "/eve/v1/dev/schedules/reminders", { method: "POST" });
      t.assert.equal(expiry.status, 200, await expiry.text());
    } else {
      const page = await t.page(owner);
      await page.goto(web.url + "/chat");
      const prompt = page.locator('[data-slot="chat-approval-card"]').filter({ hasText: "Digest" });
      const button = prompt.getByRole("button", { name: decision === "Typed" ? "Continue" : decision, exact: true });
      await button.waitFor({ timeout: 60_000 });
      await t.screenshot(page, "scheduled-pause", { caption: "The task asks its creator whether to keep working." });
      if (decision === "Typed") {
        await page.getByRole("textbox").fill("continue");
        await page.keyboard.press("Enter");
        await t.waitFor(async () => JSON.stringify(await history()).includes("Finished both checks"), { timeout: 60_000, message: "typed answer" });
        await page.reload();
        await prompt.locator('[data-slot="chat-approval-status"]').getByText("Continue", { exact: true }).waitFor();
        t.assert.equal(await button.count(), 0, "a typed answer settles the card");
        await t.screenshot(page, "scheduled-typed", { caption: "A typed answer settles the card." });
      } else await button.click();
    }
    const messages = await t.waitFor(async () => {
      const messages = (await history()).filter(item => item.role === "assistant" && item.id !== card.id);
      return messages.length && messages;
    }, { timeout: 60_000, message: "scheduled result" });
    t.assert.equal(messages.length, 1);
    const continued = decision === "Continue" || decision === "Typed";
    t.assert.match(JSON.stringify(messages[0].parts), continued ? /Finished both checks/ : /Checked: plan A\. Not checked: plan B/);
    const run = await t.waitFor(async () => {
      const run = await currentRun();
      return run.taskOutcome && run;
    }, { message: "run outcome" });
    t.assert.equal(run.id, paused.id);
    if (decision === "Timeout") t.assert.ok(!(await history()).some(item => item.id === card.id));
    t.assert.equal(run.taskOutcome, continued ? "completed" : "partial", JSON.stringify(run));
    t.assert.equal(run.reason, null);
    t.assert.equal(toolsPerCall.length, checkSave ? 3 : 2);
    t.assert.ok(toolsPerCall[0].length > 2);
    if (continued) t.assert.ok(toolsPerCall.at(-1).length > 2);
    else t.assert.deepEqual(toolsPerCall.at(-1).sort(), ["report_problem", "send_file"]);
  } finally {
    await web?.stop();
    await gateway.stop();
  }
}, { timeout: 300_000 });

test("a turn that works past its time limit pauses, and an approval restarts the clock", async (t) => {
  const owner = await t.user("Turn Time Owner");
  const team = await t.team(owner, "Turn Time");
  await t.query('UPDATE organization SET "replyLanguage" = $1 WHERE id = $2', ["zh", team.id]);
  const task = "#e2e slow work";
  // The first model call takes 8 seconds against a 6-second limit. After the approval, two quick steps finish the turn.
  const gateway = await startGateway((said, prompt) => {
    if (said !== task) return { text: "Unexpected message.", cost: "0.0001" };
    if (!prompt.includes("slow-1")) return { tool: "slow-1", cost: "0.0001", delayMs: 8_000 };
    if (!prompt.includes("quick-2")) return { tool: "quick-2", cost: "0.0001" };
    return { text: "Slow work finished.", cost: "0.0001" };
  });
  let web;
  try {
    web = await startTurnLimitWeb(t, gateway, { WAKA_TURN_USD_LIMIT: "0", WAKA_TURN_MINUTES_LIMIT: "0.1" });
    const { page, replies, send } = await openChat(t, web, owner);
    await send(task);
    const prompt = replies.filter({ hasText: "当前会话" });
    await prompt.getByRole("button", { name: "批准", exact: true }).waitFor({ timeout: 60_000 });
    t.assert.equal(gateway.calls(task), 1, "the turn pauses before its second model call");
    await t.screenshot(page, "turn-time-paused", { caption: "A turn that has worked past its time limit pauses for the member to continue or stop." });

    await page.reload();
    await prompt.getByRole("button", { name: "停止", exact: true }).waitFor();
    await prompt.getByRole("button", { name: "批准", exact: true }).click();
    await replies.filter({ hasText: "Slow work finished." }).waitFor({ timeout: 30_000 });
    t.assert.equal(gateway.calls(task), 3);
    await prompt.getByText("已批准", { exact: true }).waitFor();
    await t.screenshot(page, "turn-time-approved", { caption: "The Chinese approval survives a page reload and the task finishes after the member approves." });
    t.assert.equal(await replies.filter({ hasText: "当前会话" }).count(), 1, "the approval restarts the turn's clock");
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web?.stop();
    await gateway.stop();
  }
}, { timeout: 300_000 });

test("the default limits let costly turns finish even above US$20 in the session", async (t) => {
  const owner = await t.user("Research Owner");
  await t.team(owner, "Research");
  const task = "#e2e research";
  const followUp = "#e2e extended research";
  const gateway = await startGateway((said, prompt) => {
    if (said === task) {
      if (!prompt.includes("research-1")) return { tool: "research-1", cost: "1.70" };
      return { text: "Research complete.", cost: "1.70" };
    }
    if (!prompt.includes("research-2")) return { tool: "research-2", cost: "16.60" };
    return { text: "Extended research complete.", cost: "0.10" };
  });
  let web;
  try {
    web = await startTurnLimitWeb(t, gateway, { WAKA_SESSION_USD_LIMIT: "", WAKA_TURN_USD_LIMIT: "", WAKA_TURN_MINUTES_LIMIT: "" });
    const { page, replies, send } = await openChat(t, web, owner);
    await send(task);
    await replies.filter({ hasText: "Research complete." }).waitFor({ timeout: 60_000 });
    t.assert.equal(gateway.calls(task), 2);
    await send(followUp);
    await replies.filter({ hasText: "Extended research complete." }).waitFor({ timeout: 60_000 });
    t.assert.equal(gateway.calls(followUp), 2);
    t.assert.equal(await page.locator('[data-slot="chat-approval-card"]').count(), 0);
    await t.screenshot(page, "session-no-spend-pause", { caption: "A US$3.40 request and a follow-up taking the total over US$20 both finish with the default settings." });
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web?.stop();
    await gateway.stop();
  }
}, { timeout: 300_000 });

test("a private web message joins a scheduled turn with its permissions and one shared reply", async t => {
  const owner = await t.user("Scheduled chat owner");
  const team = await t.team(owner, "Scheduled chat");
  const path = `/api/orgs/${team.id}/reminders`;
  const instruction = "#e2e count orders";
  const question = "/aisa How many were shipped?";
  const answer = "17 orders, 12 shipped.";
  let joined;
  const gateway = await startGateway((said, prompt, tools) => {
    if (prompt.includes("How many were shipped?")) {
      joined = { prompt, tools };
      if (!prompt.includes("check-orders")) return { tool: "check-orders", name: "list_docs", input: {}, cost: "0.40" };
      return { text: answer, cost: "0.001" };
    }
    return { hold: true };
  });
  let eve;
  try {
    eve = await t.stack.startEve("scheduled-chat", {
      WAKA_E2E_GATEWAY_ORIGIN: gateway.origin, WAKA_MODEL: modelId, AI_GATEWAY_API_KEY: "test-gateway-key",
      WAKA_E2E_BASE_SANDBOX: "1", RESEND_API_KEY: "", WAKA_TURN_USD_LIMIT: "0.2", WAKA_SESSION_USD_LIMIT: "100",
    });
    const { reminder } = await t.api(owner, path, { method: "POST", body: {
      title: "Orders", instruction, schedule: { kind: "interval", everyMinutes: 60 }, platform: "web", contextMode: "conversation",
    } });
    await t.api(owner, `${path}/${reminder.id}/run`, { method: "POST" });
    const tick = await fetch(eve.url + "/eve/v1/dev/schedules/reminders", { method: "POST" });
    t.assert.equal(tick.status, 200, await tick.text());
    await t.waitFor(() => gateway.requests.some(text => text.includes(instruction)), { timeout: 60_000, message: "scheduled model call" });
    const send = (id, text) => fetch(eve.url + "/eve/v1/web", {
      signal: AbortSignal.timeout(60_000),
      method: "POST", headers: { cookie: owner.cookie, "content-type": "application/json" },
      body: JSON.stringify({ id: "chat", messages: [{ id, role: "user", parts: [{ type: "text", text }] }] }),
    });
    const paused = await send("question", question);
    const text = await paused.text();
    t.assert.equal(paused.status, 200, text);
    t.assert.ok(!text.includes(PROMPT), "the stream must not offer a second, interactive approval");
    // The reply stream closes just before the message is marked as handled.
    const handled = (...ids) => t.waitFor(async () => {
      const read = await t.api(owner, "/eve/v1/web?" + ids.map(id => "watch=" + id).join("&"));
      return read.handled.length === ids.length && read;
    }, { message: ids.join(" and ") + " handled" });
    const pending = await handled("question");
    t.assert.match(pending.messages[1].parts[0].text, /Continue[\s\S]*Stop here/);
    t.assert.ok(gateway.requests.some(said => said.includes('First load the "aisa" skill')));
    const response = await send("continue", "Continue");
    const stream = await response.text();
    t.assert.equal(response.status, 200, stream);
    t.assert.ok(stream.includes(answer), stream);
    t.assert.ok(joined.prompt.includes(instruction) && joined.prompt.includes("send it again after this run ends"));
    t.assert.ok(joined.tools.includes("no_reply") && !joined.tools.includes("schedule_task"));
    const history = await handled("question", "continue");
    t.assert.deepEqual(history.messages.map(m => m.role), ["user", "assistant", "user", "assistant"]);
    t.assert.equal(history.messages[0].parts[0].text, question);
    t.assert.match(history.messages.at(-1).parts[0].text, /Automation “Orders”[\s\S]*17 orders, 12 shipped\./);
  } finally {
    await eve?.stop();
    await gateway.stop();
  }
}, { timeout: 180_000 });
