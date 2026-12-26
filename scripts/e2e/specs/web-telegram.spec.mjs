import { workspaceFileCall } from "../workspace-file.mjs";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

import { test, waitFor } from "../harness.mjs";
import { CONTINUES, continuesAfterTopUp } from "../top-up.mjs";
import { visitorPage } from "../analytics-page.mjs";

const model = "anthropic/claude-sonnet-5.5";
const token = "123456:e2e-telegram-token";
const sender = 778899001;
const unlinked = 778899002;

test("Chat apps explains Telegram setup to admins and members when the token is missing", async (t) => {
  const admin = await t.user("Telegram setup admin");
  const team = await t.team(admin, "Telegram setup");
  const member = await t.member(admin, team, "Telegram setup member");
  for (const [person, guidance] of [
    [admin, "Not set up · Once it's on, your team can chat with Waka in Telegram."],
    [member, "Not available yet — ask your admin"],
  ]) {
    const page = await t.page(person);
    await page.goto(t.stack.webUrl + "/channels");
    // An app without credentials sits in the last group, "Not set up", never with the apps people can use.
    const card = page.getByRole("region", { name: "Not set up" }).getByRole("region", { name: "Telegram" });
    await card.getByText(guidance, { exact: true }).waitFor();
    t.assert.equal(await page.getByRole("region", { name: "Personal chat apps" }).getByRole("region", { name: "Telegram" }).count(), 0);
    t.assert.equal(await card.getByRole("button", { name: "Connect", exact: true }).count(), 0);
    // Only admins get the setup guide; the page never names environment variables.
    const guide = card.getByRole("link", { name: "Setup guide" });
    t.assert.equal(await guide.count(), person === admin ? 1 : 0);
    if (person === admin) t.assert.match(await guide.getAttribute("href"), /self-host-on-vercel\.md#telegram$/);
    t.assert.equal(await page.getByText(/TELEGRAM_BOT_TOKEN|WHATSAPP_/).count(), 0);
    await t.screenshot(page, person === admin ? "admin-setup" : "member-setup", { caption: guidance });
  }
});

test("Telegram links a member, charges replies, approves and delivers a task, and requires linking after unlink", async (t) => {
  const admin = await t.user("Telegram admin");
  const team = await t.team(admin, "Telegram shop");
  const member = await t.member(admin, team, "Telegram member");
  const botCalls = [];
  const modelCalls = [];
  let replyAttempts = 0;
  let scheduledReply = "Scheduled Telegram reply.";
  let refused = false;
  const sending = Promise.withResolvers();
  const release = Promise.withResolvers();
  let livePreview;
  const fake = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const multipart = req.headers["content-type"]?.startsWith("multipart/form-data");
    const input = multipart ? Object.fromEntries(await new Response(body, { headers: { "content-type": req.headers["content-type"] } }).formData()) :
      body.length ? JSON.parse(body.toString()) : {};
    if (req.url === "/v1/models/catalog") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        models: [{ slug: model, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200_000 }] }],
        providerAliases: {},
      }));
    } else if (req.url?.endsWith("/language-model")) {
      modelCalls.push(input);
      const prompt = JSON.stringify(input.prompt);
      const schedule = prompt.includes("Schedule Telegram test") && !prompt.includes("telegram-task") && !prompt.includes("Run the Telegram test");
      // The typed yes withdraws the card, and the model asks for the same task again.
      const zhTask = prompt.includes("行，就这样") ? "telegram-zh-again" : "telegram-zh-task";
      const zhSchedule = prompt.includes("每30分钟提醒我一次喝水") && !prompt.includes(zhTask);
      const reply = prompt.includes(CONTINUES) ? "接着做完了。"
        : prompt.includes("你好") ? "你好！"
        : prompt.includes("telegram-zh-task") ? "喝水提醒已保存。"
        : prompt.includes("deliver-workspace-file") ? "Workspace file delivered."
        : prompt.includes("Run the Telegram test") && prompt.includes("[Scheduled task") ? scheduledReply
        : prompt.includes("telegram-task") ? "Telegram task saved." : "Hello from Telegram.";
      const file = workspaceFileCall(prompt);
      const greeting = !file && !schedule && !zhSchedule && reply === "Hello from Telegram.";
      const output = file ? [file] : schedule ? [{
        type: "tool-call", toolCallId: "telegram-task", toolName: "schedule_task",
        input: JSON.stringify({ title: "Telegram test", instruction: "Run the Telegram test", kind: "interval", everyMinutes: 30 }),
      }] : zhSchedule ? [{
        type: "tool-call", toolCallId: zhTask, toolName: "schedule_task",
        input: JSON.stringify({ title: "喝水提醒", instruction: "提醒我喝水", kind: "interval", everyMinutes: 30 }),
      }] : [
        { type: "text-start", id: "reply" },
        ...(greeting ? [{ type: "text-delta", id: "reply", delta: "Hello" }] : []),
        { type: "text-delta", id: "reply", delta: greeting ? " from Telegram." : reply },
        { type: "text-end", id: "reply" },
      ];
      output.push({
        type: "finish", finishReason: { unified: file || schedule || zhSchedule ? "tool-calls" : "stop" },
        providerMetadata: { gateway: { cost: "0.000080" } },
        usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } },
      });
      res.setHeader("content-type", "text/event-stream");
      const frame = (part) => `data: ${JSON.stringify(part)}\n\n`;
      if (greeting) {
        res.write(output.splice(0, 2).map(frame).join(""));
        // Hold the rest of the model response until the partial draft reaches Telegram.
        livePreview = await waitFor(() => botCalls.find(({ method, input }) =>
          method === "sendMessageDraft" && input.text === "Hello"), { timeout: 5000 }).catch(() => undefined);
      }
      res.end(output.map(frame).join(""));
    } else if (req.url?.startsWith(`/bot${token}/`)) {
      const method = req.url.split("/").at(-1);
      if (method === "sendMessage" && input.text === "Hello from Telegram." && ++replyAttempts === 1) {
        res.writeHead(503, { "content-type": "application/json", "retry-after": "0" })
          .end(JSON.stringify({ ok: false, error_code: 503, description: "Service unavailable" }));
        return;
      }
      if (method === "sendMessage" && input.text === "Second scheduled result.") {
        if (refused) {
          res.writeHead(403, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error_code: 403, description: "Forbidden" }));
          return;
        }
        sending.resolve();
        await release.promise;
      }
      const id = botCalls.length + 1000;
      botCalls.push({ method, input, id });
      const result = method === "getMe" ? { id: 123456, is_bot: true, first_name: "Waka", username: "WakaE2eBot" }
        : ["sendMessage", "sendDocument"].includes(method) ? { message_id: id, date: 1780000000, chat: { type: "private", id: Number(input.chat_id) }, text: input.text }
          : true;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true, result }));
    } else {
      res.writeHead(404).end();
    }
  }).listen(0, "127.0.0.1");
  await once(fake, "listening");
  const fakeOrigin = `http://127.0.0.1:${fake.address().port}`;
  const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
  let web;
  try {
    web = await t.stack.startWeb("web-telegram", {
      ...stackEnv,
      TELEGRAM_BOT_TOKEN: token,
      WAKA_E2E_TELEGRAM_ORIGIN: fakeOrigin,
      WAKA_E2E_GATEWAY_ORIGIN: fakeOrigin,
      WAKA_MODEL: model,
      WAKA_BILLING: "1",
      WAKA_CREDIT_MARKUP: "1.25",
      AI_GATEWAY_API_KEY: "test-gateway-key",
      WAKA_E2E_BASE_SANDBOX: "1",
      AISA_API_KEY: "",
    }, { cleanEnv: true });
    const secret = createHmac("sha256", stackEnv.BETTER_AUTH_SECRET).update("waka:telegram-webhook:").update(token).digest("hex");
    const webhookUrl = web.url + "/eve/v1/telegram";
    let updateId = 0;
    function webhook(update, header = secret) {
      return fetch(webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": header },
        body: JSON.stringify({ update_id: ++updateId, ...update }),
      });
    }
    function text(user, message, type = "private") {
      return { message: {
        message_id: updateId + 1, date: 1780000000,
        chat: { type, id: type === "private" ? user : -10042 },
        from: { id: user, is_bot: false, first_name: "Member" }, text: message,
      } };
    }
    function findReply(user, snippet) {
      return waitFor(() => botCalls.find(({ method, input }) =>
        method === "sendMessage" && Number(input.chat_id) === user && input.text.includes(snippet),
      ), { timeout: 60_000, message: `Telegram reply containing "${snippet}"` });
    }

    const adminPage = await t.page(admin);
    await adminPage.goto(web.url + "/channels");
    // Once set up, Telegram is a personal chat app: each member connects their own account.
    const cardOn = (page) => page.getByRole("region", { name: "Personal chat apps" }).getByRole("region", { name: "Telegram" });
    await cardOn(adminPage).getByRole("button", { name: "Connect", exact: true }).waitFor();
    t.assert.deepEqual(botCalls.map(({ method }) => method), ["getMe", "setWebhook"]);
    t.assert.deepEqual(botCalls[1].input, { url: webhookUrl, secret_token: secret, allowed_updates: ["message", "callback_query"] });

    const page = await t.page(member);
    await page.goto(web.url + "/channels");
    const telegramCard = cardOn(page);
    await telegramCard.getByRole("button", { name: "Connect", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Telegram" });
    const open = dialog.getByRole("link", { name: "Open Telegram" });
    await open.waitFor();
    // The start code cannot be typed, so the same link comes as a QR code for a phone and as a link to copy.
    await dialog.getByRole("img", { name: "Scan to open Waka in Telegram" }).waitFor();
    await dialog.getByText(/^Waiting for you to tap Start\s*·\s*Expires in \d+:\d\d$/).waitFor();
    t.assert.equal(await dialog.locator("code").textContent(), await open.getAttribute("href"));
    await dialog.getByRole("button", { name: "Copy link" }).waitFor();
    await t.screenshot(page, "open-telegram", { caption: "The member's one-time link opens Telegram here, as a QR code for a phone, or as a link to copy." });
    const link = new URL(await open.getAttribute("href"));
    t.assert.equal(link.origin + link.pathname, "https://t.me/WakaE2eBot");
    const start = `/start ${link.searchParams.get("start")}`;
    t.assert.equal((await webhook(text(sender, start), "wrong-secret")).status, 401);
    t.assert.equal((await webhook(text(sender, start, "supergroup"))).status, 200);
    t.assert.equal((await webhook(text(sender, start))).status, 200);
    await findReply(sender, "Linked to Waka for Telegram shop");
    await dialog.getByText("Message Waka in Telegram to start chatting.").waitFor();
    await dialog.getByText("Connected", { exact: true }).waitFor();
    await t.screenshot(page, "linked-dialog", { caption: "Once the member taps Start, the dialog shows Telegram as connected." });
    await page.keyboard.press("Escape");
    await telegramCard.getByText(/^· [A-Z][a-z]{2} \d{1,2}, \d{4}$/).waitFor();
    await telegramCard.getByRole("button", { name: "Manage", exact: true }).waitFor();
    const openChat = telegramCard.getByRole("link", { name: "Open chat", exact: true });
    await openChat.waitFor();
    t.assert.equal(await openChat.getAttribute("href"), "https://t.me/WakaE2eBot");
    await t.screenshot(page, "linked", { caption: "Chat apps shows Telegram as connected, with Open chat and Manage." });
    t.assert.deepEqual(botCalls.filter(({ method }) => method === "getMe" || method === "setWebhook").map(({ method }) => method), ["getMe", "setWebhook"]);

    // A linked Telegram is a delivery target on Scheduled tasks. The task goes to the same private chat Waka replies in.
    const tasks = await visitorPage(t, member);
    await tasks.goto(web.url + "/reminders", { timeout: 90_000 });
    await tasks.getByRole("button", { name: "New automation", exact: true }).first().click();
    const taskDialog = tasks.getByRole("dialog");
    await taskDialog.getByLabel("Title").fill("Morning orders");
    await taskDialog.getByLabel("What should Waka do?").fill("Remind me to check today's orders.");
    await taskDialog.getByRole("combobox", { name: "Send results to" }).click();
    await tasks.getByRole("option", { name: "Telegram" }).click();
    await t.screenshot(tasks, "telegram-task", { caption: "With Telegram connected, a new automation can be sent to the member's Telegram chat." });
    await taskDialog.getByRole("button", { name: "Create automation" }).click();
    await tasks.getByRole("button", { name: "Open Morning orders", exact: true }).waitFor({ timeout: 30_000 });
    const { items: scheduled } = await t.api(member, `/api/orgs/${team.id}/reminders`);
    t.assert.deepEqual(scheduled.map(({ title, channel, visibility }) => ({ title, channel, visibility })),
      [{ title: "Morning orders", channel: "telegram", visibility: "personal" }]);
    t.assert.deepEqual(tasks.errors, []);

    t.assert.equal((await webhook(text(sender, "/aisa Hello Waka"))).status, 200);
    await findReply(sender, "Hello from Telegram.");
    t.assert.equal(replyAttempts, 2);
    const drafts = botCalls.filter(({ method }) => method === "sendMessageDraft");
    t.assert.equal(drafts[0].input.text, "Thinking…");
    t.assert.equal(livePreview?.input.text, "Hello", "partial draft arrived while the model stream was open");
    t.assert.ok(drafts[0].input.draft_id > 0);
    t.assert.ok(drafts.every(({ input }) => input.draft_id === drafts[0].input.draft_id));
    t.assert.ok(botCalls.some(({ method, input }) => method === "sendChatAction" && input.action === "typing"));
    /** Every fake model call costs 100 microcredits. A reply can arrive just before its call is charged. */
    const charged = (calls) => waitFor(async () => {
      const [grant] = await t.query('SELECT "remainingMicros" FROM credit_grant WHERE "organizationId" = $1 AND source = $2', [team.id, "starter"]);
      return grant?.remainingMicros === String(2_500_000 - 100 * calls);
    }, { message: `${calls} model calls to be charged` });
    await charged(1);
    const chats = await t.query('SELECT platform, "threadRootId" FROM chat WHERE "organizationId" = $1', [team.id]);
    const [expectedMember] = await t.query('SELECT id FROM member WHERE "organizationId" = $1 AND "userId" = $2', [team.id, member.userId]);
    t.assert.deepEqual(chats, [{ platform: "telegram", threadRootId: expectedMember.id }]);

    t.assert.equal((await webhook(text(unlinked, "Hello Waka"))).status, 200);
    await findReply(unlinked, "link your Telegram account from Chat apps first");
    t.assert.equal(modelCalls.length, 1);
    const lastUser = modelCalls[0].prompt.filter((message) => message.role === "user").at(-1);
    t.assert.ok(lastUser.content.some((part) => part.type === "text" &&
      part.text.includes('First load the "aisa" skill with eve__skill') && part.text.endsWith("\n\nHello Waka")));

    t.assert.equal((await webhook(text(sender, "Schedule Telegram test"))).status, 200);
    const approval = await findReply(sender, "Schedule Telegram test?");
    const buttons = approval.input.reply_markup.inline_keyboard.flat();
    const approved = buttons.find(({ text }) => text === "Approve");
    t.assert.ok(approved, JSON.stringify(buttons));
    function callback(messageId) {
      return webhook({ callback_query: {
        id: "cb-" + messageId, from: { id: sender, is_bot: false, first_name: "Member" }, data: approved.callback_data,
        message: { message_id: messageId, chat: { type: "private", id: sender }, text: approval.input.text },
      } });
    }
    const staleId = approval.id - 1;
    t.assert.equal((await callback(staleId)).status, 200);
    await waitFor(() => botCalls.some(({ method, input }) => method === "answerCallbackQuery" && input.callback_query_id === "cb-" + staleId));
    t.assert.equal((await t.query('SELECT id FROM reminder WHERE "organizationId" = $1 AND title = $2', [team.id, "Telegram test"])).length, 0);
    t.assert.equal((await callback(approval.id)).status, 200);
    await findReply(sender, "Telegram task saved.");
    const [task] = await t.query('SELECT id FROM reminder WHERE "organizationId" = $1 AND title = $2', [team.id, "Telegram test"]);
    t.assert.ok(task);
    await t.query(
      `UPDATE reminder SET "timeZone" = 'UTC', "localStart" = date_trunc('minute', now()) - interval '5 minutes',
         "nextRunAt" = date_trunc('minute', now()) - interval '5 minutes' WHERE id = $1`, [task.id],
    );
    const beforeScheduled = botCalls.length;
    const tick = await fetch(web.url + "/eve/v1/dev/schedules/reminders", { method: "POST" });
    t.assert.equal(tick.status, 200, await tick.text());
    await findReply(sender, "Scheduled Telegram reply.");
    t.assert.ok(!botCalls.slice(beforeScheduled).some(({ method }) => ["sendMessageDraft", "sendChatAction"].includes(method)));
    await waitFor(async () => {
      const [run] = await t.query(
        `SELECT m.status FROM reminder_occurrence o JOIN message m ON m."turnId" = o."messageId"
         WHERE o."reminderId" = $1 AND m.role = 'assistant' AND m."costMicrosUsd" IS NULL`, [task.id],
      );
      return run?.status === "done";
    }, { message: "the scheduled Telegram delivery to settle" });

    // Run a second real slot, refuse its post and repair the bot before sending the saved result.
    scheduledReply = "Second scheduled result.";
    refused = true;
    await t.query(`UPDATE reminder SET "localStart" = date_trunc('minute', now()),
      "nextRunAt" = date_trunc('minute', now()) WHERE id = $1`, [task.id]);
    t.assert.equal((await fetch(web.url + "/eve/v1/dev/schedules/reminders", { method: "POST" })).status, 200);
    const failure = await findReply(sender, "Waka saved the result");
    const [{ id: runId }] = await t.query(`SELECT id FROM reminder_occurrence WHERE "reminderId" = $1 ORDER BY "scheduledAt" DESC LIMIT 1`, [task.id]);
    const runPage = `/reminders/${task.id}?tab=runs&run=${runId}`;
    t.assert.ok(failure.input.text.includes(runPage));
    const modelsBefore = modelCalls.length;
    await charged(modelsBefore);
    const amounts = () => t.query(`SELECT "remainingMicros" FROM credit_grant WHERE "organizationId" = $1 ORDER BY id`, [team.id]);
    const creditsBefore = await amounts();
    await tasks.goto(web.url + runPage, { timeout: 90_000 });
    const again = tasks.getByRole("button", { name: "Send again", exact: true });
    await again.waitFor();
    t.assert.ok(!(await tasks.locator("body").innerText()).includes(scheduledReply));
    const shots = async (state, caption) => {
      for (const width of [1280, 390]) {
        await tasks.setViewportSize({ width, height: 850 });
        await tasks.evaluate(() => document.fonts.ready.then(() => true));
        const name = `resend-${state}-${width}`;
        await t.screenshot(tasks, name, { caption });
      }
    };
    await shots("before", "Telegram refused the second result. Only that run offers Send again.");
    refused = false;
    const endpoint = `/api/orgs/${team.id}/reminders/${task.id}/runs/${runId}/resend`;
    const repeat = () => fetch(web.url + endpoint, { method: "POST", headers: { cookie: member.cookie } });
    const response = tasks.waitForResponse(response => response.url().endsWith(endpoint), { timeout: 90_000 });
    await again.click();
    try {
      await Promise.race([sending.promise, response.then(async r => { throw new Error("No Telegram post, status " + r.status()); })]);
      t.assert.equal((await repeat()).status, 409);
    } finally {
      release.resolve();
    }
    t.assert.equal((await (await response).json()).status, "delivered");
    t.assert.equal((await repeat()).status, 409);
    await again.waitFor({ state: "hidden" });
    await tasks.getByText("Completed", { exact: true }).nth(1).waitFor();
    await shots("after", "Both scheduled results arrived once. No new run was created.");
    t.assert.deepEqual(botCalls.filter(({ method, input }) => method === "sendMessage" && Number(input.chat_id) === sender &&
      ["Scheduled Telegram reply.", scheduledReply].includes(input.text)).map(call => call.input.text), ["Scheduled Telegram reply.", scheduledReply]);
    t.assert.equal(modelCalls.length, modelsBefore);
    t.assert.deepEqual(await amounts(), creditsBefore);
    const attempts = () => t.posthog.events.filter(event => event.properties.org_id === team.id &&
      ["waka_scheduled_resend_clicked", "waka_scheduled_result_resent"].includes(event.event));
    await waitFor(() => attempts().length >= 2, { timeout: 20_000, message: "one click and one delivery outcome" });
    t.assert.deepEqual(attempts().map(event => [event.event, event.properties.channel, event.properties.outcome]).sort(), [
      ["waka_scheduled_resend_clicked", "telegram", undefined], ["waka_scheduled_result_resent", "telegram", "delivered"],
    ]);
    t.assert.ok(!JSON.stringify(attempts()).includes(scheduledReply));
    t.assert.deepEqual(tasks.errors, []);

    t.assert.equal((await webhook(text(sender, "#e2e workspace file"))).status, 200);
    const document = await waitFor(() => botCalls.find(call => call.method === "sendDocument"), { timeout: 60_000 });
    t.assert.ok(botCalls.some(({ method, input }) => method === "sendChatAction" && input.action === "upload_document"));
    t.assert.equal(Number(document.input.chat_id), sender);
    t.assert.equal(document.input.document.name, "vendas.csv");
    t.assert.equal(await document.input.document.text(), "produto,total\ncafé,12");
    await findReply(sender, "Workspace file delivered.");

    // Chinese prompt on an English-locale account renders localized buttons (批准/拒绝),
    // lets the model read a typed yes and run the same task without a second card, and handles follow-up "你好" without re-prompting.
    t.assert.equal((await webhook(text(sender, "每30分钟提醒我一次喝水"))).status, 200);
    const zhApproval = await findReply(sender, "安排「喝水提醒」吗？");
    const zhButtons = zhApproval.input.reply_markup.inline_keyboard.flat();
    t.assert.deepEqual(zhButtons.map(({ text }) => text), ["批准", "拒绝"]);
    t.assert.equal((await webhook(text(sender, "行，就这样"))).status, 200);
    await findReply(sender, "喝水提醒已保存。");
    await waitFor(
      () => botCalls.some(({ method, input }) =>
        method === "editMessageText" && Number(input.message_id) === zhApproval.id &&
        typeof input.text === "string" && input.text.endsWith("\n\n无需再确认")),
      { message: "localized Telegram approval status edit (无需再确认)" },
    );
    t.assert.equal(
      (await t.query('SELECT id FROM reminder WHERE "organizationId" = $1 AND title = $2', [team.id, "喝水提醒"])).length,
      1,
    );
    t.assert.equal((await webhook(text(sender, "你好"))).status, 200);
    await findReply(sender, "你好！");
    t.assert.equal(
      botCalls.filter(({ method, input }) => method === "sendMessage" && typeof input.text === "string" && input.text.includes("安排「喝水提醒」吗？")).length,
      1,
    );

    await t.query('UPDATE credit_grant SET "remainingMicros" = 0 WHERE "organizationId" = $1', [team.id]);
    await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', ["zh", member.userId]);
    const beforeBlocked = modelCalls.length;
    // A task runs once per scheduled minute, so stay well clear of the minute the first run used.
    await t.query(`UPDATE reminder SET "nextRunAt" = date_trunc('minute', now()) - interval '10 minutes',
      "localStart" = date_trunc('minute', now()) - interval '10 minutes' WHERE id = $1`, [task.id]);
    t.assert.equal((await fetch(web.url + "/eve/v1/dev/schedules/reminders", { method: "POST" })).status, 200);
    await findReply(sender, `「Telegram test」未能运行，因为团队积分已用完。请联系管理员（${admin.name}）充值。`);
    const notice = `你的团队积分已用完。请联系管理员（${admin.name}）充值。24 小时内积分到账，我会自动开始。不需要了就发送 \`!stop\`。`;
    const posts = () => botCalls.filter(({ method, input }) => method === "sendMessage" && Number(input.chat_id) === sender).map(({ input }) => input.text);
    const notices = () => posts().filter((text) => text === notice);
    for (const count of [1, 2]) {
      t.assert.equal((await webhook(text(sender, "积分用完后请回复"))).status, 200);
      await waitFor(() => notices().length === count, { message: "one Telegram credit notice per message" });
    }
    t.assert.equal(modelCalls.length, beforeBlocked);
    // The same request, sent again and again, continues once.
    await continuesAfterTopUp(t, {
      team, origin: web.url, posts, notice, line: "积分到账了，我继续处理「积分用完后请回复」。", answer: "接着做完了。",
      ask: async () => t.assert.equal((await webhook(text(sender, "积分用完后请回复"))).status, 200),
    });

    // The page was opened in English, before the member's language changed. Disconnect asks first.
    await telegramCard.getByRole("button", { name: "Manage", exact: true }).click();
    await dialog.getByRole("button", { name: "Disconnect", exact: true }).click();
    const confirm = page.getByRole("alertdialog", { name: "Disconnect Telegram?" });
    await confirm.getByText("results from your automations no longer arrive there").waitFor();
    await t.screenshot(page, "disconnect-confirm", { caption: "Disconnecting Telegram asks first and says what stops." });
    await confirm.getByRole("button", { name: "Disconnect", exact: true }).click();
    await telegramCard.getByRole("button", { name: "Connect", exact: true }).waitFor();
    await dialog.waitFor({ state: "detached" });
    t.assert.equal(await telegramCard.getByRole("link", { name: "Open chat", exact: true }).count(), 0);
    t.assert.equal((await webhook(text(sender, "After unlink"))).status, 200);
    const relink = await findReply(sender, "link your Telegram account from Chat apps first");
    t.assert.ok(relink.input.text.includes("/login?next=%2Fchannels%3Fconnect%3Dtelegram"));
    // That sign-in link lands on Chat apps with the Telegram dialog open and a fresh link (in Chinese: the member's
    // account language changed for the credit notice above).
    await page.goto(web.url + "/channels?connect=telegram", { waitUntil: "commit" });
    await dialog.getByRole("link", { name: "打开 Telegram" }).waitFor();
    await page.waitForURL((url) => url.pathname === "/channels" && url.search === "");
    await t.screenshot(page, "connect-telegram", { caption: "A link to Chat apps with connect=telegram opens the Telegram dialog directly." });

    // "After unlink" was asked without a linked account. Linking offers it, and only a press of the button runs it, once.
    await t.query('UPDATE credit_grant SET "remainingMicros" = 2500000 WHERE "organizationId" = $1', [team.id]);
    const restart = new URL(await dialog.getByRole("link", { name: "打开 Telegram" }).getAttribute("href")).searchParams.get("start");
    const beforeOffer = modelCalls.length;
    t.assert.equal((await webhook(text(sender, `/start ${restart}`))).status, 200);
    const offer = await findReply(sender, "已关联「Telegram shop」。你刚才说「After unlink」，现在接着处理吗？");
    const [go, skip] = offer.input.reply_markup.inline_keyboard.flat();
    t.assert.deepEqual([go.text, skip.text], ["现在就做", "先不用"]);
    t.assert.equal(modelCalls.length, beforeOffer);
    const press = (id) => webhook({ callback_query: {
      id, from: { id: sender, is_bot: false, first_name: "Member" }, data: go.callback_data,
      message: { message_id: offer.id, date: 1780000000, chat: { type: "private", id: sender }, text: offer.input.text },
    } });
    const asked = () => modelCalls.slice(beforeOffer).filter(({ prompt }) => JSON.stringify(prompt).includes("After unlink"));
    t.assert.equal((await press("cb-first")).status, 200);
    await waitFor(() => asked().length === 1, { timeout: 60_000, message: "one turn with the question asked before linking" });
    await waitFor(() => botCalls.some(({ method, input }) => method === "editMessageReplyMarkup" && input.message_id === offer.id));
    t.assert.equal((await press("cb-again")).status, 200);
    await waitFor(() => botCalls.some(({ method, input }) => method === "answerCallbackQuery" && input.callback_query_id === "cb-again" &&
      input.text === "这个问题已经处理过，或者不再保存了。如果还需要，请重新发一次。"));
    await waitFor(() => botCalls.slice(botCalls.indexOf(offer)).some(({ method, input }) => method === "sendMessage" && input.text === "Hello from Telegram."),
      { timeout: 60_000, message: "the answer to the question asked before linking" });
    t.assert.equal(modelCalls.length, beforeOffer + 1);
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web?.stop();
    await new Promise((resolve) => fake.close(resolve));
  }
}, { timeout: 300_000 });
