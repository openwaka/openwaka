import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, describe, it } from "node:test";

import {
  downloadLarkResource,
  getLarkBotInfo,
  getLarkChatInfo,
  invalidateLarkTokenCache,
  replyLarkMessage,
  sendLarkAttachment,
  sendLarkMessage,
  updateLarkCard,
} from "./lark-api";

let server: Server;
let baseUrl = "";
let tokenRequests = 0;
let expireFirstBotCall = false;
const recordedRequests: Array<{ method: string; url: string; auth?: string; body?: string }> = [];

before(async () => {
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const bodyText = Buffer.concat(chunks).toString("utf8");
    const url = req.url ?? "/";
    recordedRequests.push({ method: req.method ?? "GET", url, auth: req.headers.authorization, body: bodyText });

    if (url === "/open-apis/auth/v3/tenant_access_token/internal") {
      tokenRequests += 1;
      const parsed = JSON.parse(bodyText) as { app_id?: string; app_secret?: string };
      if (parsed.app_secret !== "good-secret") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ code: 10003, msg: "invalid app_secret" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0, tenant_access_token: `tok_${tokenRequests}`, expire: 7200 }));
      return;
    }

    if (url === "/open-apis/bot/v3/info") {
      if (expireFirstBotCall) {
        expireFirstBotCall = false;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ code: 99991663, msg: "token expired" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0, bot: { open_id: "ou_bot_1", app_name: "Waka Bot", activate_status: 2 } }));
      return;
    }

    if (url === "/open-apis/im/v1/chats/oc_p2p") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: { chat_mode: "p2p", chat_type: "", external: false, name: "" } }));
      return;
    }

    if (url === "/open-apis/im/v1/chats/oc_internal") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: { chat_mode: "group", chat_type: "private", external: false, name: "Engineering" } }));
      return;
    }

    if (url === "/open-apis/im/v1/chats/oc_topic") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: { chat_mode: "topic", chat_type: "public", external: false, name: "Product Topics" } }));
      return;
    }

    if (url === "/open-apis/im/v1/chats/oc_external") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: { chat_mode: "group", chat_type: "private", external: true, name: "Partner Group" } }));
      return;
    }

    if (url === "/open-apis/im/v1/chats/oc_missing_external") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: { chat_mode: "group", chat_type: "private", name: "Unknown Scope Group" } }));
      return;
    }

    if (url.startsWith("/open-apis/im/v1/messages?") || /\/open-apis\/im\/v1\/messages\/[^/]+\/reply$/.test(url)) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: { message_id: "om_sent_1" } }));
      return;
    }

    if (req.method === "PATCH" && url.startsWith("/open-apis/im/v1/messages/")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: {} }));
      return;
    }

    if (url === "/open-apis/im/v1/images") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: { image_key: "img_k1" } }));
      return;
    }

    if (url === "/open-apis/im/v1/files") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: { file_key: "file_k1" } }));
      return;
    }

    if (url.startsWith("/open-apis/im/v1/messages/om_1/resources/fk_ok")) {
      res.writeHead(200, {
        "Content-Type": "text/plain",
        "Content-Disposition": 'attachment; filename="report.txt"',
      });
      res.end("hello lark");
      return;
    }

    if (url.startsWith("/open-apis/im/v1/messages/om_1/resources/fk_big")) {
      res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(30 * 1024 * 1024) });
      res.end();
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  invalidateLarkTokenCache();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("lark-api", () => {
  it("caches tenant_access_token and refreshes once on expired token code", async () => {
    invalidateLarkTokenCache();
    tokenRequests = 0;
    const creds = { domain: "lark" as const, appId: "cli_test", appSecret: "good-secret", baseUrl };

    const info1 = await getLarkBotInfo(creds);
    assert.deepEqual(info1, { openId: "ou_bot_1", appName: "Waka Bot", activateStatus: 2 });
    assert.equal(tokenRequests, 1);

    // Second call uses cached token.
    await getLarkChatInfo(creds, "oc_internal");
    assert.equal(tokenRequests, 1);

    // Expired token triggers one transparent refresh.
    expireFirstBotCall = true;
    const info2 = await getLarkBotInfo(creds);
    assert.equal(info2.openId, "ou_bot_1");
    assert.equal(tokenRequests, 2);
  });

  it("distinguishes P2P, internal/topic groups, and external groups via chat_mode", async () => {
    const creds = { domain: "lark" as const, appId: "cli_test", appSecret: "good-secret", baseUrl };
    const p2p = await getLarkChatInfo(creds, "oc_p2p");
    assert.equal(p2p.chatMode, "p2p");
    assert.equal(p2p.chatType, undefined);
    assert.equal(p2p.external, false);

    const internal = await getLarkChatInfo(creds, "oc_internal");
    assert.equal(internal.chatMode, "group");
    assert.equal(internal.chatType, "private");
    assert.equal(internal.external, false);

    const topic = await getLarkChatInfo(creds, "oc_topic");
    assert.equal(topic.chatMode, "topic");
    assert.equal(topic.chatType, "public");
    assert.equal(topic.external, false);

    const external = await getLarkChatInfo(creds, "oc_external");
    assert.equal(external.chatMode, "group");
    assert.equal(external.external, true);

    const missingExternal = await getLarkChatInfo(creds, "oc_missing_external");
    assert.equal(missingExternal.chatMode, "group");
    assert.equal(missingExternal.external, null);
  });

  it("sends, replies in thread, updates cards, uploads attachments, and enforces 25 MB download cap", async () => {
    const creds = { domain: "lark" as const, appId: "cli_test", appSecret: "good-secret", baseUrl };
    const sent = await sendLarkMessage(creds, { receiveId: "oc_1", msgType: "text", content: '{"text":"hi"}' });
    assert.equal(sent.messageId, "om_sent_1");

    const replied = await replyLarkMessage(creds, {
      messageId: "om_root",
      msgType: "interactive",
      content: '{"schema":"2.0"}',
      replyInThread: true,
    });
    assert.equal(replied.messageId, "om_sent_1");

    await updateLarkCard(creds, { messageId: "om_card", card: { schema: "2.0" } });

    const imgSent = await sendLarkAttachment(creds, {
      chatId: "oc_1",
      filename: "chart.png",
      data: Buffer.from([137, 80, 78, 71]),
      mimeType: "image/png",
    });
    assert.equal(imgSent.messageId, "om_sent_1");

    const pdfSent = await sendLarkAttachment(creds, {
      chatId: "oc_1",
      replyToMessageId: "om_root",
      replyInThread: true,
      filename: "deck.pdf",
      data: Buffer.from("%PDF-1.4"),
      mimeType: "application/pdf",
    });
    assert.equal(pdfSent.messageId, "om_sent_1");

    const downloaded = await downloadLarkResource(creds, { messageId: "om_1", fileKey: "fk_ok", type: "file" });
    assert.equal(downloaded.bytes.toString("utf8"), "hello lark");
    assert.equal(downloaded.filename, "report.txt");
    assert.equal(downloaded.mediaType, "text/plain");

    await assert.rejects(
      downloadLarkResource(creds, { messageId: "om_1", fileKey: "fk_big", type: "file" }),
      /limit/i,
    );
  });
});
