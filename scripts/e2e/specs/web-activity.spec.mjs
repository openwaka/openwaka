// The Activity page: a real approval card left in Slack, with seeded cards from other apps, a goal question and task runs.
// Handled items stay in the history, where they can be removed and older ones load as the member scrolls.
import { createHmac, randomUUID } from "node:crypto";

import { visitorPage } from "../analytics-page.mjs";
import { startFakeSlack } from "../fake-slack.mjs";
import { test, waitFor } from "../harness.mjs";

const PHONE = { width: 390, height: 844 };
const MODEL = "anthropic/claude-sonnet-5.5";
const TEAM = "TACTIVITY";
const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();

test("activity: what waits links to where it is handled and stays in the history once it is", async (t) => {
  const ada = await t.user("Ada");
  const team = await t.team(ada, "Paper Kite");
  const bob = await t.member(ada, team, "Bob", "admin");

  // Slack and the model. The model asks to schedule a task with a data budget, which needs an approval.
  const posts = [];
  const fake = await startFakeSlack({ teamId: TEAM, handleRequest: async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const input = raw.startsWith("{") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    const json = (value) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (req.url === "/v1/models/catalog") return json({ providerAliases: {}, models: [{ slug: MODEL, providers: [
      { provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200_000 }] }] });
    if (req.url.endsWith("/language-model")) {
      const ask = input.prompt.at(-1).role === "user" && JSON.stringify(input.prompt.at(-1)).includes("beta customers");
      const parts = ask ? [{ type: "tool-call", toolCallId: "schedule", toolName: "schedule_task", input: JSON.stringify({
        title: "Follow up with beta customers", instruction: "Check who has not replied.", kind: "interval", everyMinutes: 1440, aisaBudgetUsd: 1 }) }]
        : [{ type: "text-start", id: "r" }, { type: "text-delta", id: "r", delta: "It is scheduled." }, { type: "text-end", id: "r" }];
      parts.push({ type: "finish", finishReason: { unified: ask ? "tool-calls" : "stop" }, usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } } });
      return res.writeHead(200, { "content-type": "text/event-stream" }).end(parts.map((part) => `data: ${JSON.stringify(part)}\n\n`).join(""));
    }
    const method = req.url.split("/").at(-1);
    if (method === "users.info") return json({ ok: true, user: { id: input.user, team_id: TEAM, is_restricted: false, profile: { email: ada.email } } });
    if (method === "conversations.info") return json({ ok: true, channel: { id: input.channel, name: "sales", is_channel: true, is_private: false, is_shared: false, is_member: true } });
    if (method === "conversations.members") return json({ ok: true, members: ["UADA", "UBOT"] });
    if (method === "conversations.list") return json({ ok: true, channels: [] });
    if (/^conversations\.(history|replies)$/.test(method)) return json({ ok: true, messages: [], has_more: false });
    if (method === "chat.getPermalink") return json({ ok: true, permalink: `https://paperkite.slack.com/archives/${input.channel}/p${input.message_ts.replace(".", "")}` });
    const ts = input.ts || `1796000001.${String(posts.length + 1).padStart(6, "0")}`;
    posts.push({ method, input, ts });
    return json({ ok: true, channel: input.channel, ts });
  } });

  let web;
  const slack = async (body, form) => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", fake.env.SLACK_SIGNING_SECRET).update(`v0:${timestamp}:${body}`).digest("hex");
    const res = await fetch(web.url + "/eve/v1/slack", { method: "POST", body, headers: {
      "content-type": form ? "application/x-www-form-urlencoded" : "application/json",
      "x-slack-request-timestamp": timestamp, "x-slack-signature": "v0=" + signature,
    } });
    t.assert.equal(res.status, 200, await res.text());
  };
  /** The posted card's Approve button. */
  const approveButton = () => {
    for (const post of posts.toReversed()) {
      const buttons = [];
      JSON.stringify(post.input, (_key, value) => {
        const parsed = typeof value === "string" && /^\s*[[{]/.test(value) ? JSON.parse(value) : value;
        if (parsed?.action_id?.startsWith?.("eve_input:")) buttons.push(parsed);
        return parsed;
      });
      const button = buttons.find((item) => item.value === "approve");
      if (button) return { ...button, channel: post.input.channel, ts: post.ts };
    }
    return null;
  };

  /** `room`: the Slack channel the result went to, instead of web chat. */
  async function run(title, minutes, { status = "executed", turn, room } = {}) {
    const [chat, task, occurrence, turnId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await t.query(`INSERT INTO chat (id,"organizationId",platform,"channelId","chatType") VALUES ($1,$2,$3,$4,$5)`,
      [chat, team.id, room ? "slack" : "web", room ?? chat, room ? "group" : "p2p"]);
    await t.query(`INSERT INTO reminder (id,"organizationId","createdByUserId","chatId",title,instruction,kind,"localStart","timeZone",status,visibility,"everyMinutes","updatedAt")
      VALUES ($1,$2,$3,$4,$5,'Prepare it.','interval',now(),'UTC','active','personal',1440,now())`, [task, team.id, ada.userId, chat, title]);
    if (turn) {
      const parts = JSON.stringify([{ type: "data-scheduled-trigger", data: { title, instruction: "Prepare it.", taskOutcome: turn.outcome } }]);
      await t.query(`INSERT INTO message (id,"turnId","organizationId","chatId",role,parts,"createdAt") VALUES ($1,$1,$2,$3,'user',$4,$5)`, [turnId, team.id, chat, parts, ago(minutes)]);
      await t.query(`INSERT INTO message (id,"turnId","organizationId","chatId",role,parts,status,error,"createdAt","finishedAt") VALUES ($1,$2,$3,$4,'assistant',$8,$5,$6,$7,$7)`,
        [randomUUID(), turnId, team.id, chat, turn.status, turn.error ?? null, ago(minutes), JSON.stringify(room
          ? [{ type: "tool-post_message", toolCallId: "post", state: "output-available", input: { message: "Twelve invoices went out." }, output: {} }] : [])]);
    }
    await t.query(`INSERT INTO reminder_occurrence (id,"reminderId","scheduledAt","executedAt",status,"messageId") VALUES ($1,$2,$3,$4,$5,$6)`,
      [occurrence, task, ago(minutes), turn ? ago(minutes) : null, status, turn ? turnId : null]);
    return { task, occurrence };
  }
  const card = (over) => {
    const value = { orgId: team.id, userId: ada.userId, sessionId: randomUUID(), interactionId: randomUUID(), direct: true, room: null, url: null, ...over };
    return t.query("INSERT INTO chat_state_cache (key_prefix,cache_key,value) VALUES ('openwaka:waiting-approval',$1,$2)",
      [`${value.sessionId}/${value.interactionId}`, JSON.stringify(value)]);
  };
  const shot = async (page, name, caption, options) => {
    t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} fits its screen`);
    await t.screenshot(page, name, { caption, ...options });
  };
  const nav = (page) => page.locator('[data-sidebar="menu"]').getByRole("link", { name: /^Activity/ });
  const row = (page, title) => page.getByRole("main").getByRole("listitem").filter({ hasText: title });
  const waiting = (page) => page.getByRole("region", { name: "Waiting for you" }).getByRole("listitem");
  const handled = (page, title) => page.getByRole("region", { name: "Handled" }).getByRole("listitem").filter({ hasText: title });
  /** The menu counts waiting items that were not opened. */
  const counted = (page, count) => nav(page).filter({ hasText: count ? new RegExp(`${count}$`) : /^Activity$/ }).waitFor({ timeout: 30_000 });

  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...base } = t.stack.env;
    const origin = fake.env.WAKA_E2E_SLACK_ORIGIN;
    web = await t.stack.startWeb("web-activity", { ...base, ...fake.env, ...t.posthog.env, SLACK_API_URL: origin + "/api/", WAKA_E2E_GATEWAY_ORIGIN: origin,
      WAKA_E2E_BASE_SANDBOX: "1", WAKA_MODEL: MODEL, AI_GATEWAY_API_KEY: "test-gateway-key", WAKA_FLAG_ACTIVITY: "1" }, { cleanEnv: true });

    const page = await visitorPage(t, ada);
    await page.goto(t.base + "/channels");
    await page.locator('[data-sidebar="menu"]').getByRole("link", { name: "Chat", exact: true }).waitFor({ timeout: 60_000 });
    t.assert.equal(await nav(page).count(), 0, "no Activity while the flag is off");

    await page.goto(web.url + "/channels");
    await page.getByRole("link", { name: "Add to Slack", exact: true }).click({ timeout: 60_000 });
    await page.getByRole("link", { name: "Allow", exact: true }).click();
    await nav(page).waitFor({ timeout: 60_000 });
    await page.goto(web.url + "/activity");
    await page.getByRole("heading", { name: "No activity yet" }).waitFor({ timeout: 60_000 });
    t.assert.equal((await nav(page).innerText()).trim(), "Activity", "no count without items");
    await shot(page, "empty", "Nothing waits and nothing was handled yet. The page says what will come here.");

    // Ada asks in #sales and leaves the card unanswered.
    const root = `${Math.floor(Date.now() / 1000)}.000100`;
    await slack(JSON.stringify({ type: "event_callback", team_id: TEAM, api_app_id: "AE2E", event_id: randomUUID(),
      authorizations: [{ team_id: TEAM, user_id: "UBOT", is_bot: true }],
      event: { type: "app_mention", user: "UADA", channel: "CSALES", channel_type: "channel", ts: root, text: "<@UBOT> Every day, follow up with the beta customers" } }));
    const button = await waitFor(approveButton, { timeout: 90_000, message: "the approval card in Slack" });
    const stored = () => t.query("SELECT value FROM chat_state_cache WHERE key_prefix='openwaka:waiting-approval' AND value::jsonb->>'channel'='slack'");
    await waitFor(async () => (await stored()).length === 1, { timeout: 30_000, message: "the recorded card" });

    await card({ channel: "teams", title: "Send this file to the Finance channel?", at: ago(65), url: "https://teams.microsoft.com/l/message/19:e2e/1?context=%7B%7D" });
    await card({ channel: "web", title: "Connect Google Calendar?", at: ago(180) });
    await card({ userId: bob.userId, channel: "web", title: "Bob's own request", at: ago(5) });
    const [member] = await t.query('SELECT id FROM member WHERE "organizationId"=$1 AND "userId"=$2', [team.id, ada.userId]);
    const [goalChat, goal] = [randomUUID(), randomUUID()];
    await t.query(`INSERT INTO chat (id,"organizationId",platform,"channelId","chatType","threadRootId") VALUES ($1,$2,'slack','CSALES:1700000000.000001','group',$3)`, [goalChat, team.id, member.id]);
    await t.query(`INSERT INTO reminder (id,"organizationId","createdByUserId","chatId",title,instruction,"capMicros",board,status,"nextRunAt",visibility,kind,"localStart","contextMode","timeZone","updatedAt")
      VALUES ($1,$2,$3,$4,'Book ten customer interviews','Ten interviews.',1250000,$5,'active',now()+interval '20 hours','org','once',date_trunc('minute',now()),'conversation','UTC',now())`,
    [goal, team.id, ada.userId, goalChat, JSON.stringify({ doneWhen: "Ten interviews are booked.", plan: [{ step: "Follow up", done: false }], log: [],
      waitingFor: "Three people want to talk next week. Should I book Tuesday or Thursday?", waitingSince: ago(45) })]);
    const report = await run("Weekly sales report", 30, { turn: { status: "failed", error: "approval_required" } });
    await run("Daily inbox summary", 60 * 26, { turn: { status: "failed", error: "model_failed" } });
    await run("Invoices that went out", 20, { turn: { status: "done", outcome: "completed" }, room: "CSALES" });

    // Everything Ada must look at, longest wait first, and a link to the exact Slack message.
    await page.goto(web.url + "/activity");
    await row(page, "Follow up with beta customers").waitFor({ timeout: 60_000 });
    t.assert.deepEqual(await waiting(page).getByRole("link").allTextContents(), ["Daily inbox summary", "Connect Google Calendar?", "Send this file to the Finance channel?",
      "Three people want to talk next week. Should I book Tuesday or Thursday?", "Weekly sales report", await row(page, "Follow up with beta customers").getByRole("link").textContent()]);
    await counted(page, 6);
    await row(page, "Follow up with beta customers").getByText("Slack #sales").waitFor();
    const link = row(page, "Follow up with beta customers").getByRole("link");
    const permalink = `https://paperkite.slack.com/archives/${button.channel}/p${button.ts.replace(".", "")}`;
    t.assert.equal(await link.getAttribute("href"), permalink);
    t.assert.match(await row(page, "Finance channel").getByRole("link").getAttribute("href"), /^https:\/\/teams\.microsoft\.com\/l\/message/);
    t.assert.equal(await row(page, "Google Calendar").getByRole("link").getAttribute("href"), "/chat");
    await row(page, "Weekly sales report").getByText("Needs approval").waitFor();
    // A result is new until it is opened, and says where it went but not what it said.
    await handled(page, "Invoices that went out").getByText("Sent to #sales").waitFor();
    await handled(page, "Invoices that went out").getByRole("img", { name: "New result" }).waitFor();
    t.assert.equal(await page.getByText("Twelve invoices").count(), 0);
    await shot(page, "list", "What waits for Ada: the card left in Slack, cards from Teams and web chat, a goal question and two task runs. A new result is below.");

    await page.context().route("https://paperkite.slack.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>Slack</title>" }));
    const [opened] = await Promise.all([page.context().waitForEvent("page"), link.click()]);
    await opened.waitForURL(permalink);
    await opened.close();
    // Opening it only clears its dot. It waits until Ada answers.
    await counted(page, 5);
    await row(page, "Follow up with beta customers").getByRole("img", { name: "Unread" }).waitFor({ state: "detached" });
    t.assert.equal(await waiting(page).count(), 6);

    // A dismissed item leaves the count and keeps its place with Undo, so the second click of a double click dismisses nothing else.
    const inbox = waiting(page).filter({ hasText: "Daily inbox summary" });
    const inboxId = await inbox.getAttribute("data-item");
    await inbox.hover();
    await inbox.getByRole("button", { name: /^Dismiss/ }).dblclick();
    await inbox.getByText("Dismissed").waitFor();
    await counted(page, 4);
    t.assert.equal(await waiting(page).count(), 6, "every row stays where it is");
    t.assert.equal(await page.locator("[data-sonner-toast]").filter({ hasText: "Dismissed" }).count(), 0);
    await shot(page, "dismissed", "A dismissed run leaves the count. Its row keeps its place, with Undo.", { fullPage: false });
    await inbox.getByRole("button", { name: /^Undo/ }).click();
    await inbox.getByText("Failed").waitFor();
    await counted(page, 5);
    // From the keyboard the focus goes to Undo and back. The list closes up once the pointer or the focus leaves it.
    await inbox.getByRole("button", { name: /^Dismiss/ }).focus();
    await page.keyboard.press("Enter");
    await inbox.getByRole("button", { name: /^Undo/ }).and(page.locator(":focus")).waitFor();
    await page.keyboard.press("Enter");
    await inbox.getByRole("link").and(page.locator(":focus")).waitFor();
    await inbox.hover();
    await inbox.getByRole("button", { name: /^Dismiss/ }).click();
    await inbox.getByText("Dismissed").waitFor();
    await page.getByRole("heading", { name: "Activity", level: 1 }).hover();
    await inbox.waitFor({ state: "detached" });
    await handled(page, "Daily inbox summary").getByText("Dismissed").waitFor();
    // A change the server refuses is taken back and explained in the row.
    const meeting = waiting(page).filter({ hasText: "Connect Google Calendar?" });
    const refuse = (route) => route.request().method() === "PATCH" ? route.fulfill({ status: 500, json: {} }) : route.fallback();
    await page.route("**/activity", refuse);
    await meeting.hover();
    await meeting.getByRole("button", { name: /^Dismiss/ }).click();
    await meeting.getByRole("alert").filter({ hasText: "Not dismissed." }).waitFor();
    t.assert.match(page.errors.splice(0).join(), /^HTTP 500 [^,]*\/activity$/, "only the refused change");
    await page.unroute("**/activity", refuse);
    // The run waits again for the rest of the test.
    const restored = await page.evaluate(async ([url, id]) => (await fetch(url, { method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id, change: "undo" }) })).status, [`/api/orgs/${team.id}/activity`, inboxId]);
    t.assert.equal(restored, 200);
    await page.reload();
    await inbox.waitFor({ timeout: 60_000 });

    // Removing takes a handled item off the page, also after a reload, until it is undone.
    const invoices = handled(page, "Invoices that went out");
    await invoices.hover();
    await invoices.getByRole("button", { name: /^Remove/ }).click();
    await invoices.getByText("Removed").waitFor();
    const undo = invoices.getByRole("button", { name: /^Undo/ });
    const second = await t.page(ada);
    await second.goto(web.url + "/activity");
    await row(second, "Daily inbox summary").waitFor({ timeout: 60_000 });
    t.assert.equal(await row(second, "Invoices that went out").count(), 0);
    await undo.click();
    await invoices.getByText("Sent to #sales").waitFor();
    await second.reload();
    await row(second, "Invoices that went out").waitFor({ timeout: 60_000 });
    t.assert.deepEqual(second.errors, []);
    await second.close();
    await waitFor(() => ["open", "dismiss", "remove", "undo"].every((action) => t.posthog.events.some((event) =>
      event.event === "waka_activity_action" && event.properties.action === action)), { timeout: 30_000, message: "activity events" });
    const sent = t.posthog.events.filter((event) => event.event.startsWith("waka_activity_"));
    t.assert.ok(sent.some((event) => event.event === "waka_activity_opened" && event.properties.approval_count === 3 && event.properties.goal_count === 1 && event.properties.run_count === 2));
    t.assert.doesNotMatch(JSON.stringify(sent), /beta customers|inbox summary|Invoices|CSALES|Tuesday/);
    console.log("activity events:", JSON.stringify(sent.map(({ event, properties: { action, item, approval_count, goal_count, run_count } }) => ({ event, action, item, approval_count, goal_count, run_count }))));

    // The links into the console.
    await row(page, "Book ten").getByRole("link").click();
    await page.waitForURL(`${web.url}/goals/${goal}`);
    await page.goto(web.url + "/activity");
    await row(page, "Weekly sales report").getByRole("link").click();
    await page.waitForURL((url) => url.pathname === `/reminders/${report.task}` && url.searchParams.get("run") === report.occurrence);
    await page.getByRole("main").getByText("Weekly sales report").first().waitFor();

    await page.goto(web.url + "/activity");
    await handled(page, "Invoices that went out").getByRole("link").click();
    await page.waitForURL((url) => url.pathname.startsWith("/reminders/") && url.searchParams.has("run"));
    await page.goto(web.url + "/activity");
    await handled(page, "Invoices that went out").waitFor();
    t.assert.equal(await handled(page, "Invoices that went out").getByRole("img", { name: "New result" }).count(), 0, "not new once opened");
    // The report and the goal were opened too.
    await counted(page, 3);
    await page.getByRole("button", { name: "Automations, 2 waiting for you" }).click();
    await waitFor(async () => (await waiting(page).count()) === 2, { message: "only the automations" });
    t.assert.equal(new URL(page.url()).searchParams.get("source"), "task");

    // Bob is an admin and still sees only his own.
    const other = await t.page(bob);
    await other.goto(web.url + "/activity");
    await row(other, "Bob's own request").waitFor({ timeout: 60_000 });
    t.assert.equal(await other.getByRole("main").getByRole("listitem").count(), 1);

    const pages = [page, other];
    for (const [locale, title] of [["en", "Activity"], ["zh", "动态"], ["pt-BR", "Atividade"], ["de", "Aktivität"]]) {
      await t.query('UPDATE "user" SET locale=$2 WHERE id=$1', [ada.userId, locale]);
      const phone = await t.page(ada, { locale, viewport: PHONE });
      pages.push(phone);
      await phone.goto(web.url + "/activity");
      await phone.getByRole("heading", { name: title, level: 1 }).waitFor({ timeout: 60_000 });
      await row(phone, "Weekly sales report").waitFor();
      await shot(phone, `list-${locale}-390`, "The same page on a phone.");
      if (locale !== "zh") continue;
      const desktop = await t.page(ada, { locale });
      pages.push(desktop);
      await desktop.goto(web.url + "/activity");
      await row(desktop, "Weekly sales report").waitFor();
      await shot(desktop, "list-zh", "The page in Chinese.");
      t.assert.equal(await desktop.getByRole("main").getByText("DMs").count(), 0);
      await row(desktop, "Connect Google Calendar?").getByText("私聊").waitFor();
      await desktop.getByRole("button", { name: "私聊，1 件等你处理" }).click();
      await waitFor(async () => (await desktop.getByRole("main").getByRole("listitem").count()) === 1, { message: "only the web chat card" });
      await shot(desktop, "list-zh-web", "Web chat is called 私聊 in the filter and on its rows. The filter keeps the web chat card alone.");
    }
    await t.query(`UPDATE "user" SET locale='en' WHERE id=$1`, [ada.userId]);

    // Approving in Slack moves the item to the history, where it stays.
    await slack(new URLSearchParams({ payload: JSON.stringify({ type: "block_actions", api_app_id: "AE2E", team: { id: TEAM }, user: { id: "UADA" },
      channel: { id: button.channel }, container: { type: "message", channel_id: button.channel, message_ts: button.ts, thread_ts: root },
      message: { ts: button.ts, thread_ts: root }, actions: [{ action_id: button.action_id, value: button.value, type: "button", action_ts: root }] }) }).toString(), true);
    await waitFor(async () => (await stored()).length === 0, { timeout: 60_000, message: "the answered card to leave" });
    await page.goto(web.url + "/activity");
    await handled(page, "Follow up with beta customers").getByText("Approved").waitFor({ timeout: 60_000 });
    t.assert.equal(await waiting(page).count(), 5);
    t.assert.equal(await handled(page, "Follow up with beta customers").getByRole("link").getAttribute("href"), permalink);
    t.assert.equal(await handled(page, "Follow up with beta customers").getByRole("button", { name: /^Dismiss/ }).count(), 0);
    await shot(page, "approved", "After Ada approves in Slack, the card stays on the page in gray as approved.");

    // Older items load on the way down, each of them once.
    const [backup] = await t.query(`INSERT INTO reminder (id,"organizationId","createdByUserId","chatId",title,instruction,kind,"localStart","timeZone",status,visibility,"everyMinutes","updatedAt")
      VALUES ($1,$2,$3,$4,'Backup check','Check it.','interval',now(),'UTC','active','personal',1440,now()) RETURNING id`, [randomUUID(), team.id, ada.userId, goalChat]);
    await t.query(`INSERT INTO reminder_occurrence (id,"reminderId","scheduledAt",status) SELECT gen_random_uuid()::text,$1,now()-n*interval '1 day','missed' FROM generate_series(8,72) n`, [backup.id]);
    const loaded = [];
    page.on("response", async (response) => { if (response.url().includes("/activity/history")) loaded.push(new URL(response.url()).searchParams.get("before")); });
    await page.goto(web.url + "/activity");
    await handled(page, "Backup check").first().waitFor({ timeout: 60_000 });
    await waitFor(async () => {
      await page.mouse.wheel(0, 5000);
      return await page.getByText("No older activity").isVisible();
    }, { timeout: 60_000, message: "the end of the history" });
    t.assert.equal(await handled(page, "Backup check").count(), 65);
    t.assert.ok(new Set(loaded).size >= 3, "the history came in pages");
    await shot(page, "history", "The history to its end, by day.");

    // An item removed under a filter stays away under the others, also from a later page, and while one is on its way.
    const toEnd = () => waitFor(async () => {
      await page.mouse.wheel(0, 5000);
      return await page.getByText("No older activity").isVisible();
    }, { timeout: 60_000, message: "the end of the history" });
    // The list of the filter before shows its own end until the page has changed.
    const choose = async (name) => {
      const filters = page.getByRole("group", { name: "Filter by type" });
      await filters.getByRole("button", { name }).click();
      await filters.getByRole("button", { name, pressed: true }).waitFor();
    };
    await choose(/^Automations/);
    await toEnd();
    await handled(page, "Backup check").last().hover();
    await handled(page, "Backup check").last().getByRole("button", { name: /^Remove/ }).click();
    await page.mouse.move(2, 2);
    await waitFor(async () => (await handled(page, "Backup check").count()) === 64, { message: "the removed run to leave" });
    await choose(/^All/);
    await toEnd();
    t.assert.equal(await handled(page, "Backup check").count(), 64);
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const older = (url) => url.pathname.endsWith("/activity/history") && url.searchParams.has("before");
    let asked = false;
    await page.route(older, async (route) => { asked = true; await held; await route.continue(); });
    await page.reload();
    await handled(page, "Backup check").first().waitFor({ timeout: 60_000 });
    // Firefox goes back to where the page was, which can ask at once or take more than one turn of the wheel.
    await waitFor(async () => { if (!asked) await page.mouse.wheel(0, 5000); return asked; }, { message: "the request for older rows" });
    await handled(page, "Backup check").first().hover();
    await handled(page, "Backup check").first().getByRole("button", { name: /^Remove/ }).click();
    await page.mouse.move(2, 2);
    release();
    await toEnd();
    t.assert.equal(await handled(page, "Backup check").count(), 63);
    await page.unroute(older);
    for (const each of pages) t.assert.deepEqual(each.errors, []);
  } finally {
    await web?.stop();
    await fake.close();
  }
}, { timeout: 420_000 });
