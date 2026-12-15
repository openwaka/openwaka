import { createCipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";

import { test, waitFor } from "../harness.mjs";

const modelId = "anthropic/claude-sonnet-5.5";
const encryptKey = "e2e-lark-encrypt-key-32-bytes!!";
const verificationToken = "e2e-lark-verify-token-secret";
const botOpenId = "ou_bot_e2e_lark";
const memberOpenId = "ou_member_e2e_lark";

function encryptBody(plaintext) {
  const key = createHash("sha256").update(encryptKey, "utf8").digest();
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-cbc", key, iv);
  return Buffer.concat([iv, cipher.update(plaintext, "utf8"), cipher.final()]).toString("base64");
}

function signWebhook(payload) {
  const rawBody = JSON.stringify({ encrypt: encryptBody(JSON.stringify(payload)) });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomUUID();
  const signature = createHash("sha256")
    .update(timestamp, "utf8")
    .update(nonce, "utf8")
    .update(encryptKey, "utf8")
    .update(rawBody, "utf8")
    .digest("hex");
  return {
    rawBody,
    headers: {
      "Content-Type": "application/json",
      "x-lark-request-timestamp": timestamp,
      "x-lark-request-nonce": nonce,
      "x-lark-signature": signature,
    },
  };
}

function sse(part) {
  return `data: ${JSON.stringify(part)}\n\n`;
}

test("lark: admin configures app on /bots, member links via encrypted webhook, chats through Eve, unlinks and disconnects", async (t) => {
  const admin = await t.user("Lark Admin");
  const team = await t.team(admin, "Lark E2E Team");
  const member = await t.member(admin, team, "Lark Member");

  const outbound = [];
  const fakeServer = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(Buffer.from(c));
    const bodyText = Buffer.concat(chunks).toString("utf8");
    const url = req.url ?? "/";

    const sendJson = (value) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };

    // Fake AI Gateway for Eve turn
    if (url === "/v1/models/catalog") {
      return sendJson({
        models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200000 }] }],
        providerAliases: {},
      });
    }
    if (url.endsWith("/language-model")) {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      res.end([
        sse({ type: "response-metadata", id: "resp_lark_1", modelId }),
        sse({ type: "text-start", id: "t1" }),
        sse({ type: "text-delta", id: "t1", delta: "Hello from Waka on Lark!" }),
        sse({ type: "text-end", id: "t1" }),
        sse({
          type: "finish",
          finishReason: { unified: "stop", raw: "end_turn" },
          usage: {
            inputTokens: { total: 40, noCache: 40, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 12, text: 12, reasoning: 0 },
          },
        }),
      ].join(""));
      return;
    }

    // Fake Lark OpenAPI
    if (url === "/open-apis/auth/v3/tenant_access_token/internal") {
      const parsed = JSON.parse(bodyText);
      if (parsed.app_secret !== "e2e-lark-secret") {
        return sendJson({ code: 10003, msg: "invalid secret" });
      }
      return sendJson({ code: 0, tenant_access_token: "e2e_lark_tok", expire: 7200 });
    }
    if (url === "/open-apis/bot/v3/info") {
      return sendJson({ code: 0, bot: { open_id: botOpenId, app_name: "Waka E2E Bot", activate_status: 2 } });
    }
    if (url === "/open-apis/im/v1/chats/oc_e2e_dm") {
      return sendJson({ code: 0, data: { chat_mode: "p2p", chat_type: "", external: false } });
    }
    if (url.startsWith("/open-apis/im/v1/messages")) {
      outbound.push({ url, body: JSON.parse(bodyText) });
      return sendJson({ code: 0, data: { message_id: `om_out_${outbound.length}` } });
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => fakeServer.listen(0, "127.0.0.1", () => resolve()));
  const { port } = fakeServer.address();
  const fakeOrigin = `http://127.0.0.1:${port}`;

  let eve;
  let web;
  try {
    const env = {
      WAKA_LARK_API_BASE_URL: fakeOrigin,
      WAKA_E2E_GATEWAY_ORIGIN: fakeOrigin,
      WAKA_MODEL: modelId,
      AI_GATEWAY_API_KEY: "test-gateway-key",
      WAKA_E2E_BASE_SANDBOX: "1",
      WHATSAPP_ACCESS_TOKEN: "",
    };
    eve = await t.stack.startEve("lark", env);
    web = await t.stack.startWeb("lark-web", { ...env, EVE_BASE_URL: eve.url });

    // 1. Admin configures Lark on /bots.
    const adminPage = await t.page(admin);
    await adminPage.goto(`${web.url}/bots`);
    const larkCard = adminPage.getByRole("region", { name: "Team chat apps" }).getByRole("region", { name: "Lark" });
    await larkCard.getByRole("button", { name: "Configure Lark", exact: true }).click();
    await adminPage.getByLabel("App ID", { exact: true }).fill("cli_e2e_lark_app");
    await adminPage.getByLabel("App Secret", { exact: true }).fill("e2e-lark-secret");
    await adminPage.getByLabel("Encrypt Key", { exact: true }).fill(encryptKey);
    await adminPage.getByLabel("Verification Token", { exact: true }).fill(verificationToken);
    await adminPage.getByRole("button", { name: "Verify & save", exact: true }).click();
    await adminPage.getByText("Credentials verified and saved.", { exact: false }).waitFor();

    const webhookInput = adminPage.locator('input[readonly]').first();
    const webhookUrl = await webhookInput.inputValue();
    t.assert.match(webhookUrl, /\/eve\/v1\/lark\//);
    const connectionId = webhookUrl.split("/eve/v1/lark/")[1];
    await adminPage.locator("form").getByRole("button", { name: "Close", exact: true }).click();
    await larkCard.getByText("Connected as Waka E2E Bot", { exact: true }).waitFor();

    // 2. Verify live url_verification handshake against Eve route.
    const handshake = signWebhook({ type: "url_verification", token: verificationToken, challenge: "ch_e2e_ok" });
    const verifyRes = await fetch(`${eve.url}/eve/v1/lark/${connectionId}`, {
      method: "POST",
      headers: handshake.headers,
      body: handshake.rawBody,
    });
    t.assert.equal(verifyRes.status, 200);
    t.assert.deepEqual(await verifyRes.json(), { challenge: "ch_e2e_ok" });

    // 3. Member opens /bots, sees connected bot (no Settings/Disconnect), generates binding code.
    const memberPage = await t.page(member);
    await memberPage.goto(`${web.url}/bots`);
    const memberLark = memberPage.getByRole("region", { name: "Team chat apps" }).getByRole("region", { name: "Lark" });
    await memberLark.getByText("Connected as Waka E2E Bot", { exact: true }).waitFor();
    t.assert.equal(await memberLark.getByRole("button", { name: "Settings", exact: true }).count(), 0);
    t.assert.equal(await memberLark.getByRole("button", { name: "Disconnect", exact: true }).count(), 0);

    let bindPosts = 0;
    memberPage.on("request", (req) => {
      if (req.method() === "POST" && req.url().endsWith("/channels/lark/binding")) bindPosts += 1;
    });

    await memberLark.getByRole("button", { name: "Link account", exact: true }).click();
    const codeInput = memberPage.locator('input[readonly]').first();
    await codeInput.waitFor();
    const bindCode = await codeInput.inputValue();
    t.assert.match(bindCode, /^WAKA-/);
    t.assert.equal(bindPosts, 1, "opening the link dialog must issue exactly one binding code POST");

    // 4. Send encrypted DM containing bind code to Eve webhook -> member dialog auto-closes & shows Linked!
    const bindWebhook = signWebhook({
      schema: "2.0",
      header: { event_id: `ev_bind_${randomUUID()}`, event_type: "im.message.receive_v1", token: verificationToken },
      event: {
        sender: { sender_type: "user", sender_id: { open_id: memberOpenId } },
        message: {
          chat_id: "oc_e2e_dm",
          chat_type: "p2p",
          message_id: "om_bind_1",
          message_type: "text",
          content: JSON.stringify({ text: bindCode }),
        },
      },
    });
    const bindRes = await fetch(`${eve.url}/eve/v1/lark/${connectionId}`, {
      method: "POST",
      headers: bindWebhook.headers,
      body: bindWebhook.rawBody,
    });
    t.assert.equal(bindRes.status, 200);
    await memberLark.getByRole("button", { name: "Unlink", exact: true }).waitFor({ timeout: 20_000 });

    // 5. Send real chat DM through Eve -> receive Schema 2.0 Markdown card reply from Waka!
    const chatWebhook = signWebhook({
      schema: "2.0",
      header: { event_id: `ev_chat_${randomUUID()}`, event_type: "im.message.receive_v1", token: verificationToken },
      event: {
        sender: { sender_type: "user", sender_id: { open_id: memberOpenId } },
        message: {
          chat_id: "oc_e2e_dm",
          chat_type: "p2p",
          message_id: "om_chat_1",
          message_type: "text",
          content: JSON.stringify({ text: "Say hi" }),
        },
      },
    });
    const chatRes = await fetch(`${eve.url}/eve/v1/lark/${connectionId}`, {
      method: "POST",
      headers: chatWebhook.headers,
      body: chatWebhook.rawBody,
    });
    t.assert.equal(chatRes.status, 200);
    await waitFor(
      () => outbound.some((msg) => JSON.stringify(msg.body).includes("Hello from Waka on Lark!")),
      { timeout: 60_000, label: "Lark reply card from Eve turn" },
    );

    // 6. Member unlinks and admin disconnects.
    await memberLark.getByRole("button", { name: "Unlink", exact: true }).click();
    await memberLark.getByRole("button", { name: "Link account", exact: true }).waitFor();

    await adminPage.reload();
    await larkCard.getByRole("button", { name: "Disconnect", exact: true }).click();
    await adminPage.getByRole("alertdialog").getByRole("button", { name: "Disconnect", exact: true }).click();
    await larkCard.getByRole("button", { name: "Configure Lark", exact: true }).waitFor();

    t.assert.deepEqual(adminPage.errors, []);
    t.assert.deepEqual(memberPage.errors, []);
  } finally {
    await web?.stop();
    await eve?.stop();
    await new Promise((resolve) => fakeServer.close(() => resolve()));
  }
}, { timeout: 240_000 });
