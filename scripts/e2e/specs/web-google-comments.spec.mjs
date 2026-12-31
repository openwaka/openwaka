// A member writes to Waka in comments on a Google Doc: an answer, a change that needs approval, and a file shared outside.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

import { test, waitFor } from "../harness.mjs";

const modelId = "anthropic/claude-sonnet-5.5";
const sse = (part) => `data: ${JSON.stringify(part)}\n\n`;
const TOTAL = "Is this total right?", RENAME = "Rename this file to Q4 plan, final", BUDGET = "Rename this file to Budget 2027", PRICE = "What do we charge Contoso?";

test("a member asks Setall in comments on a Google Doc", async (t) => {
  const member = await t.user("Dana Reyes");
  const team = await t.team(member, "Northwind");
  const [{ id: memberId }] = await t.query(`SELECT id FROM member WHERE "organizationId" = $1 AND "userId" = $2`, [team.id, member.userId]);

  // Dana's Drive: one Doc with its comments.
  t.connector.addActions(["files.list", "comments.list", "permissions.list", "files.export"].map((name) => ({ name, operationType: "read" }))
    .concat(["replies.create", "replies.update", "files.update"].map((name) => ({ name, operationType: "write" })))
    .map(({ name, operationType }) => ({ actionId: "googledrive." + name, service: "googledrive", operationType, description: "Google Drive " + name,
      inputSchema: { type: "object", properties: { fileId: { type: "string" }, name: { type: "string" } }, additionalProperties: true } })));
  const { providerConfigId, connectedAccountId } = t.connector.seedAccount("googledrive", memberId);
  const budget = { id: "file-2", name: "Budget", mimeType: "application/vnd.google-apps.spreadsheet", webViewLink: "https://docs.google.com/spreadsheets/d/file-2/edit" };
  const file = { id: "file-1", name: "Q4 plan", mimeType: "application/vnd.google-apps.document", webViewLink: "https://docs.google.com/document/d/file-1/edit" };
  // The hosted connector answers null for what Google leaves out.
  const permissions = [{ type: "user", emailAddress: member.email, domain: null, displayName: null }], comments = [], budgetComments = [];
  const message = (content) => ({ id: randomUUID(), content, createdTime: new Date().toISOString(), author: { displayName: "Dana Reyes", me: true } });
  t.connector.outputs.set(connectedAccountId, (actionId, input) => {
    const found = [...comments, ...budgetComments].find((item) => item.id === input.commentId);
    switch (actionId) {
      case "googledrive.files.list": return { files: [file, budget] };
      case "googledrive.comments.list": return { nextPageToken: null, comments: input.fileId === budget.id ? budgetComments : comments };
      case "googledrive.permissions.list": return { nextPageToken: null, permissions };
      case "googledrive.files.update": return Object.assign(input.fileId === budget.id ? budget : file, { name: input.name });
      case "googledrive.replies.create": {
        const reply = message(input.content);
        found.replies.push(reply);
        return { id: reply.id };
      }
      case "googledrive.replies.update": return Object.assign(found.replies.find((item) => item.id === input.replyId), { content: input.content });
      default: return {};
    }
  });
  const accountId = randomUUID();
  await t.query(
    `INSERT INTO connection (id, "organizationId", provider, "accountLabel", status, "connectedByUserId", "connectedAccountId",
      "remoteProjectId", "providerConfigId", "remoteUserId", "ownerMemberId", "updatedAt")
     VALUES ($1, $2, 'googledrive', 'Work files', 'active', $3, $4, $5, $6, $7, $7, now())`,
    [accountId, team.id, member.userId, connectedAccountId, t.connector.env.OOMOL_PROJECT_ID, providerConfigId, memberId],
  );

  const prompts = [];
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
    const { prompt } = JSON.parse(Buffer.concat(chunks).toString());
    const said = JSON.stringify(prompt.filter((item) => item.role === "user"));
    prompts.push(said);
    const target = said.includes(RENAME) ? { fileId: "file-1", name: "Q4 plan, final" } : said.includes(BUDGET) ? { fileId: "file-2", name: "Budget 2027" } : null;
    const rename = target && prompt.at(-1).role === "user";
    const reply = said.includes(TOTAL) ? "Yes. The three regions add up to **€48,200**." : target ? `Done. The file is now called “${target.name}”.`
      : said.includes(PRICE) ? "Contoso pays €900 a month until June." : "Hello!";
    res.setHeader("content-type", "text/event-stream");
    res.end((rename
      ? [{ type: "tool-call", toolCallId: "rename-1", toolName: "integration_execute", input: JSON.stringify({ actionId: "googledrive.files.update",
          account: "Work files", scope: "personal", language: "en", input: target }) }]
      : [{ type: "text-start", id: "r" }, { type: "text-delta", id: "r", delta: reply }, { type: "text-end", id: "r" }]
    ).concat({
      type: "finish", finishReason: { unified: rename ? "tool-calls" : "stop" },
      usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } },
    }).map(sse).join(""));
  }).listen(0, "127.0.0.1");
  await once(gateway, "listening");
  const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
  const web = await t.stack.startWeb("web-google-comments", {
    ...stackEnv,
    WAKA_FLAG_GOOGLE_COMMENTS: team.id,
    WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${gateway.address().port}`,
    WAKA_MODEL: modelId,
    AI_GATEWAY_API_KEY: "test-gateway-key",
    AISA_API_KEY: "",
    WAKA_E2E_BASE_SANDBOX: "1",
  }, { cleanEnv: true });
  const poll = async () => {
    await t.query(`UPDATE chat_state_cache SET expires_at = now() - interval '1 second' WHERE key_prefix = 'google-comments-poll'`);
    const tick = await fetch(web.url + "/eve/v1/dev/schedules/google-comments", { method: "POST" });
    t.assert.equal(tick.status, 200, await tick.text());
  };
  /** Dana comments on the file. Returns the text of Waka's reply under it. */
  const ask = async (text, on = comments) => {
    const thread = { ...message("@waka " + text), replies: [] };
    on.push(thread);
    await poll();
    return (expected) => waitFor(() => thread.replies.length === 1 && expected.test(thread.replies[0].content), { timeout: 90_000, message: `reply ${expected}, got ${JSON.stringify(thread.replies.map((item) => item.content))}` });
  };
  try {
    // Compile the pages first, so no step waits for it.
    const token = "0".repeat(64);
    await Promise.all(["/chat", "/comment-reply/" + token, "/api/comment-reply/" + token].map((path) => fetch(web.url + path)));
    const page = await t.page(member, { viewport: { width: 1280, height: 860 } });
    await page.goto(`${web.url}/connector/googledrive/${accountId}`);
    const settings = page.getByRole("tab", { name: "Settings" }), retry = page.getByRole("button", { name: "Retry" });
    // The first load also compiles the API routes.
    await waitFor(async () => {
      if (await retry.isVisible()) await retry.click();
      return settings.isVisible();
    }, { timeout: 150_000, interval: 1_000 });
    await settings.click();
    const toggle = page.getByRole("switch", { name: "Answer me in file comments" });
    await toggle.waitFor({ timeout: 60_000 });
    t.assert.equal(await toggle.isChecked(), false);
    await toggle.click();
    await waitFor(() => toggle.isChecked(), { timeout: 30_000 });
    await t.screenshot(page, "switch", { caption: "The owner of a Google Drive account turns on answers in file comments. It is off by default." });
    await page.reload();
    await settings.click();
    await waitFor(() => toggle.isChecked(), { timeout: 30_000 });
    // Requests count from the moment the switch was turned on.
    const replied = await ask(TOTAL);
    await replied(/^Setall: Yes\. The three regions add up to €48,200\.$/);
    t.assert.ok(prompts.some((text) => text.includes(TOTAL)));
    await poll();
    t.assert.equal(comments[0].replies.length, 1, "a request is answered once");

    const changed = await ask(RENAME);
    await changed(/^Setall: I need your approval/);
    const rebudgeted = await ask(BUDGET, budgetComments);
    await rebudgeted(/^Setall: I need your approval/);
    t.assert.deepEqual([file.name, budget.name], ["Q4 plan", "Budget"], "nothing changes before the approval");
    await page.goto(web.url + "/chat");
    const replies = page.locator(".is-assistant");
    const card = (name) => replies.filter({ hasText: `Comment in “${name}”` });
    const approve = (name) => card(name).getByRole("button", { name: "Approve", exact: true });
    for (const name of ["Q4 plan", "Budget"]) await approve(name).waitFor({ timeout: 60_000 });
    await t.screenshot(page, "approval", { caption: "Comments in two files asked for a change. Each comment says an approval is needed, and each card waits in web chat under its file’s name." });
    // Typing is a message to Waka in this chat. It answers no card and closes none.
    await page.getByRole("textbox").fill("Approve");
    await page.keyboard.press("Enter");
    await replies.filter({ hasText: "Hello!" }).waitFor({ timeout: 90_000 });
    for (const name of ["Q4 plan", "Budget"]) await waitFor(() => approve(name).isEnabled(), { timeout: 30_000 });
    await page.reload();
    for (const name of ["Q4 plan", "Budget"]) await approve(name).waitFor({ timeout: 60_000 });
    t.assert.deepEqual([file.name, budget.name], ["Q4 plan", "Budget"]);
    await t.screenshot(page, "approval-later", { caption: "Both cards still wait after another message in the chat." });
    await approve("Q4 plan").click();
    await changed(/^Setall: Done\. The file is now called/);
    t.assert.deepEqual([file.name, budget.name], ["Q4 plan, final", "Budget"], "a click answers its own card only");
    await replies.filter({ hasText: "now called “Q4 plan, final”" }).waitFor({ timeout: 60_000 });
    await card("Q4 plan").getByText("Approved").waitFor({ timeout: 30_000 });
    await waitFor(() => approve("Budget").isEnabled(), { timeout: 30_000 });
    await t.screenshot(page, "approved", { caption: "After the click Setall renames that file and puts the result in the comment and in web chat. The other card still waits." });
    await approve("Budget").click();
    await rebudgeted(/^Setall: Done\. The file is now called “Budget 2027”/);
    await replies.filter({ hasText: "now called “Budget 2027”" }).waitFor({ timeout: 60_000 });
    t.assert.equal(budget.name, "Budget 2027");
    t.assert.equal(t.connector.executions.filter((call) => call.actionId === "googledrive.files.update").length, 2);

    permissions.push({ type: "anyone", emailAddress: null, domain: null, displayName: null });
    const priced = await ask(PRICE);
    await priced(/^Setall: I sent you the answer in web chat/);
    await page.reload();
    await replies.filter({ hasText: "now called “Budget 2027”" }).waitFor({ timeout: 60_000 });
    const link = page.getByRole("link", { name: "Review and post" });
    await link.waitFor({ timeout: 60_000 });
    await t.screenshot(page, "private-answer", { caption: "Anyone with the link can open this file, so the answer goes to web chat first." });
    const href = await link.getAttribute("href");
    await page.goto(href);
    await page.getByRole("heading", { name: "Post this answer in “Q4 plan, final”?" }).waitFor({ timeout: 60_000 });
    await t.screenshot(page, "review", { caption: "Dana reviews the exact text before it goes into the file." });
    const phone = await t.page(member, { viewport: { width: 375, height: 812 } });
    await phone.goto(href);
    await phone.getByRole("button", { name: "Post", exact: true }).waitFor({ timeout: 60_000 });
    t.assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await t.screenshot(phone, "review-phone", { caption: "The same page on a phone." });
    await page.getByRole("button", { name: "Post", exact: true }).click();
    await page.getByText("Posted in the comments").waitFor({ timeout: 30_000 });
    await priced(/^Setall: Contoso pays €900 a month until June\.$/);
    await t.screenshot(page, "posted", { caption: "The answer replaces Setall’s note in the comment." });
    await phone.getByRole("button", { name: "Post", exact: true }).click();
    await phone.getByRole("heading").filter({ hasNotText: "Post this answer" }).waitFor({ timeout: 30_000 });
    t.assert.equal(t.connector.executions.filter((call) => String(call.input.content).includes("Contoso pays")).length, 1, "the link works once");
    // What reached the local collector: one switch, one event per request and one decision, without file or comment text.
    const events = () => t.posthog.events.filter((item) => item.event.startsWith("waka_comment_") && item.properties.org_id === team.id);
    await waitFor(() => events().length >= 6, { timeout: 30_000 });
    const seen = events().map(({ event, properties }) => [event, properties.enabled ?? properties.decision ?? properties.audience, properties.outcome]);
    t.assert.deepEqual(seen.sort(), [
      ["waka_comment_draft_decided", "posted", "ok"],
      ["waka_comment_request_finished", "external", "sent_private"],
      ["waka_comment_request_finished", "private", "answered"],
      ["waka_comment_request_finished", "private", "answered"],
      ["waka_comment_request_finished", "private", "answered"],
      ["waka_comment_requests_changed", true, undefined],
    ]);
    t.assert.doesNotMatch(JSON.stringify(events()), /Q4 plan|Contoso|total|file-1/);
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web.stop();
    await new Promise((resolve) => gateway.close(resolve));
  }
}, { timeout: 540_000 });
