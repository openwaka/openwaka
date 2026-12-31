import { db, deleteOrganizationDatabaseRecords, grantManualCredits, readCreditBalance, refusedResultOf, requireRow, scheduledTriggerParts, startWhatsappBinding, tables, whatsappBlockedCountries, whatsappKeyPrefix, whatsappThreadId } from "@waka/db";
import { eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { createHmac, randomInt, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire, registerHooks } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { sessions } from "eve/server";

import { closeScheduledBudget, hasScheduledBudget } from "./scheduled-budget";
import { askedStep } from "./scheduled-step-fixture";
import { turnMark } from "./turn-limits";
import { expireWhatsappScheduledResults, recordScheduledReply } from "./scheduled-delivery";
import { requireMember } from "./tool-support";
import { verifyInteractiveWhatsapp, whatsappAuth } from "./whatsapp-auth";
import { STEP_ANSWERS } from "./step-answers";

const phoneNumberId = "10000002";
const displayNumber = "15550001111";
const appSecret = "test-app-secret";
const organizationId = randomUUID();
const userIds: string[] = [];
// What the channel posts to the Graph API stand-in, and the messages it hands to Eve.
const posted: { message_id?: string; to?: string; type?: string; text?: { body: string } }[] = [];
const turns: { message: unknown; context?: string[]; address: string; key?: string; turnPolicy?: unknown }[] = [];
let rejectNext = 0, rejectCode = 100;
const graph = createServer(async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  posted.push(JSON.parse(Buffer.concat(chunks).toString() || "{}"));
  response.setHeader("content-type", "application/json");
  if (rejectNext) {
    response.statusCode = rejectNext;
    rejectNext = 0;
    return response.end(JSON.stringify({ error: { code: rejectCode, message: "Delivery refused" } }));
  }
  response.end(JSON.stringify({ messages: [{ id: `wamid.out.${posted.length}` }] }));
});
let hook: ReturnType<typeof registerHooks>;

before(async () => {
  // tsx loads the channel as CommonJS. Chat SDK exposes only its import condition.
  hook = registerHooks({
    resolve(specifier, context, next) {
      try {
        return next(specifier, context);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error;
        return next(specifier, { ...context, conditions: [...context.conditions, "import"] });
      }
    },
  });
  await new Promise<void>((resolve) => graph.listen(0, "127.0.0.1", resolve));
  Object.assign(process.env, {
    WHATSAPP_PHONE_NUMBER_ID: phoneNumberId,
    WHATSAPP_DISPLAY_NUMBER: displayNumber,
    WHATSAPP_ACCESS_TOKEN: "test-token",
    WHATSAPP_APP_SECRET: appSecret,
    WHATSAPP_VERIFY_TOKEN: "test-verify-token",
    WHATSAPP_SCHEDULED_TEMPLATE: "scheduled_task_ready",
    WHATSAPP_AI_REGION_RESTRICTION: "false",
    WHATSAPP_API_URL: `http://127.0.0.1:${(graph.address() as AddressInfo).port}`,
  });
  await db.insert(tables.organization).values({ id: organizationId, name: "Shop", slug: organizationId });
});

after(async () => {
  const { configuredWhatsapp } = await import("../channels/whatsapp");
  await (await configuredWhatsapp())?.state.disconnect();
  hook.deregister();
  graph.close();
  await db.delete(tables.organization).where(eq(tables.organization.id, organizationId)).returning().then(([row]) => requireRow(row));
  await db.delete(tables.user).where(inArray(tables.user.id, userIds));
  await db.$client.end();
});

async function linkedMember(waUserId = `5511${randomInt(100_000_000, 1_000_000_000)}`) {
  const userId = randomUUID();
  const memberId = randomUUID();
  userIds.push(userId);
  await db.insert(tables.user).values({ id: userId, name: "Ana", email: `${userId}@example.test` });
  await db.insert(tables.member).values({ id: memberId, organizationId, userId, role: "member" });
  await db.insert(tables.whatsappBinding).values({ memberId, waUserId, boundAt: new Date(), teamNumber: displayNumber });
  return { userId, memberId, waUserId, threadId: whatsappThreadId(phoneNumberId, waUserId) };
}

type Member = Awaited<ReturnType<typeof linkedMember>>;

test("interactive tools and replies require the original sender, membership and business number", async () => {
  const member = await linkedMember();
  const current = whatsappAuth({ ...member, orgId: organizationId }, { waUserId: member.waUserId });
  await requireMember({ current });
  const check = (thread = member.threadId, sender = member.waUserId) => verifyInteractiveWhatsapp(current, thread, sender);
  await check();
  await assert.rejects(check(randomUUID()), /no longer linked/);
  await assert.rejects(check(member.threadId, randomUUID()), /no longer linked/);
  await db.update(tables.whatsappBinding).set({ teamNumber: "100" }).where(eq(tables.whatsappBinding.memberId, member.memberId));
  await assert.rejects(check(), /no longer linked/);
  await db.delete(tables.whatsappBinding).where(eq(tables.whatsappBinding.memberId, member.memberId));
  await assert.rejects(requireMember({ current }), /no longer linked/);
  await assert.rejects(check(), /no longer linked/);
});

const text = (body: string) => ({ type: "text", text: { body } });
const photo = (id: string) => ({ type: "image", image: { id, mime_type: "image/jpeg" } });
const voice = (id: string) => ({ type: "audio", audio: { id, mime_type: "audio/ogg", voice: true } });

function inbound(member: Member, content: ReturnType<typeof text | typeof photo | typeof voice>) {
  return { from: member.waUserId, id: `wamid.${randomUUID()}`, timestamp: String(Math.floor(Date.now() / 1000)), ...content };
}

/** A Cloud API webhook that carries `messages`, signed as Meta signs it. */
function webhook(...messages: ReturnType<typeof inbound>[]) {
  return signedWebhook({ contacts: [{ wa_id: messages[0]!.from, profile: { name: "Ana" } }], messages });
}

function signedWebhook(value: Record<string, unknown>) {
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "WABA", changes: [{ field: "messages", value: {
    messaging_product: "whatsapp",
    metadata: { phone_number_id: phoneNumberId, display_phone_number: displayNumber },
    ...value,
  } }] }] });
  return new Request("https://waka.example/eve/v1/whatsapp", {
    method: "POST",
    body,
    headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", appSecret).update(body).digest("hex")}` },
  });
}

/** Posts a webhook to the channel's route and waits for the work it started. Eve only records each message it is given. */
async function deliver(request: Request, expectedStatus = 200) {
  const { default: channel } = await import("../channels/whatsapp");
  const route = channel.routes.find((candidate) => candidate.method === "POST");
  assert.ok(route && route.transport !== "websocket");
  const work: Promise<unknown>[] = [];
  const response = await route.handler(request, {
    from: (address: string) => ({
      send: async (message: unknown, options: { context?: string[]; idempotencyKey?: string; turnPolicy?: unknown }) => {
        if (message === "simulate start failure") throw new Error("Eve unavailable");
        turns.push({ message, context: options.context, address, key: options.idempotencyKey, turnPolicy: options.turnPolicy });
      },
    }),
    waitUntil: (task: Promise<unknown>) => {
      work.push(task);
    },
  } as never);
  await Promise.all(work);
  assert.equal(response.status, expectedStatus);
}

/** The message IDs Eve was given for the member's chat: one per turn started. */
function turnsOf(member: Member) {
  const address = JSON.stringify([member.threadId, member.memberId]);
  return turns.filter((turn) => turn.address === address).map((turn) => turn.key).sort();
}

function ids(...messages: { id: string }[]) {
  return messages.map((message) => message.id).sort();
}

test("a photo, a voice note and a text in a known chat can each steer the run", async () => {
  const member = await linkedMember();
  const hello = inbound(member, text("Hello"));
  await deliver(webhook(hello));
  const together = [inbound(member, photo("MEDIA-1")), inbound(member, voice("VOICE-1")), inbound(member, text("What is in this photo?"))];
  await Promise.all(together.map((message) => deliver(webhook(message))));
  assert.deepEqual(turnsOf(member), ids(hello, ...together));
  for (const message of together) {
    assert.deepEqual(turns.find(turn => turn.key === message.id)?.turnPolicy, { mode: "steer", principal: "retain" });
  }
});

test("the first two messages of a new chat each reach Eve", async () => {
  const member = await linkedMember();
  const together = [inbound(member, text("Hi")), inbound(member, text("Are you there?"))];
  await Promise.all(together.map((message) => deliver(webhook(message))));
  assert.deepEqual(turnsOf(member), ids(...together));
});

test("a webhook that carries two photos delivers each to Eve", async () => {
  const member = await linkedMember();
  const photos = [inbound(member, photo("MEDIA-2")), inbound(member, photo("MEDIA-3"))];
  await deliver(webhook(...photos));
  assert.deepEqual(turnsOf(member), ids(...photos));
});

test("the same message delivered twice at the same time starts one turn", async () => {
  const member = await linkedMember();
  const message = inbound(member, text("Hello"));
  await Promise.all([deliver(webhook(message)), deliver(webhook(message))]);
  assert.deepEqual(turnsOf(member), ids(message));
});

test("the submitted video link goes to the original WhatsApp number", async () => {
  const member = await linkedMember();
  const auth = whatsappAuth({ ...member, orgId: organizationId }, { waUserId: member.waUserId });
  const { postVideoNotice } = await import("./video-notice");
  const text = "Your video is ready.\n\nhttps://example.com/wave.mp4?part=1&x=2";
  await postVideoNotice(auth, { platform: "whatsapp", channelId: member.threadId, chatType: "p2p" }, text, randomUUID());
  assert.equal(posted.at(-1)?.to, member.waUserId);
  assert.equal(posted.at(-1)?.text?.body, text);
});

test("links reach WhatsApp as plain addresses", async () => {
  const member = await linkedMember();
  const { deliverWhatsapp } = await import("../channels/whatsapp");
  for (const [markdown, expected] of [
    ["See https://a.example/x?y=1.", "See https://a.example/x?y=1."],
    ["Read [the report](https://a.example/r), then reply", "Read the report: https://a.example/r, then reply"],
    ["**[Q3 plan](https://a.example/_q_3_)** is ready", "*Q3 plan*: https://a.example/_q_3_ is ready"],
    ["**https://a.example/x**", "https://a.example/x"],
    ["[报告](https://a.example/r)，请看", "报告: https://a.example/r ，请看"],
    ["**[Docs](https://a.example/d)**_new_ ![Chart](https://a.example/c.png)", "*Docs*: https://a.example/d _new_ Chart: https://a.example/c.png"],
    ["**Report: https://a.example/r**", "*Report:* https://a.example/r"],
    ["# [Q3 plan](https://a.example/q)", "*Q3 plan*: https://a.example/q"],
    ["## Links: https://a.example/t\n\n# **Next** steps", "*Links:* https://a.example/t\n\n*Next steps*"],
    ["- **See [it](https://a.example)**\n- [https://a.example](https://a.example)", "- *See it*: https://a.example\n- https://a.example"],
    ["Write to me@a.example or [Ana](mailto:ana@a.example)", "Write to me@a.example or Ana: ana@a.example"],
    ["`<https://a.example>` and 5 < 6", "`<https://a.example>` and 5 < 6"],
  ] as const) {
    await deliverWhatsapp(member.threadId, { markdown });
    assert.equal(posted.at(-1)?.text?.body, expected);
  }
  // Fixed text, such as a link code reply, goes out as it is.
  await deliverWhatsapp(member.threadId, "Sign in: https://a.example");
  assert.equal(posted.at(-1)?.text?.body, "Sign in: https://a.example");
});

async function scheduledRun(member: Member) {
  const title = "Daily inventory report";
  const result = "17 orders shipped.";
  const chat = await db.insert(tables.chat).values({
    organizationId, platform: "whatsapp", channelId: member.threadId, threadRootId: member.memberId, chatType: "p2p",
  }).returning().then(([row]) => requireRow(row));
  const turnId = randomUUID();
  const runId = randomUUID();
  const trigger = scheduledTriggerParts({
    reminderId: randomUUID(), title, instruction: "Check stock.", timeZone: "UTC", scheduledAt: new Date(), executionMode: "turn",
  });
  const fields = { organizationId, chatId: chat.id, turnId };
  await db.insert(tables.message).values({ ...fields, id: turnId, role: "user", createdByUserId: member.userId, parts: JSON.parse(JSON.stringify(trigger)) });
  await db.insert(tables.message).values({ ...fields, id: runId, role: "assistant", status: "unknown", parts: [] });
  const { configuredWhatsapp } = await import("../channels/whatsapp");
  const active = await configuredWhatsapp();
  assert.ok(active);
  const auth = whatsappAuth({ orgId: organizationId, userId: member.userId, memberId: member.memberId }, { waUserId: member.waUserId, scheduledSegmentId: runId });
  return { active, auth, result, title, runId };
}

test("only the creator joining a WhatsApp run can supply an attachment and the reply posts once", async t => {
  const member = await linkedMember();
  const { active, runId } = await scheduledRun(member);
  const sender = whatsappAuth({ orgId: organizationId, ...member }, { waUserId: member.waUserId, threadId: member.threadId });
  const current = whatsappAuth({ orgId: organizationId, ...member }, {
    threadId: member.threadId, waUserId: member.waUserId, scheduledSegmentId: runId,
    scheduledOccurrenceId: randomUUID(), scheduledRecipientMemberId: member.memberId, scheduledContextMode: "conversation",
  });
  const dir = await mkdtemp(join(tmpdir(), "joined-attachment-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  t.mock.property(process, "env", { ...process.env, WAKA_LOCAL_BLOB_DIR: dir });
  const { default: save } = await import("../tools/save_attachment");
  const file = { path: "/workspace/.eve/attachments/hash/orders.txt", mediaType: "text/plain" };
  const receive = async (steeredBy: typeof sender[]) => save.execute(file, {
    channel: { metadata: { threadId: member.threadId } }, session: { auth: { current, steeredBy } },
    getSandbox: async () => ({ readFile: async () => new Response("12 shipped").body }),
  } as never);
  await assert.rejects(receive([]), /original WhatsApp chat/);
  await assert.rejects(receive([{ ...sender, principalId: randomUUID() }]), /original WhatsApp chat/);
  const saved = await receive([sender]);
  assert.ok("savedAs" in saved && saved.savedAs.endsWith("/orders.txt"));

  const start = posted.length;
  const session = { id: randomUUID(), auth: { current, steeredBy: [sender] } };
  const eve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
  const { ContextContainer, contextStorage } = eve("#context/container.js");
  const container = new ContextContainer();
  container.set(eve("#context/keys.js").SessionKey, session);
  const view = eve("#protocol/session-projection/fold.js").emptySessionView();
  for (const interrupted of [true, false]) {
    await contextStorage.run(container, () => Reflect.get(active.channel, "adapter")["content.completed"]({
      data: { kind: "text", phase: "reply", partId: randomUUID(), interrupted, value: "12 shipped" },
    }, { session, view, thread: { id: member.threadId }, state: {} }));
  }
  assert.deepEqual(posted.slice(start).map(item => item.text?.body), ["12 shipped"]);
  assert.equal((await db.query.message.findFirst({ where: { id: runId } }))?.status, "done");
});

test("a signed WhatsApp button stops the scheduled session without starting a chat turn", async t => {
  const member = await linkedMember();
  const { active, runId } = await scheduledRun(member);
  const { ThreadImpl } = await import("chat");
  const thread = new ThreadImpl({ id: member.threadId, channelId: member.threadId, isDM: true,
    adapter: active.whatsapp, stateAdapter: active.state });
  const current = whatsappAuth({ orgId: organizationId, ...member }, {
    threadId: member.threadId, waUserId: member.waUserId, scheduledSegmentId: runId,
    scheduledOccurrenceId: randomUUID(), scheduledRecipientMemberId: member.memberId, scheduledContextMode: "conversation",
  });
  const id = randomUUID(), interactionId = randomUUID();
  t.after(() => closeScheduledBudget(interactionId));
  t.mock.method(turnMark, "get", () => ({ unattended: true, activeSinceMs: 0, costUsd: 0,
    checkpoint: { steps: 2, progress: "Stock counted. Prices pending." } }));
  const respond = t.mock.method(sessions, "respond", async () => ({}));
  await Reflect.get(active.channel, "adapter")["interaction.opened"]({ data: { interactionId, request: { kind: "budget" } } },
    { session: { id, auth: { current } }, thread, state: {} });
  const card = posted.at(-1) as { interactive?: { body: { text: string }; action: { buttons: { reply: { id: string; title: string } }[] } } };
  assert.match(card.interactive!.body.text, /Stock counted. Prices pending./);
  const reply = card.interactive!.action.buttons[1].reply;
  assert.equal(reply.title, "Stop here");
  const message = { ...inbound(member, text("")), type: "interactive", interactive: { type: "button_reply", button_reply: reply } };
  await deliver(signedWebhook({ contacts: [{ wa_id: member.waUserId, profile: { name: "Member" } }], messages: [message] }));
  assert.deepEqual(respond.mock.calls[0]?.arguments, [id, [{ interactionId, optionId: "approve", text: "stop" }], { auth: current }]);
  await deliver(webhook(inbound(member, text("Continue"))));
  assert.equal(respond.mock.callCount(), 2);
  assert.deepEqual(turnsOf(member), [], "a typed choice answers the card");
  const question = inbound(member, text("What is the capital of France?"));
  await deliver(webhook(question));
  assert.equal(respond.mock.callCount(), 3);
  assert.deepEqual(turnsOf(member), ids(question), "an ordinary message ends the wait and gets its own turn");
  assert.equal(turns.at(-1)?.turnPolicy, "steer");
});

test("a step of a run gets three WhatsApp buttons, and a card that Meta refuses is never waited for", async t => {
  const member = await linkedMember(), { active, runId } = await scheduledRun(member), { ThreadImpl } = await import("chat");
  const thread = new ThreadImpl({ id: member.threadId, channelId: member.threadId, isDM: true, adapter: active.whatsapp, stateAdapter: active.state });
  const current = whatsappAuth({ orgId: organizationId, ...member }, { threadId: member.threadId, waUserId: member.waUserId, scheduledSegmentId: runId,
    scheduledOccurrenceId: randomUUID(), scheduledRecipientMemberId: member.memberId, scheduledContextMode: "task" });
  const respond = t.mock.method(sessions, "respond", async () => ({}));
  const session = { id: randomUUID(), auth: { current } }, state = {}, adapter = Reflect.get(active.channel, "adapter");
  const open = async () => {
    const step = await askedStep(session);
    t.after(() => closeScheduledBudget(step.interactionId));
    await adapter["interaction.opened"](step.opened, { session, view: step.folded, thread, state });
    return step;
  };
  const eve = createRequire(createRequire(import.meta.url).resolve("eve/channels")), { ContextContainer, contextStorage } = eve("#context/container.js"), container = new ContextContainer();
  container.set(eve("#context/keys.js").SessionKey, session);
  const settle = (step: Awaited<ReturnType<typeof askedStep>>, text: string) => {
    const event = step.settled(text);
    return contextStorage.run(container, () => adapter["interaction.settled"](event, { session, view: step.folded, thread, state }));
  };
  const answers = () => respond.mock.calls.map(({ arguments: args }) => (args as unknown as [string, { optionId: string; text: string }[]])[1][0]);
  const first = await open();
  const card = posted.at(-1) as { interactive?: { body: { text: string }; action: { buttons: { reply: { id: string; title: string } }[] } } };
  assert.match(card.interactive!.body.text, /has a step that needs your approval/);
  const buttons = card.interactive!.action.buttons.map(button => button.reply);
  assert.deepEqual(buttons.map(button => button.title), ["Only this time", "Always for this task", "Don't allow"], "WhatsApp cuts nothing");
  const click = { ...inbound(member, text("")), type: "interactive", interactive: { type: "button_reply", button_reply: buttons[2] } };
  await deliver(signedWebhook({ contacts: [{ wa_id: member.waUserId, profile: { name: "Member" } }], messages: [click] }));
  assert.deepEqual(answers().map(answer => [answer!.optionId, answer!.text]), [["deny", STEP_ANSWERS["dont-allow"]]]);
  await settle(first, STEP_ANSWERS["dont-allow"]);
  const count = posted.length;

  const kept = await open();
  await kept.saveAlways();
  await settle(kept, "always");
  assert.equal(posted.at(-1)!.text!.body, "Approved for every run of this task.");
  assert.equal(posted.length, count + 2, "only what lasts gets a receipt");

  // Meta took the card and refuses it later, such as more than 24 hours after the person last wrote.
  await open();
  const id = "wamid.out." + posted.length;
  await deliver(signedWebhook({ statuses: [{ id, status: "failed", errors: [{ code: 131047 }] }] }));
  assert.deepEqual([answers().length, answers().at(-1)!.text], [2, STEP_ANSWERS.unavailable]);

  rejectNext = 403;
  const refused = await open();
  assert.equal(await hasScheduledBudget(refused.interactionId), false, "a card that was never posted cannot be answered");
});

test("a WhatsApp refusal saves just the result, a server error never offers it", async () => {
  const { deliverScheduledWhatsapp } = await import("../channels/whatsapp");
  const { resendResult } = await import("./resend-result");
  for (const status of [403, 503]) {
    const member = await linkedMember();
    const { active, auth, result, runId, title } = await scheduledRun(member);
    const row = () => db.query.message.findFirst({ where: { id: runId } }).then(requireRow);
    const [task] = await db.insert(tables.reminder).values({ organizationId, createdByUserId: member.userId, title,
      instruction: "Count stock", kind: "once", localStart: new Date(), timeZone: "UTC", status: "completed", visibility: "personal" }).returning();
    const [run] = await db.insert(tables.reminderOccurrence).values({ reminderId: task!.id, scheduledAt: new Date(),
      status: "executed", messageId: (await row()).turnId }).returning();
    rejectNext = status;
    const start = posted.length;
    await deliverScheduledWhatsapp(auth, member.threadId, result, runId, active.scheduledDelivery);
    const retry = () => resendResult({ organizationId, userId: member.userId }, task!.id, run!.id);
    if (status === 403) {
      assert.equal(refusedResultOf((await row()).parts), result, String((await row()).error));
      assert.match(posted.at(-1)!.text!.body, /saved the result/);
      // More than 24 hours after the member's last message, and too old for the notice that asks for a reply.
      const { createdAt, finishedAt } = await row();
      await db.update(tables.message).set({ createdAt: new Date(Date.now() - 8 * 86_400_000) }).where(eq(tables.message.id, runId));
      rejectNext = 400;
      rejectCode = 131047;
      assert.deepEqual(await retry(), { ok: true, status: "failed" });
      const kept = await row();
      assert.deepEqual([kept.error, kept.finishedAt, refusedResultOf(kept.parts)], ["whatsapp_window_closed", finishedAt, result]);
      await db.update(tables.message).set({ createdAt }).where(eq(tables.message.id, runId));
      rejectCode = 100;
      assert.deepEqual(await retry(), { ok: true, status: "delivered" });
      assert.equal(posted.at(-1)!.text!.body, result);
      assert.equal(posted.length - start, 4);
    } else {
      assert.equal((await row()).error, "whatsapp_delivery_unknown");
      assert.equal(posted.length - start, 1);
    }
    assert.equal((await retry()).ok, false);
  }
});

test("only signed failures replay a scheduled send once, and a closed window on the retry still holds the result", async () => {
  const member = await linkedMember("558587654321");
  const { active, auth, result, runId } = await scheduledRun(member);
  const { deliverWhatsapp } = await import("../channels/whatsapp");
  const start = posted.length;
  await recordScheduledReply(auth, member.threadId, result,
    (text, authorize) => deliverWhatsapp(member.threadId, text, authorize), active.scheduledDelivery);
  const failure = (index: number, code: number) => signedWebhook({
    statuses: [{ id: `wamid.out.${start + index}`, status: "failed", errors: [{ code }] }],
  });
  const forged = failure(1, 131026);
  forged.headers.delete("x-hub-signature-256");
  await deliver(forged, 401);
  assert.deepEqual(posted.slice(start).map(body => body.to), [member.waUserId]);
  await Promise.all([deliver(failure(1, 131026)), deliver(failure(1, 131026))]);
  assert.deepEqual(posted.slice(start).map(body => body.to), [member.waUserId, "5585987654321"]);
  await deliver(failure(2, 131047));
  const run = await db.query.message.findFirst({ where: { id: runId } });
  assert.equal(run?.error, "whatsapp_awaiting_reply");
  assert.equal(posted.at(-1)?.type, "template");
  // The original notice is still viable while its alternate is in flight.
  await deliver(failure(3, 131026));
  await deliver(failure(3, 131026));
  assert.equal(posted.length, start + 4);
  assert.equal((await db.query.message.findFirst({ where: { id: runId } }))?.error, "whatsapp_awaiting_reply");
  await deliver(failure(4, 131026));
  assert.equal((await db.query.message.findFirst({ where: { id: runId } }))?.error, "whatsapp_window_closed");
  assert.equal(posted.length, start + 4);
});

test("a fast 131026 and 131047 arriving before scheduled-message is recorded still holds the result", async () => {
  const member = await linkedMember("558587654322");
  const { active, auth, result, runId } = await scheduledRun(member);
  const { deliverWhatsapp } = await import("../channels/whatsapp");
  const start = posted.length;
  const failure = (index: number, code: number) => signedWebhook({
    statuses: [{ id: `wamid.out.${start + index}`, status: "failed", errors: [{ code }] }],
  });
  await recordScheduledReply(auth, member.threadId, result, async (text, authorize) => {
    const sent = await deliverWhatsapp(member.threadId, text, authorize);
    // Simulate Meta delivering 131026 -> retry -> 131047 before recordScheduledReply writes scheduled-message.
    await deliver(failure(1, 131026));
    await deliver(failure(2, 131047));
    return sent;
  }, active.scheduledDelivery);
  const run = await db.query.message.findFirst({ where: { id: runId } });
  assert.equal(run?.error, "whatsapp_awaiting_reply");
  assert.equal(posted.at(-1)?.type, "template");
});

test("deleting an organization removes its learned Brazil outbound route cache", async () => {
  const { configuredWhatsapp, deliverWhatsapp } = await import("../channels/whatsapp");
  const active = await configuredWhatsapp();
  assert.ok(active);
  const orgId = randomUUID();
  const waUserId = "558587654323";
  const threadId = whatsappThreadId(phoneNumberId, waUserId);
  await db.insert(tables.organization).values({ id: orgId, name: "Temp", slug: orgId });
  const start = posted.length;
  await deliverWhatsapp(threadId, "Hello", async () => {});
  await deliver(signedWebhook({ statuses: [{ id: `wamid.out.${start + 1}`, status: "failed", errors: [{ code: 131026 }] }] }));
  await deliver(signedWebhook({ statuses: [{ id: `wamid.out.${start + 2}`, status: "delivered" }] }));
  const keyPrefix = whatsappKeyPrefix(phoneNumberId);
  const cacheKey = `br-route:${threadId}`;
  assert.ok(await db.query.chatStateCache.findFirst({ where: { keyPrefix, cacheKey } }));
  await deleteOrganizationDatabaseRecords(orgId, { memberIds: [], waUserIds: [waUserId], slackPlaceholderUserIds: [] });
  assert.equal(await db.query.chatStateCache.findFirst({ where: { keyPrefix, cacheKey } }), undefined);
});

test("only a signed status marks a country as refused, and the message beside it still reaches Eve", async () => {
  const member = await linkedMember();
  const hello = inbound(member, text("Hello"));
  const value = {
    statuses: [{ id: "wamid.refused", status: "failed", timestamp: hello.timestamp, recipient_id: member.waUserId, errors: [{ code: 130497 }] }],
    contacts: [{ wa_id: member.waUserId, profile: { name: "Ana" } }], messages: [hello],
  };
  const forged = signedWebhook(value);
  forged.headers.set("x-hub-signature-256", "sha256=" + "0".repeat(64));
  await deliver(forged, 401);
  assert.deepEqual(await whatsappBlockedCountries(phoneNumberId), []);
  await deliver(signedWebhook(value));
  assert.deepEqual(await whatsappBlockedCountries(phoneNumberId), ["BR"]);
  assert.deepEqual(turnsOf(member), ids(hello));
});

test("the reminder sweep removes expired fallback payloads even when no status arrived", async () => {
  const { configuredWhatsapp } = await import("../channels/whatsapp");
  const active = await configuredWhatsapp();
  assert.ok(active);
  const keyPrefix = whatsappKeyPrefix(phoneNumberId);
  const cacheKey = "br-fallback:expired";
  await active.state.set(cacheKey, { text: "expired" }, -1_000);
  await active.state.set("br-fallback:live", { text: "live" }, 60_000);
  await active.state.set("last-message:expired", "old", -1_000);
  await db.insert(tables.chatStateLists).values({ keyPrefix, listKey: "old-copy", value: "old", expiresAt: new Date(0) });
  await expireWhatsappScheduledResults();
  assert.equal(await db.query.chatStateLists.findFirst({ where: { keyPrefix, listKey: "old-copy" } }), undefined);
  assert.equal(await db.query.chatStateCache.findFirst({ where: { keyPrefix, cacheKey: "last-message:expired" } }), undefined);
  assert.equal(await db.query.chatStateCache.findFirst({ where: { keyPrefix, cacheKey } }), undefined);
  assert.deepEqual(await active.state.get("br-fallback:live"), { text: "live" });
});

test("a held scheduled result is sent once when two messages arrive together, and both reach Eve", async () => {
  const member = await linkedMember();
  const { active, auth, result, title } = await scheduledRun(member);
  // Meta refuses the result because the member's 24-hour window is closed: Waka holds it until they write again.
  const { WhatsAppApiError } = await import("@chat-adapter/whatsapp");
  await recordScheduledReply(auth, member.threadId, result, async (_text, authorize) => {
    await authorize(member.waUserId);
    throw new WhatsAppApiError("Graph rejected send", 400, JSON.stringify({ error: { code: 131047 } }));
  }, active.scheduledDelivery);

  const together = [inbound(member, text("Thanks")), inbound(member, text("Anything else?"))];
  await Promise.all(together.map((message) => deliver(webhook(message))));
  const texts = posted.filter((body) => body.to === member.waUserId && body.type === "text").map((body) => body.text?.body);
  assert.deepEqual(texts, [`${title}\n\n${result}`]);
  assert.deepEqual(turnsOf(member), ids(...together));
});

test("save_attachment tool wires session billing into voice transcription", async (t) => {
  const member = await linkedMember();
  await grantManualCredits(organizationId, BigInt(5_000));
  const before = await readCreditBalance(organizationId);
  const dir = await mkdtemp(join(tmpdir(), "save-attachment-billing-"));
  const savedEnv = {
    WAKA_BILLING: process.env.WAKA_BILLING,
    WAKA_CREDIT_MARKUP: process.env.WAKA_CREDIT_MARKUP,
    AI_GATEWAY_API_KEY: process.env.AI_GATEWAY_API_KEY,
    WAKA_LOCAL_BLOB_DIR: process.env.WAKA_LOCAL_BLOB_DIR,
  };
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, {
    WAKA_BILLING: "1",
    WAKA_CREDIT_MARKUP: "1",
    AI_GATEWAY_API_KEY: "test-only",
    WAKA_LOCAL_BLOB_DIR: dir,
  });

  const nativeFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== "ai-gateway.vercel.sh" || !url.pathname.endsWith("/transcription-model")) {
      return nativeFetch(input, init);
    }
    return Response.json({
      text: "Tool wired",
      segments: [],
      language: "en",
      durationInSeconds: 2,
      warnings: [],
      providerMetadata: { gateway: { cost: "0.001" } },
    });
  });

  const current = whatsappAuth({ orgId: organizationId, ...member }, { waUserId: member.waUserId, threadId: member.threadId });
  const { default: save } = await import("../tools/save_attachment");
  const out = await save.execute(
    { path: "/workspace/.eve/attachments/hash/note.ogg", mediaType: "audio/ogg" },
    {
      channel: { metadata: { threadId: member.threadId } },
      session: { id: randomUUID(), turn: { id: randomUUID() }, auth: { current } },
      callId: "tool-call-" + randomUUID(),
      getSandbox: async () => ({ readFile: async () => new Response(Buffer.from("OggS data")).body }),
    } as never,
  );
  assert.equal("transcript" in out && out.transcript, "Tool wired");
  assert.equal(await readCreditBalance(organizationId), before - BigInt(1_000));
});

test("WhatsApp only saves the linked receipt ID and wakes once with the last private text", async t => {
  t.mock.property(process, "env", { ...process.env, CHANNEL_SECRET_KEY: randomUUID(), BETTER_AUTH_URL: "https://waka.example" });
  const keyPrefix = whatsappKeyPrefix(phoneNumberId);
  for (const pending of ["What sold today?", "你好", "file", "x".repeat(4001), "simulate start failure", ""]) {
    const member = await linkedMember();
    await db.delete(tables.whatsappBinding).where(eq(tables.whatsappBinding.memberId, member.memberId));
    await db.update(tables.user).set({ emailVerified: true, locale: "en" }).where(eq(tables.user.id, member.userId));
    const receipt = () => db.query.chatStateCache.findFirst({ where: { keyPrefix, cacheKey: "last-message:" + member.threadId } });
    if (pending) await deliver(webhook(inbound(member, pending === "file" ? photo("attachment") : text(pending))));
    assert.deepEqual(turnsOf(member), []);
    assert.equal(await receipt(), undefined);
    assert.equal(await db.query.chatStateLists.findFirst({ where: { keyPrefix } }), undefined);
    const link = inbound(member, text((await startWhatsappBinding(member.memberId)).code));
    await deliver(webhook(link));
    assert.equal(JSON.parse((await receipt())!.value), link.id);
    if (pending === "What sold today?" || pending === "你好") {
      await deliver(webhook(link));
      assert.deepEqual(turnsOf(member), [link.id]);
      assert.equal(turns.at(-1)?.message, pending);
      assert.match(turns.at(-1)?.context?.[0] ?? "", /WhatsApp chat to team "Shop"/);
      assert.ok(posted.some(post => post.message_id === link.id));
    } else {
      assert.deepEqual(turnsOf(member), []);
      const body = posted.at(-1)?.text?.body ?? "";
      assert.match(body, /^Linked to Setall for Shop/);
      if (pending) assert.match(body, pending === "simulate start failure" ? /couldn't start working/ : /file or was too long/);
    }
  }
});
