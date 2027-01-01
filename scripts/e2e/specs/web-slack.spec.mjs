import { workspaceFileCall } from "../workspace-file.mjs";
import { createHmac, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

import { copy } from "../copy.mjs";
import { startFakeSlack } from "../fake-slack.mjs";
import { seedDocPdf, test, waitFor } from "../harness.mjs";

const eveSlack = createRequire(new URL("../../../apps/web/package.json", import.meta.url)).resolve("eve/channels/slack");
const { answerFromSlackAction } = await import(pathToFileURL(eveSlack).href);

const teamId = "TLOCAL";
const appId = "ALOCAL";
const botId = "UBOT";
const memberId = "UMEMBER";
const outsiderId = "UOUTSIDER";
// A workspace guest: their thread messages are cached for context but never start a turn.
const visitorId = "UVISITOR";
const token = "xoxb-test-slack";
const modelId = "anthropic/claude-sonnet-5.6";
const channel = "CLOCAL";
const dm = "DLOCAL";
// Slack timestamps an hour old: recent enough that the threads Waka posts in stay followed (7 days).
const slackBase = Math.floor(Date.now() / 1_000) - 3_600;
const rootTs = `${slackBase}.000100`;

function findApproval(value) {
  if (!value || typeof value !== "object") return;
  if (value.action_id?.startsWith("eve_input:") && value.value === "approve") return value;
  for (const child of Object.values(value)) {
    const match = findApproval(child);
    if (match) return match;
  }
}

async function slackStatus(t, base, path, user) {
  const response = await fetch(base + path, { headers: { cookie: user.cookie } });
  t.assert.equal(response.status, 200);
  return response.json();
}

test("Slack gives installation links only to admins on a configured deployment", async (t) => {
  const admin = await t.user("Slack admin");
  const team = await t.team(admin, "Slack setup");
  const member = await t.member(admin, team, "Slack member");
  const path = `/api/orgs/${team.id}/channels/slack`;
  const disconnected = { allowTeamAccountsInChannels: true, externalPermissionsEnabled: true, allowExternalChannels: true, defaultAllowExternalPrompt: false, replyWithoutMention: true, connected: false, workspaceName: null, connectedAt: null, createdBy: null, openUrl: null };
  t.assert.deepEqual(await t.api(admin, path), { ...disconnected, configured: false, canManage: true, installUrl: null });
  t.assert.deepEqual(await t.api(member, path), { ...disconnected, configured: false, canManage: false, installUrl: null });

  const page = await t.page(admin);
  await page.goto("/channels");
  const card = page.getByRole("region", { name: "Not set up" }).getByRole("region", { name: "Slack" });
  const guide = new URL(await card.getByRole("link", { name: "Setup guide" }).getAttribute("href"));
  t.assert.ok(guide.pathname.endsWith("/docs/deploy/self-host-on-vercel.md"));
  t.assert.equal(guide.hash, "#slack");
  const deployGuide = await readFile(new URL("../../../docs/deploy/self-host-on-vercel.md", import.meta.url), "utf8");
  t.assert.match(deployGuide, /^## Slack$/m);

  const fake = await startFakeSlack();
  let web;
  try {
    web = await t.stack.startWeb("slack-status", fake.env);
    t.assert.deepEqual(await slackStatus(t, web.url, path, admin), {
      ...disconnected, configured: true, canManage: true, installUrl: path + "/install",
    });
    t.assert.deepEqual(await slackStatus(t, web.url, path, member), {
      ...disconnected, configured: true, canManage: false, installUrl: null,
    });
  } finally {
    await web?.stop();
    await fake.close();
  }
}, { timeout: 180_000 });

test("Slack authorizes signed mentions, bills the team, admits workspace senders, and delivers an approved reminder in the same thread", async (t) => {
  const admin = await t.user("Slack runtime admin");
  const team = await t.team(admin, "Slack runtime");
  const user = await t.member(admin, team, "Slack runtime member");
  const doc = await seedDocPdf(t, team.id, user.userId, "Slack report");
  const shared = "CSHARED";
  const uploads = [];
  const outbound = [];
  const modelRequests = [];
  const reactions = [];
  const senderLookups = [];
  const profiles = {
    [memberId]: { display_name: "Amber", real_name: "Amber Member", email: user.email },
    [outsiderId]: { display_name: "Blue", real_name: "New Slack Teammate", email: "outsider@example.test" },
    [visitorId]: { display_name: "Gold", real_name: "Gold Guest", email: "guest@example.test" },
  };
  const repliesCalls = [];
  const historyLimits = [];
  const unexpected = [];
  const threadHistory = [];
  const followTurns = [];
  const workspaceUrl = "https://e2e-team.slack.com/";
  let historyError;
  // Waka's posts sort right after the newest inbound message, as in Slack, so a reply never precedes what it answers.
  let latestTs = 0;
  const toTs = (micros) => `${Math.floor(micros / 1_000_000)}.${String(micros % 1_000_000).padStart(6, "0")}`;
  const seen = (ts) => { latestTs = Math.max(latestTs, Math.round(Number(ts) * 1_000_000)); };
  let replyAttempts = 0;
  let rejectReplies = false;
  async function handleRequest(req, res) {
    if (req.url === "/favicon.ico") return res.writeHead(204).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    const json = (value) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (req.url === "/v1/models/catalog") {
      return json({
        models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.6", contextWindowTokens: 200_000 }] }],
        providerAliases: {},
      });
    }
    if (req.url?.endsWith("/language-model")) {
      const input = JSON.parse(body);
      const prompt = JSON.stringify(input.prompt);
      modelRequests.push(prompt);
      // A reply without a mention in a thread Waka follows: the fake says nothing (no_reply).
      const latest = JSON.stringify(input.prompt.filter((message) => message.role === "user").at(-1));
      if (latest.includes("<guidance>") && !latest.includes("[Scheduled task")) {
        followTurns.push(latest);
        const quiet = [{ type: "tool-call", toolCallId: `quiet-${followTurns.length}`, toolName: "no_reply", input: "{}" }, {
          type: "finish", finishReason: { unified: "tool-calls" }, providerMetadata: { gateway: { cost: "0.000080" } },
          usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } },
        }];
        return res.writeHead(200, { "content-type": "text/event-stream" }).end(quiet.map((part) => `data: ${JSON.stringify(part)}\n\n`).join(""));
      }
      const trigger = prompt.includes("[Scheduled task");
      // Only the current request can force a tool. Shared history includes other members' test markers.
      const request = latest.split("<slack_message>").at(-1);
      const reminder = request.includes("#e2e schedule") && !prompt.includes("schedule-test") && !trigger;
      const reply = trigger ? "Slack reminder delivered."
        : prompt.includes("schedule-test") ? "Slack reminder saved."
          : prompt.includes("First Slack DM") ? "Welcome from Setall." : "Hello from Setall.";
      const exportPdf = request.includes("#e2e export PDF") && !prompt.includes("slack-pdf-call");
      const publish = request.includes("#e2e new Slack Doc") && !prompt.includes("slack-doc-call");
      const file = request.includes("#e2e workspace file") && workspaceFileCall(prompt);
      const parts = file ? [file] : publish ? [{
        type: "tool-call", toolCallId: "slack-doc-call", toolName: "publish_doc",
        input: JSON.stringify({ title: "Project report", markdown: "# Findings" }),
      }] : exportPdf ? [{
        type: "tool-call", toolCallId: "slack-pdf-call", toolName: "export_doc_pdf", input: JSON.stringify({ doc: doc.id }),
      }] : reminder ? [{
        type: "tool-call",
        toolCallId: "schedule-test",
        toolName: "schedule_task",
        input: JSON.stringify({ kind: "interval", everyMinutes: 30, visibility: "org", title: "Slack reminder", instruction: "Send the Slack reminder.", aisaBudgetUsd: 1 }),
      }] : [
        { type: "text-start", id: "reply" },
        { type: "text-delta", id: "reply", delta: reply },
        { type: "text-end", id: "reply" },
      ];
      parts.push({
        type: "finish",
        finishReason: { unified: file || reminder || exportPdf || publish ? "tool-calls" : "stop" },
        providerMetadata: { gateway: { cost: "0.000080" } },
        usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } },
      });
      return res.writeHead(200, { "content-type": "text/event-stream" }).end(parts.map((part) => `data: ${JSON.stringify(part)}\n\n`).join(""));
    }
    const url = new URL(req.url, "http://localhost");
    const operation = url.pathname.slice("/api/".length);
    const fields = req.headers["content-type"]?.includes("application/json") ? JSON.parse(body) : Object.fromEntries(new URLSearchParams(body));
    if (operation !== "upload-pdf" && req.headers.authorization !== `Bearer ${token}`) {
      unexpected.push({ operation, unauthorized: true });
      return json({ ok: false, error: "invalid_auth" });
    }
    if (operation === "conversations.list") {
      return json({ ok: true, channels: [
        { id: channel, name: "internal", is_member: true, is_private: false, is_shared: false },
        { id: shared, name: "partners", is_member: true, is_private: false, is_shared: true, is_ext_shared: true },
      ] });
    }
    // The address of the workspace, for the links to the messages in a thread's history.
    if (operation === "auth.test") return json({ ok: true, team_id: teamId, url: workspaceUrl });
    if (operation === "reactions.add" || operation === "reactions.remove") {
      reactions.push([operation, fields.channel, fields.timestamp, fields.name]);
      return json({ ok: true });
    }
    if (operation === "files.getUploadURLExternal") {
      uploads.push({ filename: fields.filename });
      return json({ ok: true, upload_url: `${origin}/api/upload-pdf`, file_id: "F_PDF" });
    }
    if (operation === "upload-pdf") {
      uploads.push({ body });
      return json({ ok: true });
    }
    if (operation === "files.completeUploadExternal") {
      uploads.push(fields);
      return json({ ok: true, files: [{ id: "F_PDF" }] });
    }
    if (operation === "users.info") {
      senderLookups.push(fields.user);
      if (fields.user === "UUNAVAILABLE") return json({ ok: false, error: "user_not_found" });
      return json({ ok: true, user: {
        id: fields.user, team_id: teamId, is_restricted: fields.user === visitorId, is_bot: fields.user === botId,
        profile: profiles[fields.user],
      } });
    }
    if (operation === "users.lookupByEmail") {
      // Scheduled delivery rechecks the recipient by email.
      return json(fields.email === user.email
        ? { ok: true, user: { id: memberId, team_id: teamId, is_restricted: false, profile: { email: user.email } } }
        : { ok: false, error: "users_not_found" });
    }
    if (operation === "conversations.members") return json({ ok: true, members: [memberId] });
    if (operation === "users.list") return json({ ok: true, members: [{ id: memberId, team_id: teamId, is_restricted: false }] });
    if (operation === "conversations.info") {
      if (fields.channel === "CUNKNOWN") return json({ ok: false, error: "missing_scope" });
      return json({ ok: true, channel: { id: fields.channel, name: fields.channel === shared ? "partners" : undefined,
        is_im: fields.channel === dm, user: outsiderId, is_shared: fields.channel === shared, is_private: false, is_channel: fields.channel !== dm, is_member: fields.channel !== dm } });
    }
    if (operation === "conversations.replies" && [shared, "CUNKNOWN"].includes(fields.channel)) {
      return json({ ok: true, messages: [
        { type: "message", user: outsiderId, ts: fields.ts, text: "Earlier note" },
        { type: "message", user: "UUNAVAILABLE", ts: `${slackBase + 33}.000200`, thread_ts: fields.ts, text: "Another note" },
      ], has_more: false });
    }
    if (operation === "conversations.replies" && fields.channel === channel) {
      repliesCalls.push(fields.ts);
      if (historyError === "ratelimited") {
        return res.writeHead(429, { "retry-after": "0" }).end(JSON.stringify({ ok: false, error: historyError }));
      }
      if (historyError) return json({ ok: false, error: historyError });
      return json({ ok: true, messages: fields.ts === rootTs ? threadHistory : [], has_more: false });
    }
    if (operation === "conversations.history") historyLimits.push(Number(fields.limit));
    if (operation === "conversations.history" || operation === "conversations.replies") {
      return json({ ok: true, messages: [{ type: "message", ts: fields.ts ?? fields.latest ?? rootTs, text: "Slack test" }], has_more: false });
    }
    if (operation === "chat.getPermalink") {
      return json({ ok: true, permalink: `https://slack.example.test/archives/${fields.channel}/p${fields.message_ts?.replace(".", "")}` });
    }
    if (["assistant.threads.setStatus", "agents.sessions.setStatus", "agents.sessions.rename"].includes(operation)) return json({ ok: true });
    if (operation === "chat.delete") return json({ ok: true });
    if (["chat.postMessage", "chat.postEphemeral", "chat.update", "chat.startStream", "chat.appendStream", "chat.stopStream"].includes(operation)) {
      if (operation === "chat.postMessage" && fields.markdown_text === "Hello from Setall." &&
          (++replyAttempts === 1 || rejectReplies)) {
        return res.writeHead(429, { "content-type": "application/json", "retry-after": "0" })
          .end(JSON.stringify({ ok: false, error: "ratelimited" }));
      }
      const ts = fields.ts ?? toTs(++latestTs);
      outbound.push({ operation, ...fields, ts });
      return json({ ok: true, ts, message_ts: ts, channel: fields.channel === memberId ? dm : fields.channel, message: { ...fields, ts } });
    }
    unexpected.push({ operation });
    return json({ ok: false, error: "unknown_method" });
  }
  const fake = await startFakeSlack({ teamId, appId, botUserId: botId, botToken: token, handleRequest });
  const { WAKA_E2E_SLACK_ORIGIN: origin, SLACK_SIGNING_SECRET: secret } = fake.env;
  let eve;
  let web;
  try {
    const env = {
      ...fake.env, SLACK_API_URL: origin + "/api/", WAKA_E2E_GATEWAY_ORIGIN: origin,
      WAKA_FLAG_SLACK_EXTERNAL_UX: team.id,
      WAKA_MODEL_FAST_CONTEXT_TOKENS: "200000",
      WAKA_MODEL: modelId, WAKA_BILLING: "1", WAKA_CREDIT_MARKUP: "1.25",
      AI_GATEWAY_API_KEY: "test-gateway-key",
      WAKA_E2E_BASE_SANDBOX: "1",
      WHATSAPP_ACCESS_TOKEN: "",
    };
    eve = await t.stack.startEve("slack", env);
    web = await t.stack.startWeb("slack-configured", { ...env, EVE_BASE_URL: eve.url });
    const path = `/api/orgs/${team.id}/channels/slack`;
    const status = (person) => slackStatus(t, web.url, path, person);
    const bots = await t.page(admin);
    await bots.goto(web.url + "/channels");
    const slackCard = bots.getByRole("region", { name: "Team chat apps" }).getByRole("region", { name: "Slack" });
    await slackCard.getByRole("link", { name: "Add to Slack", exact: true }).click({ timeout: 60_000 });
    await bots.waitForURL(url => url.origin === origin && url.pathname === "/oauth/v2/authorize");
    const callback = bots.waitForResponse(response => response.url().startsWith(web.url + "/api/slack/oauth/callback?"));
    await bots.getByRole("link", { name: "Allow", exact: true }).click();
    const approved = await callback;
    t.assert.equal(approved.status(), 302);
    t.assert.equal(await approved.headerValue("location"), web.url + "/channels?slack=connected");
    await bots.getByRole("button", { name: "Skip for now" }).click();
    await bots.getByRole("status").filter({ hasText: "Slack is connected." }).waitFor();
    await slackCard.getByText("Connected to E2E Slack", { exact: true }).waitFor();
    const expectedOpenUrl = `https://slack.com/app_redirect?app=${appId}&team=${teamId}`;
    t.assert.equal(await slackCard.getByRole("link", { name: "Open chat", exact: true }).getAttribute("href"), expectedOpenUrl);

    const connected = await status(admin);
    t.assert.deepEqual(connected, {
      allowTeamAccountsInChannels: true, externalPermissionsEnabled: true, allowExternalChannels: true, defaultAllowExternalPrompt: false, replyWithoutMention: true,
      configured: true, connected: true, workspaceName: "E2E Slack",
      connectedAt: connected.connectedAt, createdBy: admin.name, canManage: true, installUrl: path + "/install", openUrl: expectedOpenUrl,
    });
    t.assert.ok(Date.parse(connected.connectedAt));
    await slackCard.getByRole("link", { name: "Manage", exact: true }).click();
    await bots.getByRole("tab", { name: /^All \(/ }).waitFor({ timeout: 60_000 });
    t.assert.equal(await bots.getByRole("switch", { name: "Team accounts in Slack channels" }).count(), 0);
    t.assert.deepEqual(await status(user), { ...connected, createdBy: null, canManage: false, installUrl: null });
    await bots.goto(web.url + "/channels");
    t.assert.deepEqual(fake.operations, ["/api/oauth.v2.access"]);
    const signedPost = async (body, contentType = "application/json") => {
      const timestamp = String(Math.floor(Date.now() / 1_000));
      const signature = "v0=" + createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex");
      const result = await fetch(web.url + "/eve/v1/slack", {
        method: "POST",
        body,
        headers: { "content-type": contentType, "x-slack-request-timestamp": timestamp, "x-slack-signature": signature },
      });
      const text = await result.text();
      t.assert.equal(result.status, 200, text);
      return text;
    };
    const challenge = JSON.stringify({ type: "url_verification", challenge: "verify-slack-url" });
    const unsigned = await fetch(web.url + "/eve/v1/slack", {
      method: "POST", headers: { "content-type": "application/json" }, body: challenge,
    });
    t.assert.equal(unsigned.status, 401);
    t.assert.equal(await signedPost(challenge), "verify-slack-url");

    const receive = (event) => (event.ts && seen(event.ts), signedPost(JSON.stringify({
      type: "event_callback", team_id: teamId, event_id: randomUUID(), api_app_id: appId,
      authorizations: [{ team_id: teamId, user_id: botId, is_bot: true }], event,
    })));
    const mention = (user, text, ts, threadTs) => receive({
      type: "app_mention", user, text: `<@${botId}> ${text}`, ts, channel, ...threadTs && { thread_ts: threadTs },
    });
    const find = (text) => outbound.find((message) => JSON.stringify(message).includes(text));
    const waitForReply = (text) => waitFor(() => find(text), { timeout: 50_000, message: text });

    // Verified internal channels share one session per thread across members.
    await mention(memberId, "/aisa Hello", rootTs);
    const reply = await waitForReply("Hello from Setall.");
    t.assert.equal(replyAttempts, 2);
    t.assert.equal(reply.channel, channel);
    t.assert.equal(reply.thread_ts, rootTs);
    await waitFor(async () => {
      const [grant] = await t.query('SELECT "remainingMicros" FROM credit_grant WHERE "organizationId" = $1 AND source = $2', [team.id, "starter"]);
      return grant?.remainingMicros === String(2_500_000 - 100);
    }, { message: "the first Slack reply to deduct the member team's credit" });
    const [chat] = await t.query('SELECT platform, "channelId" FROM chat WHERE "organizationId" = $1 AND platform = $2', [team.id, "slack"]);
    t.assert.deepEqual(chat, { platform: "slack", channelId: `${channel}:${rootTs}` });

    const userTexts = prompt => prompt.filter(message => message.role === "user").flatMap(message => message.content)
      .filter(part => part.type === "text").map(part => part.text);
    const sender = (id) =>
      `<sender>\ntype: user\nid: ${id}\ndisplay_name: ${profiles[id].display_name}\nreal_name: ${profiles[id].real_name}\n</sender>`;
    const slackContent = userTexts(JSON.parse(modelRequests[0])).at(-1);
    t.assert.ok(slackContent.includes(sender(memberId)));
    // Email addresses stay out of what the model reads.
    for (const { email } of Object.values(profiles)) t.assert.ok(!modelRequests[0].includes(email));
    t.assert.ok(slackContent.includes('First load the "aisa" skill with eve__skill'));
    t.assert.ok(slackContent.includes("\n\nHello\n</content>"));

    t.assert.deepEqual(await t.query('SELECT id FROM "user" WHERE email = $1', ["outsider@example.test"]), []);
    await receive({ type: "message", channel: dm, channel_type: "im", user: outsiderId, text: "First Slack DM", ts: `${slackBase}.000200` });
    const welcome = await waitForReply("Welcome from Setall.");
    t.assert.equal(welcome.channel, dm);
    t.assert.equal(modelRequests.length, 2);
    t.assert.ok(userTexts(JSON.parse(modelRequests[1])).at(-1).includes(sender(outsiderId)));
    const autoMembers = () => t.query(
      `SELECT m.id, m.role, u.name, u.email, u."emailVerified" FROM member m JOIN "user" u ON u.id = m."userId"
       WHERE m."organizationId" = $1 AND u.email LIKE '%@slack.invalid'`, [team.id],
    );
    const [autoMember] = await autoMembers();
    t.assert.ok(autoMember);
    t.assert.equal(autoMember.role, "member");
    t.assert.equal(autoMember.name, "New Slack Teammate");
    t.assert.equal(autoMember.emailVerified, false);
    await waitFor(async () => {
      const [grant] = await t.query('SELECT "remainingMicros" FROM credit_grant WHERE "organizationId" = $1 AND source = $2', [team.id, "starter"]);
      return grant?.remainingMicros === String(2_500_000 - 200);
    }, { message: "the auto-member's reply to deduct the connected team's credit" });

    await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', ["zh", user.userId]);
    rejectReplies = true;
    const failedThread = `${slackBase}.000250`;
    await mention(memberId, "Other thread: indigo", failedThread);
    const notice = "抱歉，我的回复未能送达。请再问一次。";
    const failed = await waitForReply(notice);
    t.assert.equal(failed.thread_ts, failedThread);
    t.assert.equal(replyAttempts, 4);
    t.assert.deepEqual(historyLimits, [15], "two unlisted mentions in one minute share a single channel history read");
    t.assert.ok(modelRequests.at(-1).includes("<slack_channel_context>") && !modelRequests.at(-1).includes("channel-context-unavailable"),
      "second unlisted mention within one minute serves the hydrated 24-hour channel cache instead of reporting context unavailable");
    t.assert.deepEqual(outbound.filter((message) => message.thread_ts === failedThread).map((message) => message.text), [notice]);
    rejectReplies = false;
    await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', ["en", user.userId]);

    await mention(memberId, "#e2e export PDF", `${slackBase}.000260`, rootTs);
    // The upload starts once the sandbox is ready, which can take over 30 seconds on a cold machine; wait for all three steps.
    await waitFor(() => uploads.length === 3, { timeout: 120_000, message: "Slack's three PDF upload steps" });
    t.assert.equal(uploads[0].filename, "Slack report-v1.pdf");
    t.assert.equal(uploads[1].body, doc.bytes);
    t.assert.equal(uploads[2].channel_id, channel);
    t.assert.equal(uploads[2].thread_ts, rootTs);

    await mention(memberId, "#e2e workspace file", `${slackBase}.000270`, rootTs);
    await waitFor(() => uploads.length === 6, { timeout: 120_000, message: "Slack workspace file upload" });
    t.assert.equal(uploads[3].filename, "vendas.csv");
    t.assert.match(uploads[4].body, /produto,total\ncafé,12/);
    t.assert.equal(uploads[5].channel_id, channel);
    t.assert.equal(uploads[5].thread_ts, rootTs);

    await mention(memberId, "#e2e schedule", `${slackBase}.000300`, rootTs);
    const card = await waitFor(() => outbound.find((message) => JSON.stringify(message).includes("eve_input:")), { timeout: 50_000, message: "Slack approval card" });
    t.assert.deepEqual(await t.query('SELECT id FROM reminder WHERE "organizationId" = $1 AND title = $2',
      [team.id, "Slack reminder"]), []);
    const button = findApproval(typeof card.blocks === "string" ? JSON.parse(card.blocks) : card.blocks);
    t.assert.ok(button);
    await signedPost(new URLSearchParams({ payload: JSON.stringify({
      type: "block_actions",
      api_app_id: appId,
      user: { id: memberId },
      team: { id: teamId },
      channel: { id: channel },
      container: { type: "message", channel_id: channel, message_ts: card.ts, thread_ts: rootTs },
      message: { ts: card.ts, thread_ts: rootTs },
      actions: [{ action_id: button.action_id, value: button.value, type: "button", action_ts: `${slackBase}.000310` }],
    }) }).toString(), "application/x-www-form-urlencoded");
    // The fake model's closing text is not proof the tool finished; wait for the saved task itself.
    const reminder = await waitFor(async () => (await t.query('SELECT id, "chatId" FROM reminder WHERE "organizationId" = $1 AND title = $2',
      [team.id, "Slack reminder"]))[0], { timeout: 60_000, message: "the approved reminder to be saved" });
    t.assert.ok(reminder?.chatId);
    await t.stack.db.query(
      `UPDATE reminder SET "nextRunAt" = date_trunc('minute', now()), "localStart" = date_trunc('minute', now()) WHERE id = $1`,
      [reminder.id],
    );
    const tick = await fetch(eve.url + "/eve/v1/dev/schedules/reminders", { method: "POST" });
    t.assert.equal(tick.status, 200);
    t.assert.equal((await tick.json()).sessionIds.length, 1);
    const scheduled = await waitForReply("Slack reminder delivered.");
    t.assert.equal(scheduled.channel, channel);
    t.assert.equal(scheduled.thread_ts, rootTs);
    await waitFor(async () => {
      const [run] = await t.query(
        `SELECT m.status FROM reminder_occurrence o JOIN message m ON m."turnId" = o."messageId"
         WHERE o."reminderId" = $1 AND m.role = 'assistant'`, [reminder.id],
      );
      return run?.status === "done";
    }, { message: "the scheduled Slack reply to be recorded as done" });

    // In the shared internal thread session, a second member continues with prior turns and cached guest context,
    // without leaking other threads. Real-time inbound/outbound messages populate the local thread cache so rapid
    // follow-ups need zero conversations.replies calls even if Slack rate-limits history reads.
    const sharedNote = "Use the amber workbook";
    // The thread is followed (Waka replied there), but a guest's unmentioned message starts no turn.
    const beforeGuest = modelRequests.length;
    await receive({ type: "message", channel, user: visitorId, text: sharedNote, ts: `${slackBase}.000320`, thread_ts: rootTs });
    historyError = "ratelimited";
    const askAsSecondMember = async (text, ts, threadTs = rootTs) => {
      const before = modelRequests.length;
      await mention(outsiderId, text, ts, threadTs);
      const request = await waitFor(() => modelRequests.slice(before).find(prompt => prompt.includes(text)),
        { message: "the second member's model input" });
      return JSON.parse(request);
    };
    const firstQuestion = "Which workbook did Gold suggest?";
    const first = await askAsSecondMember(firstQuestion, `${slackBase}.000330`);
    const history = userTexts(first);
    t.assert.ok(history.some(text => text.includes(sharedNote) && text.includes(sender(visitorId))));
    t.assert.ok(history.slice(0, -1).some(text => text.includes(sender(memberId))));
    t.assert.ok(history.at(-1).includes(sender(outsiderId)));
    t.assert.ok(!modelRequests.slice(beforeGuest).some((prompt) => JSON.stringify(JSON.parse(prompt).filter((message) => message.role === "user").at(-1)).includes("<guidance>")),
      "a guest's unmentioned message starts no turn");
    t.assert.ok(first.some(message => message.role === "assistant" && JSON.stringify(message.content).includes("Hello from Setall.")));
    t.assert.ok(modelRequests.some(prompt => JSON.parse(prompt).some(message => message.role === "tool"
      && JSON.stringify(message.content).includes(doc.id))));
    t.assert.ok(!JSON.stringify(first).includes("Other thread: indigo"), "other threads stay isolated");
    const deadline = "Deadline is Thursday";
    await receive({ type: "message", channel, user: visitorId, text: deadline, ts: `${slackBase}.000340`, thread_ts: rootTs });
    const followUp = await askAsSecondMember("What is the deadline?", `${slackBase}.000350`);
    const [context, current] = userTexts(followUp).at(-1).split("</slack_thread_context>");
    t.assert.ok(context.includes("<slack_thread_context>") && context.includes(deadline) && context.includes(sender(visitorId)));
    t.assert.ok(current.includes(sender(outsiderId)));
    t.assert.ok(!repliesCalls.includes(rootTs), `expected zero conversations.replies calls for cached rootTs, got ${JSON.stringify(repliesCalls)}`);
    // Uncached pre-existing threads degrade cleanly when Slack denies or rate-limits history reads.
    for (const [error, uncachedRoot, ts] of [
      ["missing_scope", `${slackBase}.000355`, `${slackBase}.000360`],
      ["ratelimited", `${slackBase}.000365`, `${slackBase}.000370`],
    ]) {
      historyError = error;
      const question = `Can you receive this message during ${error}?`;
      const degraded = await askAsSecondMember(question, ts, uncachedRoot);
      const lastUser = JSON.stringify(degraded.filter(message => message.role === "user").at(-1));
      t.assert.ok(lastUser.includes(question));
      t.assert.ok(!lastUser.includes("<slack_thread_context>"));
    }
    historyError = undefined;
    await t.query('UPDATE credit_grant SET "remainingMicros" = 0 WHERE "organizationId" = $1', [team.id]);
    const beforeBlocked = modelRequests.length;
    // A task runs once per scheduled minute, so stay well clear of the minute the first run used.
    await t.query(`UPDATE reminder SET "nextRunAt" = date_trunc('minute', now()) - interval '10 minutes',
      "localStart" = date_trunc('minute', now()) - interval '10 minutes' WHERE id = $1`, [reminder.id]);
    t.assert.equal((await fetch(eve.url + "/eve/v1/dev/schedules/reminders", { method: "POST" })).status, 200);
    const scheduledFailure = await waitForReply("“Slack reminder” couldn’t run because your team is out of credits.");
    t.assert.equal(scheduledFailure.channel, channel);
    t.assert.equal(scheduledFailure.thread_ts, rootTs);
    await mention(memberId, "Can you still reply?", `${slackBase + 30}.000100`, rootTs);
    const credits = await waitForReply("Your team is out of credits.");
    t.assert.equal(credits.channel, channel);
    t.assert.equal(credits.thread_ts, rootTs);
    await receive({ type: "message", channel: dm, channel_type: "im", user: memberId, text: "HELP", ts: `${slackBase + 30}.000200` });
    const help = await waitForReply("/docs/channel-slack");
    t.assert.equal(help.channel, dm);
    t.assert.match(help.text, /\/connector/);
    t.assert.equal(modelRequests.length, beforeBlocked);
    // Eve also looks up the bot user ID on Waka's own cached thread replies.
    t.assert.deepEqual(new Set(senderLookups), new Set([memberId, outsiderId, visitorId, botId]));

    // While the team's app is connected, its web chat points members to Slack too. Credits are back, so the first
    // visit's introduction completes instead of ending on the out-of-credits notice.
    await t.query('UPDATE credit_grant SET "remainingMicros" = "amountMicros" WHERE "organizationId" = $1', [team.id]);
    const chatPage = await t.page(user);
    await chatPage.goto(web.url + "/chat");
    await chatPage.locator(".is-assistant", { hasText: "Hello from Setall." }).waitFor({ timeout: 60_000 });
    await chatPage.getByRole("button", { name: "Send" }).waitFor();
    await chatPage.getByRole("note").getByText("You can also chat with Setall in Slack.").waitFor({ timeout: 60_000 });
    await t.screenshot(chatPage, "slack-chat-hint", { caption: "团队把 Setall 添加到 Slack 后，成员的网页聊天底部提示「也可以在 Slack 里和 Setall 聊」。" });
    await t.screenshot(bots, "slack-before-uninstall", { caption: "卸载前：管理员在 Chat apps 里看到 Slack「Connected to E2E Slack」。" });

    const members = await t.page(admin);
    await members.goto(web.url + "/members");
    const slackRow = members.getByRole("row").filter({ hasText: autoMember.name });
    await slackRow.getByText("Slack", { exact: true }).waitFor();
    await slackRow.getByText("Member", { exact: true }).waitFor();
    t.assert.equal(await slackRow.getByRole("combobox").count(), 0);
    t.assert.ok(!(await slackRow.innerText()).includes(autoMember.email));
    await t.screenshot(members, "slack-auto-member", { caption: "Slack 用户首次私聊后出现在团队成员列表，显示 Slack 标记和固定的成员角色。" });

    // A past purchase unlocks reply commands in both shared and internal channels.
    await t.query(`INSERT INTO credit_grant (id, "organizationId", source, "amountMicros", "remainingMicros", "stripeInvoiceId")
      VALUES ($1, $1, 'top_up', 1000000, 0, $1)`, [team.id]);
    // A new Doc from a shared room must be team-only until the requester approves the DM.
    const sharedTs = `${slackBase + 32}.000100`;
    await receive({ type: "app_mention", channel: shared, user: memberId, text: `<@${botId}> !fast #e2e new Slack Doc`, ts: sharedTs });
    const review = await waitFor(() => find("waka_ext_review_post"), { timeout: 120_000, message: "Slack Doc review DM" });
    const sharedInput = userTexts(JSON.parse(modelRequests.at(-1))).at(-1);
    t.assert.ok(sharedInput.includes(sender(memberId)));
    t.assert.doesNotMatch(sharedInput, /email:|@example\.test/);
    // Slack opens a DM by user ID, then enables the controls on the returned DM channel.
    t.assert.ok(outbound.some(item => item.operation === "chat.postMessage" && item.channel === memberId && item.ts === review.ts));
    t.assert.deepEqual([review.operation, review.channel], ["chat.update", dm]);
    t.assert.doesNotMatch(JSON.stringify(review), /Claude Haiku|⚡/);
    t.assert.match(review.text, /Anyone with the link/);
    const reviewBlocks = typeof review.blocks === "string" ? JSON.parse(review.blocks) : review.blocks;
    const approve = reviewBlocks.find(block => block.type === "actions").elements[0];
    t.assert.equal(approve.text.text, "Post to #partners");
    t.assert.ok(review.text.includes(`<https://slack.example.test/archives/${shared}/p${sharedTs.replace(".", "")}|this thread>`));
    const [draft] = await t.query('SELECT id, visibility FROM doc WHERE "organizationId" = $1 AND title = $2', [team.id, "Project report"]);
    t.assert.equal(draft.visibility, "team");
    t.assert.ok(JSON.stringify(reviewBlocks).includes("/p/" + draft.id));
    // In the shared channel only the requester learns that a draft waits, with a link to it and nothing of its content.
    const inShared = (operation) => outbound.filter(message => message.channel === shared && message.operation === operation);
    const hint = await waitFor(() => inShared("chat.postEphemeral")[0], { message: "private link to the Slack Doc review" });
    t.assert.equal(hint.user, memberId);
    t.assert.equal(hint.text, "I sent a draft to your DM with Setall. It's posted here only after you approve it. " +
      `<https://slack.example.test/archives/${dm}/p${review.ts.replace(".", "")}|Review it>`);
    t.assert.ok(!JSON.stringify(hint).includes(draft.id));
    t.assert.deepEqual(outbound.filter(message => message.channel === shared), [hint]);
    await waitFor(async () => (await t.query("SELECT 1 FROM chat_state_cache WHERE cache_key = $1", [approve.value])).length);
    await signedPost(new URLSearchParams({ payload: JSON.stringify({
      type: "block_actions", api_app_id: appId, team: { id: teamId }, user: { id: memberId }, channel: { id: dm },
      actions: [{ action_id: approve.action_id, value: approve.value, type: "button" }],
    }) }).toString(), "application/x-www-form-urlencoded");
    const published = await waitFor(() => inShared("chat.postMessage")[0], { message: "approved Slack Doc" });
    t.assert.equal(published.thread_ts, sharedTs);
    t.assert.doesNotMatch(JSON.stringify(published), /Claude Haiku|⚡/);
    t.assert.ok(published.markdown_text.includes("/p/" + draft.id));
    t.assert.deepEqual(await t.query("SELECT visibility FROM doc WHERE id = $1", [draft.id]), [{ visibility: "public" }]);

    // Both profiles are warm. A new session's history must respect the current room's audience.
    for (const room of [shared, "CUNKNOWN"]) {
      const before = outbound.length;
      await receive({ type: "app_mention", channel: room, user: memberId, text: `<@${botId}> What did Blue say?`,
        ts: `${slackBase + 33}.000300`, thread_ts: `${slackBase + 33}.000100` });
      await waitFor(() => outbound.slice(before).some(message => message.channel === dm && JSON.stringify(message).includes("waka_ext_review_post")),
        { message: `${room} reply delivered for review despite a missing profile` });
      const restricted = userTexts(JSON.parse(modelRequests.at(-1))).join("\n");
      t.assert.ok(restricted.includes(sender(memberId)) && restricted.includes(sender(outsiderId)));
      t.assert.ok(restricted.includes("<sender>\ntype: user\nid: UUNAVAILABLE\n</sender>") && restricted.includes("Another note"));
      t.assert.doesNotMatch(restricted, /email:|@example\.test/);
      t.assert.ok(!restricted.includes(workspaceUrl), "no links to messages where people outside the team may read them");
    }
    t.assert.ok(modelRequests.some(prompt => prompt.includes(`${workspaceUrl}archives/${channel}/p`)), "the history of the team's own channel has links to its messages");

    // The channel must see the exact decision made by the dynamic model for this signed message.
    const fastTs = `${slackBase + 40}.000100`;
    await mention(memberId, "!fast Summarize the discussion", fastTs);
    const fast = await waitForReply("Claude Haiku 5.5");
    t.assert.equal(fast.thread_ts, fastTs);
    const fastReactions = () => reactions.filter(([, , timestamp]) => timestamp === fastTs);
    await waitFor(() => fastReactions().length === 2, { message: "temporary Slack model reaction" });
    t.assert.deepEqual(fastReactions(), [
      ["reactions.add", channel, fastTs, "zap"],
      ["reactions.remove", channel, fastTs, "zap"],
    ]);

    // Internal channels expose model selection without external-only posting controls.
    await slackCard.getByRole("link", { name: "Manage", exact: true }).click();
    await bots.getByRole("tab", { name: /^All \(/ }).click({ timeout: 60_000 });
    const internal = bots.getByRole("row").filter({ hasText: "internal" });
    await internal.getByRole("button", { name: "Edit" }).click({ timeout: 60_000 });
    const dialog = bots.getByRole("dialog");
    t.assert.equal(await dialog.getByText("Who can prompt").count(), 0);
    await dialog.getByRole("combobox", { name: "Default model" }).click();
    const save = bots.waitForResponse(r => r.url().endsWith(path + "/channels") && r.request().method() === "PATCH");
    await bots.getByRole("option", { name: "Gemini 4 Neon", exact: true }).click();
    t.assert.equal((await save).status(), 200);
    await dialog.locator("[data-slot=dialog-footer]").getByRole("button", { name: "Close", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    await bots.reload();
    await bots.getByRole("tab", { name: /^All \(/ }).click({ timeout: 60_000 });
    await internal.getByText("Gemini 4 Neon").waitFor();
    await t.screenshot(bots, "slack-channel-model", { caption: "An admin can set an internal channel model without showing external posting controls on internal channels." });
    await bots.goto(web.url + "/channels");

    // Uninstalling the app in Slack disconnects it from the team.
    await receive({ type: "app_uninstalled" });
    t.assert.equal((await status(admin)).connected, false);
    t.assert.deepEqual(await autoMembers(), [autoMember]);
    await bots.reload();
    await slackCard.getByRole("link", { name: "Add to Slack", exact: true }).waitFor({ timeout: 60_000 });
    await slackCard.getByText("Not connected", { exact: true }).waitFor();
    await t.screenshot(bots, "slack-after-uninstall", { caption: "After uninstalling in Slack, the row is back to Not connected with Add to Slack, and an admin can add it again." });
    t.assert.deepEqual(unexpected, []);
  } finally {
    await web?.stop();
    await eve?.stop();
    await fake.close();
  }
}, { timeout: 300_000 });

test("Slack greets a channel it joins, follows threads it posted in, and answers unmentioned replies only from members", async (t) => {
  const admin = await t.user("Slack follow admin");
  const team = await t.team(admin, "Slack follow");
  const first = await t.member(admin, team, "Slack follow first");
  const second = await t.member(admin, team, "Slack follow second");
  const followTeam = "TFOLLOW";
  const followApp = "AFOLLOW";
  const followToken = "xoxb-follow-slack";
  // UNEW is a full workspace member whose email matches no one on the team.
  const people = {
    UFIRST: { email: first.email }, USECOND: { email: second.email },
    UGUEST: { email: "guest@example.test", is_restricted: true }, UNEW: { email: "new-teammate@example.test" },
  };
  const outbound = [];
  /** What only the person who pressed a button is told. */
  const notices = [];
  const modelRequests = [];
  const fullPrompts = [];
  const statuses = [];
  const sessionStatuses = [];
  const ANSWER = "Answered without a mention.";
  const firstReply = Promise.withResolvers();
  const workStarted = new Map();
  const historyStarted = Promise.withResolvers();
  const eyesAdded = Promise.withResolvers();
  const lookupThread = `${slackBase - 20}.000100`;
  let cardStillPending = false;
  // One clock for inbound and outbound timestamps, in the order things happen, as Slack's are: a reply always sorts
  // after the message it answers, so thread history reaches the model in order.
  let lastMicros = 0;
  const slackClock = () => {
    lastMicros = Math.max(lastMicros + 1, Date.now() * 1_000);
    return `${Math.floor(lastMicros / 1_000_000)}.${String(lastMicros % 1_000_000).padStart(6, "0")}`;
  };
  async function handleRequest(req, res) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    const json = (value) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (req.url === "/v1/models/catalog") {
      return json({ models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.6", contextWindowTokens: 1_000_000 }] }], providerAliases: {} });
    }
    if (req.url?.endsWith("/decision-model")) return json({
      answers: { forWaka: { type: "boolean", probability: 1 } }, usage: { inputTokens: 10, outputTokens: 5 },
      providerMetadata: { gateway: { cost: "0.000041" } },
    });
    if (req.url?.endsWith("/language-model")) {
      const input = JSON.parse(body);
      const lastUser = input.prompt.findLastIndex((message) => message.role === "user");
      const latest = JSON.stringify(input.prompt[lastUser]).split("</slack_thread_context>").at(-1);
      const answered = (id) => input.prompt.slice(lastUser + 1).some((message) => message.role === "tool" && message.content.some((part) => part.toolCallId === id));
      modelRequests.push(latest);
      fullPrompts.push(JSON.stringify(input.prompt));
      if (latest.includes("#e2e draft request") && !latest.includes("include returns")) {
        // No answer text yet. A steering delivery can supersede this generation.
        await firstReply.promise;
      }
      const lookup = latest.includes("#e2e follow fail") ? "follow-fail" : latest.includes("#e2e check quietly") ? "quiet-check" : null;
      if (lookup && answered(lookup)) {
        // Capture the first tool's feedback before the model decides what to do next.
        if (!workStarted.has(lookup)) workStarted.set(lookup, outbound.length);
        if (lookup === "follow-fail") return res.writeHead(500).end("model down");
      }
      // Followed replies carry guidance; mentions and scheduled runs do not.
      const unmentioned = latest.includes("<guidance>");
      const text = (value) => [{ type: "text-start", id: "r" }, { type: "text-delta", id: "r", delta: value }, { type: "text-end", id: "r" }];
      // #e2e schedule in a mention asks for a reminder more than 7 days ahead, which needs approval. Unmentioned replies are answered only when
      // they ask for it (an edit's diff may repeat an earlier marker); otherwise the model stays quiet.
      const parts = latest.includes("clicked a suggested follow-up") ? text("Follow-up received.")
        : latest.includes("Continue the original request.") ? text("Form received.")
        : answered("button-schedule") ? text("Digest saved.")
        : latest.includes("[Next-step schedule button clicked") ? [{
          type: "tool-call", toolCallId: "button-schedule", toolName: "schedule_task",
          input: JSON.stringify({ kind: "weekly", weekdays: [1], time: "09:00", visibility: "org", title: "Monday digest", instruction: "Post the digest.", aisaBudgetUsd: 1 }),
        }]
        : latest.includes("#e2e form") && !unmentioned ? [{
          type: "tool-call", toolCallId: `form-${modelRequests.length}`, toolName: "send_slack_form",
          input: JSON.stringify({ message: "Where to?", title: "Trip", buttonLabel: "Fill in", submitLabel: "Send", respondents: "requester", fields: [{ type: "text", label: "City", required: true }] }),
        }]
        : lookup && !answered(lookup)
        ? [{ type: "tool-call", toolCallId: lookup, toolName: "read_slack_channel_history", input: JSON.stringify({ threadTs: lookupThread }) }]
        : latest.includes("[Scheduled task") ? text("Scheduled result.")
        : answered("follow-schedule") ? text("Follow reminder saved.")
          : latest.includes("#e2e schedule") && !unmentioned ? [{
            type: "tool-call", toolCallId: "follow-schedule", toolName: "schedule_task",
            input: JSON.stringify({ kind: "once", at: new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10) + " 09:00", visibility: "org", title: "Follow reminder", instruction: "Remind the thread." }),
          }]
            : unmentioned && (!latest.includes("#e2e follow reply") || latest.includes("slack_message_edit"))
              ? [{ type: "tool-call", toolCallId: `quiet-${modelRequests.length}`, toolName: "no_reply", input: "{}" }]
              : text(unmentioned ? ANSWER : "Mentioned reply.");
      parts.push({
        type: "finish", finishReason: { unified: parts[0].type === "tool-call" ? "tool-calls" : "stop" },
        providerMetadata: { gateway: { cost: "0.000080" } }, usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } },
      });
      return res.writeHead(200, { "content-type": "text/event-stream" }).end(parts.map((part) => `data: ${JSON.stringify(part)}\n\n`).join(""));
    }
    const url = new URL(req.url, "http://localhost");
    if (url.pathname.startsWith("/actions/")) {
      notices.push({ to: url.pathname.split("/").at(-1), text: JSON.parse(body).text });
      return json({ ok: true });
    }
    const operation = url.pathname.slice("/api/".length);
    const fields = req.headers["content-type"]?.includes("application/json") ? JSON.parse(body) : Object.fromEntries(new URLSearchParams(body));
    if (req.headers.authorization !== `Bearer ${followToken}`) return json({ ok: false, error: "invalid_auth" });
    if (operation === "users.info") {
      const person = people[fields.user];
      return json(person ? { ok: true, user: { id: fields.user, team_id: followTeam, is_restricted: person.is_restricted ?? false, profile: { email: person.email } } }
        : { ok: false, error: "user_not_found" });
    }
    if (operation === "conversations.list") return json({ ok: true, channels: [] });
    if (operation === "users.lookupByEmail") {
      const [id, person] = Object.entries(people).find(([, entry]) => entry.email === fields.email) ?? [];
      return json(person ? { ok: true, user: { id, team_id: followTeam, is_restricted: person.is_restricted ?? false, profile: { email: person.email } } }
        : { ok: false, error: "users_not_found" });
    }
    if (operation === "conversations.members") return json({ ok: true, members: ["UFIRST", "USECOND"] });
    if (operation === "users.list") return json({ ok: true, members: ["UFIRST", "USECOND"].map(id => ({ id, team_id: followTeam, is_restricted: false })) });
    if (operation === "conversations.info") return json({ ok: true, channel: { id: fields.channel, is_channel: true, is_shared: false, is_private: false, is_member: fields.channel === "CWORK" || fields.channel === "CFOLLOW" } });
    if (operation === "reactions.add" && fields.channel === "CWORK" && fields.name === "eyes") eyesAdded.resolve();
    if (operation === "conversations.replies" && fields.channel === "CWORK" && fields.ts === lookupThread) historyStarted.resolve();
    if (operation === "conversations.replies" || operation === "conversations.history") return json({ ok: true, messages: [], has_more: false });
    if (operation === "agents.sessions.setStatus") {
      sessionStatuses.push(fields);
      return json({ ok: true });
    }
    if (operation === "assistant.threads.setStatus") {
      statuses.push(fields);
      return json({ ok: true });
    }
    if (operation.startsWith("reactions.") || operation === "chat.delete") {
      outbound.push({ operation, ...fields });
      return json({ ok: true });
    }
    if (["chat.postMessage", "chat.postEphemeral", "chat.update", "chat.startStream", "chat.appendStream", "chat.stopStream"].includes(operation)) {
      const ts = fields.ts ?? slackClock();
      outbound.push({ operation, ...fields, ts });
      if (operation === "chat.postMessage" && fields.channel === "CWORK" && JSON.stringify(fields.blocks)?.includes("task_card")) {
        // Withhold the card response until Slack sees both the reaction and the tool's own API call.
        await Promise.all([historyStarted.promise, eyesAdded.promise]);
        cardStillPending = !res.destroyed;
      }
      return json({ ok: true, ts, message_ts: ts, channel: fields.channel, message: { ...fields, ts, user: "UBOT", app_id: followApp } });
    }
    return json({ ok: false, error: "unknown_method" });
  }
  const fake = await startFakeSlack({ teamId: followTeam, appId: followApp, botUserId: "UBOT", botToken: followToken, handleRequest });
  const { WAKA_E2E_SLACK_ORIGIN: origin, SLACK_SIGNING_SECRET: secret } = fake.env;
  let eve;
  let web;
  try {
    const env = {
      ...fake.env, SLACK_API_URL: origin + "/api/", WAKA_E2E_GATEWAY_ORIGIN: origin, WAKA_MODEL: modelId,
      WAKA_BILLING: "1", WAKA_CREDIT_MARKUP: "1.25", AI_GATEWAY_API_KEY: "test-gateway-key", WAKA_E2E_BASE_SANDBOX: "1", WHATSAPP_ACCESS_TOKEN: "",
    };
    // Reuse the runtime test's process names, so no new Next.js type paths are generated.
    eve = await t.stack.startEve("slack", env);
    web = await t.stack.startWeb("slack-configured", { ...env, EVE_BASE_URL: eve.url });
    const bots = await t.page(admin);
    await bots.goto(web.url + "/channels");
    const slackCard = bots.getByRole("region", { name: "Team chat apps" }).getByRole("region", { name: "Slack" });
    await slackCard.getByRole("link", { name: "Add to Slack", exact: true }).click({ timeout: 120_000 });
    await bots.waitForURL((url) => url.origin === origin && url.pathname === "/oauth/v2/authorize");
    await bots.getByRole("link", { name: "Allow", exact: true }).click();
    await bots.getByRole("button", { name: "Skip for now" }).click();
    await bots.getByRole("status").filter({ hasText: "Slack is connected." }).waitFor();

    const signedPost = async (body, headers = {}) => {
      const timestamp = String(Math.floor(Date.now() / 1_000));
      const signature = "v0=" + createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex");
      const result = await fetch(web.url + "/eve/v1/slack", {
        method: "POST", body, headers: { "content-type": "application/json", "x-slack-request-timestamp": timestamp, "x-slack-signature": signature, ...headers },
      });
      t.assert.equal(result.status, 200, await result.text());
    };
    const envelope = (event) => JSON.stringify({
      type: "event_callback", team_id: followTeam, event_id: randomUUID(), api_app_id: followApp,
      authorizations: [{ team_id: followTeam, user_id: "UBOT", is_bot: true }], event,
    });
    const receive = (event) => signedPost(envelope(event));
    const channel = "CFOLLOW";
    // Require a mention for new posts, even though Waka is a member. A button in a thread is an explicit request.
    await t.query("INSERT INTO slack_channel_policy (id, organization_id, slack_team_id, slack_channel_id, reply_without_mention) VALUES ($1,$2,$3,$4,false)",
      [randomUUID(), team.id, followTeam, channel]);
    const say = (user, text, ts, threadTs) => receive({ type: "message", channel, channel_type: "channel", user, text, ts, ...threadTs && { thread_ts: threadTs } });
    const posts = (filter) => outbound.filter((message) => message.operation === "chat.postMessage" && filter(message));
    const credits = async () => {
      // The starter grant is created with the team's first turn.
      const [grant] = await t.query('SELECT "remainingMicros" FROM credit_grant WHERE "organizationId" = $1 AND source = $2', [team.id, "starter"]);
      return grant ? Number(grant.remainingMicros) : 2_500_000;
    };

    // Joining a channel posts one greeting in the team's language. A redelivery or another member joining posts nothing.
    const join = envelope({ type: "member_joined_channel", user: "UBOT", channel, channel_type: "C", team: followTeam });
    await signedPost(join);
    const greeting = await waitFor(() => posts((message) => message.channel === channel)[0], { message: "the channel greeting" });
    const hello = `Hi, I'm ${copy.en.appName}, `;
    t.assert.ok(greeting.text.startsWith(hello), greeting.text);
    t.assert.equal(greeting.thread_ts, undefined);
    await signedPost(join, { "x-slack-retry-num": "1" });
    await receive({ type: "member_joined_channel", user: "UFIRST", channel, channel_type: "C", team: followTeam });
    await t.query('UPDATE organization SET "replyLanguage" = $1 WHERE id = $2', ["zh", team.id]);
    await receive({ type: "member_joined_channel", user: "UBOT", channel: "CCHINESE", channel_type: "C", team: followTeam });
    const chinese = await waitFor(() => posts((message) => message.channel === "CCHINESE")[0], { message: "the Chinese greeting" });
    t.assert.ok(chinese.text.startsWith(`大家好，我是 ${copy.zh.appName}，`), chinese.text);
    t.assert.equal(posts((message) => message.channel === channel).length, 1);
    t.assert.equal(modelRequests.length, 0, "the greeting calls no model");
    await t.query('UPDATE organization SET "replyLanguage" = NULL WHERE id = $1', [team.id]);

    // Another member joining a public or private channel receives a :wave: reaction without calling the model.
    const reactions = (filter) => outbound.filter((message) => message.operation === "reactions.add" && filter(message));
    const publicJoinTs = slackClock();
    const privateJoinTs = slackClock();
    await receive({ type: "message", subtype: "channel_join", channel, channel_type: "channel", user: "UFIRST", text: "<@UFIRST> has joined the channel", ts: publicJoinTs });
    await receive({ type: "message", subtype: "group_join", channel: "GPRIVATE", channel_type: "group", user: "USECOND", text: "<@USECOND> has joined the group", ts: privateJoinTs });
    await signedPost(
      envelope({ type: "message", subtype: "channel_join", channel, channel_type: "channel", user: "UFIRST", ts: publicJoinTs }),
      { "x-slack-retry-num": "1" },
    );
    await receive({ type: "message", subtype: "channel_join", channel, channel_type: "channel", user: "UBOT", ts: slackClock() });
    await waitFor(() => reactions((entry) => entry.channel === "GPRIVATE" && entry.timestamp === privateJoinTs)[0], { message: "the private channel join wave reaction" });
    t.assert.deepEqual(
      reactions(() => true).map(({ channel: ch, timestamp, name }) => ({ channel: ch, timestamp, name })),
      [
        { channel, timestamp: publicJoinTs, name: "wave" },
        { channel: "GPRIVATE", timestamp: privateJoinTs, name: "wave" },
      ],
    );
    t.assert.equal(modelRequests.length, 0, "channel join reactions call no model");

    // An unmentioned question under the greeting reaches Waka as the sender and is answered in that thread.
    const before = await credits();
    const question = slackClock();
    await say("UFIRST", "#e2e follow reply Setall, what can you do?", question, greeting.ts);
    const answer = await waitFor(() => posts((message) => message.text === ANSWER || message.markdown_text === ANSWER)[0], { timeout: 50_000, message: "the unmentioned answer" });
    t.assert.equal(answer.thread_ts, greeting.ts);
    t.assert.deepEqual(reactions(entry => entry.timestamp === question), [], "a direct answer needs no working reaction");
    // The model sees the member as the sender and only that the reply has no Slack @mention. Nothing tells it the reply
    // isn't for Waka, so a reply that names Waka in plain text is left to the model like any other question.
    const firstInput = modelRequests.find(request => request.includes("#e2e follow reply"));
    t.assert.match(firstInput, /<sender>\\ntype: user\\nid: UFIRST\\n/);
    t.assert.match(firstInput, /mentioned: false/);
    t.assert.ok(firstInput.includes("no Slack @mention of you, but people also address you by name"), firstInput);
    t.assert.ok(!firstInput.includes("doesn't mention you"), "the guidance doesn't deny that the reply is for Setall");
    await waitFor(async () => await credits() < before, { message: "the unmentioned turn to be billed" });
    // Charges are recorded per member, so the billed member identifies who the turn ran as.
    const billedMembers = async () => (await t.query(
      `SELECT DISTINCT "createdByUserId" FROM message WHERE "organizationId" = $1 AND role = 'user'`, [team.id],
    )).map((row) => row.createdByUserId);
    t.assert.deepEqual(await billedMembers(), [first.userId]);

    // Chatter that isn't for Waka ends with no_reply: billed, nothing posted.
    const postsBefore = outbound.length;
    const billedBefore = await credits();
    const lunch = envelope({ type: "message", channel, channel_type: "channel", user: "USECOND", text: "Lunch at noon?", ts: slackClock(), thread_ts: greeting.ts });
    await signedPost(lunch);
    await waitFor(() => modelRequests.find((request) => request.includes("Lunch at noon?")), { timeout: 50_000, message: "the chatter's model call" });
    // The shared session keeps the greeting, first question, answer and chatter in order.
    const chatterInput = fullPrompts.find((prompt) => prompt.includes("Lunch at noon?"));
    const order = [hello, "Setall, what can you do?", ANSWER, "Lunch at noon?"].map((text) => chatterInput.indexOf(text));
    t.assert.ok(order.every((index, position) => index >= 0 && (position === 0 || index > order[position - 1])), `thread history in order: ${order}`);
    await waitFor(async () => await credits() < billedBefore, { message: "the quiet turn to be billed" });
    t.assert.deepEqual((await billedMembers()).sort(), [first.userId, second.userId].sort(), "each member runs as themselves");
    // Slack's redelivery of the same event (same event_id, x-slack-retry-num) starts no second turn.
    await signedPost(lunch, { "x-slack-retry-num": "1" });
    // An edit in a thread where the editor has a session is followed like a reply.
    const edited = slackClock();
    await receive({
      type: "message", subtype: "message_changed", channel, channel_type: "channel", hidden: true, ts: edited, event_ts: edited,
      message: { type: "message", user: "UFIRST", text: "What else can you do, edited?", ts: question, thread_ts: greeting.ts, edited: { user: "UFIRST", ts: edited } },
      previous_message: { type: "message", user: "UFIRST", text: "#e2e follow reply Setall, what can you do?", ts: question, thread_ts: greeting.ts },
    });
    const edit = await waitFor(() => modelRequests.find((request) => request.includes("What else can you do, edited?")), { timeout: 50_000, message: "the followed edit" });
    t.assert.ok(edit.includes("no Slack @mention of you"));
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    t.assert.equal(modelRequests.filter((request) => request.includes("Lunch at noon?")).length, 1, "a redelivered message is one turn");
    t.assert.equal(outbound.length, postsBefore, "no_reply turns post nothing");

    // Silent: a guest in a followed thread, a top-level message, and a thread Waka never posted in.
    const requestsBefore = modelRequests.length;
    const accounts = async () => (await t.query(`SELECT count(*)::int AS n FROM member WHERE "organizationId" = $1`, [team.id]))[0].n;
    const membersBefore = await accounts();
    await say("UGUEST", "Guest question here", slackClock(), greeting.ts);
    await say("UNEW", "New teammate question here", slackClock(), greeting.ts);
    await say("UFIRST", "Top-level chatter", slackClock());
    const otherRoot = slackClock();
    await say("UFIRST", "Unfollowed thread chatter", slackClock(), otherRoot);
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    t.assert.equal(modelRequests.length, requestsBefore);
    t.assert.equal(outbound.length, postsBefore, "nothing is posted, not even an ephemeral notice");
    t.assert.equal(await accounts(), membersBefore, "an unmentioned reply never creates a member");

    for (const [lookup, room, text] of [
      ["follow-fail", channel, "#e2e follow fail check my tasks"],
      ["quiet-check", "CWORK", "#e2e check quietly for tasks"],
    ]) {
      const beforeWork = outbound.length;
      const ts = slackClock();
      const root = room === channel ? greeting.ts : ts;
      await receive({ type: "message", channel: room, channel_type: "channel", user: "UFIRST", text, ts,
        ...(root !== ts && { thread_ts: root }) });
      await waitFor(() => workStarted.has(lookup), { timeout: 50_000, message: "the lookup to finish" });
      if (room === "CWORK") t.assert.ok(cardStillPending, "the tool and reaction run while the card post is pending");
      const signals = outbound.slice(beforeWork, workStarted.get(lookup));
      const progress = signals.find(entry => entry.operation === "chat.postMessage" && entry.thread_ts === root);
      t.assert.ok(JSON.stringify(progress?.blocks)?.includes("task_card"), "progress before the next model call");
      const eyes = entry => entry.channel === room && entry.timestamp === ts && entry.name === "eyes";
      t.assert.ok(signals.some(entry => entry.operation === "reactions.add" && eyes(entry)));
      await waitFor(() => outbound.some(entry => entry.operation === "reactions.remove" && eyes(entry)) &&
        outbound.some(entry => entry.operation === "chat.delete" && entry.ts === progress.ts),
      { timeout: 60_000, message: "failure or no_reply to clear both signals" });
      t.assert.deepEqual(outbound.slice(beforeWork).filter(entry => entry.operation !== "chat.update").map(entry => entry.operation).sort(),
        ["chat.delete", "chat.postMessage", "reactions.add", "reactions.remove"], "no opening line, duplicate or error");
      t.assert.equal(statuses.findLast(entry => entry.thread_ts === root)?.status, "");
    }

    // A mention that Waka answers makes that thread followed too.
    await receive({ type: "app_mention", channel, user: "UFIRST", text: "<@UBOT> hello", ts: slackClock(), thread_ts: otherRoot });
    await waitFor(() => posts((message) => message.thread_ts === otherRoot)[0], { timeout: 50_000, message: "the mention reply" });
    await say("USECOND", "#e2e follow reply And now?", slackClock(), otherRoot);
    await waitFor(() => posts((message) => message.thread_ts === otherRoot && (message.text === ANSWER || message.markdown_text === ANSWER))[0],
      { timeout: 50_000, message: "the unmentioned answer in the mentioned thread" });

    // A mention starts a brand-new thread. Hold its model request until a second
    // request sees both messages, which would deadlock if the follow-up queued.
    const fresh = slackClock();
    await receive({ type: "app_mention", channel, user: "UFIRST", text: "<@UBOT> #e2e draft request", ts: fresh });
    await waitFor(() => modelRequests.some(input => input.includes("#e2e draft request")), { message: "the pending mention" });
    t.assert.equal(posts(message => message.thread_ts === fresh).length, 0);
    await say("USECOND", "#e2e follow reply include returns", slackClock(), fresh);
    const steered = await waitFor(() => fullPrompts.find(prompt => prompt.includes("include returns")),
      { message: "a follow-up to steer the pending mention before its first reply" });
    t.assert.ok(steered.includes("#e2e draft request") && steered.indexOf("#e2e draft request") < steered.indexOf("include returns"));
    t.assert.ok(steered.includes("no Slack @mention of you"));
    firstReply.resolve();
    await waitFor(() => posts(message => message.thread_ts === fresh).length, { message: "the combined reply" });
    await waitFor(() => sessionStatuses.findLast(entry => entry.thread_ts === fresh)?.status === "active",
      { message: "the steered turn to clear its processing status" });
    t.assert.deepEqual(posts(message => message.thread_ts === fresh).map(message => message.text ?? message.markdown_text), [ANSWER]);

    const interact = (payload) => signedPost(new URLSearchParams({ payload: JSON.stringify({ api_app_id: followApp, team: { id: followTeam }, ...payload }) }).toString(),
      { "content-type": "application/x-www-form-urlencoded" });
    /** Someone presses Approve on a card. */
    const approve = (user, card) => {
      const button = findApproval(typeof card.blocks === "string" ? JSON.parse(card.blocks) : card.blocks);
      t.assert.ok(button, "the card has its approve button");
      return interact({
        type: "block_actions", user: { id: user }, channel: { id: channel },
        container: { type: "message", channel_id: channel, message_ts: card.ts, thread_ts: card.thread_ts },
        message: { ts: card.ts, thread_ts: card.thread_ts },
        actions: [{ action_id: button.action_id, value: button.value, type: "button", action_ts: slackClock() }],
      });
    };
    const settled = (card) => outbound.some(m => m.operation === "chat.update" && m.ts === card.ts);
    async function requestReminder(thread) {
      await receive({ type: "app_mention", channel, user: "UFIRST", text: "<@UBOT> #e2e schedule", ts: slackClock(), thread_ts: thread });
      return waitFor(() => outbound.find((message) => message.thread_ts === thread && JSON.stringify(message).includes("eve_input:")),
        { timeout: 50_000, message: "the approval card" });
    }
    const reminders = () => t.query('SELECT id FROM reminder WHERE "organizationId" = $1 AND title = $2', [team.id, "Follow reminder"]);
    const revisionRoot = slackClock();
    await requestReminder(revisionRoot);
    await say("UFIRST", "#e2e follow reply Shorten this into bullet points", slackClock(), revisionRoot);
    await waitFor(() => posts(message => message.thread_ts === revisionRoot && (message.text ?? message.markdown_text) === ANSWER)[0],
      { timeout: 50_000, message: "the revision without a mention" });
    t.assert.equal((await reminders()).length, 0, "revising a request never executes it");

    // A teammate cannot answer or displace the open request, even by mentioning Waka.
    const approvalRoot = slackClock();
    const [{ id: memberRow }] = await t.query('SELECT id FROM member WHERE "organizationId" = $1 AND "userId" = $2', [team.id, first.userId]);
    // An existing suggestion in this thread must never count as the answer to a newer confirmation, nor withdraw it.
    const suggestionTs = slackClock(), token = randomUUID();
    const suggestion = {
      orgId: team.id, memberId: memberRow, token, userId: first.userId, requesterName: first.name, locale: "en",
      channel: "slack", conversationKey: [followTeam, channel, approvalRoot].join(":"), status: "open",
      auth: { authenticator: "waka-slack", principalId: first.userId, principalType: "user", attributes: {
        orgId: team.id, userId: first.userId, memberId: memberRow, slackTeamId: followTeam, slackUserId: "UFIRST", slackThreadId: `${channel}:${approvalRoot}`,
      } },
      messageRef: { channel: "slack", channelId: channel, teamId: followTeam, ts: suggestionTs, threadTs: approvalRoot },
      actions: [
        { kind: "prompt", label: "Yes", message: "Hidden suggestion details" },
        { kind: "schedule", label: "Every Monday", message: "Send me this every Monday", requiresSpendConfirm: true,
          schedule: { kind: "weekly", weekdays: [1], minuteOfDay: 540, timeZone: "UTC", explicitTime: true, showTimeZone: false } },
      ],
      createdAt: new Date().toISOString(), replyId: randomUUID(),
    };
    const ask = (user, i = 0) => interact({
      type: "block_actions", user: { id: user }, channel: { id: channel },
      message: { ts: suggestionTs, thread_ts: approvalRoot }, response_url: `https://hooks.slack.com/actions/${followTeam}/1/${user}`,
      actions: [{ action_id: `waka_next_step:${i}`, value: JSON.stringify({ t: token, i }), type: "button", action_ts: slackClock() }],
    });
    const card = await requestReminder(approvalRoot);
    await say("UFIRST", "<@USECOND> #e2e follow reply sounds good", slackClock(), approvalRoot);
    await say("USECOND", "#e2e follow reply I'm curious too", slackClock(), approvalRoot);
    await receive({ type: "app_mention", channel, user: "USECOND", text: "<@UBOT> yes", ts: slackClock(), thread_ts: approvalRoot });
    await waitFor(() => outbound.find(m => m.operation === "chat.postEphemeral" && m.user === "USECOND" && m.thread_ts === approvalRoot),
      { message: "private notice for the other member" });
    t.assert.equal((await reminders()).length, 0);
    t.assert.equal(modelRequests.some(request => request.includes("I'm curious too")), false);
    t.assert.equal(modelRequests.filter((request) => request.includes("sounds good")).length, 0, "the requester's chatter did not reach the paused turn");
    const [active] = await t.query("SELECT value FROM chat_state_cache WHERE key_prefix = 'openwaka:slack-active' AND cache_key LIKE $1", [`%${approvalRoot}%`]);
    await t.query(
      "INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at) VALUES ('openwaka:next-step-actions', $1, $2, now() + interval '7 days')",
      [[team.id, memberRow, token].join(":"), JSON.stringify({ ...suggestion, sessionId: JSON.parse(active.value).sessionId })],
    );
    const receipts = () => posts(m => m.thread_ts === approvalRoot && m.text?.includes("asked “Yes”"));
    const answers = () => posts(m => m.thread_ts === approvalRoot && (m.text ?? m.markdown_text) === "Follow-up received.");
    // Eve withdraws an open request when the person it waits for writes, even in a queued message. So the owner is asked to decide first.
    for (const i of [0, 1]) {
      await ask("UFIRST", i);
      await waitFor(() => notices.filter(({ to, text }) => to === "UFIRST" && text.includes("still waiting for you in this thread")).length === i + 1,
        { message: `the owner's private notice after button ${i} while the approval waits` });
    }
    await ask("USECOND");
    await waitFor(() => receipts().length === 1, { message: "a teammate's separate question in the same thread" });
    t.assert.equal(answers().length, 0, "neither suggestion displaced the decision");
    t.assert.equal(settled(card), false, "the card still waits for the owner");
    t.assert.equal((await reminders()).length, 0, "clicking Yes did not approve a pending task");
    await approve("UFIRST", card);
    await waitFor(async () => (await reminders())[0],
      { timeout: 60_000, message: "the approved reminder to be saved" });
    await waitFor(() => posts((message) => message.thread_ts === approvalRoot && (message.text ?? message.markdown_text) === "Follow reminder saved.")[0],
      { timeout: 50_000, message: "the requester's turn to finish" });
    await waitFor(() => answers().length === 1, { timeout: 50_000, message: "the teammate's question after the decision" });
    await ask("UFIRST");
    await waitFor(() => answers().length === 2, { timeout: 50_000, message: "the owner's question after the decision" });
    t.assert.equal(receipts().length, 2);
    t.assert.ok(receipts()[0].text.includes("Slack follow second"));
    t.assert.ok(receipts()[1].text.includes("Slack follow first"));
    const questions = modelRequests.filter(text => text.includes("clicked a suggested follow-up"));
    t.assert.equal(questions.length, 2);
    for (const [i, id] of ["USECOND", "UFIRST"].entries()) {
      t.assert.ok(questions[i].includes("id: " + id));
      t.assert.ok(questions[i].includes("Yes"));
      t.assert.ok(!questions[i].includes("Hidden suggestion details"));
    }

    // The schedule button acts for the person who presses it: that person can approve its card, and nobody else.
    await ask("UFIRST", 1);
    const budget = await waitFor(() => outbound.find(m => m.thread_ts === approvalRoot && m.ts !== card.ts && JSON.stringify(m).includes("eve_input:")),
      { timeout: 50_000, message: "the card for the paid schedule" });
    const digests = () => t.query('SELECT "createdByUserId" FROM reminder WHERE "organizationId" = $1 AND title = $2', [team.id, "Monday digest"]);
    const refused = (user) => outbound.filter(m => m.operation === "chat.postEphemeral" && m.user === user && m.text?.includes("Only the person who requested this")).length;
    await approve("USECOND", budget);
    await waitFor(() => refused("USECOND") === 1, { message: "the refusal of a teammate's approval" });
    t.assert.equal(settled(budget), false, "the card still waits for the person who pressed the button");
    await approve("UFIRST", budget);
    await waitFor(async () => (await digests()).length, { timeout: 50_000, message: "the schedule its owner approved" });
    t.assert.deepEqual(await digests(), [{ createdByUserId: first.userId }]);
    t.assert.equal(refused("UFIRST"), 0);
    await waitFor(() => posts(m => m.thread_ts === approvalRoot && (m.text ?? m.markdown_text) === "Digest saved.")[0], { timeout: 50_000, message: "the scheduled turn to finish" });

    await say("UFIRST", "#e2e follow reply thanks, one more thing", slackClock(), approvalRoot);
    await waitFor(() => modelRequests.find((request) => request.includes("one more thing")), { timeout: 50_000, message: "the requester heard again after the approval" });
    t.assert.equal(posts(message => message.thread_ts === fresh).length, 1, "the interrupted generation posted no extra reply");
    // Later turns can see the chatter in thread history, but never as their own input.
    t.assert.equal(modelRequests.filter(request => request.split("</slack_thread_context>").at(-1).includes("sounds good")).length, 0);

    // A form for one person continues the request. While the thread waits for that person, the answers stay in the thread and withdraw nothing.
    const formRoot = slackClock();
    async function requestForm(count) {
      await receive({ type: "app_mention", channel, user: "UFIRST", text: "<@UBOT> #e2e form", ts: slackClock(), thread_ts: formRoot });
      return waitFor(() => posts(m => m.thread_ts === formRoot && JSON.stringify(m.blocks)?.includes("waka_slack_form"))[count - 1], { timeout: 50_000, message: `form ${count}` });
    }
    async function submitForm(form, city) {
      const [, { elements: [{ value }] }] = typeof form.blocks === "string" ? JSON.parse(form.blocks) : form.blocks;
      await interact({ type: "view_submission", user: { id: "UFIRST", team_id: followTeam }, view: {
        id: "V1", callback_id: "waka_slack_form", private_metadata: JSON.stringify({ ...JSON.parse(value), messageTs: form.ts }),
        state: { values: { f0: { f0: { type: "plain_text_input", value: city } } } },
      } });
      return waitFor(() => posts(m => m.thread_ts === formRoot && m.text?.includes(`City: ${city}`))[0], { message: "the answers in the thread" });
    }
    const continued = () => posts(m => m.thread_ts === formRoot && (m.text ?? m.markdown_text) === "Form received.").length;
    await submitForm(await requestForm(1), "Lisbon");
    await waitFor(() => continued() === 1, { timeout: 50_000, message: "the request to go on with the answers" });
    const later = await requestForm(2);
    const waiting = await requestReminder(formRoot);
    await submitForm(later, "Porto");
    await waitFor(() => outbound.some(m => m.operation === "chat.postEphemeral" && m.user === "UFIRST" && m.thread_ts === formRoot && m.text.includes("Your answers are in the thread")),
      { message: "the private notice that the answers wait" });
    t.assert.equal(settled(waiting), false, "the answers did not withdraw the approval");
    await approve("UFIRST", waiting);
    await waitFor(async () => (await reminders()).length === 2, { timeout: 50_000, message: "the reminder approved after the form" });
    t.assert.equal(continued(), 1, "the answers started no turn");
    await receive({ type: "app_mention", channel, user: "UFIRST", text: "<@UBOT> go on with the form", ts: slackClock(), thread_ts: formRoot });
    const resumed = await waitFor(() => fullPrompts.find(prompt => prompt.includes("go on with the form")), { timeout: 50_000, message: "the mention after the approval" });
    t.assert.ok(resumed.includes("City: Porto"), "the model reads the answers in the thread");

    // A scheduled result posted in a thread Waka never spoke in makes that thread followed.
    const scheduledRoot = slackClock();
    const [{ id: chatRow }] = await t.query(`INSERT INTO chat (id, "organizationId", platform, "channelId", "chatType", "threadRootId")
      VALUES ($1, $2, 'slack', $3, 'group', $4) RETURNING id`, [randomUUID(), team.id, `${channel}:${scheduledRoot}`, memberRow]);
    const [{ id: scheduled }] = await t.query(`INSERT INTO reminder (id, "organizationId", "createdByUserId", title, instruction, kind, "localStart",
      "timeZone", visibility, "contextMode", status, "nextRunAt", "chatId", "updatedAt")
      VALUES ($1, $2, $3, 'Thread digest', 'Post the digest.', 'once', date_trunc('minute', now() AT TIME ZONE 'UTC') - interval '1 minute',
        'UTC', 'org', 'task', 'active', date_trunc('minute', now() AT TIME ZONE 'UTC') - interval '1 minute', $4, now()) RETURNING id`,
      [randomUUID(), team.id, first.userId, chatRow]);
    t.assert.equal((await fetch(eve.url + "/eve/v1/dev/schedules/reminders", { method: "POST" })).status, 200);
    await waitFor(() => posts((message) => message.thread_ts === scheduledRoot && (message.text ?? message.markdown_text) === "Scheduled result.")[0],
      { timeout: 60_000, message: `the scheduled result of ${scheduled} in its thread` });
    await say("USECOND", "#e2e follow reply about that digest", slackClock(), scheduledRoot);
    await waitFor(() => posts((message) => message.thread_ts === scheduledRoot && (message.text === ANSWER || message.markdown_text === ANSWER))[0],
      { timeout: 50_000, message: "the unmentioned answer after a scheduled result" });

    // A different member of this channel can stop the requester's paused turn.
    const stopRoot = slackClock();
    await receive({ type: "app_mention", channel, user: "UFIRST", text: "<@UBOT> #e2e schedule", ts: slackClock(), thread_ts: stopRoot });
    await waitFor(() => outbound.find((message) => message.thread_ts === stopRoot && JSON.stringify(message).includes("eve_input:")),
      { timeout: 50_000, message: "the requester's pending approval" });
    await receive({ type: "agent_session_stopped", channel, user: "USECOND", thread_ts: stopRoot });
    await waitFor(() => posts((message) => message.thread_ts === stopRoot && message.text === "Stopped by <@USECOND>")[0],
      { timeout: 20_000, message: "the other member's signed Stop confirmation" });
    t.assert.equal((await reminders()).length, 2);
  } finally {
    firstReply.resolve();
    historyStarted.resolve();
    eyesAdded.resolve();
    await web?.stop();
    await eve?.stop();
    await fake.close();
  }
}, { timeout: 420_000 });

test("Slack channel history, internal teammate lookup, a weekly task without approval and DM approvals reach the original Eve thread", async t => {
  const admin = await t.user("Slack history");
  const team = await t.team(admin, "Slack history");
  const workspace = "THISTORY";
  const directoryOffered = [];
  const shared = "CEXT";
  const earlier = `${slackBase - 10}.000100`;
  const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const file = { id: "FCHART", name: "chart.png", mimetype: "image/png" };
  const fileRequests = [];
  const reads = [];
  const prompts = [];
  const posts = [];
  const progress = [];
  const deleted = [];
  const notices = [];
  const updates = [];
  const fake = await startFakeSlack({ teamId: workspace, appId, async handleRequest(req, res) {
    let body = "";
    for await (const chunk of req) body += chunk;
    const input = body.startsWith("{") ? JSON.parse(body) : Object.fromEntries(new URLSearchParams(body));
    const json = value => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (req.url === "/v1/models/catalog") return json({ models: [{ slug: modelId, providers: [{ provider: "anthropic",
      providerModelId: "claude-sonnet-5.6", contextWindowTokens: 200000 }] }], providerAliases: {} });
    if (req.url.endsWith("/language-model")) {
      prompts.push(input.prompt);
      const last = input.prompt.at(-1);
      // Earlier thread messages come along. Only the current one counts.
      const request = last.role === "user" ? JSON.stringify(last.content).split("<slack_message>").at(-1) : "";
      const lookup = request.includes("#e2e channel history");
      const directory = request.includes("#e2e find colleague");
      const schedule = request.includes("#e2e schedule");
      const weekly = request.includes("#e2e weekly");
      if (directory || schedule) directoryOffered.push(input.tools.some(tool => tool.name === "list_team_members"));
      const fileId = last.role === "user" && JSON.stringify(last.content).includes("#e2e earlier image") &&
        JSON.stringify(input.prompt).match(/chart\.png \(id=(\w+), image\/png\)/)?.[1];
      const filePath = last.role === "tool" && JSON.stringify(last.content).includes("download-chart") &&
        JSON.stringify(last.content).match(/\/tmp\/waka-slack-files\/\w+\/chart\.png/)?.[0];
      const mentioned = last.role === "tool" && JSON.stringify(last.content).includes("directory-test") &&
        JSON.stringify(last.content).match(/"slackUserId":"(U\w+)"/)?.[1];
      const parts = fileId ? [{
        type: "tool-call", toolCallId: "download-chart", toolName: "read_slack_channel_file", input: JSON.stringify({ fileId }),
      }] : filePath ? [{
        type: "tool-call", toolCallId: "read-chart", toolName: "read_file", input: JSON.stringify({ filePath }),
      }] : schedule ? [{
        type: "tool-call", toolCallId: "schedule-test", toolName: "schedule_task",
        input: JSON.stringify({ kind: "interval", everyMinutes: 60, visibility: "org", title: "Shared reminder", instruction: "Remind the thread." }),
      }] : weekly ? [{
        type: "tool-call", toolCallId: "weekly-test", toolName: "schedule_task",
        input: JSON.stringify({ kind: "weekly", weekdays: [1], time: "09:00", title: "Weekly planning", instruction: "Post the open planning questions." }),
      }] : directory ? [{
        type: "tool-call", toolCallId: "directory-test", toolName: "list_team_members", input: JSON.stringify({ query: "studio" }),
      }] : lookup ? [{
        type: "tool-call", toolCallId: "history-test", toolName: "read_slack_channel_history", input: JSON.stringify({ beforeTs: earlier }),
      }] : [
        { type: "text-start", id: "reply" },
        { type: "text-delta", id: "reply", delta: mentioned ? `Looping in <@${mentioned}>.` : "Discussed." },
        { type: "text-end", id: "reply" },
      ];
      parts.push({ type: "finish", finishReason: { unified: parts[0].type === "tool-call" ? "tool-calls" : "stop" },
        usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } } });
      return res.writeHead(200, { "content-type": "text/event-stream" }).end(parts.map(p => "data: " + JSON.stringify(p) + "\n\n").join(""));
    }
    if (req.url.endsWith("/users.info")) return json({ ok: true, user: { id: input.user, team_id: workspace,
      is_restricted: false, profile: { email: admin.email } } });
    if (req.url.endsWith("/users.list")) return json({ ok: true, members: [
      { id: memberId, team_id: workspace, is_restricted: false, profile: { email: admin.email } },
      { id: "USTUDIO", team_id: workspace, is_restricted: false, profile: { display_name: "Studio", email: "studio@example.test" } },
    ] });
    if (req.url.endsWith("/conversations.members")) return json({ ok: true, members: [memberId] });
    if (req.url.endsWith("/conversations.info")) return json({ ok: true, channel: {
      id: input.channel, is_channel: true, is_private: false, is_shared: input.channel === shared,
    } });
    if (req.url.endsWith("/conversations.history")) {
      reads.push([input.channel, input.latest]);
      const older = input.latest === earlier;
      return json({ ok: true, messages: [{ type: "message", user: memberId, ts: older ? `${slackBase - 20}.000100` : earlier,
        text: older ? "Earlier proposal" : "Recent discussion", files: older ? [] : [file] }], has_more: !older });
    }
    if (req.url.endsWith("/files.info")) {
      fileRequests.push(input.file);
      return json({ ok: true, file: { ...file, shares: { public: { [channel]: [{ ts: earlier }] } },
        url_private: "https://files.slack.com/files-pri/chart.png" } });
    }
    if (req.url === "/files-pri/chart.png") {
      fileRequests.push(req.url);
      return res.writeHead(200, { "content-type": "image/png" }).end(Buffer.from(image, "base64"));
    }
    if (req.url.endsWith("/conversations.replies")) return json({ ok: true, messages: [], has_more: false });
    if (req.url.endsWith("/conversations.open")) return json({ ok: false, error: "missing_scope" });
    if (req.url.endsWith("/chat.update")) updates.push(input);
    const ts = `${slackBase + 1}.${String(posts.length + progress.length + 1).padStart(6, "0")}`;
    if (req.url.endsWith("/chat.getPermalink")) {
      return json({ ok: true, permalink: `https://slack.example.test/archives/${input.channel}/p${input.message_ts.replace(".", "")}` });
    }
    if (req.url.endsWith("/chat.postMessage")) {
      const blocks = typeof input.blocks === "string" ? JSON.parse(input.blocks) : input.blocks;
      (blocks?.[0]?.type === "task_card" ? progress : posts).push({ ...input, ts });
    }
    if (req.url.endsWith("/chat.delete")) deleted.push(input.ts);
    if (req.url.endsWith("/chat.postEphemeral")) notices.push({ channel: input.channel, user: input.user, text: input.text });
    return json({ ok: true, channel: input.channel === memberId ? dm : input.channel, ts });
  } });
  const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...base } = t.stack.env;
  let web;
  try {
    const origin = fake.env.WAKA_E2E_SLACK_ORIGIN;
    web = await t.stack.startWeb("slack-configured", { ...base, ...fake.env, SLACK_API_URL: origin + "/api/",
      WAKA_E2E_GATEWAY_ORIGIN: origin, WAKA_E2E_BASE_SANDBOX: "1", WAKA_MODEL: modelId, WAKA_MODEL_CONTEXT_TOKENS: "200000",
      SLACK_MARKETPLACE_APPROVED: "1", WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: team.id, AI_GATEWAY_API_KEY: "test-gateway-key" }, { cleanEnv: true });
    const install = await fetch(web.url + `/api/orgs/${team.id}/channels/slack/install`, {
      headers: { cookie: admin.cookie }, redirect: "manual",
    });
    const consent = install.headers.get("location");
    t.assert.equal(new URL(consent).origin, origin);
    const html = await (await fetch(consent)).text();
    const callback = html.match(/href="([^"]+)">Allow/)[1].replaceAll("&amp;", "&");
    t.assert.equal(new URL(callback).origin, web.url);
    const pending = install.headers.getSetCookie().map(c => c.split(";")[0]).join("; ");
    const result = await fetch(callback, { headers: { cookie: admin.cookie + "; " + pending }, redirect: "manual" });
    t.assert.equal(result.headers.get("location"), web.url + "/channels?slack=connected");

    const signedPost = async (body, contentType = "application/json") => {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signature = createHmac("sha256", fake.env.SLACK_SIGNING_SECRET).update("v0:" + timestamp + ":" + body).digest("hex");
      const response = await fetch(web.url + "/eve/v1/slack", { method: "POST", body, headers: {
        "content-type": contentType, "x-slack-request-timestamp": timestamp, "x-slack-signature": "v0=" + signature,
      } });
      t.assert.equal(response.status, 200);
    };
    const mention = (channel, text, ts, thread_ts) => signedPost(JSON.stringify({
      type: "event_callback", team_id: workspace, api_app_id: appId, event_id: randomUUID(),
      authorizations: [{ team_id: workspace, user_id: botId, is_bot: true }],
      event: { type: "app_mention", user: memberId, channel, text: `<@${botId}> ${text}`, ts, thread_ts },
    }));
    await mention(channel, "Summarize the discussion", rootTs);
    await waitFor(() => posts.length, { message: "reply to the new mention" });
    t.assert.ok(prompts[0].some(message => message.role === "user" && JSON.stringify(message.content).includes("Recent discussion")));
    await mention(channel, "#e2e channel history", `${slackBase}.000200`, rootTs);
    await waitFor(() => posts.length === 2, { message: "reply after reading an older page" });
    t.assert.deepEqual(reads, [[channel, rootTs], [channel, earlier]]);
    t.assert.ok(prompts.at(-1).some(message => message.role === "tool" && JSON.stringify(message.content).includes("Earlier proposal")));

    t.assert.deepEqual(fileRequests, [], "text-only questions leave attachments untouched");
    await mention(channel, "#e2e earlier image What is in the chart above?", `${slackBase}.000250`);
    await waitFor(() => posts.length === 3, { timeout: 120_000, message: "reply after inspecting the earlier image" });
    t.assert.deepEqual(fileRequests, [file.id, "/files-pri/chart.png"]);
    t.assert.ok(JSON.stringify(prompts.at(-1)).includes(image), "read_file delivers the earlier image to the model");

    // Only the workspace directory knows this colleague. They have never joined the conversation.
    await mention(channel, "#e2e find colleague", `${slackBase}.000275`, rootTs);
    await waitFor(() => posts.length === 4, { message: "internal directory lookup" });
    t.assert.deepEqual(directoryOffered, [true]);
    const output = prompts.at(-1).filter(m => m.role === "tool").flatMap(m => m.content)
      .find(part => part.toolCallId === "directory-test")?.output;
    const directory = typeof output.value === "string" ? JSON.parse(output.value) : output.value;
    t.assert.deepEqual(directory.members, [{
      source: "slack_workspace", name: "Studio", inWorkspace: true, slackDisplayName: "Studio",
      slackUserId: "USTUDIO", email: "studio@example.test",
    }]);
    t.assert.ok(JSON.stringify(posts[3]).includes("<@USTUDIO>"), "outbound Slack reply tags the looked-up colleague");

    // A weekly task that stays in this internal thread is saved without an approval card.
    await mention(channel, "#e2e weekly", `${slackBase}.000280`, rootTs);
    await waitFor(() => posts.length === 5, { message: "reply after saving the weekly task" });
    t.assert.equal(posts[4].thread_ts, rootTs);
    t.assert.equal(progress.length, 4, "one card per mention with a visible tool");
    await waitFor(() => progress.every(card => deleted.includes(card.ts)), { message: "all temporary cards removed" });
    t.assert.ok(!posts.some(p => JSON.stringify(p).includes("eve_input:")), "no approval card");
    t.assert.deepEqual(await t.query(`SELECT r.kind, r.visibility, c."channelId" FROM reminder r JOIN chat c ON c.id = r."chatId"
      WHERE r."organizationId" = $1 AND r.title = 'Weekly planning'`, [team.id]), [{ kind: "weekly", visibility: "org", channelId: `${channel}:${rootTs}` }]);

    // No public reply exists under this mention. A DM click must resume that thread and leave the reply in review.
    const root = `${slackBase}.000300`;
    await mention(shared, "#e2e schedule", root);
    const card = await waitFor(() => posts.find(p => JSON.stringify(p).includes("eve_input:")), { message: "DM approval" });
    t.assert.deepEqual(directoryOffered, [true, false], "the Slack Connect turn has no directory tool");
    // Slack opens the DM by user ID with a link to the question. The card follows in the DM channel that Slack returned.
    t.assert.equal(posts.find(p => p.channel === memberId).markdown_text, `https://slack.example.test/archives/${shared}/p${root.replace(".", "")}`);
    t.assert.equal(card.channel, dm);
    t.assert.equal(card.thread_ts, undefined);
    const button = findApproval(typeof card.blocks === "string" ? JSON.parse(card.blocks) : card.blocks);
    const [connection] = await t.query(`SELECT id FROM slack_connection WHERE "organizationId" = $1`, [team.id]);
    t.assert.deepEqual(answerFromSlackAction({ actionId: button.action_id, value: button.value })?.route,
      { channelId: shared, threadTs: root, continuationToken: JSON.stringify([`${shared}:${root}`, "team", connection.id]) },
      "the button leads to the channel's thread and its session");
    await signedPost(new URLSearchParams({ payload: JSON.stringify({
      type: "block_actions", api_app_id: appId, user: { id: memberId }, team: { id: workspace }, channel: { id: dm },
      container: { type: "message", channel_id: dm, message_ts: card.ts }, message: { ts: card.ts },
      actions: [{ ...button, action_ts: `${slackBase + 2}.000100` }],
    }) }).toString(), "application/x-www-form-urlencoded");
    // The preview goes to the requester first. Slack receives the buttons in a subsequent update.
    const review = await waitFor(() => updates.find(p => JSON.stringify(p).includes("waka_ext_review_post")), { message: "DM preview after approval" });
    t.assert.equal(review.channel, dm);
    t.assert.ok(posts.some(p => p.channel === memberId && p.ts === review.ts));
    t.assert.ok(JSON.stringify(review.blocks).includes("Discussed."));
    t.assert.ok(updates.some(p => p.channel === dm && p.ts === card.ts));
    t.assert.ok(!posts.some(p => p.channel === shared));
    t.assert.ok(!progress.some(p => p.channel === shared));
    // Each time only the requester is told in the channel where to go, and nothing of the card or the draft.
    await waitFor(() => notices.length === 2, { message: "private links to the approval and the draft" });
    const inDm = ({ ts }) => `https://slack.example.test/archives/${dm}/p${ts.replace(".", "")}`;
    t.assert.deepEqual(notices, [
      { channel: shared, user: memberId, text: `This needs a step from you. I sent it to your DM with Setall. <${inDm(card)}|Open it>` },
      { channel: shared, user: memberId, text: `I sent a draft to your DM with Setall. It's posted here only after you approve it. <${inDm(review)}|Review it>` },
    ]);
    t.assert.deepEqual(await t.query(`SELECT c."channelId" FROM reminder r JOIN chat c ON c.id = r."chatId"
      WHERE r."organizationId" = $1 AND r.title = 'Shared reminder'`, [team.id]), [{ channelId: `${shared}:${root}` }]);
  } finally {
    await web?.stop();
    await fake.close();
  }
});
