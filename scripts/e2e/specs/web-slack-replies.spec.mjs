import { createHmac, randomUUID } from "node:crypto";

import { startFakeSlack } from "../fake-slack.mjs";
import { test, waitFor } from "../harness.mjs";
import { CONTINUES, continuesAfterTopUp } from "../top-up.mjs";

test("One switch turns on Slack replies without an @mention in all internal channels, and a channel can differ", async t => {
  const admin = await t.user("Alex");
  const team = await t.team(admin, "Northwind");
  const room = (id, name, extra) => ({ id, name, is_channel: true, is_private: false, is_archived: false, is_member: true, ...extra });
  const rooms = [
    room("CSUPPORT", "support"), room("CFINANCE", "finance", { is_private: true }), room("CLAUNCH", "launch"),
    room("CPARTNERS", "acme-partners", { is_shared: true, is_ext_shared: true }),
  ];
  const fake = await startFakeSlack({ workspaceName: "Northwind", teamId: "TREPLIES", handleRequest: async (req, res) => {
    res.writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify(req.url.endsWith("/conversations.list") ? { ok: true, channels: rooms } : { ok: false, error: "unknown_method" }));
  } });
  const saved = async () => {
    const [connection] = await t.query('SELECT reply_without_mention AS replies FROM slack_connection WHERE "organizationId" = $1', [team.id]);
    const policies = await t.query("SELECT slack_channel_id AS id, reply_without_mention AS replies FROM slack_channel_policy WHERE organization_id = $1 ORDER BY 1", [team.id]);
    return [connection.replies, Object.fromEntries(policies.map(row => [row.id, row.replies]))];
  };
  let web;
  try {
    web = await t.stack.startWeb("slack-configured", { ...fake.env, WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: team.id });
    const page = await t.page(admin, { viewport: { width: 1280, height: 900 } });
    await page.goto(web.url + "/channels");
    await page.getByRole("link", { name: "Add to Slack", exact: true }).click({ timeout: 60_000 });
    await page.getByRole("link", { name: "Allow" }).click();
    await page.waitForURL(/channels\?slack=connected|\/channels$/, { timeout: 60_000 });

    const open = async (target, all) => {
      await target.goto(web.url + "/channels/slack");
      await target.getByRole("tab", { name: all }).click({ timeout: 60_000 });
    };
    // Everything saves at once: run the action and wait for its own save.
    const saves = async (target, action) => {
      const response = target.waitForResponse(r => r.request().method() === "PATCH" && r.url().endsWith("/channels/slack/channels"));
      await action();
      t.assert.equal((await response).status(), 200);
      await target.locator('[data-sonner-toast][data-type="success"]').filter({ hasText: "Saved" }).first().waitFor();
    };
    // The channel dialog saves each choice too, and stays open.
    const closeChannel = async target => {
      const dialog = target.getByRole("dialog");
      t.assert.deepEqual(await dialog.locator("[data-slot=dialog-footer] button").allTextContents(), ["Close"]);
      await dialog.locator("[data-slot=dialog-footer] button").click();
      await dialog.waitFor({ state: "detached" });
    };
    const row = name => page.getByRole("row", { name });
    const everywhere = page.getByRole("switch", { name: "Reply without an @mention in all internal channels", exact: true });
    const inChannel = page.getByRole("dialog").getByRole("switch", { name: "Reply without an @mention", exact: true });
    await open(page, /^All/);
    t.assert.equal(await everywhere.isChecked(), false);
    t.assert.equal(await page.getByText("Exception", { exact: true }).count(), 0);
    await t.screenshot(page, "replies-off", { caption: "The switch is under Access and starts off.", fullPage: false });

    // One channel on while the switch is off is an exception.
    await row(/support/).getByRole("button", { name: "Edit" }).click();
    t.assert.equal(await inChannel.isChecked(), false);
    await page.getByText(/Every other new message uses credits, even when Waka decides not to reply/).waitFor();
    await saves(page, () => inChannel.click());
    t.assert.equal(await inChannel.isChecked(), true);
    await closeChannel(page);
    await row(/support.*Exception.*Internal · No @mention needed/).waitFor();
    t.assert.deepEqual(await saved(), [false, { CSUPPORT: true }]);

    // Turning the switch on costs credits everywhere, so it asks first. Cancelling changes nothing.
    const confirm = page.getByRole("alertdialog", { name: "Reply without an @mention in all internal channels" });
    await everywhere.click();
    await confirm.getByText(/Every other new message uses credits, even when Waka doesn't reply/).waitFor();
    await t.screenshot(page, "replies-confirm", { caption: "Turning it on for all internal channels states the cost and asks first.", fullPage: false });
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await confirm.waitFor({ state: "detached" });
    t.assert.equal(await everywhere.isChecked(), false);
    t.assert.deepEqual(await saved(), [false, { CSUPPORT: true }]);

    // With the switch on every internal channel replies, and finance is left out.
    await everywhere.click();
    await saves(page, () => confirm.getByRole("button", { name: "Turn on", exact: true }).click());
    t.assert.equal(await everywhere.isChecked(), true);
    t.assert.equal(await page.getByText(/Internal · No @mention needed/).filter({ visible: true }).count(), 3);
    t.assert.equal(await page.getByText("Exception", { exact: true }).count(), 0);
    await row(/acme-partners.*External · Needs an @mention/).waitFor();
    await row(/finance/).getByRole("button", { name: "Edit" }).click();
    t.assert.equal(await inChannel.isChecked(), true, "the channel shows what applies");
    await saves(page, () => inChannel.click());
    await closeChannel(page);
    await row(/finance.*Exception.*Internal · Needs an @mention/).waitFor();
    await page.waitForFunction(() => !document.querySelector("[data-sonner-toast]"));
    await t.screenshot(page, "replies-on-desktop", { caption: "On for all internal channels. #finance is an exception and #acme-partners has outside people.", fullPage: false });
    t.assert.deepEqual(await saved(), [true, { CFINANCE: false, CSUPPORT: true }]);
    await open(page, /^All/);
    t.assert.equal(await everywhere.isChecked(), true);
    await row(/finance.*Exception/).waitFor();
    t.assert.equal(await page.getByText("Exception", { exact: true }).filter({ visible: true }).count(), 1);

    // A failed save shows an error and the switch returns to what is saved. Turning it off asks nothing.
    await page.route("**/channels/slack/channels", route => route.request().method() === "PATCH" ? route.abort("failed") : route.continue(), { times: 1 });
    await everywhere.click();
    await page.locator('[data-sonner-toast][data-type="error"]').waitFor();
    t.assert.equal(await everywhere.isChecked(), true);
    t.assert.deepEqual(await saved(), [true, { CFINANCE: false, CSUPPORT: true }]);

    // Turning finance back on makes it follow the switch again.
    const phone = await t.page(admin, { viewport: { width: 390, height: 844 } });
    await open(phone, /^All/);
    await phone.getByText("Exception", { exact: true }).filter({ visible: true }).waitFor();
    const fits = target => target.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    t.assert.ok(await fits(phone), "no horizontal scroll at 390px");
    await t.screenshot(phone, "replies-on-390", { caption: "The same page at 390 pixels." });
    await phone.getByRole("listitem").filter({ hasText: "finance" }).getByRole("button", { name: "Edit" }).click();
    const phoneChannel = phone.getByRole("dialog").getByRole("switch", { name: "Reply without an @mention", exact: true });
    t.assert.equal(await phoneChannel.isChecked(), false);
    await saves(phone, () => phoneChannel.click());
    await t.screenshot(phone, "replies-channel-390", { caption: "A channel keeps a plain on/off switch.", fullPage: false });
    t.assert.deepEqual(await saved(), [true, { CFINANCE: null, CSUPPORT: true }]);

    // #support keeps its own setting after the switch goes off.
    await page.reload();
    await page.getByRole("tab", { name: /^All/ }).click();
    await saves(page, () => everywhere.click());
    t.assert.equal(await everywhere.isChecked(), false);
    t.assert.deepEqual(await saved(), [false, { CFINANCE: null, CSUPPORT: true }]);

    // Letting outsiders prompt Waka saves once it is confirmed. A failed save returns to what is saved.
    const external = async () => (await t.query(
      "SELECT allow_external_prompt AS prompt, thread_reply_mode AS replies, new_posts_mode AS posts FROM slack_channel_policy WHERE organization_id = $1 AND slack_channel_id = 'CPARTNERS'", [team.id]))[0];
    await row(/acme-partners/).getByRole("button", { name: "Edit" }).click();
    const who = page.getByRole("radiogroup", { name: "Who can prompt" }), posts = page.getByRole("radiogroup", { name: "New posts by Waka" });
    const allow = page.getByRole("alertdialog").getByRole("button", { name: "Allow", exact: true });
    await page.route("**/channels/slack/channels", route => route.request().method() === "PATCH" ? route.abort("failed") : route.continue(), { times: 1 });
    await who.getByRole("radio", { name: /^\+ External/ }).click();
    await allow.click();
    await page.locator('[data-sonner-toast][data-type="error"]').filter({ visible: true }).first().waitFor();
    await who.getByRole("radio", { name: /^Members only/, checked: true }).waitFor();
    t.assert.equal(await external(), undefined);
    await who.getByRole("radio", { name: /^\+ External/ }).click();
    await saves(page, () => allow.click());
    t.assert.deepEqual(await external(), { prompt: true, replies: "auto", posts: "preview" });
    // Another control sends only its own choice. Narrowing asks nothing.
    await posts.getByRole("radio", { name: /^Auto-send/ }).click();
    await saves(page, () => page.getByRole("alertdialog").getByRole("button", { name: "Post directly", exact: true }).click());
    t.assert.deepEqual(await external(), { prompt: true, replies: "auto", posts: "auto" });
    await saves(page, () => who.getByRole("radio", { name: /^Members only/ }).click());
    t.assert.deepEqual(await external(), { prompt: false, replies: "auto", posts: "auto" });
    await closeChannel(page);

    for (const [locale, all, title, exception] of [
      ["zh", /^全部/, "所有内部频道无需 @ 也能回复", "单独设置"],
      ["pt-BR", /^Todos/, "Responder sem @menção em todos os canais internos", "Exceção"],
      ["de", /^Alle/, "In allen internen Kanälen ohne @Erwähnung antworten", "Ausnahme"],
    ]) {
      await t.api(admin, "/api/auth/update-user", { method: "POST", body: { locale } });
      const translated = await t.page(admin, { locale, viewport: { width: 390, height: 844 } });
      await open(translated, all);
      t.assert.equal(await translated.getByRole("switch", { name: title, exact: true }).isChecked(), false);
      await translated.getByText(exception, { exact: true }).filter({ visible: true }).waitFor();
      t.assert.ok(await fits(translated), locale + " fits at 390px");
      await t.screenshot(translated, "replies-" + locale + "-390", { caption: "Off for all internal channels: #support keeps its own setting (" + locale + ")." });
      t.assert.deepEqual(translated.errors, []);
    }
    t.assert.deepEqual([...page.errors, ...phone.errors], []);
  } finally {
    await web?.stop();
    await fake.close();
  }
}, { timeout: 240_000 });

const modelId = "anthropic/claude-sonnet-5.5";
const INSTRUCTION = "Compare the stock file with this week's orders.";
const RESULT = "I checked the orders, but the stock file is missing.";
const CONTINUED = "Thanks, I'm picking up where the run stopped.";
const COUNTED = "The top shelf holds 40 boxes.";
const BACKGROUND = "a run of their own scheduled task stopped part-way";
const RETURNS_INSTRUCTION = "Count today's returns.";
const RETURNS = "Three parcels came back today.";

test("The creator of a task continues a stopped run by replying under its message in a Slack channel, and runs a task there from its page", async t => {
  const ada = await t.user("Ada");
  const team = await t.team(ada, "Paper Kite");
  const bob = await t.member(ada, team, "Bob", { role: "admin" });
  const [teamId, appId, botToken, channel] = ["TRESUME", "ARESUME", "xoxb-resume", "CSTOCK"];
  const people = { UADA: { real_name: "Ada", email: ada.email }, UBOB: { real_name: "Bob", email: bob.email } };
  const clockStart = Math.floor(Date.now() / 1_000) - 60;
  let tick = 0;
  // Slack orders messages by timestamp, so replies and Waka's posts share one clock.
  const clock = () => `${clockStart}.${String(++tick).padStart(6, "0")}`;
  /** Makes the channel private, with only these people in it. */
  let roomPeople = null;
  const posts = [], prompts = [], unexpected = [];
  const sse = parts => parts.map(part => `data: ${JSON.stringify(part)}\n\n`).join("");
  const finish = unified => ({ type: "finish", finishReason: { unified }, usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } } });
  const say = text => sse([{ type: "text-start", id: "reply" }, { type: "text-delta", id: "reply", delta: text }, { type: "text-end", id: "reply" }, finish("stop")]);
  const call = (toolCallId, toolName, input) => sse([{ type: "tool-call", toolCallId, toolName, input: JSON.stringify(input) }, finish("tool-calls")]);

  const fake = await startFakeSlack({ teamId, appId, botToken, workspaceName: "Paper Kite", handleRequest: async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    const json = value => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (req.url === "/v1/models/catalog") return json({
      models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200_000 }] }], providerAliases: {},
    });
    if (req.url?.endsWith("/language-model")) {
      const { prompt } = JSON.parse(body);
      const users = prompt.filter(message => message.role === "user").map(message => message.content.map(part => part.text ?? "").join("\n"));
      const answered = prompt.some(message => message.role === "tool" && message.content.some(part => part.toolCallId === "gap"));
      res.setHeader("content-type", "text/event-stream");
      if (users.some(text => text.includes(RETURNS_INSTRUCTION))) return void res.end(say(RETURNS));
      if (users.some(text => text.includes("[Scheduled task"))) {
        return void res.end(answered ? say(RESULT) : call("gap", "report_problem", { problem: "source_unavailable", outcome: "partial", what: "The stock file is missing" }));
      }
      prompts.push(users);
      if (users.some(text => text.includes(CONTINUES))) return void res.end(say(COUNTED));
      // Only Ada's request is for Waka.
      return void res.end((users.at(-1) ?? "").includes("carry on with the task") ? say(CONTINUED) : call("quiet-" + prompts.length, "no_reply", {}));
    }
    // Firefox asks for the sign-in page's icon.
    if (!req.url?.startsWith("/api/")) return void res.writeHead(404).end();
    const operation = new URL(req.url, "http://localhost").pathname.slice("/api/".length);
    const fields = req.headers["content-type"]?.includes("application/json") ? JSON.parse(body) : Object.fromEntries(new URLSearchParams(body));
    const profile = id => ({ id, team_id: teamId, is_restricted: false, is_bot: id === "UBOT", profile: people[id] ?? {} });
    const room = { id: channel, name: "stock", is_channel: true, is_member: true, is_private: !!roomPeople, is_shared: false, is_archived: false };
    switch (operation) {
      case "conversations.list": return json({ ok: true, channels: [room] });
      case "conversations.info": return json({ ok: true, channel: room });
      case "conversations.members": return json({ ok: true, members: ["UBOT", ...(roomPeople ?? Object.keys(people))] });
      case "users.list": return json({ ok: true, members: ["UBOT", ...Object.keys(people)].map(profile) });
      case "users.info": return json({ ok: true, user: profile(fields.user) });
      case "users.lookupByEmail": {
        const id = Object.keys(people).find(key => people[key].email === fields.email);
        return json(id ? { ok: true, user: profile(id) } : { ok: false, error: "users_not_found" });
      }
      case "conversations.history": return json({ ok: true, messages: [], has_more: false });
      case "conversations.replies": return json({ ok: true, has_more: false, messages: posts.filter(post => (post.thread_ts ?? post.ts) === fields.ts)
        .map(post => ({ type: "message", user: "UBOT", bot_id: "B1", ts: post.ts, thread_ts: fields.ts, text: post.text ?? post.markdown_text })) });
      case "chat.getPermalink": return json({ ok: true, permalink: `https://slack.example.test/archives/${fields.channel}/p${fields.message_ts?.replace(".", "")}` });
      case "chat.postMessage": {
        const post = { ...fields, ts: clock() };
        posts.push(post);
        return json({ ok: true, ts: post.ts, channel: fields.channel, message: { ...fields, ts: post.ts } });
      }
      case "assistant.threads.setStatus": case "agents.sessions.setStatus": case "agents.sessions.rename":
      case "reactions.add": case "reactions.remove": return json({ ok: true });
      default:
        unexpected.push(operation);
        return json({ ok: false, error: "unknown_method" });
    }
  } });
  const origin = fake.env.WAKA_E2E_SLACK_ORIGIN;
  let eve, web;
  try {
    const env = {
      ...fake.env, SLACK_API_URL: origin + "/api/", WAKA_E2E_GATEWAY_ORIGIN: origin, WAKA_MODEL: modelId,
      AI_GATEWAY_API_KEY: "test-gateway-key", WAKA_E2E_BASE_SANDBOX: "1", WHATSAPP_ACCESS_TOKEN: "", WAKA_BILLING: "1",
    };
    // Reuse the other Slack tests' process names, so no new Next.js type paths are generated.
    eve = await t.stack.startEve("slack", env);
    web = await t.stack.startWeb("slack-configured", { ...env, EVE_BASE_URL: eve.url });
    const page = await t.page(ada);
    await page.goto(web.url + "/channels", { timeout: 180_000 });
    await page.getByRole("link", { name: "Add to Slack", exact: true }).click({ timeout: 60_000 });
    await page.getByRole("link", { name: "Allow", exact: true }).click();
    await page.waitForURL(/channels\?slack=connected|\/channels$/, { timeout: 60_000 });

    const [chat, task] = [randomUUID(), randomUUID()];
    const [{ id: member }] = await t.query('SELECT id FROM member WHERE "organizationId" = $1 AND "userId" = $2', [team.id, ada.userId]);
    await t.query(`INSERT INTO chat (id, "organizationId", platform, "channelId", "chatType", "threadRootId") VALUES ($1, $2, 'slack', $3, 'group', $4)`,
      [chat, team.id, channel, member]);
    await t.query(`INSERT INTO reminder (id, "organizationId", "createdByUserId", title, instruction, kind, "localStart", "timeZone", visibility, "contextMode", status, "nextRunAt", "chatId", "updatedAt")
      VALUES ($1, $2, $3, 'Stock check', $4, 'once', date_trunc('minute', now() AT TIME ZONE 'UTC') - interval '1 minute', 'UTC', 'org', 'task', 'active',
        date_trunc('minute', now() AT TIME ZONE 'UTC') - interval '1 minute', $5, now())`, [task, team.id, ada.userId, INSTRUCTION, chat]);
    t.assert.equal((await fetch(eve.url + "/eve/v1/dev/schedules/reminders", { method: "POST" })).status, 200);

    // The result starts its own thread in the channel and says who can continue, and how.
    const text = post => post.text ?? post.markdown_text ?? "";
    const notice = await waitFor(() => posts.find(post => JSON.stringify(post).includes(RESULT)), { timeout: 120_000, message: "the unfinished result" });
    t.assert.equal(notice.channel, channel);
    t.assert.match(JSON.stringify(notice), /The person who created the automation can continue it by replying in this thread\./);
    t.assert.ok(JSON.stringify(notice).includes(`/reminders/${task}?tab=runs`));
    await waitFor(async () => (await t.query("SELECT 1 FROM chat_state_cache WHERE key_prefix = 'openwaka:stopped-notice'")).length, { message: "the notice's thread to be saved" });

    const write = async (user, words, type = "message") => {
      const body = JSON.stringify({
        type: "event_callback", team_id: teamId, event_id: randomUUID(), api_app_id: appId, authorizations: [{ team_id: teamId, user_id: "UBOT", is_bot: true }],
        event: { type, channel, channel_type: "channel", user, text: words, ts: clock(), thread_ts: notice.ts },
      });
      const timestamp = String(Math.floor(Date.now() / 1_000));
      const response = await fetch(web.url + "/eve/v1/slack", { method: "POST", body, headers: {
        "content-type": "application/json", "x-slack-request-timestamp": timestamp,
        "x-slack-signature": "v0=" + createHmac("sha256", fake.env.SLACK_SIGNING_SECRET).update(`v0:${timestamp}:${body}`).digest("hex"),
      } });
      t.assert.equal(response.status, 200);
    };
    const reply = async (user, words) => {
      const before = prompts.length;
      await write(user, words);
      return waitFor(() => prompts.slice(before).find(users => users.at(-1)?.includes(words)), { timeout: 120_000, message: "the model to read: " + words });
    };
    // Bob is an admin. His reply is an ordinary one and Waka reads nothing about the run.
    t.assert.ok(!(await reply("UBOB", "Can we continue this?")).join("\n").includes(BACKGROUND));
    // Ada writes to Bob. Waka may stay quiet.
    const aside = (await reply("UADA", "Bob, do you have that file?")).join("\n");
    t.assert.ok(aside.includes(BACKGROUND));
    t.assert.ok(aside.includes('Task: "Stock check"'));
    t.assert.ok(!aside.includes(INSTRUCTION), "people in the channel cannot read the instruction");
    // Then she asks for it, without a mention. The run is attached once.
    const asked = (await reply("UADA", "Waka, carry on with the task please")).join("\n");
    t.assert.equal(asked.split(BACKGROUND).length, 2);
    const answer = await waitFor(() => posts.find(post => text(post).includes(CONTINUED)), { timeout: 60_000, message: "the continued run" });
    t.assert.equal(answer.thread_ts, notice.ts);
    t.assert.equal(posts.filter(post => post.channel === channel).length, 2, "nothing else was posted");

    // Without credits a request to Waka waits, and after a top-up Waka goes on in the same thread.
    await continuesAfterTopUp(t, {
      team, origin: eve.url, ask: () => write("UADA", "<@UBOT> count the top shelf", "app_mention"),
      posts: () => posts.filter(post => post.channel === channel && post.thread_ts === notice.ts).map(text),
      notice: "I will start on my own if credits arrive within 24 hours.", line: "Credits arrived, I am continuing “count the top shelf”.", answer: COUNTED,
    });

    // Ada runs a task for the channel from its page. The result is posted in Slack and the schedule stays as it was.
    const returns = randomUUID();
    await t.query(`INSERT INTO reminder (id, "organizationId", "createdByUserId", title, instruction, kind, weekdays, "minuteOfDay", "timeZone", visibility, "contextMode", status, "nextRunAt", "chatId", "updatedAt")
      VALUES ($1, $2, $3, 'Returns', $4, 'weekly', '{1}', 540, 'UTC', 'org', 'task', 'active', date_trunc('minute', now()) + interval '3 days', $5, now())`,
      [returns, team.id, ada.userId, RETURNS_INSTRUCTION, chat]);
    const nextRun = async () => (await t.query('SELECT status, "nextRunAt" FROM reminder WHERE id = $1', [returns]))[0];
    // Bob is an admin, but the task is Ada's.
    const admin = await t.page(bob);
    await admin.goto(web.url + "/reminders/" + returns);
    await admin.getByText("Only its creator can run it now.", { exact: false }).waitFor({ timeout: 60_000 });
    t.assert.ok(await admin.getByRole("button", { name: "Run now", exact: true }).isDisabled());
    await t.screenshot(admin, "slack-task-admin", { caption: "An admin cannot run a teammate's Slack task. The note says who can." });
    // He can change its instruction only in a channel he can open: its runs read the channel for Ada.
    const instruction = RETURNS_INSTRUCTION + " Name the busiest hour.";
    const edit = admin.getByRole("button", { name: "Edit", exact: true });
    const form = admin.getByRole("dialog"), field = form.getByLabel("What should Waka do?");
    const save = form.getByRole("button", { name: "Save automation" });
    const why = form.getByText("an admin who can open its channel or group, can change the instruction.", { exact: false });
    roomPeople = ["UADA"];
    await edit.click();
    await why.waitFor();
    t.assert.ok(await field.isDisabled());
    t.assert.equal(await field.inputValue(), RETURNS_INSTRUCTION);
    await t.screenshot(admin, "slack-task-admin-outside", { caption: "In a private channel he is not in, the instruction is locked and a note says why." });
    await form.getByRole("button", { name: "Cancel", exact: true }).click();
    await form.waitFor({ state: "hidden" });
    roomPeople = ["UADA", "UBOB"];
    await admin.reload();
    await edit.click();
    await field.fill(instruction);
    // He leaves the channel while the form is open: nothing is saved and the field locks.
    roomPeople = ["UADA"];
    await save.click();
    await why.waitFor();
    t.assert.ok(await field.isDisabled());
    t.assert.equal(await field.inputValue(), RETURNS_INSTRUCTION);
    await form.getByRole("button", { name: "Cancel", exact: true }).click();
    await form.waitFor({ state: "hidden" });
    roomPeople = ["UADA", "UBOB"];
    await admin.reload();
    await edit.click();
    await field.fill(instruction);
    await t.screenshot(admin, "slack-task-admin-inside", { caption: "In a channel he can open, he edits the instruction." });
    await save.click();
    await form.waitFor({ state: "hidden" });
    await admin.getByText(instruction, { exact: true }).waitFor();
    roomPeople = null;
    const scheduled = await nextRun();

    await page.goto(web.url + "/reminders/" + returns);
    const runNow = page.getByRole("button", { name: "Run now", exact: true });
    await runNow.waitFor({ timeout: 60_000 });
    await t.screenshot(page, "slack-task-creator", { caption: "The creator can run a task that posts in Slack from its page." });
    await runNow.click();
    const selected = page.getByRole("tabpanel").locator('li[aria-current="true"]');
    await selected.getByText("Pending", { exact: true }).waitFor();
    t.assert.equal((await fetch(eve.url + "/eve/v1/dev/schedules/reminders", { method: "POST" })).status, 200);
    const posted = await waitFor(() => posts.find(post => text(post).includes(RETURNS)), { timeout: 120_000, message: "the result in Slack" });
    t.assert.equal(posted.channel, channel);
    t.assert.equal(posted.thread_ts, undefined);
    await selected.getByText("Completed", { exact: true }).waitFor({ timeout: 30_000 });
    t.assert.ok(!(await page.locator("body").innerText()).includes(RETURNS), "the page shows the status, not what was sent");
    await t.screenshot(page, "slack-task-delivered", { caption: "The run was delivered to Slack. The page shows its status only." });
    t.assert.deepEqual(await nextRun(), scheduled);
    t.assert.equal(posts.filter(post => text(post).includes(RETURNS)).length, 1);

    t.assert.deepEqual(unexpected, []);
    t.assert.deepEqual([...page.errors, ...admin.errors], []);
  } finally {
    await web?.stop();
    await eve?.stop();
    await fake.close();
  }
}, { timeout: 900_000 });
