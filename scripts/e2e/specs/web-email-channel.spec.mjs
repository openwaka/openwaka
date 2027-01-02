import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { FAKE_MCP_TOKEN } from "../fake-mcp.mjs";
import { test } from "../harness.mjs";

const address = "waka@e2e.example.test";
const EMAIL = { WAKA_EMAIL_ADDRESS: address, WAKA_EMAIL_WEBHOOK_SECRET: `whsec_${Buffer.from("e2e-email-webhook-secret").toString("base64")}`, WAKA_EMAIL_ORGS: "*" };

test("Chat apps shows Setall's email address and an approval from an email opens for its requester only", async (t) => {
  const ana = await t.user("Email member");
  const first = await t.team(ana, "Email shop");
  const second = await t.team(ana, "Email studio");
  const other = await t.user("Email stranger");
  await t.team(other, "Another shop");
  const [{ id: memberId }] = await t.query('SELECT id FROM member WHERE "organizationId" = $1 AND "userId" = $2', [first.id, ana.userId]);

  /** What the channel stores when it emails an approval. The answer itself runs in email-channel.test.ts. */
  async function approval(token, fields) {
    const value = {
      status: "pending", orgId: first.id, userId: ana.userId, memberId, sessionId: "e2e-session", interactionId: token, locale: "en",
      emailSender: ana.email, emailThreadId: `resend:${ana.email}:e2e`,
      options: [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }], ...fields,
    };
    await t.query("INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at) VALUES ('openwaka:email-approval', $1, $2, now() + interval '1 day')", [token, JSON.stringify(value)]);
  }
  const single = t.uid("single-"), batch = t.uid("batch-");
  await approval(single, { prompt: "Send an email from Gmail?\nTo: lena@example.test\nSubject: Quote for 40 lamps" });
  await approval(batch, { batchSize: 3, options: [{ id: "approve", label: "Approve all" }, { id: "deny", label: "Deny" }],
    prompt: "Send 3 emails from Gmail?\n1. lena@example.test: Quote\n2. omar@example.test: Invoice\n3. kim@example.test: Follow-up" });

  const off = await t.page(ana);
  await off.goto("/channels");
  await off.getByRole("region", { name: "WhatsApp", exact: true }).waitFor();
  await off.waitForFunction(() => !document.querySelector("main [data-slot=skeleton]"));
  t.assert.equal(await off.getByRole("region", { name: "Email", exact: true }).count(), 0, "Email stays out of the page until it is configured");

  const web = await t.stack.startWeb("email-channel", EMAIL);
  const pages = [];
  const open = async (person, path, options) => {
    const page = await t.page(person, options);
    pages.push(page);
    await page.goto(web.url + path, { waitUntil: "domcontentloaded" });
    return page;
  };
  try {
    await t.query('UPDATE "user" SET locale=$1 WHERE id=$2', ["zh", ana.userId]);
    const [membership] = await t.query('SELECT id FROM member WHERE "organizationId" = $1 AND "userId" = $2', [second.id, ana.userId]);
    const held = {
      token: crypto.randomUUID(), userId: ana.userId, email: ana.email, orgId: second.id, memberId: membership.id,
      subject: "本周销售汇总", preview: "请整理各门店本周的销售额，列出增长最快的三家门店。", attachments: 1,
    };
    await t.query("INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at) VALUES ($1, $2, $3, now() + interval '1 day')",
      ["openwaka:email-confirm:" + ana.userId, held.token, JSON.stringify(held)]);
    for (const width of [1280, 390]) {
      const retry = await open(ana, `/approvals/${single}`, { locale: "zh", viewport: { width, height: 844 } });
      let attempts = 0;
      await retry.route("**/eve/v1/email/approvals", route => {
        t.assert.deepEqual(route.request().postDataJSON(), { token: single, optionId: "approve" });
        return ++attempts === 1 ? route.fulfill({ status: 503, json: { error: "response_unconfirmed" } })
          : route.fulfill({ json: { ok: true, outcome: "approved" } });
      });
      await retry.getByRole("button", { name: "批准", exact: true }).click({ timeout: 60_000 });
      await retry.getByRole("alert").getByText("暂时无法确认是否已批准。你可以重试。").waitFor();
      t.assert.equal(attempts, 1);
      await t.screenshot(retry, "approval-retry-" + width, { caption: "An unconfirmed answer leaves the request open for another attempt." });
      await retry.getByRole("button", { name: "重试" }).click();
      await retry.getByText("已批准。Setall 会继续处理，并在你的邮件会话里回复。").waitFor();
      t.assert.equal(attempts, 2);
      t.assert.deepEqual(retry.errors, ["HTTP 503 /eve/v1/email/approvals"]);
      await retry.close();
      const zh = await open(ana, "/channels", { locale: "zh", viewport: { width, height: 844 } });
      const email = zh.getByRole("region", { name: "邮件", exact: true });
      await email.getByText("1 封邮件待确认").waitFor();
      await email.getByRole("button", { name: "管理" }).click();
      const review = zh.getByRole("dialog");
      await review.getByText(held.preview).waitFor();
      await t.screenshot(zh, "email-confirm-" + width, { caption: "Only the sender can review the held message before Setall acts." });
      // The original lives in the fake Resend inbox in email-channel.test.ts.
      const action = width === 1280 ? "confirm" : "dismiss";
      await zh.route("**/eve/v1/email/confirm", route => {
        t.assert.deepEqual(route.request().postDataJSON(), { token: held.token, action, orgId: second.id });
        return route.fulfill({ json: { ok: true } });
      });
      await review.getByRole("button", { name: action === "confirm" ? "确认是我发的" : "不是我发的" }).click();
      await review.getByText(held.preview).waitFor({ state: "detached" });
      t.assert.deepEqual(zh.errors, []);
      await zh.close();
    }
    await t.query("DELETE FROM chat_state_cache WHERE key_prefix=$1", ["openwaka:email-confirm:" + ana.userId]);
    await t.query('UPDATE "user" SET locale=$1 WHERE id=$2', ["en", ana.userId]);
    const page = await open(ana, "/channels");
    const row = page.getByRole("region", { name: "Personal chat apps" }).getByRole("region", { name: "Email", exact: true });
    await row.getByRole("button", { name: "Manage", exact: true }).waitFor({ timeout: 60_000 });
    await page.waitForFunction(() => !document.querySelector("main [data-slot=skeleton]"));
    await t.screenshot(page, "email-row", { caption: "Email is a personal chat app that needs no linking." });
    await row.getByRole("button", { name: "Manage", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText(`Sending from: ${ana.email}`).waitFor();
    await dialog.getByText(address).first().waitFor();
    t.assert.equal(await dialog.getByRole("link", { name: "Write an email" }).getAttribute("href"), `mailto:${address}`);
    await t.screenshot(page, "email-dialog", { caption: "The dialog shows Setall's address, the member's own address and which team handles the emails." });
    const saved = page.waitForResponse(response => response.request().method() === "PUT" && response.url().endsWith("/channels/email"));
    await dialog.getByRole("combobox", { name: "Team for your emails" }).click();
    await page.getByRole("option", { name: "Email shop" }).click();
    t.assert.equal((await (await saved).json()).defaultOrgId, first.id);
    t.assert.notEqual(first.id, second.id);
    t.assert.deepEqual(page.errors, []);

    const request = await open(ana, `/approvals/${single}`);
    await request.getByRole("button", { name: "Approve", exact: true }).waitFor({ timeout: 60_000 });
    await t.screenshot(request, "approval-single", { caption: "An approval that arrived by email, on the web." });
    // The seeded request has no agent session, so the answer is mocked here.
    await request.route("**/eve/v1/email/approvals", route => route.fulfill({ json: { ok: true, outcome: "approved" } }));
    await request.getByRole("button", { name: "Approve", exact: true }).click();
    await request.getByText("Approved — Setall is continuing and will reply on your email thread.").waitFor();
    await t.screenshot(request, "approval-approved", { caption: "After approving, the page says where the answer will arrive." });
    t.assert.deepEqual(request.errors, []);

    const list = await open(ana, `/approvals/${batch}`, { viewport: { width: 390, height: 844 } });
    await list.getByRole("button", { name: "Approve all (3)" }).waitFor({ timeout: 60_000 });
    await list.getByText("reply to the email with their numbers").waitFor();
    await t.screenshot(list, "approval-batch-mobile", { caption: "A batch on a phone: the button approves every item, single items need the email reply." });

    const stranger = await open(other, `/approvals/${single}`);
    await stranger.getByText("This approval link has expired or belongs to another account.").waitFor({ timeout: 60_000 });
    t.assert.equal(await stranger.getByText("lena@example.test").count(), 0);
    await t.screenshot(stranger, "approval-stranger", { caption: "Another account sees nothing of the request." });
  } finally {
    for (const page of pages) await page.close().catch(() => {});
    await web.stop();
  }
}, { timeout: 240_000 });

// With WAKA_E2E_PREBUILT this runs next start and Eve in separate processes. Never intercept the decision POST here.
test("web decisions and confirmed email replies resume the original Eve interaction", async t => {
  const owner = await t.user("Order reviewer");
  const team = await t.team(owner, "Test shop");
  const { server } = await t.api(owner, `/api/orgs/${team.id}/mcp-servers`, {
    method: "POST", body: { name: "Orders", url: t.mcp.url, auth: { type: "bearer", token: FAKE_MCP_TOKEN } },
  });
  const model = "anthropic/claude-sonnet-5.6";
  const gateway = createServer(async (req, res) => {
    if (req.url === "/v1/models/catalog") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      models: [{ slug: model, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.6", contextWindowTokens: 200_000 }] }], providerAliases: {},
    }));
    if (!req.url.endsWith("/language-model")) return res.writeHead(404).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const prompt = JSON.stringify(JSON.parse(Buffer.concat(chunks).toString()).prompt);
    const call = prompt.includes("#e2e cancel order") && (
      !prompt.includes("order-search") ? ["order-search", "integration_search", { source: "mcp" }]
        : !prompt.includes("order-write") ? ["order-write", "integration_execute", { actionId: `mcp:${server.id}:cancel_order`, input: { id: "stock-17" } }] : null);
    const parts = call ? [{ type: "tool-call", toolCallId: call[0], toolName: call[1], input: JSON.stringify(call[2]) }]
      : [{ type: "text-start", id: "r" }, { type: "text-delta", id: "r", delta: "Order reviewed." }, { type: "text-end", id: "r" }];
    parts.push({ type: "finish", finishReason: { unified: call ? "tool-calls" : "stop" }, providerMetadata: { gateway: { cost: "0.0001" } },
      usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } } });
    res.writeHead(200, { "content-type": "text/event-stream" }).end(parts.map(part => `data: ${JSON.stringify(part)}\n\n`).join(""));
  }).listen(0, "127.0.0.1");
  await once(gateway, "listening");
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...env } = t.stack.env;
    web = await t.stack.startWeb("email-resume", { ...env, ...EMAIL, WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${gateway.address().port}`,
      AI_GATEWAY_API_KEY: "test-gateway-key", WAKA_MODEL: model, WAKA_E2E_BASE_SANDBOX: "1" }, { cleanEnv: true });
    async function receive(subject, text, parent) {
      const id = randomUUID(), time = String(Math.floor(Date.now() / 1000));
      const mail = { id, message_id: `<${id}@example.test>`, from: owner.email, to: [address], created_at: new Date().toISOString(),
        subject, text, headers: parent ? { "In-Reply-To": parent.message_id } : {}, authentication: { dmarc: parent ? "fail" : "pass" }, attachments: [] };
      t.mail.incoming.set(id, mail);
      const body = JSON.stringify({ type: "email.received", created_at: mail.created_at, data: { ...mail, email_id: id } });
      const signature = createHmac("sha256", "e2e-email-webhook-secret").update(`${id}.${time}.${body}`).digest("base64");
      const accepted = await fetch(web.url + "/eve/v1/email", { method: "POST", body, headers: {
        "content-type": "application/json", "svix-id": id, "svix-timestamp": time, "svix-signature": "v1," + signature,
      } });
      t.assert.equal(accepted.status, 200, await accepted.text());
      if (parent) {
        const headers = { cookie: owner.cookie, "content-type": "application/json" };
        const inbox = await fetch(web.url + `/api/orgs/${team.id}/channels/email`, { headers });
        const { pending: [held] } = await inbox.json();
        t.assert.equal(held.preview, text);
        const confirmed = await fetch(web.url + "/eve/v1/email/confirm", { method: "POST", headers,
          body: JSON.stringify({ token: held.token, action: "confirm", orgId: team.id }) });
        t.assert.equal(confirmed.status, 200, await confirmed.text());
      }
      return mail;
    }
    for (const via of ["web", "reply"]) for (const decision of ["Approve", "Deny"]) {
      const since = t.mail.cursor(), count = t.mcp.calls.length;
      const mail = await receive("Order " + decision, "#e2e cancel order stock-17");
      const card = await t.mail.waitFor(row => row.to === owner.email && row.text?.includes("/approvals/"), { since, timeout: 60_000 });
      t.assert.equal(t.mcp.calls.length, count);
      const page = await t.page(owner);
      await page.goto(web.url + card.text.match(/\/approvals\/[\w-]+/)[0]);
      const outcome = decision === "Approve" ? "approved" : "denied";
      let parent = mail;
      if (via === "web") {
        const answer = page.waitForResponse(response => response.request().method() === "POST" && response.url().includes("/approvals"));
        await page.getByRole("button", { name: decision, exact: true }).click({ timeout: 60_000 });
        const response = await answer;
        t.assert.equal(response.status(), 200, await response.text());
        t.assert.equal((await response.json()).outcome, outcome);
      } else {
        parent = await receive(card.subject, decision.toLowerCase(), card);
      }
      const result = await t.mail.waitFor(row => row.to === owner.email && row.text?.includes("Order reviewed."), { since, timeout: 60_000 });
      await page.reload();
      await page.getByText(decision === "Approve" ? "Approved" : "Denied", { exact: true }).first().waitFor();
      await t.screenshot(page, `email-${via}-${outcome}`, { caption: `The decision by ${via} appears after reloading the request.` });
      t.assert.deepEqual(page.errors, []);
      for (const row of [card, result]) {
        t.assert.equal(row.subject, "Re: " + mail.subject);
        t.assert.equal(row.headers["In-Reply-To"], row === card ? mail.message_id : parent.message_id);
        t.assert.ok(row.headers.References.includes(mail.message_id));
      }
      t.assert.deepEqual(t.mcp.calls.slice(count).map(call => call.name), decision === "Approve" ? ["cancel_order"] : []);
      await page.close();
    }
  } finally {
    await web?.stop();
    gateway.closeAllConnections();
    gateway.close();
  }
}, { timeout: 240_000 });
