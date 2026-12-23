// 1.1 self follow-up: Waka schedules its own follow-up without an approval card, and the follow-up's run moves itself
// later or cancels itself, without being able to create tasks.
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
const call = (toolCallId, toolName, input) => sse({ type: "tool-call", toolCallId, toolName, input: JSON.stringify(input) }) + sse(finish(true));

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

/** Add minutes to a "YYYY-MM-DDTHH:MM" wall time and return "YYYY-MM-DD HH:MM". */
function addMinutes(wall, minutes) {
  const at = new Date(Date.parse(`${wall}:00Z`) + minutes * 60_000);
  return at.toISOString().slice(0, 16).replace("T", " ");
}

const INTRO = "Hi, I'm Waka.";
const SAVED = "I'll check CI for PR 482 again in 30 minutes.";
const MOVED = "【跟进】CI for PR 482 is still running. I'll look again in two hours.";
const DONE = "【跟进】CI for PR 482 passed.";
const INSTRUCTION = "Check whether CI for PR 482 finished and tell the person the result.";

test("web: Waka saves its own follow-up without asking, and the follow-up's run moves or cancels only itself", async (t) => {
  const owner = await t.user("Follow-up Owner");
  const team = await t.team(owner, "Follow-up Team");
  const runs = [];
  let localNow = "";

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
    const full = JSON.stringify(input.prompt);
    const tools = input.tools ?? [];
    res.setHeader("content-type", "text/event-stream");
    if (said.includes("opened web chat with you for the first time")) return void res.end(reply("intro", INTRO));
    // #e2e follow-up: the chat turn schedules a personal once task 30 minutes ahead.
    if (said.includes("#e2e follow-up")) {
      // The greeting can state the time before the page has saved the member's time zone, so read the latest one.
      localNow = [...full.matchAll(/current local time is (\d{4}-\d{2}-\d{2}T\d{2}:\d{2})/g)].at(-1)?.[1] ?? "";
      if (answered(input.prompt, "follow-up-schedule")) return void res.end(reply("saved", SAVED));
      return void res.end(call("follow-up-schedule", "schedule_task", {
        kind: "once", at: addMinutes(localNow, 30), title: "PR 482 CI", instruction: INSTRUCTION,
      }));
    }
    if (!said.includes(INSTRUCTION)) return void res.end(reply("chat", `echo: ${said}`));
    // A run of the follow-up: the first moves itself two hours later, the second cancels itself.
    const names = tools.map((tool) => tool.name);
    const id = tools.find((tool) => tool.name === "cancel_scheduled_task")?.description.match(/This task's id is ([^;.\s]+)/)?.[1];
    // Conversation mode: each run's trigger is a new user message in the same chat session.
    const run = input.prompt.filter((message) => message.role === "user" && JSON.stringify(message.content).includes(INSTRUCTION)).length;
    runs[run - 1] ??= { names };
    if (answered(input.prompt, "follow-up-move")) return void res.end(reply("moved", MOVED));
    if (answered(input.prompt, "follow-up-cancel")) return void res.end(reply("done", DONE));
    if (run === 1) return void res.end(call("follow-up-move", "update_scheduled_task", { id, schedule: { kind: "once", at: addMinutes(localNow, 120) } }));
    res.end(call("follow-up-cancel", "cancel_scheduled_task", { id }));
  }).listen(0, "127.0.0.1");
  await once(gateway, "listening");

  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-schedule", {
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
    await input.fill("Watch CI for PR 482 and tell me when it finishes. #e2e follow-up");
    await input.press("Enter");
    await replies.filter({ hasText: SAVED }).waitFor({ timeout: 60_000 });
    t.assert.equal(await page.getByRole("button", { name: "Approve" }).count(), 0, "a follow-up saves without an approval card");
    await t.screenshot(page, "follow-up-saved", { caption: "Waka 自己安排了 30 分钟后的跟进，聊天里没有出现审批卡片。" });

    const tasksPath = `/api/orgs/${team.id}/reminders`;
    const task = (await t.api(owner, tasksPath)).items.find((item) => item.title === "PR 482 CI");
    t.assert.ok(task, "the follow-up was saved");
    t.assert.equal(task.visibility, "personal");
    t.assert.equal(task.status, "active");
    t.assert.equal(task.channel, "web");

    // Make the follow-up due now and let the scheduler run it. A task runs once per scheduled minute, so keep the runs
    // far enough apart that a slow first run cannot make the second one name the same minute.
    const due = async (count) => {
      await t.query(`UPDATE reminder SET status = 'active', "localStart" = date_trunc('minute', now() AT TIME ZONE "timeZone") - interval '${count * 10} minutes',
        "nextRunAt" = date_trunc('minute', now() AT TIME ZONE 'UTC') - interval '${count * 10} minutes' WHERE id = $1`, [task.id]);
      const tick = await fetch(web.url + "/eve/v1/dev/schedules/reminders", { method: "POST" });
      t.assert.equal(tick.status, 200, await tick.text());
      await waitFor(async () => {
        const items = (await t.api(owner, tasksPath)).items.find((item) => item.id === task.id)?.runs ?? [];
        return items.length === count && items.every((item) => item.status === "delivered");
      }, { timeout: 90_000, message: `follow-up run ${count} to be delivered` });
    };

    await due(1);
    t.assert.ok(!runs[0].names.includes("manual"), "the product manual is interactive only");
    t.assert.deepEqual(runs[0].names.filter((name) => name.includes("scheduled_task") || name === "schedule_task").sort(),
      ["cancel_scheduled_task", "update_scheduled_task"], "a run manages only its own task and cannot create one");
    const [moved] = await t.query(`SELECT status, round(extract(epoch FROM "nextRunAt" - (now() AT TIME ZONE 'UTC')) / 60)::int AS "minutesAhead"
      FROM reminder WHERE id = $1`, [task.id]);
    t.assert.equal(moved.status, "active");
    t.assert.ok(moved.minutesAhead > 60 && moved.minutesAhead <= 120, `moved about two hours ahead, got ${moved.minutesAhead} minutes`);
    await page.reload();
    await replies.filter({ hasText: MOVED }).waitFor({ timeout: 30_000 });
    await t.screenshot(page, "follow-up-moved", { caption: "到点后的跟进运行发现 CI 还没跑完，把自己往后挪了两小时，回复以【跟进】开头。" });

    await due(2);
    const [cancelled] = await t.query(`SELECT status, "nextRunAt" FROM reminder WHERE id = $1`, [task.id]);
    t.assert.deepEqual(cancelled, { status: "cancelled", nextRunAt: null });
    await page.reload();
    await replies.filter({ hasText: DONE }).waitFor({ timeout: 30_000 });
    await t.screenshot(page, "follow-up-done", { caption: "第二次跟进看到 CI 通过，告诉用户结果并取消了这条跟进。" });
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web?.stop();
    gateway.closeAllConnections();
    await new Promise((resolve) => gateway.close(resolve));
  }
}, { timeout: 300_000 });
