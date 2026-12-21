import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { visitorPage } from "../analytics-page.mjs";
import { test } from "../harness.mjs";

const folder = "/tmp/openwaka-inbound-email-screenshots";
async function screenshot(t, page, name, caption) {
  await mkdir(folder, { recursive: true });
  await copyFile(await t.screenshot(page, name, { caption, fullPage: false }), folder + "/" + name + ".png");
}

async function deliver(t, origin, message) {
  const body = JSON.stringify(message);
  const response = await fetch(origin + "/api/inbound/email", { method: "POST", body, headers: {
    "X-Waka-Inbound-Signature": createHmac("sha256", t.stack.env.WAKA_INBOUND_EMAIL_WEBHOOK_SECRET).update(body).digest("hex"),
  } });
  t.assert.equal(response.status, 204);
}

test("web: workspace inbox keeps approved senders, limits edits to admins and fits a Chinese phone screen", async t => {
  const admin = await t.user("Alex Chen");
  const team = await t.team(admin, "Northwind");
  const member = await t.member(admin, team, "Maya Silva");
  const page = await visitorPage(t, admin);
  await page.setViewportSize({ width: 1280, height: 880 });
  const card = screen => screen.getByRole("region", { name: /Workspace inbox|工作区收件箱/ });
  const shot = async (screen, name, caption) => {
    const locator = card(screen);
    await locator.evaluate(el => el.scrollIntoView({ block: "center" }));
    await screen.evaluate(() => document.fonts.ready);
    await screenshot(t, screen, name, caption);
  };
  await page.goto("/team");
  const inbox = card(page);
  const empty = inbox.getByText("Nobody can email Waka's inbox yet");
  await empty.waitFor({ timeout: 60_000 });
  const address = await inbox.getByText(/@inbox\.example\.test$/).innerText();
  const link = inbox.getByRole("link", { name: "Send a test email" });
  t.assert.ok((await link.getAttribute("href")).startsWith("mailto:" + address + "?subject="));
  await inbox.getByRole("button", { name: "Copy" }).click();
  await page.getByText("Copied", { exact: true }).first().waitFor();
  await shot(page, "01-empty", "The address is ready. Incoming mail stays blocked until an admin allows a sender.");

  await deliver(t, t.base, { from: "alex@partner.io", to: address, text: "Review the proposal." });
  const copied = await t.waitFor(() => t.posthog.events.find(e => e.event === "waka_inbox_address_used" &&
    e.properties.org_id === team.id && e.properties.action === "copy"), { message: "Address copied" });
  t.assert.ok(!JSON.stringify(copied).includes(address));
  const row = (name, screen = page) => card(screen).getByRole("group", { name, exact: true });
  await inbox.getByRole("button", { name: "Allow my email" }).click();
  await row(admin.email).getByRole("button", { name: "Remove" }).click();
  await empty.waitFor();
  for (const pattern of ["acme.com", "alex@partner.io"]) {
    await inbox.getByRole("textbox").fill(pattern);
    await inbox.getByRole("button", { name: "Allow", exact: true }).click();
    await row(pattern).waitFor();
  }
  await page.reload();
  await row("acme.com").getByText("Domain").waitFor();
  await row("alex@partner.io").getByText("Email").waitFor();
  await inbox.getByText(address).waitFor();
  await shot(page, "02-admin", "Both the domain and individual address survive a reload.");
  await row("acme.com").getByRole("button", { name: "Remove" }).click();
  await row("acme.com").waitFor({ state: "detached" });
  await page.reload();
  await row("alex@partner.io").waitFor();
  t.assert.equal(await row("acme.com").count(), 0);
  await shot(page, "03-removed", "Removing the domain leaves the individual sender in place.");

  const readOnly = await t.page(member, { viewport: { width: 1280, height: 880 } });
  await readOnly.goto("/team");
  await row("alex@partner.io", readOnly).waitFor();
  t.assert.equal(await card(readOnly).getByRole("textbox").count(), 0);
  t.assert.equal(await card(readOnly).getByRole("button", { name: /Allow|Remove/ }).count(), 0);
  await shot(readOnly, "04-member", "Team members can copy the inbox address and inspect the list.");

  await t.query('UPDATE "user" SET locale=$1 WHERE id=$2', ["zh", admin.userId]);
  const mobile = await t.page(admin, { locale: "zh", viewport: { width: 375, height: 812 } });
  await mobile.goto("/team");
  await row("alex@partner.io", mobile).waitFor();
  await card(mobile).getByRole("button", { name: "允许" }).waitFor();
  t.assert.ok(await card(mobile).evaluate(el => document.documentElement.scrollWidth <= window.innerWidth &&
    [...el.querySelectorAll("input, button, a")].every(node => node.getBoundingClientRect().right <= window.innerWidth)));
  await shot(mobile, "05-mobile-zh", "The Chinese sender controls fit a 375-pixel phone.");
  for (const screen of [page, readOnly, mobile]) t.assert.deepEqual(screen.errors, []);
}, { timeout: 180_000 });

test("web: an admin approves the exact domain in chat and a signed CC produces one private summary", async t => {
  const model = "fixture/inbox";
  const mailTurns = [];
  const gateway = createServer(async (req, res) => {
    const json = value => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (req.url === "/v1/models/catalog") return json({
      models: [{ slug: model, providers: [{ provider: "fixture", providerModelId: "inbox", contextWindowTokens: 200_000 }] }],
      providerAliases: {},
    });
    if (req.method !== "POST" || !req.url.endsWith("/language-model")) return res.writeHead(404).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const prompt = JSON.stringify(body.prompt);
    const usage = { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } };
    if (prompt.includes("<untrusted-inbound-email>")) {
      mailTurns.push(body);
      return json({ content: [{ type: "text", text: "The quote is due on Friday." }], finishReason: { unified: "stop" }, usage });
    }
    const called = prompt.includes("allow-supplier");
    const edit = prompt.includes("#e2e allow supplier") && !called;
    const parts = edit ? [{
      type: "tool-call", toolCallId: "allow-supplier", toolName: "update_workspace_inbox_senders",
      input: JSON.stringify({ action: "add", pattern: "acme.com", language: "en" }),
    }] : [
      { type: "text-start", id: "r" },
      { type: "text-delta", id: "r", delta: called ? "Sender list updated." : "How can I help your team?" },
      { type: "text-end", id: "r" },
    ];
    parts.push({ type: "finish", finishReason: { unified: edit ? "tool-calls" : "stop" }, usage });
    res.writeHead(200, { "content-type": "text/event-stream" }).end(parts.map(p => "data: " + JSON.stringify(p) + "\n\n").join(""));
  }).listen(0, "127.0.0.1");
  await once(gateway, "listening");
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("inbound-email", {
      ...stackEnv, WAKA_E2E_GATEWAY_ORIGIN: "http://127.0.0.1:" + gateway.address().port,
      WAKA_MODEL: model, WAKA_MODEL_CONTEXT_TOKENS: "200000", AI_GATEWAY_API_KEY: randomUUID(),
    }, { cleanEnv: true });
    const admin = await t.user("Alex Chen");
    const team = await t.team(admin, "Northwind");
    const status = () => t.api(admin, "/api/orgs/" + team.id + "/inbound-email");
    const page = await t.page(admin, { viewport: { width: 1280, height: 880 } });
    await page.goto(web.url + "/chat", { timeout: 90_000 });
    const replies = page.locator(".is-assistant");
    await replies.filter({ hasText: "How can I help your team?" }).waitFor({ timeout: 90_000 });
    const composer = page.getByRole("textbox", { name: "Message Waka" });
    await composer.fill("#e2e allow supplier");
    await composer.press("Enter");
    const approve = replies.filter({ hasText: "acme.com" }).getByRole("button", { name: "Approve", exact: true });
    await approve.waitFor();
    t.assert.deepEqual((await status()).senders, []);
    await screenshot(t, page, "06-approval", "The admin can review the exact domain before Waka makes a change.");
    await approve.click();
    await replies.filter({ hasText: "Sender list updated." }).waitFor();
    const inbox = await status();
    t.assert.deepEqual(inbox.senders.map(s => s.pattern), ["acme.com"]);
    const message = { cc: inbox.address, from: "buyer@acme.com", text: "Please send a quote by Friday.", messageId: randomUUID() };
    await deliver(t, web.url, message);
    await deliver(t, web.url, message);
    t.assert.equal(mailTurns.length, 1);
    t.assert.ok(!mailTurns[0].tools?.length);
    await page.reload();
    const summary = replies.filter({ hasText: "The quote is due on Friday." });
    await summary.waitFor();
    t.assert.equal(await summary.count(), 1);
    await screenshot(t, page, "07-summary", "The approving admin receives one private summary even when delivery is retried.");
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web?.stop();
    gateway.closeAllConnections();
    await new Promise(resolve => gateway.close(resolve));
  }
}, { timeout: 240_000 });
