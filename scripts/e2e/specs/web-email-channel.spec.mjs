import { test } from "../harness.mjs";

const address = "waka@e2e.example.test";
const EMAIL = { WAKA_EMAIL_ADDRESS: address, WAKA_EMAIL_WEBHOOK_SECRET: `whsec_${Buffer.from("e2e-email-webhook-secret").toString("base64")}`, WAKA_EMAIL_ORGS: "*" };

test("Chat apps shows Waka's email address and an approval from an email opens for its requester only", async (t) => {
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
      const zh = await open(ana, "/channels", { locale: "zh", viewport: { width, height: 844 } });
      const email = zh.getByRole("region", { name: "邮件", exact: true });
      await email.getByText("1 封邮件待确认").waitFor();
      await email.getByRole("button", { name: "管理" }).click();
      const review = zh.getByRole("dialog");
      await review.getByText(held.preview).waitFor();
      await t.screenshot(zh, "email-confirm-" + width, { caption: "Only the sender can review the held message before Waka acts." });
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
    await t.screenshot(page, "email-dialog", { caption: "The dialog shows Waka's address, the member's own address and which team handles the emails." });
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
    await request.route(`**/api/approvals/${single}`, route => route.request().method() === "POST"
      ? route.fulfill({ json: { ok: true, outcome: "approved" } }) : route.fallback());
    await request.getByRole("button", { name: "Approve", exact: true }).click();
    await request.getByText("Approved — Waka is continuing and will reply on your email thread.").waitFor();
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
