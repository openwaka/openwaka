import { createServer } from "node:http";
import { once } from "node:events";

import { test, waitFor } from "../harness.mjs";

const modelId = "anthropic/claude-sonnet-5.5";
const sse = (part) => `data: ${JSON.stringify(part)}\n\n`;

/** What a model that understood the person would do with each message. A team task asked for in a private chat brings the approval card. A data budget would too, but a typed yes never approves one. */
const answers = {
  "每30分钟提醒我休息": { title: "休息提醒", everyMinutes: 30 },
  "每30分钟提醒我喝水": { title: "喝水提醒", everyMinutes: 30 },
  "行，就这样": { title: "喝水提醒", everyMinutes: 30 },
  "每30分钟提醒我站起来": { title: "站立提醒", everyMinutes: 30 },
  "可以，不过改成每小时一次": { title: "站立提醒", everyMinutes: 60 },
  "这个提醒会发到哪里？": "会发到这个聊天里。",
  "每30分钟提醒我开窗，每小时提醒我散步": [{ title: "开窗提醒", everyMinutes: 30 }, { title: "散步提醒", everyMinutes: 60 }],
};

test("a typed yes runs the action on the card, a change asks again and a question runs nothing", async (t) => {
  const member = await t.user("Typed approval member");
  const team = await t.team(member, "Typed approvals");
  let calls = 0;
  const gateway = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.url === "/v1/models/catalog") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200_000 }] }],
        providerAliases: {},
      }));
      return;
    }
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (req.url.endsWith("/decision-model")) {
      const consent = JSON.stringify(body).includes("行，就这样");
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        answers: { consent: { type: "boolean", probability: consent ? 1 : 0 }, cancel: { type: "boolean", probability: 0 }, unrelated: { type: "boolean", probability: 0 } },
      }));
    }
    const { prompt } = body;
    const last = prompt.at(-1);
    const said = JSON.stringify(prompt.filter(message => message.role === "user").at(-1));
    const answer = Object.entries(answers).find(([text]) => said.includes(text))?.[1] ?? "你好！";
    const tasks = typeof answer === "string" ? [] : [answer].flat();
    const schedule = tasks.length > 0 && last.role === "user";
    const lookup = answer === "会发到这个聊天里。" && last.role === "user";
    const afterLookup = last.role === "tool" && last.content.some(part => part.toolName === "manual");
    const reply = typeof answer === "string" ? (last.role === "tool" && !afterLookup ? "站立提醒已保存。" : answer) : answer.title === "休息提醒" ? "没有安排休息提醒。" : `${tasks.map(task => task.title).join("、")}已保存。`;
    res.setHeader("content-type", "text/event-stream");
    res.end((lookup ? [{ type: "tool-call", toolCallId: "typed-" + ++calls, toolName: "manual", input: JSON.stringify({ action: "list" }) }] : schedule
      ? tasks.map(task => ({ type: "tool-call", toolCallId: "typed-" + ++calls, toolName: "schedule_task", input: JSON.stringify({ ...task, instruction: task.title, kind: "interval", visibility: "org" }) }))
      : [{ type: "text-start", id: "r" }, { type: "text-delta", id: "r", delta: reply }, { type: "text-end", id: "r" }]
    ).concat({
      type: "finish", finishReason: { unified: lookup || schedule ? "tool-calls" : "stop" },
      usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } },
    }).map(sse).join(""));
  }).listen(0, "127.0.0.1");
  await once(gateway, "listening");
  const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
  const web = await t.stack.startWeb("web-chat", {
    ...stackEnv,
    WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${gateway.address().port}`,
    WAKA_MODEL: modelId,
    AI_GATEWAY_API_KEY: "test-gateway-key",
    AISA_API_KEY: "",
    WAKA_E2E_BASE_SANDBOX: "1",
  }, { cleanEnv: true });
  try {
    const page = await t.page(member);
    await page.goto(web.url + "/chat");
    const input = page.getByRole("textbox", { name: "Message Setall" });
    const replies = page.locator(".is-assistant");
    const cards = (title) => replies.filter({ hasText: `安排「${title}」吗？` });
    const saved = () => t.query('SELECT title FROM reminder WHERE "organizationId" = $1 ORDER BY title', [team.id]);
    const send = async (text) => {
      await page.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout: 60_000 });
      await input.fill(text);
      await input.press("Enter");
    };

    const warning = page.getByText("Sending a follow-up will withdraw the approval card above.");
    await input.fill("A regular question");
    t.assert.equal(await warning.count(), 0);
    await send("每30分钟提醒我休息");
    const deny = cards("休息提醒").getByRole("button", { name: "拒绝", exact: true });
    await deny.waitFor({ timeout: 60_000 });
    t.assert.match(await cards("休息提醒").innerText(), /发送位置：Setall 网页私聊/);
    for (const choice of ["批准", "deny", "1.", "01", ""]) {
      await input.fill(choice);
      t.assert.equal(await warning.count(), 0);
    }
    await page.locator("input[type=file]").setInputFiles({
      name: "details.txt", mimeType: "text/plain", buffer: Buffer.from("details"),
    });
    await warning.waitFor();
    await input.fill("批准");
    t.assert.equal(await warning.count(), 1);
    await t.screenshot(page, "approval-file", { caption: "An attachment makes this a follow-up even with an exact answer." });
    await page.getByRole("button", { name: "Remove details.txt" }).click();
    await warning.waitFor({ state: "hidden" });
    await input.fill("这个提醒发给谁？");
    await warning.waitFor();
    await t.screenshot(page, "approval-warning", { caption: "A follow-up would withdraw the open card. Typing alone leaves it active." });
    await input.fill("");
    await deny.click();
    await replies.filter({ hasText: "没有安排休息提醒。" }).waitFor({ timeout: 60_000 });
    t.assert.deepEqual(await saved(), []);
    t.assert.deepEqual(await t.query('SELECT o.id FROM reminder_occurrence o JOIN reminder r ON r.id = o."reminderId" WHERE r."organizationId" = $1', [team.id]), []);

    await input.fill("A new request");
    t.assert.equal(await warning.count(), 0);
    await send("每30分钟提醒我喝水");
    await cards("喝水提醒").getByRole("button", { name: "批准", exact: true }).waitFor({ timeout: 60_000 });
    await t.screenshot(page, "card", { caption: "Setall 要新建定时任务，先出一张确认卡。" });
    await send("行，就这样");
    await replies.filter({ hasText: "喝水提醒已保存。" }).waitFor({ timeout: 60_000 });
    t.assert.equal((await saved()).length, 1);
    t.assert.equal(await cards("喝水提醒").count(), 1, "the yes is enough: no second card");
    await t.screenshot(page, "typed-yes", { caption: "直接打字说「行，就这样」，任务就建好了，没有第二张卡。" });

    await send("每30分钟提醒我站起来");
    await cards("站立提醒").getByRole("button", { name: "批准", exact: true }).waitFor({ timeout: 60_000 });
    await send("可以，不过改成每小时一次");
    await waitFor(async () => await cards("站立提醒").count() === 2, { timeout: 60_000, message: "a new card for the changed task" });
    const changed = cards("站立提醒").last().getByRole("button", { name: "批准", exact: true });
    await changed.waitFor({ timeout: 60_000 });
    t.assert.equal((await saved()).length, 1, "a changed action waits for its own approval");
    await t.screenshot(page, "typed-change", { caption: "说「可以，不过改成每小时一次」，内容变了，Setall 改好后重新出一张卡。" });

    await send("这个提醒会发到哪里？");
    await replies.filter({ hasText: "会发到这个聊天里。" }).waitFor({ timeout: 60_000 });
    t.assert.equal((await saved()).length, 1, "a question approves nothing");
    await t.screenshot(page, "typed-question", { caption: "只是提问，Setall 正常回答，不执行。" });

    await waitFor(async () => await cards("站立提醒").count() === 3, { timeout: 5_000, message: "renewed approval" });
    t.assert.equal(await cards("站立提醒").getByRole("button", { name: "批准", exact: true }).count(), 1);
    t.assert.match(await cards("站立提醒").nth(1).innerText(), /已收到你的新消息/);
    // Wait for the conversation to finish following the new card, without scrolling it into view ourselves.
    await waitFor(() => changed.evaluate(button => {
      const rect = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    }), { timeout: 2_000, message: "replacement approval is reachable without reloading" });
    await t.screenshot(page, "live-renewal", { caption: "查阅手册并回答后，无需刷新，旧卡显示未执行，新卡可批准或拒绝。" });
    const transcript = page.getByRole("log").locator(":scope > div").first();
    await transcript.hover();
    await page.mouse.wheel(0, -3000);
    await waitFor(() => transcript.evaluate(el => el.scrollTop === 0), { message: "scrolled back to first message" });
    await page.getByRole("button", { name: "Scroll to latest message" }).waitFor();
    await input.fill("One more question");
    await warning.waitFor();
    await input.fill("");
    await warning.waitFor({ state: "hidden" });
    t.assert.equal(await transcript.evaluate(el => el.scrollTop), 0, "reading older messages keeps the scroll position");
    await page.reload();
    await changed.waitFor({ timeout: 60_000 });
    const history = await replies.allInnerTexts();
    t.assert.equal(history.filter(text => text.includes("会发到这个聊天里。")).length, 1);
    t.assert.ok(history.findIndex(text => text.includes("会发到这个聊天里。")) < history.findLastIndex(text => text.includes("安排「站立提醒」吗？")));
    t.assert.equal(await cards("站立提醒").getByRole("button", { name: "批准", exact: true }).count(), 1);
    t.assert.equal((await saved()).length, 1);
    await t.screenshot(page, "renewed", { caption: "刷新后回答和新卡都在，只有新卡能点。" });
    await changed.click();
    await replies.filter({ hasText: "站立提醒已保存。" }).waitFor({ timeout: 60_000 });
    await waitFor(async () => (await saved()).length === 2, { timeout: 60_000, message: "one approved reminder" });

    // Two actions from one step wait together. The chat shows one card at a time, so the answer to the first must bring the second.
    await send("每30分钟提醒我开窗，每小时提醒我散步");
    await cards("开窗提醒").getByRole("button", { name: "批准", exact: true }).click({ timeout: 60_000 });
    await cards("散步提醒").getByRole("button", { name: "批准", exact: true }).waitFor({ timeout: 60_000 });
    await t.screenshot(page, "second-card", { caption: "一次要建两个任务：批准第一张卡后，第二张卡接着出现。" });
    await cards("散步提醒").getByRole("button", { name: "批准", exact: true }).click();
    await replies.filter({ hasText: "开窗提醒、散步提醒已保存。" }).waitFor({ timeout: 60_000 });
    t.assert.deepEqual((await saved()).map(row => row.title), ["喝水提醒", "开窗提醒", "散步提醒", "站立提醒"].sort());

    await page.reload();
    await replies.filter({ hasText: "会发到这个聊天里。" }).waitFor({ timeout: 30_000 });
    await t.screenshot(page, "after-reload", { caption: "刷新后的对话。" });
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web.stop();
    await new Promise((resolve) => gateway.close(resolve));
  }
}, { timeout: 240_000 });
