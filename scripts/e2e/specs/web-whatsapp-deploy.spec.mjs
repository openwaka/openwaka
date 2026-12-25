import { createHmac, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

import { createMigratedDatabase, dropDatabase, localDatabaseUrl } from "../../local-db.mjs";
import { test, waitFor } from "../harness.mjs";

const password = "local-e2e-password-only";
const phoneNumberId = "100000000000001";
const displayNumber = "15550001111";
const accessToken = "mock-access-token";
const appSecret = "mock-app-secret";
const verifyToken = "mock-verify-token";
const sender = "5511955551234";
const introduction = "Hi, I'm Waka, your team's AI coworker.";
const question = "Which orders are late?";
const questionAnswer = "Two orders are late.";
const replyTo = (prompt) => prompt.includes(question) ? questionAnswer
  : prompt.includes("opened web chat with you for the first time") ? introduction : null;
const emailSetupNotice = "Email isn't ready: verify a sending domain in Resend (Vercel → your project → Integrations → Resend).";

test("a fresh install accepts public sign-ups, uploads a skill and reports AI Gateway setup errors", async (t) => {
  const dbURL = localDatabaseUrl(t.stack.env.DATABASE_URL, `waka_e2e_deploy_${randomUUID().slice(0, 8)}`);
  await createMigratedDatabase(dbURL);
  const db = new pg.Pool({ connectionString: dbURL });
  const sent = [];
  const cards = [];
  const asked = [];
  let aiGatewayError;
  let emailCode;
  const graph = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.headers["x-e2e-host"] === "api.resend.com") {
      if (req.method === "GET" && req.url === "/domains") {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
          data: [{ name: "pending.example.test", status: "pending" }],
        }));
      } else if (req.method === "POST" && req.url === "/emails") {
        emailCode = JSON.parse(Buffer.concat(chunks).toString()).subject.match(/^\d{6}/)?.[0];
        res.writeHead(200, { "content-type": "application/json" }).end("{}");
      } else {
        res.writeHead(404).end();
      }
      return;
    }
    if (req.headers["x-e2e-host"] === "ai-gateway.vercel.sh") {
      if (req.method === "GET" && req.url === "/v1/models/catalog") {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
          models: [{ slug: "anthropic/claude-sonnet-5.6", providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.6", contextWindowTokens: 200_000 }] }],
          providerAliases: {},
        }));
      } else if (aiGatewayError) {
        res.writeHead(403, { "content-type": "application/json" }).end(JSON.stringify({ error: aiGatewayError }));
      } else if (req.method === "POST" && req.url?.endsWith("/language-model") && replyTo(Buffer.concat(chunks).toString())) {
        const prompt = Buffer.concat(chunks).toString();
        if (prompt.includes(question)) asked.push(prompt);
        const parts = [
          { type: "text-start", id: "intro" },
          { type: "text-delta", id: "intro", delta: replyTo(prompt) },
          { type: "text-end", id: "intro" },
          { type: "finish", finishReason: { unified: "stop" }, usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } } },
        ];
        res.writeHead(200, { "content-type": "text/event-stream" }).end(parts.map((part) => `data: ${JSON.stringify(part)}\n\n`).join(""));
      } else {
        res.writeHead(404).end();
      }
      return;
    }
    if (req.headers.authorization !== `Bearer ${accessToken}` || !req.url?.endsWith(`/${phoneNumberId}/messages`)) {
      res.writeHead(401).end();
      return;
    }
    const message = JSON.parse(Buffer.concat(chunks).toString());
    if (message.status === "read") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ success: true }));
      return;
    }
    if (message.type === "text") sent.push(message);
    if (message.type === "interactive") cards.push(message);
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ messaging_product: "whatsapp", messages: [{ id: "wamid.mock" }] }));
  });
  let web;
  try {
    await new Promise((resolve) => graph.listen(0, "127.0.0.1", resolve));
    const webEnv = {
      DATABASE_URL: dbURL,
      BETTER_AUTH_URL: "",
      BETTER_AUTH_SECRET: t.stack.env.BETTER_AUTH_SECRET,
      WAKA_LOCAL_BLOB_DIR: join(t.stack.env.WAKA_LOCAL_BLOB_DIR, "deploy"),
      WHATSAPP_API_URL: `http://127.0.0.1:${graph.address().port}`,
      WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${graph.address().port}`,
      WAKA_E2E_RESEND_ORIGIN: `http://127.0.0.1:${graph.address().port}`,
      WAKA_MULTI_TEAM: "1",
      AI_GATEWAY_API_KEY: "mock-gateway-token",
      NODE_OPTIONS: `--import=${fileURLToPath(new URL("../fetch-redirect.mjs", import.meta.url))}`,
    };
    // A partial configuration must leave both the console and webhook unavailable.
    web = await t.stack.startWeb("whatsapp-deploy", { ...webEnv, WHATSAPP_DISPLAY_NUMBER: displayNumber }, { cleanEnv: true });

    const ownerEmail = "owner@example.test";
    const page = await t.page(null);
    await page.goto(web.url + "/login");
    await page.getByRole("button", { name: "New here? Create an account" }).click();
    await page.getByLabel("Work email").fill(ownerEmail);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await t.screenshot(page, "password-sign-up", { caption: "A deployment without a Resend key accepts password sign-up." });
    await page.getByRole("button", { name: "Create account", exact: true }).click();
    // A new account names its team first. With no chat app set up, the only choice is web.
    await page.waitForURL((url) => url.pathname === "/onboarding/org", { timeout: 60_000 });
    t.assert.equal(await page.getByRole("radio").count(), 0);
    await t.createTeamInBrowser(page, "Owner Team");
    await page.getByRole("button", { name: "Finish setup" }).click();
    await page.waitForURL((url) => url.pathname === "/chat", { timeout: 60_000 });
    // Web chat is the home page; with no chat app set up it shows no chat-app hint.
    await page.getByRole("textbox", { name: "Message Waka" }).waitFor({ timeout: 30_000 });
    t.assert.equal(await page.getByRole("note").count(), 0);

    const { rows: [owner] } = await db.query(
      'SELECT m."organizationId", m.role FROM member m JOIN "user" u ON m."userId" = u.id WHERE u.email = $1',
      [ownerEmail],
    );
    t.assert.equal(owner.role, "admin");
    const orgId = owner.organizationId;
    const newcomer = await t.page(null);
    await newcomer.goto(web.url + "/login");
    await newcomer.getByRole("button", { name: "New here? Create an account" }).click();
    await newcomer.getByLabel("Work email").fill("uninvited@example.test");
    await newcomer.getByLabel("Password", { exact: true }).fill(password);
    await t.screenshot(newcomer, "public-sign-up", { caption: "The existing installation shows account creation on its login page." });
    await newcomer.getByRole("button", { name: "Create account", exact: true }).click();
    await t.createTeamInBrowser(newcomer, "Newcomer Team");
    await newcomer.getByRole("button", { name: "Finish setup" }).click();
    await newcomer.waitForURL((url) => url.pathname === "/chat", { timeout: 60_000 });
    await newcomer.locator(".is-assistant").filter({ hasText: introduction }).waitFor({ timeout: 60_000 });
    t.assert.equal(await newcomer.getByRole("note").count(), 0);
    const { rows: memberships } = await db.query(
      'SELECT m."organizationId", m.role FROM member m JOIN "user" u ON m."userId" = u.id WHERE u.email = $1',
      ["uninvited@example.test"],
    );
    t.assert.equal(memberships.length, 1);
    t.assert.notEqual(memberships[0].organizationId, orgId);
    t.assert.equal(memberships[0].role, "admin");
    await t.screenshot(newcomer, "public-sign-up-chat", { caption: "An account created without an invitation names its own team, finishes setup and sees Waka's introduction in chat." });
    const signedIn = await t.page(null);
    await signedIn.goto(web.url + "/login");
    await signedIn.getByLabel("Work email").fill(ownerEmail);
    await signedIn.getByLabel("Password", { exact: true }).fill(password);
    await signedIn.getByRole("button", { name: "Sign in", exact: true }).click();
    await signedIn.waitForURL("**/chat");

    const upload = await signedIn.request.post(web.url + `/api/orgs/${orgId}/skills/import`, {
      multipart: {
        file: { name: "SKILL.md", mimeType: "text/markdown", buffer: Buffer.from("---\nname: deploy-check\ndescription: Verify the deployment's skill upload.\n---\nReturn a greeting.\n") },
      },
    });
    t.assert.equal(upload.status(), 200, await upload.text());
    await signedIn.goto(web.url + "/skills");
    await signedIn.getByText("deploy-check", { exact: true }).first().waitFor();

    await signedIn.goto(web.url + "/members");
    await signedIn.getByRole("button", { name: "Invite people" }).click();
    await signedIn.getByLabel("Emails", { exact: true }).fill("invitee@example.test");
    await signedIn.getByRole("button", { name: "Create invitations" }).click();
    await signedIn.getByText("Copy each link and share it privately with the invitee.").waitFor();
    await signedIn.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: web.url });
    await signedIn.getByRole("button", { name: "Copy link" }).click();
    const inviteLink = await signedIn.evaluate(() => navigator.clipboard.readText());
    t.assert.match(inviteLink, /\/invite\/[\w-]+$/);

    const invitee = await t.page(null, { viewport: { width: 390, height: 844 } });
    await invitee.goto(inviteLink);
    await invitee.getByRole("button", { name: "New here? Create an account" }).click();
    t.assert.equal(await invitee.getByLabel("Work email").inputValue(), "invitee@example.test");
    await invitee.getByLabel("Password", { exact: true }).fill(password);
    await invitee.getByRole("button", { name: "Create account", exact: true }).click();
    await invitee.waitForURL("**/chat");

    await invitee.goto(web.url + "/members");
    await invitee.getByRole("heading", { name: "Members", exact: true }).waitFor();
    t.assert.equal(await invitee.getByText(emailSetupNotice, { exact: true }).count(), 0);

    const authPath = web.url + "/api/auth/organization/";
    const hiddenInvites = await invitee.request.get(authPath + `list-invitations?organizationId=${orgId}`);
    t.assert.equal(hiddenInvites.status(), 403);
    const team = await invitee.request.get(authPath + `get-full-organization?organizationId=${orgId}`);
    t.assert.deepEqual((await team.json()).invitations, []);

    const webhookPath = "/eve/v1/whatsapp";
    t.assert.equal((await fetch(web.url + webhookPath)).status, 503);
    const unconfigured = "WhatsApp isn't set up yet";
    for (const [page, role, status] of [
      [signedIn, "owner", "Not set up · Once it's on, your team can message Waka on WhatsApp."],
      [invitee, "member", "Not available yet — ask your admin"],
    ]) {
      await page.goto(web.url + "/channels");
      const card = page.getByRole("region", { name: "WhatsApp" });
      await card.getByText(status, { exact: true }).waitFor();
      t.assert.deepEqual(await card.locator("p").allTextContents(), [status]);
      t.assert.equal(await card.getByRole("button").count(), 0);
      await t.screenshot(page, "whatsapp-unconfigured-" + role, { caption: "The " + role + " sees WhatsApp isn't available; only the owner gets the setup step." });
    }
    await invitee.goto(web.url + "/channels?connect=whatsapp");
    const unavailable = invitee.getByRole("dialog", { name: "WhatsApp" });
    await unavailable.getByText(unconfigured, { exact: true }).waitFor();
    t.assert.deepEqual(await unavailable.locator("p").allTextContents(), [unconfigured]);
    t.assert.equal(await unavailable.getByRole("link", { name: "Open WhatsApp and send" }).count(), 0);
    await t.screenshot(invitee, "whatsapp-unconfigured-link", { caption: "A direct link shows the same unconfigured notice." });
    // With no chat app set up, web chat shows no chat-app hint.
    await invitee.goto(web.url + "/overview");
    await invitee.waitForURL((url) => url.pathname === "/chat");
    await invitee.getByRole("textbox", { name: "Message Waka" }).waitFor();
    t.assert.equal(await invitee.getByRole("note").count(), 0);

    await web.stop();
    aiGatewayError = { type: "customer_verification_required", message: "AI Gateway requires a valid credit card on file" };
    web = await t.stack.startWeb("whatsapp-deploy", {
      ...webEnv,
      RESEND_API_KEY: "re_pending_fixture",
      WHATSAPP_PHONE_NUMBER_ID: phoneNumberId,
      WHATSAPP_DISPLAY_NUMBER: displayNumber,
      WHATSAPP_ACCESS_TOKEN: accessToken,
      WHATSAPP_APP_SECRET: appSecret,
      WHATSAPP_VERIFY_TOKEN: verifyToken,
    }, { cleanEnv: true });
    await signedIn.goto(web.url + "/members");
    await signedIn.getByRole("status").filter({ hasText: emailSetupNotice }).waitFor();
    await t.screenshot(signedIn, "resend-setup-pending", { caption: "Admins see a setup notice while their sending domain is pending." });
    const login = await t.page(null);
    await login.goto(web.url + "/login");
    await login.getByLabel("Work email").waitFor();
    t.assert.equal(await login.getByLabel("Password", { exact: true }).count(), 0);
    const denied = await signedIn.request.post(web.url + `/api/orgs/${orgId}/channels/whatsapp`);
    t.assert.equal(denied.status(), 403);
    t.assert.equal((await denied.json()).error, "email_verification_required");

    await web.stop();
    // Waka answers a number that is not linked only when it knows its own address, which startWeb sets.
    const { BETTER_AUTH_URL, ...addressedEnv } = webEnv;
    web = await t.stack.startWeb("whatsapp-deploy", {
      ...addressedEnv, RESEND_API_KEY: "re_ready_fixture", RESEND_EMAIL_DOMAIN: "verified.example.test",
      WHATSAPP_PHONE_NUMBER_ID: phoneNumberId, WHATSAPP_DISPLAY_NUMBER: displayNumber,
      WHATSAPP_ACCESS_TOKEN: accessToken, WHATSAPP_APP_SECRET: appSecret, WHATSAPP_VERIFY_TOKEN: verifyToken,
    }, { cleanEnv: true });
    const headers = { origin: web.url };
    const requested = await signedIn.request.post(web.url + "/api/auth/email-otp/send-verification-otp", {
      headers, data: { email: ownerEmail, type: "sign-in" },
    });
    t.assert.equal(requested.status(), 200, await requested.text());
    await waitFor(() => Boolean(emailCode), { message: "Sign-in code delivered to fake Resend" });
    const verified = await signedIn.request.post(web.url + "/api/auth/sign-in/email-otp", {
      headers, data: { email: ownerEmail, otp: emailCode },
    });
    t.assert.equal(verified.status(), 200);
    const webhook = web.url + webhookPath;
    await signedIn.goto(web.url + "/channels");
    await signedIn.getByRole("region", { name: "WhatsApp", exact: true }).getByRole("button", { name: "Connect", exact: true }).waitFor();
    await t.screenshot(signedIn, "whatsapp-configured", { caption: "Members can connect their accounts once the environment is configured." });

    const challenge = await fetch(webhook + "?" + new URLSearchParams({
      "hub.mode": "subscribe", "hub.verify_token": verifyToken, "hub.challenge": "meta-challenge",
    }));
    t.assert.equal(challenge.status, 200);
    t.assert.equal(await challenge.text(), "meta-challenge");

    const binding = await signedIn.request.post(web.url + `/api/orgs/${orgId}/channels/whatsapp`);
    t.assert.equal(binding.status(), 200);
    const { code } = await binding.json();
    function post(secret, text = code, { from = sender, button } = {}) {
      const body = JSON.stringify({
        object: "whatsapp_business_account",
        entry: [{ id: "mock-waba", changes: [{ field: "messages", value: {
          messaging_product: "whatsapp",
          metadata: { phone_number_id: phoneNumberId, display_phone_number: displayNumber },
          contacts: [{ profile: { name: "Mock Sender" }, wa_id: from }],
          messages: [{ from, id: `wamid.${randomUUID()}`, timestamp: String(Math.floor(Date.now() / 1000)),
            ...(button ? { type: "interactive", interactive: { type: "button_reply", button_reply: button } } : { type: "text", text: { body: text } }) }],
        } }] }],
      });
      const signature = createHmac("sha256", secret).update(body).digest("hex");
      return fetch(webhook, { method: "POST", body, headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${signature}` } });
    }
    t.assert.equal((await post("wrong-secret")).status, 401);
    t.assert.equal((await post(appSecret)).status, 200);
    await waitFor(() => sent.length > 0, { message: "WhatsApp reply sent through mock Graph API" });
    t.assert.equal(sent[0].to, sender);
    // The welcome follows the owner's account language (English here), not the phone number's country.
    t.assert.match(sent[0].text.body, /^Linked to Waka for Owner Team\. I'm your team's AI assistant\./);

    t.assert.equal((await post(appSecret, "Hello Waka")).status, 200);
    await waitFor(() => sent.find((message) => /needs a payment method/.test(message.text?.body)), { message: "payment setup WhatsApp reply", timeout: 45_000 });
    await signedIn.reload();
    await signedIn.getByText("AI not ready", { exact: true }).waitFor();
    await signedIn.getByText(/Add a payment method in Vercel AI Gateway/).waitFor();

    aiGatewayError = { type: "model_not_found", message: "Free tier users do not have access to this model" };
    t.assert.equal((await post(appSecret, "Try again")).status, 200);
    await waitFor(() => sent.find((message) => /current AI model is unavailable/.test(message.text?.body)), { message: "model setup WhatsApp reply", timeout: 45_000 });
    await signedIn.reload();
    await signedIn.getByText(/isn't available in AI Gateway\. Choose another model/).waitFor();
    t.assert.equal(await signedIn.getByText("WAKA_MODEL").count(), 0);

    // A question from a number that is not linked waits until it is. Then one press of the button runs it, once.
    aiGatewayError = undefined;
    const from = "5511955555678";
    const received = (messages, body) => messages.find((message) => message.to === from && body.test(message.text?.body ?? message.interactive.body.text));
    t.assert.equal((await post(appSecret, question, { from })).status, 200);
    await waitFor(() => received(sent, /entre ou crie sua conta e vincule seu WhatsApp/), { message: "sign-in reply to the new number" });
    const relink = await signedIn.request.post(web.url + `/api/orgs/${orgId}/channels/whatsapp`);
    t.assert.equal(relink.status(), 200);
    t.assert.equal((await post(appSecret, (await relink.json()).code, { from })).status, 200);
    const offer = await waitFor(() => received(cards, /You wrote/), { message: "the offer to answer the earlier question" });
    t.assert.equal(offer.interactive.body.text, `Linked to Owner Team. You wrote: "${question}". Shall I go on with it now?`);
    const [yes, no] = offer.interactive.action.buttons.map(({ reply }) => reply);
    t.assert.deepEqual([yes.title, no.title], ["Do it now", "Not now"]);
    t.assert.equal(asked.length, 0);
    t.assert.equal((await post(appSecret, "", { from, button: yes })).status, 200);
    await waitFor(() => received(sent, new RegExp(questionAnswer)), { message: "the answer to the earlier question", timeout: 45_000 });
    t.assert.equal((await post(appSecret, "", { from, button: yes })).status, 200);
    await waitFor(() => received(sent, /already answered or is no longer saved/), { message: "the reply to a second press" });
    t.assert.equal(asked.length, 1);
    const { rows: copies } = await db.query("SELECT key_prefix FROM chat_state_lists WHERE key_prefix LIKE 'whatsapp:%'");
    t.assert.deepEqual(copies, []);
  } finally {
    await web?.stop();
    await new Promise((resolve) => graph.close(resolve));
    await db.end();
    await dropDatabase(dbURL);
  }
}, { timeout: 360_000 });
