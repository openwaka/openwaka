import { createReminder, db, refusedResultOf, ensureChat, imessageMemberOf, startImessageBinding, tables } from "@waka/db";
import { eq, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { createHmac, randomInt, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { registerHooks } from "node:module";
import { after, before, describe, it } from "node:test";
import { setTimeout } from "node:timers/promises";
import { linkedWelcome } from "./chat-link-copy";
import { connectAuthKey, signInInstructions } from "./connector-sign-in";
import { eveInteractions } from "./eve-interaction-fixture";
import { imessageAuth } from "./imessage-auth";

// A stand-in for Linq: it verifies nothing, records what Waka sends and serves the files members send.
const sent: { path: string; body: { message?: { parts?: { value?: string }[]; idempotency_key?: string } } }[] = [];
const read: string[] = [];
let rejectNext = false;
/** Keeps the next message Waka sends on its way until `until` settles. */
let hold: { arrived: () => void; until: Promise<void> } | undefined;
const linq = createServer((request, response) => {
  let raw = "";
  request.on("data", (chunk) => { raw += chunk; });
  request.on("end", async () => {
    const path = request.url ?? "";
    if (request.method === "GET" && path.startsWith("/media/")) return response.end(`bytes of ${path.slice("/media/".length)}`);
    if (request.method === "POST" && path.endsWith("/messages")) sent.push({ path, body: JSON.parse(raw) });
    if (hold && path.endsWith("/messages")) {
      const { arrived, until } = hold;
      hold = undefined;
      arrived();
      await until;
    }
    if (path.endsWith("/read")) read.push(path.split("/").at(-2)!);
    response.setHeader("content-type", "application/json");
    if (rejectNext && path.endsWith("/messages")) {
      rejectNext = false;
      return response.writeHead(403).end(JSON.stringify({ message: "Delivery refused" }));
    }
    response.end(JSON.stringify({ chat_id: path.split("/").at(-2), message: { id: randomUUID(), parts: [], created_at: new Date().toISOString() } }));
  });
});

const SECRET = `whsec_${Buffer.from("imessage-channel-test-secret").toString("base64")}`;
const LINE = "+14155550100";
const tag = randomUUID().slice(0, 8);
const orgId = randomUUID();
const userId = randomUUID();
const memberId = randomUUID();
// The welcome after linking depends on the connector keys, which a local .env may set.
const savedEnv = { ...process.env, OOMOL_PROJECT_API_KEY: "", CHANNEL_SECRET_KEY: "imessage-channel-tests-only" };
// tsx loads the channel as CommonJS. Chat SDK exposes only its import condition.
const hook = registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error;
      return next(specifier, { ...context, conditions: [...context.conditions, "import"] });
    }
  },
});

type Sent = { address: string; message: unknown; options: { idempotencyKey?: string; auth?: { authenticator: string; attributes: Record<string, unknown> } } };
const turns: Sent[] = [];
let disconnect: (() => Promise<void>) | undefined;

function signed(event: unknown, secret = SECRET) {
  const body = JSON.stringify(event);
  const id = `msg_${randomUUID()}`;
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const signature = createHmac("sha256", Buffer.from(secret.slice("whsec_".length), "base64")).update(`${id}.${timestamp}.${body}`).digest("base64");
  return new Request("https://waka.example/eve/v1/imessage", {
    method: "POST", body,
    headers: { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": timestamp, "webhook-signature": `v1,${signature}` },
  });
}

function received(chatId: string, handle: string, text: string, over: { isGroup?: boolean; line?: string; parts?: object[] } = {}) {
  return {
    api_version: "v3", event_type: "message.received", event_id: randomUUID(), created_at: new Date().toISOString(),
    data: {
      id: randomUUID(), direction: "inbound", service: "iMessage", sent_at: new Date().toISOString(),
      chat: { id: chatId, is_group: over.isGroup ?? false, owner_handle: { id: randomUUID(), handle: over.line ?? LINE, is_me: true, service: "iMessage" } },
      sender_handle: { id: randomUUID(), handle, is_me: false, service: "iMessage" },
      parts: over.parts ?? [{ type: "text", value: text }],
    },
  };
}

/** Delivers one webhook and waits for the work Chat SDK does after it answers. */
async function deliver(request: Request) {
  const { channel } = await import("../channels/imessage");
  const route = channel.routes.find((candidate) => candidate.method === "POST");
  assert.ok(route && route.transport !== "websocket");
  const tasks: Promise<unknown>[] = [];
  const from = (address: string) => ({
    send: async (message: unknown, options: Sent["options"]) => { turns.push({ address, message, options }); },
    respond: async () => undefined,
  });
  const response = await route.handler(request, { from, waitUntil: (task: Promise<unknown>) => { tasks.push(task); } } as never);
  await Promise.all(tasks);
  return response;
}

const newHandle = () => `+1415${randomInt(1_000_000, 10_000_000)}`;

/** Links `handle` to the test member through `chatId` the way a member does: the code, then YES. */
async function link(chatId: string, handle: string) {
  const { code } = await startImessageBinding(memberId);
  await deliver(signed(received(chatId, handle, code)));
  await deliver(signed(received(chatId, handle, "YES")));
  assert.equal((await imessageMemberOf(handle))?.memberId, memberId);
}

before(async () => {
  await new Promise<void>((resolve) => linq.listen(0, "127.0.0.1", resolve));
  await db.insert(tables.user).values({ id: userId, name: "Ana", email: `${userId}@example.com`, emailVerified: true });
  await db.insert(tables.organization).values({ id: orgId, name: "Corner Shop", slug: `imsg-channel-${tag}` });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
});

after(async () => {
  hook.deregister();
  process.env = savedEnv;
  await disconnect?.();
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  await db.delete(tables.user).where(eq(tables.user.id, userId));
  await db.$client.end();
  await new Promise((resolve) => linq.close(resolve));
});

describe("imessage channel", { concurrency: 1 }, () => {
  it("answers 503 until the deployment sets the line, the API key and the webhook secret", async () => {
    process.env = { ...savedEnv, LINQ_API_KEY: "test", LINQ_WEBHOOK_SECRET: SECRET, LINQ_PHONE_NUMBER: "" };
    const response = await deliver(signed(received("chat-off", "+14155550001", "hello")));
    assert.equal(response.status, 503);
    assert.equal(sent.length, 0);
  });

  it("rejects a webhook that Linq did not sign", async () => {
    process.env = {
      ...savedEnv, BETTER_AUTH_URL: "https://waka.example", LINQ_API_KEY: "test", LINQ_WEBHOOK_SECRET: SECRET, LINQ_PHONE_NUMBER: LINE,
      LINQ_API_BASE_URL: `http://127.0.0.1:${(linq.address() as AddressInfo).port}`,
    };
    const { configuredImessage } = await import("../channels/imessage");
    const active = await configuredImessage();
    assert.ok(active);
    disconnect = () => active.state.disconnect();

    const forged = signed(received("chat-forged", "+14155550002", "hello"), `whsec_${Buffer.from("another secret").toString("base64")}`);
    assert.equal((await deliver(forged)).status, 401);
    assert.equal(sent.length, 0);
  });

  it("sends a stranger the sign-in link and starts no turn", async () => {
    const chatId = `chat-${randomUUID()}`;
    const response = await deliver(signed(received(chatId, `+1415${Date.now().toString().slice(-7)}`, "hello")));
    assert.equal(response.status, 200);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.path.endsWith(`/chats/${chatId}/messages`), true);
    assert.match(sent[0]!.body.message?.parts?.[0]?.value ?? "", /link iMessage:\nhttps:\/\/waka\.example\/login/);
    assert.equal(turns.length, 0);
  });

  it("ignores group chats and messages to another line of the account", async () => {
    sent.length = 0;
    const handle = `+1415${Date.now().toString().slice(-7)}`;
    assert.equal((await deliver(signed(received(`chat-${randomUUID()}`, handle, "hello", { isGroup: true })))).status, 200);
    assert.equal((await deliver(signed(received(`chat-${randomUUID()}`, handle, "hello", { line: "+14155550199" })))).status, 200);
    assert.equal(sent.length, 0);
    assert.equal(turns.length, 0);
  });

  it("links a sender after they confirm, then starts turns as that member in a session of their own", async () => {
    sent.length = 0;
    const chatId = `chat-${randomUUID()}`;
    const handle = `+1415${(Date.now() + 1).toString().slice(-7)}`;
    const { code } = await startImessageBinding(memberId);
    await deliver(signed(received(chatId, handle, `Link me to Waka: ${code}`)));
    assert.match(sent.at(-1)!.body.message?.parts?.[0]?.value ?? "", /^Link this number to Waka for Corner Shop\? Reply YES/);
    assert.equal(await imessageMemberOf(handle), null);
    await deliver(signed(received(chatId, handle, "YES")));
    assert.equal(sent.at(-1)!.body.message?.parts?.[0]?.value, linkedWelcome.en("Corner Shop"));
    assert.equal(turns.length, 0);

    const event = received(chatId, handle, "What is on today?");
    await deliver(signed(event));
    assert.equal(turns.length, 1);
    const [turn] = turns as [Sent];
    assert.equal(turn.address, JSON.stringify([`linq:${chatId}`, memberId]));
    assert.equal(turn.options.idempotencyKey, event.data.id);
    assert.equal(turn.options.auth?.authenticator, "waka-imessage");
    assert.deepEqual(turn.options.auth?.attributes, { imessageHandle: handle, imessageThreadId: `linq:${chatId}`, orgId, userId, memberId });
    assert.equal(sent.length, 2);
  });

  it("runs a question asked before linking after one YES, and only once", async () => {
    const [chatId, handle] = [`chat-${randomUUID()}`, newHandle()];
    const lastText = () => sent.at(-1)!.body.message?.parts?.[0]?.value ?? "";
    turns.length = 0;
    await deliver(signed(received(chatId, handle, "Which orders to Lisbon are late?")));
    await link(chatId, handle);
    assert.equal(lastText(), 'Linked to Corner Shop. You wrote: "Which orders to Lisbon are late?". Shall I go on with it now?\nReply YES to do it now, or NO to skip it.');
    assert.equal(turns.length, 0);
    const { rows: copies } = await db.execute<{ key_prefix: string }>(sql`SELECT key_prefix FROM (SELECT key_prefix, value FROM chat_state_cache UNION ALL SELECT key_prefix, value FROM chat_state_lists) saved WHERE value LIKE '%Lisbon%'`);
    assert.deepEqual(copies, []);
    const yes = received(chatId, handle, "Yes!");
    await deliver(signed(yes));
    assert.deepEqual(turns.map(({ address, message, options }) => [address, message, options.idempotencyKey, options.auth?.attributes.memberId]),
      [[JSON.stringify([`linq:${chatId}`, memberId]), "Which orders to Lisbon are late?", yes.data.id, memberId]]);
    // The same webhook again starts nothing, and another YES is an ordinary message.
    await deliver(signed(yes));
    await deliver(signed(received(chatId, handle, "YES")));
    assert.deepEqual(turns.map(({ message }) => message).slice(1), ["YES"]);
  });

  it("ignores a second YES that arrives before the offer does", async () => {
    const [chatId, handle] = [`chat-${randomUUID()}`, newHandle()];
    turns.length = 0;
    await deliver(signed(received(chatId, handle, "Which orders are late?")));
    await deliver(signed(received(chatId, handle, (await startImessageBinding(memberId)).code)));
    const arrived = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    hold = { arrived: arrived.resolve, until: gate.promise };
    const linking = deliver(signed(received(chatId, handle, "YES")));
    await arrived.promise;
    await deliver(signed(received(chatId, handle, "YES")));
    const third = received(chatId, handle, "YES");
    // Times are in whole milliseconds: let the clock move on, so the offer arrives later than this YES was sent.
    await setTimeout(5);
    gate.resolve();
    await linking;
    // Sent while the offer was on its way, handled after it arrived.
    await deliver(signed(third));
    assert.equal(turns.length, 0);
    await deliver(signed(received(chatId, handle, "YES")));
    assert.deepEqual(turns.map(({ message }) => message), ["Which orders are late?"]);
  });

  it("starts no turn on NO, on a YES from before the offer, or when a move question is what YES would answer", async () => {
    const [chatId, handle] = [`chat-${randomUUID()}`, newHandle()];
    const lastText = () => sent.at(-1)!.body.message?.parts?.[0]?.value ?? "";
    turns.length = 0;
    await deliver(signed(received(chatId, handle, "Which orders are late?")));
    await link(chatId, handle);
    const early = received(chatId, handle, "yes");
    early.data.sent_at = new Date(Date.now() - 60_000).toISOString();
    await deliver(signed(early));
    await deliver(signed(received(chatId, handle, "no")));
    assert.equal(lastText(), "Okay. Send me a message whenever you need something.");
    assert.equal(turns.length, 0);

    // The move question closes the offer. Once that question lapses, a YES is an ordinary message.
    const other = { orgId: randomUUID(), memberId: randomUUID() };
    await db.insert(tables.organization).values({ id: other.orgId, name: "Other Shop", slug: `imsg-other-${tag}` });
    await db.insert(tables.member).values({ id: other.memberId, organizationId: other.orgId, userId, role: "member" });
    try {
      const mover = { chatId: `chat-${randomUUID()}`, handle: newHandle() };
      await deliver(signed(received(mover.chatId, mover.handle, "Which orders are late?")));
      await link(mover.chatId, mover.handle);
      assert.match(lastText(), /You wrote: "Which orders are late\?"/);
      await deliver(signed(received(mover.chatId, mover.handle, (await startImessageBinding(other.memberId)).code)));
      assert.match(lastText(), /Reply YES to move it to Other Shop/);
      await db.execute(sql`DELETE FROM chat_state_cache WHERE cache_key LIKE ${`%imessage-link:${mover.handle}`}`);
      await deliver(signed(received(mover.chatId, mover.handle, "yes")));
      assert.deepEqual(turns.map(({ message }) => message), ["yes"]);
      assert.equal((await imessageMemberOf(mover.handle))?.memberId, memberId);
    } finally {
      await db.delete(tables.organization).where(eq(tables.organization.id, other.orgId));
    }
  });

  it("closes the offer when it could not be sent", async (t) => {
    const warn = t.mock.method(console, "warn", () => undefined);
    const [chatId, handle] = [`chat-${randomUUID()}`, newHandle()];
    await deliver(signed(received(chatId, handle, "Which orders are late?")));
    await deliver(signed(received(chatId, handle, (await startImessageBinding(memberId)).code)));
    rejectNext = true;
    await deliver(signed(received(chatId, handle, "YES")));
    assert.ok(warn.mock.calls.some(({ arguments: [text] }) => text === "Could not send the iMessage linked reply"));
    turns.length = 0;
    await deliver(signed(received(chatId, handle, "YES")));
    assert.deepEqual(turns.map(({ message }) => message), ["YES"]);
  });

  it("delivers both messages when two arrive at the same time", async () => {
    const chatId = `chat-${randomUUID()}`;
    const handle = newHandle();
    await link(chatId, handle);
    turns.length = 0;
    const first = received(chatId, handle, "Book the meeting room");
    const second = received(chatId, handle, "for Friday at 10");
    await Promise.all([deliver(signed(first)), deliver(signed(second))]);
    assert.deepEqual(turns.map((turn) => turn.options.idempotencyKey).sort(), [first.data.id, second.data.id].sort());
  });

  it("gives Waka a file the member sends, downloaded from Linq when the turn needs it", async () => {
    const chatId = `chat-${randomUUID()}`;
    const handle = newHandle();
    await link(chatId, handle);
    const url = `http://127.0.0.1:${(linq.address() as AddressInfo).port}/media/receipt.jpg`;
    const media = { type: "media", id: randomUUID(), url, filename: "receipt.jpg", mime_type: "image/jpeg", size_bytes: 16 };
    await deliver(signed(received(chatId, handle, "", { parts: [media] })));
    const parts = turns.at(-1)!.message as { type: string; data?: URL; filename?: string }[];
    const file = parts.find((part) => part.type === "file");
    assert.ok(file?.data);
    assert.equal(file.filename, "receipt.jpg");
    assert.equal(file.data.protocol, "chat-sdk-file:");
    const { channel } = await import("../channels/imessage");
    const { fetchFile } = (channel as unknown as { adapter: { fetchFile(url: string): Promise<{ bytes: Buffer } | null> } }).adapter;
    assert.equal((await fetchFile(file.data.href))?.bytes.toString(), "bytes of receipt.jpg");
  });

  it("does not spend a stranger's sign-in link on an empty message", async () => {
    sent.length = 0;
    const chatId = `chat-${randomUUID()}`;
    const handle = newHandle();
    await deliver(signed(received(chatId, handle, "")));
    assert.equal(sent.length, 0);
    await deliver(signed(received(chatId, handle, "hello")));
    assert.equal(sent.length, 1);
    assert.match(sent[0]!.body.message?.parts?.[0]?.value ?? "", /link iMessage:\nhttps:\/\/waka\.example\/login/);
  });

  it("marks a one-to-one message read when it has no answer, and leaves groups alone", async () => {
    const [chatId, group, handle] = [`chat-${randomUUID()}`, `chat-${randomUUID()}`, newHandle()];
    await deliver(signed(received(chatId, handle, "hello")));
    sent.length = 0;
    read.length = 0;
    await deliver(signed(received(chatId, handle, "hello again")));
    await deliver(signed(received(group, handle, "hello", { isGroup: true })));
    assert.equal(sent.length, 0);
    assert.deepEqual(read, [chatId]);
  });

  it("sends a sign-in link as the whole address in the chat's language, then how it ended, only to the linked chat", async () => {
    const [chatId, handle] = [`chat-${randomUUID()}`, newHandle()];
    await link(chatId, handle);
    const { configuredImessage } = await import("../channels/imessage");
    const adapter = Reflect.get((await configuredImessage())!.channel, "adapter");
    const threadId = `linq:${chatId}`;
    const url = `https://waka.example/connect/${"a_b-c_".repeat(80)}`;
    const instructions = signInInstructions({ locale: "zh", scope: "personal", serviceName: "Gmail" });
    const signIn = { name: connectAuthKey({ service: "gmail", scope: "personal", callId: "c" }), displayName: "Gmail", url, instructions };
    const request = { kind: "sign-in", prompt: "", signIn };
    const { view, run } = eveInteractions([{ interactionId: "i1", request }]);
    const context = (id: string) => ({
      state: {}, view, thread: { id, async startTyping() {} },
      session: { auth: { current: imessageAuth({ organizationId: orgId, userId, memberId } as never, { handle, threadId }) } },
    });
    const opened = { type: "interaction.opened", data: { interactionId: "i1", subject: { turnId: "turn" }, request } };
    sent.length = 0;
    const texts = () => sent.map((message) => message.body.message?.parts?.map((part) => part.value).join(""));
    await run(() => adapter["interaction.opened"](opened, context("linq:another")));
    assert.equal(sent.length, 0);
    const chat = context(threadId);
    await run(() => adapter["interaction.opened"](opened, chat));
    assert.deepEqual(texts(), [`${instructions}\n\n${url}`]);
    await run(() => adapter["interaction.settled"]({ type: "interaction.settled", data: { interactionId: "i1", outcome: "accepted" } }, chat));
    assert.equal(texts()[1], "✅ Gmail 已连接\n正在接着处理你刚才的请求…");
    assert.equal(sent.length, 2);
  });

  it("adds the link to the run to a stopped run and to a result with a gap", async () => {
    const chatId = `chat-${randomUUID()}`;
    await link(chatId, newHandle());
    const { deliverImessage, deliverScheduledImessage } = await import("../channels/imessage");
    const { dispatchDueReminders } = await import("./scheduled-run");
    const { recordScheduledOutcome, failScheduledRun } = await import("./scheduled-result");
    const threadId = `linq:${chatId}`;
    const chat = await ensureChat({ platform: "imessage", channelId: threadId, threadRootId: memberId, organizationId: orgId, chatType: "p2p" });
    const at = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 60_000);
    const task = await createReminder({ organizationId: orgId, createdByUserId: userId, chatId: chat.id, title: "Digest", instruction: "Check.",
      visibility: "personal", timeZone: "UTC", schedule: { kind: "once", at: at.toISOString().slice(0, 16) }, now: new Date(at.getTime() - 60_000) });
    const jobs: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
    await dispatchDueReminders(async (job) => { jobs.push(job); }, undefined, { reminderIds: [task.id] });
    const { auth } = jobs[0]!;
    const attrs = auth.attributes as Record<string, unknown>;
    const segmentId = String(attrs.scheduledSegmentId);
    await recordScheduledOutcome(segmentId, "blocked");
    sent.length = 0;
    rejectNext = true;
    await deliverScheduledImessage(auth, segmentId, "The site was down.", "key", threadId);
    const refused = await db.query.message.findFirst({ where: { id: segmentId } });
    assert.equal(refused?.status, "failed");
    assert.equal(refusedResultOf(refused?.parts), "The site was down.");
    const { resendResult } = await import("./resend-result");
    sent.length = 0;
    assert.deepEqual(await resendResult({ organizationId: orgId, userId }, task.id, String(attrs.scheduledOccurrenceId)),
      { ok: true, status: "delivered" });
    const line = `View this run: https://waka.example/reminders/${task.id}?tab=runs&run=${attrs.scheduledOccurrenceId}`;
    const texts = () => sent.map((message) => message.body.message?.parts?.map((part) => part.value).join("")).join("\n");
    assert.ok(texts().includes("The site was down."));
    assert.ok(texts().includes(line), texts());
    await db.update(tables.message).set({ status: "unknown", finishedAt: null }).where(eq(tables.message.id, segmentId));
    sent.length = 0;
    await failScheduledRun(segmentId, "approval_required", (notice) => deliverImessage(threadId, notice));
    assert.match(texts(), /needs your approval/);
    assert.ok(texts().includes(line), texts());
  });
});
