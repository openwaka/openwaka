import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { after, before, describe, it } from "node:test";
import { eq, sql } from "drizzle-orm";

import {
  consumeLarkCode,
  db,
  requireRow,
  sealChannelSecret,
  startLarkBinding,
  tables,
} from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";

import { invalidateLarkConnections, larkConnectionById } from "../../lib/lark-connection";
import { computeLarkSignature, encryptLarkPayload } from "../../lib/lark-crypto";
import larkChannel, { larkSessionAddress } from "../channels/lark";
import { chatAudience } from "./chat-audience";
import { currentLarkLink, larkAuth } from "./lark-auth";
import {
  larkApprovalCard,
  larkQuestionCard,
  larkSettledApprovalCard,
  larkSignInCard,
  larkSignInEndedCard,
  parseLarkCardAction,
} from "./lark-cards";
import { decodeLarkFileUrl, larkIntake } from "./lark-intake";
import { requireMember } from "./tool-support";

const orgs = new Set<string>();
const users = new Set<string>();
const ENCRYPT_KEY = "lark-int-test-encrypt-key-secret";
const VERIFY_TOKEN = "lark-int-test-verify-token-secret";

let mockServer: Server;
let savedBaseUrl: string | undefined;
let savedChannelSecret: string | undefined;
const postedMessages: Array<{ url: string; body: unknown }> = [];

before(async () => {
  mockServer = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.from(c));
    const bodyText = Buffer.concat(chunks).toString("utf8");
    const url = req.url ?? "/";

    if (url === "/open-apis/auth/v3/tenant_access_token/internal") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0, tenant_access_token: "mock_tenant_tok", expire: 7200 }));
      return;
    }
    if (url === "/open-apis/im/v1/chats/oc_dm") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: { chat_mode: "p2p", chat_type: "", external: false } }));
      return;
    }
    if (url === "/open-apis/im/v1/chats/oc_dm_no_external") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: { chat_mode: "p2p" } }));
      return;
    }
    if (url === "/open-apis/im/v1/chats/oc_dm_external") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: { chat_mode: "p2p", chat_type: "", external: true } }));
      return;
    }
    if (url === "/open-apis/im/v1/chats/oc_internal_group") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: { chat_mode: "group", chat_type: "private", external: false } }));
      return;
    }
    if (url === "/open-apis/im/v1/chats/oc_topic_group") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: { chat_mode: "topic", chat_type: "public", external: false } }));
      return;
    }
    if (url === "/open-apis/im/v1/chats/oc_external_group") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: { chat_mode: "group", chat_type: "private", external: true } }));
      return;
    }
    if (url === "/open-apis/im/v1/chats/oc_ambiguous_group") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: { chat_mode: "group", chat_type: "private" } }));
      return;
    }
    if (url.startsWith("/open-apis/im/v1/messages")) {
      postedMessages.push({ url, body: bodyText ? JSON.parse(bodyText) : null });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: { message_id: `om_reply_${postedMessages.length}` } }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", () => resolve()));
  const addr = mockServer.address();
  assert.ok(addr && typeof addr === "object");
  savedBaseUrl = process.env.WAKA_LARK_API_BASE_URL;
  savedChannelSecret = process.env.CHANNEL_SECRET_KEY;
  process.env.WAKA_LARK_API_BASE_URL = `http://127.0.0.1:${addr.port}`;
  process.env.CHANNEL_SECRET_KEY = "test-channel-secret-key-32-bytes";
});

after(async () => {
  if (savedBaseUrl === undefined) delete process.env.WAKA_LARK_API_BASE_URL;
  else process.env.WAKA_LARK_API_BASE_URL = savedBaseUrl;
  if (savedChannelSecret === undefined) delete process.env.CHANNEL_SECRET_KEY;
  else process.env.CHANNEL_SECRET_KEY = savedChannelSecret;
  invalidateLarkConnections();
  await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  await dropTestOrgs(orgs);
  await dropTestUsers(users);
  await db.$client.end();
});

async function setupTeamAndMember() {
  const orgId = await makeTestOrg(`lark_ch_${randomUUID()}`);
  orgs.add(orgId);
  const userId = await makeTestUser();
  await db.update(tables.user).set({ emailVerified: true }).where(eq(tables.user.id, userId));
  users.add(userId);
  await makeTestMember(orgId, userId);
  const memberId = `m-${orgId}-${userId}`;

  const [connRow] = await db
    .insert(tables.larkConnection)
    .values({
      organizationId: orgId,
      domain: "lark",
      appId: `cli_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      appSecretSealed: sealChannelSecret("mock-secret"),
      encryptKeySealed: sealChannelSecret(ENCRYPT_KEY),
      verificationTokenSealed: sealChannelSecret(VERIFY_TOKEN),
      botOpenId: "ou_bot_waka",
      botName: "Waka Bot",
    })
    .returning();
  const connection = await larkConnectionById(requireRow(connRow).id);
  assert.ok(connection);
  return { orgId, userId, memberId, connection };
}

function makeSignedRequest(connectionId: string, payload: Record<string, unknown>, timestamp = String(Math.floor(Date.now() / 1000))): Request {
  const rawBody = JSON.stringify({ encrypt: encryptLarkPayload(JSON.stringify(payload), ENCRYPT_KEY) });
  const nonce = randomUUID();
  const signature = computeLarkSignature(timestamp, nonce, ENCRYPT_KEY, rawBody);
  return new Request(`http://127.0.0.1/eve/v1/lark/${connectionId}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-lark-request-timestamp": timestamp,
      "x-lark-request-nonce": nonce,
      "x-lark-signature": signature,
    },
    body: rawBody,
  });
}

function goTimeStringUtc(date = new Date()): string {
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}.${pad(date.getUTCMilliseconds(), 3)}000000 +0000 UTC m=+123456.789012345`;
}

describe("lark-cards", () => {
  it("renders approval, budget, batch, question, and connector sign-in Schema 2.0 cards", () => {
    const approval = larkApprovalCard({
      interactionId: "int_1",
      prompt: "Send email to alice@example.com?",
      options: [
        { id: "approve", label: "Approve", style: "primary" },
        { id: "deny", label: "Deny", style: "danger" },
      ],
      locale: "zh",
    });
    assert.equal(approval.schema, "2.0");
    const bodyJson = JSON.stringify(approval);
    assert.match(bodyJson, /"waka_action":"approval"/);
    assert.match(bodyJson, /批准|确认|允许/);

    const settled = larkSettledApprovalCard({ prompt: "Send email?", outcome: "accepted", locale: "en" });
    assert.equal((settled.header as Record<string, unknown>).template, "green");

    const question = larkQuestionCard({
      interactionId: "int_q1",
      prompt: "Pick a scope",
      options: [
        { id: "personal", label: "Personal" },
        { id: "team", label: "Team" },
      ],
      locale: "en",
    });
    assert.match(JSON.stringify(question), /"waka_action":"input"/);

    const signIn = larkSignInCard({ locale: "en", scope: "personal", service: "GitHub", url: "https://example.com/connect" });
    assert.match(JSON.stringify(signIn), /"type":"open_url"/);
    const ended = larkSignInEndedCard({ locale: "en", scope: "personal", service: "GitHub", ending: "connected", account: "octocat" });
    assert.match(JSON.stringify(ended), /octocat/);

    assert.deepEqual(
      parseLarkCardAction({ waka_action: "budget", interaction_id: "i1", option_id: "approve", budget_micros: "500000" }),
      { kind: "budget", interactionId: "i1", optionId: "approve", budgetMicros: "500000" },
    );
    assert.equal(parseLarkCardAction({ waka_action: "budget", interaction_id: "i1", option_id: "deny", budget_micros: "500000" }), null);
  });
});

describe("lark intake, webhook, audience, and live link revocation", () => {
  it("handles group @mentions, rich text/attachments, DM binding codes, and rejects group binding codes", async () => {
    const { memberId, connection } = await setupTeamAndMember();
    const { code } = await startLarkBinding(memberId, connection.id);

    // Group message without @bot is ignored.
    const ignored = await larkIntake({
      event: {
        sender: { sender_type: "user", sender_id: { open_id: "ou_alice" } },
        message: { chat_id: "oc_internal_group", chat_type: "group", message_id: "om_1", message_type: "text", content: '{"text":"hello everyone"}' },
      },
    }, connection);
    assert.equal(ignored.kind, "ignore");

    // Sending binding code in a group chat is refused.
    const groupBind = await larkIntake({
      event: {
        sender: { sender_type: "user", sender_id: { open_id: "ou_alice" } },
        message: {
          chat_id: "oc_internal_group",
          chat_type: "group",
          message_id: "om_2",
          message_type: "text",
          content: JSON.stringify({ text: `@_user_1 ${code}` }),
          mentions: [{ key: "@_user_1", id: { open_id: connection.botOpenId }, name: "Waka Bot" }],
        },
      },
    }, connection);
    assert.equal(groupBind.kind, "reply");
    if (groupBind.kind === "reply") assert.match(groupBind.text, /direct message/i);

    // Redeeming binding code in p2p DM succeeds.
    const dmBind = await larkIntake({
      event: {
        sender: { sender_type: "user", sender_id: { open_id: "ou_alice" } },
        message: { chat_id: "oc_dm", chat_type: "p2p", message_id: "om_3", message_type: "text", content: JSON.stringify({ text: code }) },
      },
    }, connection);
    assert.equal(dmBind.kind, "reply");
    if (dmBind.kind === "reply") assert.match(dmBind.text, /Linked to Waka/);

    // Mentioning @bot in group with post + embedded image yields a turn with stripped text and lark-file:// attachment.
    const turn = await larkIntake({
      event: {
        sender: { sender_type: "user", sender_id: { open_id: "ou_alice" } },
        message: {
          chat_id: "oc_internal_group",
          chat_type: "group",
          message_id: "om_4",
          root_id: "om_root_9",
          message_type: "post",
          content: JSON.stringify({
            zh_cn: {
              title: "Weekly",
              content: [[{ tag: "text", text: "@_user_1 summarize this" }, { tag: "img", image_key: "img_123" }]],
            },
          }),
          mentions: [{ key: "@_user_1", id: { open_id: connection.botOpenId }, name: "Waka Bot" }],
        },
      },
    }, connection);
    assert.equal(turn.kind, "turn");
    if (turn.kind === "turn") {
      assert.equal(turn.rootId, "om_root_9");
      assert.equal(turn.text, "Weekly summarize this");
      assert.ok(Array.isArray(turn.content));
      const filePart = turn.content.find((p) => p.type === "file");
      assert.ok(filePart && filePart.type === "file" && typeof filePart.data === "string");
      assert.deepEqual(decodeLarkFileUrl(filePart.data), {
        connectionId: connection.id,
        messageId: "om_4",
        type: "image",
        fileKey: "img_123",
      });
    }
  });

  it("verifies webhook handshake, event_id dedup, card operator checks, audience isolation, and live unbind revocation", async () => {
    const { memberId, connection } = await setupTeamAndMember();
    const { code } = await startLarkBinding(memberId, connection.id);
    const linked = await consumeLarkCode(connection.id, "ou_bob", code);
    assert.equal(linked.status, "linked");

    const route = larkChannel.routes.find((candidate) => candidate.transport !== "websocket");
    assert.ok(route);

    const sends: Array<{ address: string; message: unknown; options: unknown }> = [];
    const responds: Array<{ address: string; answers: unknown; options: unknown }> = [];
    const pendingTasks: Promise<unknown>[] = [];
    const makeArgs = (connectionId: string) => ({
      params: { connectionId },
      requestIp: null,
      waitUntil: (task: Promise<unknown>) => { pendingTasks.push(task); },
      from: (address: string) => ({
        send: async (message: unknown, options: unknown) => {
          sends.push({ address, message, options });
          return {} as never;
        },
        respond: async (answers: unknown, options: unknown) => {
          responds.push({ address, answers, options });
          return {} as never;
        },
      }),
    }) as never;

    // 1. url_verification challenge succeeds.
    const verifyRes = await route.handler(
      makeSignedRequest(connection.id, { type: "url_verification", token: VERIFY_TOKEN, challenge: "ch_xyz" }),
      makeArgs(connection.id),
    );
    assert.equal(verifyRes.status, 200);
    assert.deepEqual(await verifyRes.json(), { challenge: "ch_xyz" });

    // 2. Unencrypted plaintext webhook rejected with 401.
    const plainRes = await route.handler(
      new Request(`http://127.0.0.1/eve/v1/lark/${connection.id}`, {
        method: "POST",
        body: JSON.stringify({ type: "url_verification", token: VERIFY_TOKEN, challenge: "ch_xyz" }),
      }),
      makeArgs(connection.id),
    );
    assert.equal(plainRes.status, 401);

    // 3. im.message.receive_v1 dispatches once and deduplicates repeat event_id.
    const msgEvent = {
      schema: "2.0",
      header: { event_id: `ev_${randomUUID()}`, event_type: "im.message.receive_v1", token: VERIFY_TOKEN },
      event: {
        sender: { sender_type: "user", sender_id: { open_id: "ou_bob" } },
        message: { chat_id: "oc_dm", chat_type: "p2p", message_id: "om_msg_1", message_type: "text", content: '{"text":"hello waka"}' },
      },
    };
    const r1 = await route.handler(makeSignedRequest(connection.id, msgEvent), makeArgs(connection.id));
    assert.equal(r1.status, 200);
    await Promise.all(pendingTasks.splice(0));
    assert.equal(sends.length, 1);

    const r2 = await route.handler(makeSignedRequest(connection.id, msgEvent), makeArgs(connection.id));
    assert.equal(r2.status, 200);
    await Promise.all(pendingTasks.splice(0));
    assert.equal(sends.length, 1, "duplicate event_id must be ignored");

    // 4. card.action.trigger enforces requester identity and routes approval answer to the exact session address.
    const boundRow = await db.query.larkBinding.findFirst({ where: { memberId }, columns: { boundAt: true } });
    const boundAtIso = boundRow!.boundAt!.toISOString();
    const expectedAddress = larkSessionAddress(connection.id, "oc_internal_group", "om_root_1", memberId, boundAtIso);
    const cardMsgId = `om_card_${randomUUID().slice(0, 8)}`;
    await db.execute(sql`
      INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
      VALUES ('lark-card', ${`${connection.id}:${cardMsgId}`}, ${JSON.stringify({
        address: expectedAddress,
        memberId,
        openId: "ou_bob",
        boundAt: boundAtIso,
        chatId: "oc_internal_group",
        chatType: "group",
        rootId: "om_root_1",
        interactionId: "int_approve_1",
        kind: "approval",
        prompt: "Delete draft?",
        locale: "en",
      })}, now() + interval '1 hour')
    `);

    // Another user clicking the card is rejected without dispatching respond().
    const strangerClick = await route.handler(
      makeSignedRequest(connection.id, {
        schema: "2.0",
        header: { event_id: `ev_${randomUUID()}`, event_type: "card.action.trigger", token: VERIFY_TOKEN },
        event: {
          operator: { open_id: "ou_stranger" },
          context: { open_message_id: cardMsgId, open_chat_id: "oc_internal_group" },
          action: { value: { waka_action: "approval", interaction_id: "int_approve_1", option_id: "approve" } },
        },
      }),
      makeArgs(connection.id),
    );
    assert.equal(strangerClick.status, 200);
    await Promise.all(pendingTasks.splice(0));
    assert.equal(responds.length, 0);

    // The requesting member clicking Approve succeeds (including Go time.Time.String() timestamp header)
    // and returns a locked processing card.
    const ownerClick = await route.handler(
      makeSignedRequest(connection.id, {
        schema: "2.0",
        header: { event_id: `ev_${randomUUID()}`, event_type: "card.action.trigger", token: VERIFY_TOKEN },
        event: {
          operator: { open_id: "ou_bob" },
          context: { open_message_id: cardMsgId, open_chat_id: "oc_internal_group" },
          action: { value: { waka_action: "approval", interaction_id: "int_approve_1", option_id: "approve" } },
        },
      }, goTimeStringUtc()),
      makeArgs(connection.id),
    );
    assert.equal(ownerClick.status, 200);
    const ownerJson = await ownerClick.json() as { card?: { type?: string; data?: { schema?: string } } };
    assert.equal(ownerJson.card?.type, "raw");
    assert.equal(ownerJson.card?.data?.schema, "2.0");
    await Promise.all(pendingTasks.splice(0));
    assert.equal(responds.length, 1);
    assert.equal(responds[0]?.address, expectedAddress);
    assert.deepEqual(responds[0]?.answers, [{ interactionId: "int_approve_1", optionId: "approve" }]);

    // 5. chatAudience distinguishes DM, internal group, and external group.
    const memberObj = {
      memberId,
      orgId: connection.organizationId,
      userId: (await db.query.member.findFirst({ where: { id: memberId }, columns: { userId: true } }))!.userId,
      boundAt: boundRow!.boundAt!,
      larkConnectionId: connection.id,
      larkOpenId: "ou_bob",
    };
    assert.deepEqual(
      await chatAudience({ current: larkAuth(memberObj, { chatId: "oc_dm", chatType: "p2p" }) }),
      { audience: "direct" },
    );
    assert.deepEqual(
      await chatAudience({ current: larkAuth(memberObj, { chatId: "oc_dm_no_external", chatType: "p2p" }) }),
      { audience: "direct" },
    );
    assert.deepEqual(
      await chatAudience({ current: larkAuth(memberObj, { chatId: "oc_dm_external", chatType: "p2p" }) }),
      { audience: "unknown" },
    );
    assert.deepEqual(
      await chatAudience({ current: larkAuth(memberObj, { chatId: "oc_internal_group", chatType: "group", rootId: "om_root_1" }) }),
      { audience: "private", room: [connection.id, "oc_internal_group"] },
    );
    assert.deepEqual(
      await chatAudience({ current: larkAuth(memberObj, { chatId: "oc_topic_group", chatType: "group", rootId: "om_root_1" }) }),
      { audience: "private", room: [connection.id, "oc_topic_group"] },
    );
    assert.deepEqual(
      await chatAudience({ current: larkAuth(memberObj, { chatId: "oc_external_group", chatType: "group", rootId: "om_root_1" }) }),
      { audience: "external", room: [connection.id, "oc_external_group"] },
    );
    assert.deepEqual(
      await chatAudience({ current: larkAuth(memberObj, { chatId: "oc_ambiguous_group", chatType: "group", rootId: "om_root_1" }) }),
      { audience: "unknown" },
    );

    // 6. Unbinding and rebinding invalidates pre-unbind card callbacks via boundAt check,
    // and live unbind immediately revokes currentLarkLink and requireMember.
    const dmAuth = larkAuth(memberObj, { chatId: "oc_dm", chatType: "p2p" });
    assert.equal(await currentLarkLink(dmAuth, connection.id), true);
    await requireMember({ current: dmAuth });

    await db.delete(tables.larkBinding).where(eq(tables.larkBinding.memberId, memberId));
    assert.equal(await currentLarkLink(dmAuth, connection.id), false);
    await assert.rejects(requireMember({ current: dmAuth }), /no longer linked/i);

    // Rebind the same open_id to the same member (gets a newer boundAt): clicking the pre-unbind card must be rejected.
    const rebindCode = (await startLarkBinding(memberId, connection.id)).code;
    assert.equal((await consumeLarkCode(connection.id, "ou_bob", rebindCode)).status, "linked");
    const staleCardClick = await route.handler(
      makeSignedRequest(connection.id, {
        schema: "2.0",
        header: { event_id: `ev_${randomUUID()}`, event_type: "card.action.trigger", token: VERIFY_TOKEN },
        event: {
          operator: { open_id: "ou_bob" },
          context: { open_message_id: cardMsgId, open_chat_id: "oc_internal_group" },
          action: { value: { waka_action: "approval", interaction_id: "int_approve_1", option_id: "approve" } },
        },
      }),
      makeArgs(connection.id),
    );
    assert.equal(staleCardClick.status, 200);
    await Promise.all(pendingTasks.splice(0));
    assert.equal(responds.length, 1, "pre-unbind card click must not dispatch after rebind");
  });
});
