// A scheduled run that was refused an approval: its message links to the run, and its creator continues it in web chat.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

import { visitorPage } from "../analytics-page.mjs";
import { test, waitFor } from "../harness.mjs";

const modelId = "anthropic/claude-sonnet-5.5";
const sse = (part) => `data: ${JSON.stringify(part)}\n\n`;
const finish = (toolCalls) => sse({
  type: "finish",
  finishReason: { unified: toolCalls ? "tool-calls" : "stop" },
  usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } },
});
const reply = (id, text) => sse({ type: "text-start", id }) + sse({ type: "text-delta", id, delta: text }) + sse({ type: "text-end", id }) + finish(false);
const call = (toolCallId, toolName, input) => sse({ type: "tool-call", toolCallId, toolName, input: JSON.stringify(input) }) + finish(true);

// The first visit to each page compiles it.
const LOAD = 180_000;
const INSTRUCTION = "Update the public sales page with this week's numbers.";
const NOTE = "Sales this week came to 128 orders.";
const RESULT = "The numbers are ready, but the public page still needs an update.";
const ASK = "Go ahead and update the page now.";
const CONTINUED = "Picking up where the run stopped.";

test("web: the creator continues a scheduled run that stopped at an approval", async (t) => {
  const ada = await t.user("Ada");
  const team = await t.team(ada, "Paper Kite");
  const bob = await t.member(ada, team, "Bob", "admin");
  const docId = t.uid("doc-");
  await t.query(`INSERT INTO doc (id, "organizationId", "createdByUserId", title, visibility) VALUES ($1, $2, $3, 'Sales', 'public')`, [docId, team.id, ada.userId]);
  await t.query(`INSERT INTO doc_version (id, "docId", number, size, sha256, "sourceSha256", "createdByUserId") VALUES ($1, $2, 1, 1, $3, $3, $4)`,
    [t.uid("ver-"), docId, "0".repeat(64), ada.userId]);
  const asked = [];

  const gateway = createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/v1/models/catalog") {
      return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200_000 }] }],
        providerAliases: {},
      }));
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method !== "POST" || !req.url?.endsWith("/language-model")) return void res.writeHead(404).end();
    const { prompt } = JSON.parse(Buffer.concat(chunks).toString());
    const users = JSON.stringify(prompt.filter((message) => message.role === "user"));
    const answered = (id) => prompt.some((message) => message.role === "tool" && message.content.some((part) => part.toolCallId === id));
    res.setHeader("content-type", "text/event-stream");
    if (users.includes(ASK)) {
      asked.push(prompt);
      return void res.end(reply("continued", CONTINUED));
    }
    if (!users.includes(INSTRUCTION)) return void res.end(reply("chat", "Hi, I'm Waka."));
    // The run saves a note, is refused the public update, reports the gap and replies.
    if (!answered("note")) return void res.end(call("note", "task__save_memory", { text: NOTE }));
    if (!answered("page")) return void res.end(call("page", "publish_doc", { docId, expectedVersion: 1, markdown: "# Sales\n\n128 orders" }));
    if (!answered("gap")) return void res.end(call("gap", "report_problem", { problem: "other", outcome: "partial", what: "The public page needs an approval" }));
    res.end(reply("result", RESULT));
  }).listen(0, "127.0.0.1");
  await once(gateway, "listening");

  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-continue-run", {
      ...stackEnv, ...t.posthog.env, WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${gateway.address().port}`, WAKA_MODEL: modelId,
      AI_GATEWAY_API_KEY: "test-gateway-key", WAKA_E2E_BASE_SANDBOX: "1", RESEND_API_KEY: "", WAKA_FLAG_RESUME_RUNS: "1",
    }, { cleanEnv: true });

    const [chat, task] = [randomUUID(), randomUUID()];
    const [member] = await t.query(`SELECT id FROM member WHERE "organizationId" = $1 AND "userId" = $2`, [team.id, ada.userId]);
    await t.query(`INSERT INTO chat (id, "organizationId", platform, "channelId", "threadRootId", "chatType") VALUES ($1, $2, 'web', $3, $4, 'p2p')`,
      [chat, team.id, `web:${member.id}:chat`, member.id]);
    await t.query(`INSERT INTO reminder (id, "organizationId", "createdByUserId", "chatId", title, instruction, kind, "everyMinutes", "localStart", "nextRunAt", "timeZone", status, visibility, "contextMode", "updatedAt")
      VALUES ($1, $2, $3, $4, 'Weekly sales report', $5, 'interval', 1440, date_trunc('minute', now() AT TIME ZONE 'UTC'), date_trunc('minute', now() AT TIME ZONE 'UTC'), 'UTC', 'active', 'personal', 'task', now())`,
    [task, team.id, ada.userId, chat, INSTRUCTION]);
    const tick = await fetch(web.url + "/eve/v1/dev/schedules/reminders", { method: "POST" });
    t.assert.equal(tick.status, 200, await tick.text());
    const detail = () => t.api(ada, `/api/orgs/${team.id}/reminders/${task}`);
    const run = await waitFor(async () => (await detail()).reminder.runs.find((item) => item.status === "delivered"), { timeout: LOAD, message: "the run to finish" });
    t.assert.equal(run.reason, "approval_required");

    // The message in chat links to the run, which says why it stopped.
    const page = await visitorPage(t, ada);
    const replies = page.locator(".is-assistant");
    await page.goto(web.url + "/chat", { timeout: LOAD });
    await replies.filter({ hasText: RESULT }).waitFor({ timeout: LOAD });
    const link = replies.filter({ hasText: RESULT }).getByRole("link", { name: "View this run" });
    t.assert.equal(new URL(await link.getAttribute("href"), web.url).pathname, `/reminders/${task}`);
    await t.screenshot(page, "message", { caption: "The result says that the creator can continue, and links to the run." });
    const runUrl = `/reminders/${task}?tab=runs&run=${run.id}`;
    await page.goto(web.url + runUrl, { timeout: LOAD });
    await page.getByText("Stopped because a step needed approval").first().waitFor({ timeout: LOAD });
    const button = page.getByRole("main").getByRole("link", { name: "Continue", exact: true }).or(page.getByRole("main").getByRole("button", { name: "Continue", exact: true }));
    await button.waitFor();
    await t.screenshot(page, "run", { caption: "The run says that a step needed approval and offers Continue." });

    // The other instance shares the database and has the flag off.
    const off = await t.page(ada);
    await off.goto(t.base + runUrl, { timeout: LOAD });
    await off.getByText("Stopped because a step needed approval").first().waitFor({ timeout: LOAD });
    t.assert.equal(await off.locator('a[href^="/chat?run="]').count(), 0, "no Continue while the flag is off");

    // An admin who did not create the task learns nothing about the run.
    const read = async (user, id) => {
      const res = await fetch(`${web.url}/api/orgs/${team.id}/runs/${id}`, { headers: { cookie: user.cookie }, signal: AbortSignal.timeout(LOAD) });
      return { status: res.status, body: await res.json() };
    };
    t.assert.deepEqual(await read(ada, run.id), { status: 200, body: { title: "Weekly sales report", continuedAt: null } });
    t.assert.deepEqual(await read(bob, run.id), await read(bob, "unknown"));
    const other = await t.page(bob);
    await other.goto(web.url + `/chat?run=${run.id}`, { timeout: LOAD });
    await other.getByText("This run can’t be continued.").waitFor({ timeout: LOAD });
    t.assert.equal(await other.getByText("Weekly sales report").count(), 0);

    await button.click();
    await page.getByText("Continue “Weekly sales report”.").waitFor({ timeout: LOAD });
    const input = page.getByRole("textbox", { name: "Message Waka" });
    await input.fill(ASK);
    await t.screenshot(page, "composer", { caption: "The next message continues the run." });
    await input.press("Enter");
    await replies.filter({ hasText: CONTINUED }).waitFor({ timeout: LOAD });
    t.assert.equal(await page.getByText("Continue “Weekly sales report”.").count(), 0, "the run is attached to one message");
    const sent = asked[0].filter((message) => message.role === "user").map((message) => message.content.map((part) => part.text ?? "").join("\n")).join("\n");
    t.assert.match(sent, /FINISHED: task__save_memory/);
    t.assert.match(sent, /NOT DONE, NEEDED APPROVAL: publish_doc/);
    t.assert.ok(sent.indexOf("NEEDED APPROVAL: publish_doc") < sent.indexOf(ASK), "the run comes before the message");

    // The background is not shown as something Ada wrote, and a second visit warns her.
    await page.goto(web.url + `/chat?run=${run.id}`, { timeout: LOAD });
    await page.getByText("You already continued this run on").waitFor({ timeout: LOAD });
    t.assert.equal(await page.getByText("NEEDED APPROVAL").count(), 0);
    await t.screenshot(page, "again", { caption: "Continuing the same run again shows a warning." });
    const event = await waitFor(() => t.posthog.events.find((item) => item.event === "waka_scheduled_run_continued"), { timeout: 30_000, message: "the product event" });
    t.assert.equal(event.properties.stop_reason, "approval");
    t.assert.equal(event.properties.repeated, false);
    t.assert.doesNotMatch(JSON.stringify(event), /sales|orders/i);
    console.log("continue event:", JSON.stringify({ stop_reason: event.properties.stop_reason, channel: event.properties.channel, repeated: event.properties.repeated }));
    for (const each of [page, off]) t.assert.deepEqual(each.errors, []);
  } finally {
    await web?.stop();
    gateway.closeAllConnections();
    await new Promise((resolve) => gateway.close(resolve));
  }
}, { timeout: 900_000 });
