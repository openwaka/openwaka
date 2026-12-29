import {
  createReminder,
  db,
  ensureChat,
  requireRow,
  refusedResultOf,
  readParts,
  runOf,
  scheduledTriggerOf,
  scheduledTriggerParts,
  sealChannelSecret,
  summarizeTurn,
  tables,
  telegramThreadId,
  webThreadId,
  whatsappThreadId,
} from "@waka/db";
import { eq, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire, registerHooks } from "node:module";
import { after, before, test } from "node:test";

import { telegramContinuationToken } from "eve/channels/telegram";
import { sessions } from "eve/server";

import { telegramWebhookSecret } from "../../lib/telegram-bot";
import { closeScheduledBudget, privateChatInput } from "./scheduled-budget";
import { askedStep, emptySessionView } from "./scheduled-step-fixture";
import { turnMark } from "./turn-limits";
import slackChannel from "../channels/slack";
import telegramChannel from "../channels/telegram";
import { memoryGrant } from "./memory-scope";
import reportProblem from "../tools/report_problem";
import { slackWorkspace } from "./slack-room-fixture";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import scheduledHook from "../hooks/scheduled";
import taskMemory from "../memory/task";
import { invalidateSlackConnections } from "../../lib/slack-connection";
import { resendResult } from "./resend-result";
import { getReminderDetailForOrg } from "../../lib/api/reminders-api";
import { failScheduledRun, finishScheduledRun } from "./scheduled-result";
import { dispatchDueReminders, isSharedScheduledAuth, scheduledSessionAddress, scheduledTriggerText } from "./scheduled-run";
import { telegramAuth } from "./telegram-auth";
import { needsUserApproval } from "./tool-support";
import { memberAuth, whatsappAuth } from "./whatsapp-auth";
import { STEP_ANSWERS } from "./step-answers";

const orgId = randomUUID();
const userId = randomUUID();
const memberId = randomUUID();
const waUserId = "5511999887766";
const phoneNumberId = "100000000000099";
const telegramUserId = "998877665";
const slackTeamId = "T" + randomUUID().replaceAll("-", "").slice(0, 11).toUpperCase();
const installationId = randomUUID();
const slackChannelId = "C0123456789";
const slackThreadTs = "1796000010.000001";
const slackThread = `${slackChannelId}:${slackThreadTs}`;
const boundAt = new Date("2026-12-01T10:00:00.000Z");

before(async () => {
  process.env.CHANNEL_SECRET_KEY = "scheduled-session-test-encryption-key";
  await db.insert(tables.organization).values({ id: orgId, name: "Scheduled session test", slug: orgId });
  await db
    .insert(tables.user)
    .values({
      id: userId,
      name: "Test Member",
      email: `${userId}@example.test`,
      emailVerified: true,
      timeZone: "UTC",
      locale: "en",
    });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "admin" });
  await db.insert(tables.telegramBinding).values({ memberId, telegramUserId, boundAt });
  await db.insert(tables.slackConnection).values({
      id: installationId, organizationId: orgId, slackTeamId, slackTeamName: "Test Slack", appId: "A12345",
      botUserId: "UBOT", botTokenSealed: sealChannelSecret("xoxb-test-token"),
    });
  invalidateSlackConnections();
});

after(async () => {
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId)).returning().then(([row]) => requireRow(row));
  await db.delete(tables.user).where(eq(tables.user.id, userId)).returning().then(([row]) => requireRow(row));
  await db.$client.end();
});

function captureReceiveContext<Ctx = never>() {
  const sent: Array<{ address: string; message: unknown; options: Record<string, unknown> }> = [];
  const ctx = {
    from(address: string) {
      return {
        async send(message: unknown, options: Record<string, unknown>) {
          sent.push({ address, message, options });
          return { sessionId: `session:${address}`, deliveryId: "del-1" };
        },
      };
    },
  } as unknown as Ctx;
  return { ctx, sent };
}

test("memberAuth stamps a per-occurrence issuer on scheduled runs and identifies shared personal runs", () => {
  const interactive = memberAuth("waka-web", { orgId, userId, memberId }, { webThreadId: webThreadId(memberId) });
  assert.equal("issuer" in interactive, false);
  assert.equal(isSharedScheduledAuth(interactive), true);

  const personalA = memberAuth("waka-web", { orgId, userId, memberId }, {
    scheduledOccurrenceId: "occ-a", scheduledSegmentId: "seg-a", threadId: webThreadId(memberId), webThreadId: webThreadId(memberId),
  });
  const personalB = memberAuth("waka-web", { orgId, userId, memberId }, {
    scheduledOccurrenceId: "occ-b", scheduledSegmentId: "seg-b", threadId: webThreadId(memberId), webThreadId: webThreadId(memberId),
  });
  assert.equal(personalA.issuer, "scheduled:occ-a");
  assert.equal(personalB.issuer, "scheduled:occ-b");
  assert.notEqual(personalA.issuer, personalB.issuer);
  assert.equal(isSharedScheduledAuth(personalA), true);

  const team = memberAuth("waka-web", { orgId, userId: null, memberId: null }, {
    scheduledOccurrenceId: "occ-org", scheduledSegmentId: "seg-org", threadId: webThreadId(memberId), webThreadId: webThreadId(memberId),
  });
  assert.equal(team.principalType, "service");
  assert.equal(team.issuer, "scheduled:occ-org");
  assert.equal(isSharedScheduledAuth(team), false);

  const baseJob = {
    occurrenceId: "occ-1",
    trigger: "schedule" as const,
    scheduleKind: "once",
    reminderId: "rem-1",
    createdByUserId: userId,
    title: "Follow up",
    instruction: "Check status",
    aisaBudgetMicros: null as number | null,
    scheduledAt: new Date("2026-12-03T10:00:00Z"),
    timeZone: "UTC",
    target: { platform: "web" as const, organizationId: orgId, chatRowId: "chat-1", threadId: webThreadId(memberId), userId, memberId },
  };
  assert.match(scheduledTriggerText({ ...baseJob, visibility: "personal", contextMode: "conversation" }), /original Web chat conversation/);
  assert.match(scheduledTriggerText({ ...baseJob, visibility: "personal", contextMode: "conversation" }), /Never assume the person saw them/);
  assert.doesNotMatch(scheduledTriggerText({ ...baseJob, visibility: "org", contextMode: "task" }), /original Web chat conversation/);
  // A search by address misses an answer from another address or a colleague, in a goal check and in every kind of task run.
  for (const job of [{ contextMode: "conversation" }, { contextMode: "task" }, { contextMode: "conversation", goal: { board: { plan: [], waitingFor: null } } }]) {
    const text = scheduledTriggerText({ ...baseJob, visibility: "personal", ...job } as never);
    assert.match(text, /first read its whole thread by thread ID in the account that sent it\. The answer can come from another address or person\. Only then search/);
    assert.match(text, /no reply only after reading that thread\. If you cannot read it, say that the check failed/);
    // A second watch on the same mailbox would drop the first person's thread.
    assert.equal(/A new watch on an account replaces the earlier one, so pass every thread ID you still wait for in one call\./.test(text), "goal" in job);
  }
  // The run's own update and cancel tools need the id. A team task's run has neither.
  for (const contextMode of ["conversation", "task"] as const) {
    assert.match(scheduledTriggerText({ ...baseJob, visibility: "personal", contextMode }), /This task's id is rem-1\./);
  }
  assert.doesNotMatch(scheduledTriggerText({ ...baseJob, visibility: "org", contextMode: "task" }), /rem-1/);
  // Two instructions about language contradicted each other, and results changed language from run to run. languageInstruction decides alone.
  for (const goal of [undefined, { board: { plan: [], waitingFor: null } } as never]) {
    assert.doesNotMatch(scheduledTriggerText({ ...baseJob, visibility: "personal", contextMode: "conversation", goal }), /language/i);
  }
  assert.doesNotMatch(scheduledTriggerText({ ...baseJob, visibility: "personal", contextMode: "conversation" }), /Pre-approved AIsa data budget/);
  assert.match(
    scheduledTriggerText({ ...baseJob, visibility: "personal", contextMode: "task", aisaBudgetMicros: 500_000 }),
    /Pre-approved AIsa data budget for this run: up to US\$0\.50/,
  );
  assert.match(
    scheduledTriggerText({ ...baseJob, visibility: "org", contextMode: "task", aisaBudgetMicros: 0 }),
    /Pre-approved AIsa data budget for this run: US\$0\.00/,
  );
});

test("scheduledSessionAddress maps personal tasks to the conversation address and keeps org tasks isolated across all 4 platforms", () => {
  const webId = webThreadId(memberId);
  const waId = whatsappThreadId(phoneNumberId, waUserId);
  const tgMember = { orgId, userId, memberId, boundAt };

  // Web
  assert.equal(
    scheduledSessionAddress("web", webId, memberAuth("waka-web", { orgId, userId, memberId }, { scheduledOccurrenceId: "occ-web-p" })),
    webId,
  );
  assert.equal(
    scheduledSessionAddress("web", webId, memberAuth("waka-web", { orgId, userId: null, memberId: null }, { scheduledOccurrenceId: "occ-web-o" })),
    JSON.stringify([webId, "occ-web-o"]),
  );

  // WhatsApp
  assert.equal(
    scheduledSessionAddress("whatsapp", waId, memberAuth("waka-whatsapp", { orgId, userId, memberId }, { scheduledOccurrenceId: "occ-wa-p" })),
    JSON.stringify([waId, memberId]),
  );
  assert.equal(
    scheduledSessionAddress("whatsapp", waId, memberAuth("waka-whatsapp", { orgId, userId: null, memberId: null }, { scheduledOccurrenceId: "occ-wa-o" })),
    JSON.stringify([waId, "occ-wa-o"]),
  );

  // Telegram
  assert.equal(
    scheduledSessionAddress("telegram", telegramUserId, telegramAuth(tgMember, telegramUserId, { scheduledOccurrenceId: "occ-tg-p" }, false)),
    JSON.stringify([telegramUserId, memberId, boundAt.toISOString()]),
  );
  assert.equal(
    scheduledSessionAddress("telegram", telegramUserId, telegramAuth(tgMember, telegramUserId, { scheduledOccurrenceId: "occ-tg-o" }, true)),
    JSON.stringify([telegramUserId, "occ-tg-o"]),
  );

  const connection = { id: installationId, allowTeamAccountsInChannels: true };
  const personal = memberAuth("waka-slack", { orgId, userId, memberId }, { scheduledOccurrenceId: "occ-sl-p" });
  assert.equal(scheduledSessionAddress("slack", slackThread, personal, connection), JSON.stringify([slackThread, "team", installationId]));
  assert.equal(scheduledSessionAddress("slack", slackThread, personal, { ...connection, allowTeamAccountsInChannels: false }),
    JSON.stringify([slackThread, memberId]));
  const dm = "D123:" + slackThreadTs;
  assert.equal(scheduledSessionAddress("slack", dm, personal, connection), JSON.stringify([dm, memberId]));
  assert.equal(scheduledSessionAddress("slack", slackThread, { ...personal, attributes: {
    ...personal.attributes, scheduledContextMode: "task",
  } }, connection), JSON.stringify([slackThread, "occ-sl-p"]));
  assert.equal(
    scheduledSessionAddress("slack", slackThread, memberAuth("waka-slack", { orgId, userId: null, memberId: null }, { scheduledOccurrenceId: "occ-sl-o" })),
    JSON.stringify([slackThread, "occ-sl-o"]),
  );
});

test("interactive channels steer but each reminder queues behind running and paused turns", async (t) => {
  t.mock.property(process, "env", {
    ...process.env, TELEGRAM_BOT_TOKEN: "123456:test-telegram-token", BETTER_AUTH_SECRET: "test",
    WHATSAPP_PHONE_NUMBER_ID: phoneNumberId, WHATSAPP_DISPLAY_NUMBER: "100",
    WHATSAPP_ACCESS_TOKEN: "test", WHATSAPP_APP_SECRET: "test", WHATSAPP_VERIFY_TOKEN: "test",
    LINQ_API_KEY: "test", LINQ_WEBHOOK_SECRET: "test", LINQ_PHONE_NUMBER: "+14155550100",
  });
  // tsx loads the channels as CommonJS. Chat SDK exposes only its import condition.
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
  t.after(() => hook.deregister());
  const { reminderTools } = await import("../tools/reminders");
  const linked = "DE." + randomUUID().replaceAll("-", "");
  await db.insert(tables.whatsappBinding).values({ memberId, waUserId: linked, boundAt: new Date(), teamNumber: "100" });
  t.after(() => db.delete(tables.whatsappBinding).where(eq(tables.whatsappBinding.waUserId, linked)));
  for (const [app, current] of [
    ["WhatsApp", whatsappAuth({ orgId, userId, memberId }, { waUserId: linked })],
    ["Telegram", telegramAuth({ orgId, userId, memberId, boundAt }, telegramUserId)],
  ] as const) await t.test(app + " shows the scheduled time and private destination", async () => {
    const session = { auth: { current } };
    const tools = await reminderTools({ session, now: new Date(), memo: (_key: unknown, run: () => unknown) => run() } as never);
    const card = tools?.schedule_task.approval;
    assert.ok(card && "request" in card && typeof card.request === "function" && card.prompt);
    const input = { kind: "weekly", weekdays: [1], time: "09:00", title: "Stock check", instruction: "Check inventory." };
    assert.equal(await card.request({ session, toolInput: input } as never), "not-applicable");
    const prompt = card.prompt({ input } as never);
    assert.match(prompt, /First run: .*09:00.*UTC/);
    assert.ok(prompt.includes(`Destination: Private ${app} chat with Waka`));
  });
  const { reminderSender } = await import("../schedules/reminders");
  const { default: web, retireWebTurn, replyText } = await import("../channels/web");
  await t.test("the web stream waits for history instead of flashing a second card after a steer", async () => {
    const scope = { turnId: "turn" };
    const request = { kind: "approval", prompt: "Send it?", options: [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }] };
    const render = async (withdrawalTurn: string) => {
      const delivery = {
        sessionId: "session", deliveryId: "reply",
        async *stream() {
          yield { type: "interaction.settled", scope: { turnId: withdrawalTurn }, data: { interactionId: "old", outcome: "withdrawn" } };
          yield { type: "delivery.consumed", data: { deliveryId: "reply", turnId: scope.turnId } };
          yield { type: "interaction.opened", scope, data: { interactionId: "new", request } };
          yield { type: "turn.paused", scope, data: { turnId: scope.turnId } };
        },
      };
      return Array.fromAsync(replyText(delivery as never, { userId, orgId, memberId, name: "Member", role: "member", locale: "en" }));
    };
    assert.match((await render("other")).join(""), /Send it/);
    assert.deepEqual(await render(scope.turnId), []);
  });
  await t.test("late settlement cannot retire another Web session or turn", async () => {
    const thread = webThreadId(memberId), key = "active:" + thread;
    const sessionId = randomUUID(), turnId = randomUUID();
    const active = JSON.stringify({ sessionId, turnId, receipts: [randomUUID()] });
    await db.execute(sql`INSERT INTO chat_state_cache (key_prefix, cache_key, value) VALUES ('web', ${key}, ${active})`);
    const read = () => db.execute<{ value: string }>(sql`SELECT value FROM chat_state_cache
      WHERE key_prefix = 'web' AND cache_key = ${key}`, "objects");
    await retireWebTurn(thread, randomUUID(), turnId);
    await retireWebTurn(thread, sessionId, randomUUID());
    assert.equal((await read())[0]?.value, active);
    await retireWebTurn(thread, sessionId, turnId);
    assert.equal((await read()).length, 0);
  });
  const { default: imessage, configuredImessage } = await import("../channels/imessage");
  const { default: whatsapp, configuredWhatsapp } = await import("../channels/whatsapp");
  for (const bridge of [await configuredImessage(), await configuredWhatsapp()]) {
    assert.ok(bridge);
    t.after(() => bridge.state.disconnect());
    assert.equal(bridge.channel.turnPolicy, "steer");
  }

  // Exercise Eve's real to().send → receive → from().send path, stopping at the session inbox.
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
  const { createCrossChannelToFn } = requireEve("#channel/cross-channel-receive.js");
  const { isSteeringDelivery } = requireEve("#kernel/admission.js");
  const { principalOf, continueTurnAuth } = requireEve("#kernel/principal.js");
  const { storedTurnPolicy } = requireEve("#channel/types.js");
  const channels = { web, imessage, whatsapp, slack: slackChannel, telegram: telegramChannel };
  const targets = Object.entries(channels).map(([name, definition]) => ({ ...definition, name, definition }));
  const inbox = t.mock.fn(async ({ continuationToken }: {
    continuationToken: string;
    command: { turnPolicy: string; auth: unknown; idempotencyKey: string };
  }) => ({
    status: "accepted", sessionId: continuationToken,
  }));
  const send = reminderSender(createCrossChannelToFn({ dispatchContinuation: inbox }, targets));
  const identity = { orgId, userId, memberId };
  const base = { organizationId: orgId, chatRowId: "chat", userId, memberId };
  const destinations = [
    { ...base, platform: "web", threadId: webThreadId(memberId) },
    { ...base, platform: "slack", threadId: slackThread },
    { ...base, platform: "telegram", threadId: telegramThreadId(telegramUserId), telegramUserId },
    { ...base, platform: "whatsapp", threadId: whatsappThreadId(phoneNumberId, waUserId), phoneNumberId, waUserId },
    { ...base, platform: "imessage", threadId: "linq:meeting", handle: "+14155550101" },
  ] as const;
  for (const target of destinations) {
    const { platform, threadId } = target;
    const turnPolicy = channels[platform].turnPolicy;
    assert.equal(turnPolicy, "steer", platform);
    const authenticator = `waka-${platform}` as const;
    const interactive = memberAuth(authenticator, identity);
    const turn = { principal: principalOf(interactive) };
    assert.equal(isSteeringDelivery({ auth: interactive, turnPolicy }, turn), true);
    const occurrenceId = randomUUID();
    const auth = memberAuth(authenticator, identity, {
      scheduledOccurrenceId: occurrenceId, scheduledSegmentId: "segment", threadId,
      webThreadId: threadId, telegramBoundAt: boundAt.toISOString(), slackTeamId,
    });
    await send({ target, occurrenceId, auth, text: "Check stock", title: "Stock" });
    const { command } = inbox.mock.calls.at(-1)!.arguments[0];
    assert.equal(command.idempotencyKey, occurrenceId, platform);
    assert.equal(command.turnPolicy, "queue", platform);
    assert.equal(isSteeringDelivery(command, turn), false, platform);
    // A queued message from the same principal can still withdraw a waiting request.
    assert.equal(isSteeringDelivery({ ...command, auth: interactive }, turn, { heldOnPerson: true }), true, platform);
    assert.equal(isSteeringDelivery(command, turn, { heldOnPerson: true }), false, platform);
    if (platform === "web" || platform === "whatsapp" || platform === "telegram") {
      const policy = (await privateChatInput(interactive, "Any updates?")).turnPolicy;
      const message = { auth: interactive, ...storedTurnPolicy(policy) };
      const running = { principal: principalOf(auth) };
      assert.equal(isSteeringDelivery(message, running), true);
      assert.equal(continueTurnAuth(auth, interactive, message.principalPolicy), auth);
      // A budget card can open after the channel checks for it but before Eve admits this message.
      assert.equal(isSteeringDelivery(message, running, { paused: true }), false);
      assert.equal(isSteeringDelivery(message, turn), true);
    }
  }
  assert.equal(inbox.mock.callCount(), destinations.length);
});

test("Telegram and Slack route receive() to shared vs isolated sessions", async (t) => {
  t.mock.property(process, "env", {
    ...process.env,
    TELEGRAM_BOT_TOKEN: "123456:test-telegram-token",
    BETTER_AUTH_SECRET: "test-auth-secret",
  });

  // Telegram receive()
  {
    const tgMember = { orgId, userId, memberId, boundAt };
    const tgAddress = telegramContinuationToken({ chatId: telegramUserId });
    const personal = captureReceiveContext();
    await telegramChannel.receive!({
      message: "personal tg",
      target: { chatId: telegramUserId },
      auth: telegramAuth(tgMember, telegramUserId, {
        scheduledOccurrenceId: "occ-tg-p", scheduledSegmentId: "seg-tg-p", threadId: telegramThreadId(telegramUserId),
      }, false),
    }, personal.ctx);
    assert.equal(personal.sent[0].address, JSON.stringify([tgAddress, memberId, boundAt.toISOString()]));

    const org = captureReceiveContext();
    await telegramChannel.receive!({
      message: "org tg",
      target: { chatId: telegramUserId },
      auth: telegramAuth(tgMember, telegramUserId, {
        scheduledOccurrenceId: "occ-tg-o", scheduledSegmentId: "seg-tg-o", threadId: telegramThreadId(telegramUserId),
      }, true),
    }, org.ctx);
    assert.equal(org.sent[0].address, JSON.stringify([tgAddress, "occ-tg-o"]));
  }

  // Slack receive()
  {
    const personal = captureReceiveContext();
    await slackChannel.receive!({
      message: "personal slack",
      target: { channelId: slackChannelId, threadTs: slackThreadTs },
      auth: memberAuth("waka-slack", { orgId, userId, memberId }, {
        scheduledOccurrenceId: "occ-sl-p", scheduledSegmentId: "seg-sl-p", threadId: slackThread, slackTeamId,
      }),
    }, personal.ctx);
    assert.equal(personal.sent[0].address, JSON.stringify([slackThread, "team", installationId]));

    const org = captureReceiveContext();
    await slackChannel.receive!({
      message: "org slack",
      target: { channelId: slackChannelId, threadTs: slackThreadTs },
      auth: memberAuth("waka-slack", { orgId, userId: null, memberId: null }, {
        scheduledOccurrenceId: "occ-sl-o", scheduledSegmentId: "seg-sl-o", threadId: slackThread, slackTeamId,
      }),
    }, org.ctx);
    assert.equal(org.sent[0].address, JSON.stringify([slackThread, "occ-sl-o"]));
  }
});

function slackListenerPage(url: string | URL | Request, guest = false) {
  if (String(url).endsWith("/conversations.members")) return Response.json({ ok: true, members: ["UBOT", "ULISTENER"] });
  if (String(url).endsWith("/users.list")) return Response.json({ ok: true, members: [{ id: "ULISTENER", team_id: slackTeamId, is_restricted: guest }] });
}

test("scheduled Slack memory follows the current recipient's workspace role and DM identity", async t => {
  t.mock.property(process, "env", { ...process.env, WAKA_LOCAL_BLOB_DIR: "/tmp/scheduled-test-memory" });
  let guest = true;
  let peer = "UMEMBER";
  const email = `${userId}@example.test`;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init: RequestInit) => {
    const page = slackListenerPage(url);
    if (page) return page;
    const body = Object.fromEntries(new URLSearchParams(String(init.body)));
    if (String(url).endsWith("/conversations.info")) {
      const dm = body.channel.startsWith("D");
      return Response.json({ ok: true, channel: { id: body.channel, is_im: dm, user: dm ? peer : undefined,
        is_channel: !dm, is_shared: false, is_private: false } });
    }
    const byEmail = String(url).endsWith("/users.lookupByEmail");
    assert.ok(byEmail || String(url).endsWith("/users.info"));
    if (byEmail) assert.equal(body.email, email);
    const id = byEmail ? "UMEMBER" : body.user;
    return Response.json({ ok: true, user: { id, team_id: slackTeamId, is_restricted: guest,
      profile: { email: id === "UMEMBER" ? email : "another@example.test" } } });
  });
  const at = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 60_000);
  for (const [channel, visibility] of [["D123", "personal"], ["C123", "org"]] as const) {
    const direct = visibility === "personal";
    const chat = await ensureChat({ platform: "slack", channelId: channel + ":" + slackThreadTs,
      threadRootId: memberId, organizationId: orgId, chatType: direct ? "p2p" : "group" });
    const reminder = await createReminder({ organizationId: orgId, createdByUserId: userId, chatId: chat.id, title: "Check", instruction: "Check.",
      visibility, timeZone: "UTC", schedule: { kind: "once", at: at.toISOString().slice(0, 16) }, now: new Date(at.getTime() - 60_000) });
    const jobs: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
    guest = false;
    peer = "UMEMBER";
    await dispatchDueReminders(async job => { jobs.push(job); }, undefined, { reminderIds: [reminder.id] });
    const job = jobs.find(job => job.target.chatRowId === chat.id);
    assert.ok(job);
    const check = (slot: "organization" | "personal") => memoryGrant(slot, { current: job.auth }, new AbortController().signal);
    guest = true;
    peer = "UMEMBER";
    assert.equal(await check("organization"), undefined);
    assert.equal(await check("personal"), undefined);
    guest = false;
    assert.deepEqual(await check("organization"), { scope: [orgId], writable: false });
    assert.deepEqual(await check("personal"), direct ? { scope: [orgId, memberId], writable: false } : undefined);
    if (direct) {
      peer = "UOTHER";
      assert.equal(await check("personal"), undefined);
      peer = "";
      assert.equal(await check("organization"), undefined);
    }
  }
});

test("Telegram reports a missing file as blocked and Slack reports mixed source coverage as partial", async t => {
  const eve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
  const { dynamicEvaluate } = eve("#dynamic/definition.js");
  const { SessionKey } = eve("#context/keys.js");
  const { ContextContainer, contextStorage } = eve("#context/container.js");
  const { emptySessionView } = eve("#protocol/session-projection/fold.js");
  for (const platform of ["telegram", "slack"] as const) {
    const slack = platform === "slack";
    let principal;
    let workspace: Awaited<ReturnType<typeof slackWorkspace>> | undefined;
    if (slack) {
      workspace = await slackWorkspace(t);
      const { ctx } = await scheduledToolsContext(workspace, "CPUBLIC:123.456");
      principal = ctx.session.auth.current;
    } else {
      const threadId = telegramThreadId(telegramUserId);
      const chat = await ensureChat({ organizationId: orgId, platform, channelId: threadId, threadRootId: memberId, chatType: "p2p" });
      const turnId = randomUUID(), segmentId = randomUUID();
      const fields = { organizationId: orgId, chatId: chat.id, turnId };
      const parts = scheduledTriggerParts({ reminderId: randomUUID(), title: "Check folder", instruction: "Find the report.", scheduledAt: new Date(), timeZone: "UTC" });
      await db.insert(tables.message).values({ ...fields, id: turnId, role: "user", createdByUserId: userId, parts: JSON.parse(JSON.stringify(parts)) });
      await db.insert(tables.message).values({ ...fields, id: segmentId, role: "assistant", status: "unknown", parts: [] });
      principal = telegramAuth({ orgId, userId, memberId, boundAt }, telegramUserId, { scheduledSegmentId: segmentId, scheduledOccurrenceId: randomUUID(), threadId });
    }
    const outcome = slack ? "partial" : "blocked";
    const text = slack ? "Checked the order feed. The partner site was unavailable." : "I could not locate the report. Which folder contains it?";
    const steeredBy = slack ? undefined : [telegramAuth({ orgId, userId, memberId, boundAt }, telegramUserId)];
    const session = { id: randomUUID(), auth: { current: principal, initiator: principal, steeredBy }, turn: { id: randomUUID() } };
    const tool = dynamicEvaluate(reportProblem)({ session });
    await tool.execute({ outcome, problem: slack ? "missing_tool" : "instruction_unclear", what: "Private diagnostic" }, { session });
    const container = new ContextContainer();
    container.set(SessionKey, session);
    const posts: unknown[] = [];
    const post = async (body: unknown) => { posts.push(body); return { id: "posted" }; };
    const attrs: Record<string, string | undefined> = principal.attributes;
    const teamId = attrs.slackTeamId;
    const segmentId = attrs.scheduledSegmentId;
    assert.ok(segmentId);
    const state = slack ? { channelId: "CPUBLIC", threadTs: "123.456", installationTeamId: teamId, postedInThread: true } : {};
    const context = { state, session, view: emptySessionView(),
      thread: { post }, slack: { channelId: "CPUBLIC", threadTs: "123.456", teamId }, telegram: { chatId: telegramUserId, post },
    };
    const adapter = Reflect.get(slack ? slackChannel : telegramChannel, "adapter");
    await contextStorage.run(container, () => adapter["content.completed"]({
      type: "content.completed", data: { partId: "reply", kind: "text", phase: "reply", value: text }, scope: { turnId: session.turn.id },
    }, context));
    const url = String.raw`http\S+/reminders/\S+\?tab=runs&run=\S+`;
    const hint = "The person who created the automation can continue it by replying in this thread\\.";
    assert.equal(posts.length, 1);
    // The Telegram run in this test has no occurrence, so there is no page to link to.
    if (slack) assert.match(String(posts[0]), new RegExp(`^${text}\\n\\n${hint} \\[View this run\\]\\(${url}\\)$`));
    else assert.equal(posts[0], text);
    const segment = await db.query.message.findFirst({ where: { id: segmentId }, with: { turn: true } }).then(requireRow);
    assert.equal(segment.status, "done");
    assert.equal(scheduledTriggerOf(readParts(segment.turn.parts))?.taskOutcome, outcome);
    assert.deepEqual(readParts(segment.parts).map(part => part.type), ["tool-post_message"]);
    if (!workspace) continue;
    const { ctx } = await scheduledToolsContext(workspace, "CPUBLIC:123.456");
    const failed = { ...session, auth: ctx.session.auth };
    container.set(SessionKey, failed);
    await contextStorage.run(container, () => adapter["turn.settled"]({
      type: "turn.settled", data: { turnId: "failed", outcome: "failed", error: { code: "server_error" } } }, { ...context, session: failed }));
    assert.equal(posts.length, 2);
    assert.match(String(posts[1]), new RegExp(`hit an error[^\\n]+\\n\\n${hint} \\[View this run\\]\\(${url}\\)$`));
  }
});

test("scheduled hook uses session.auth.current, preserves shared personal sessions, and ends only isolated org sessions", async () => {
  const threadId = webThreadId(memberId);
  const chat = await ensureChat({ platform: "web", channelId: threadId, threadRootId: memberId, organizationId: orgId, chatType: "p2p" });
  const at = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 60_000);

  async function createScheduledSegment(visibility: "personal" | "org") {
    const reminder = await createReminder({
      organizationId: orgId, createdByUserId: userId, chatId: chat.id,
      title: `Hook ${visibility}`, instruction: "Check.", visibility, timeZone: "UTC",
      schedule: { kind: "once", at: at.toISOString().slice(0, 16) },
      now: new Date(at.getTime() - 60_000),
    });
    const dispatched: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
    await dispatchDueReminders(async (job) => { dispatched.push(job); }, undefined, { reminderIds: [reminder.id] });
    assert.equal(dispatched.length, 1);
    const attributes: Record<string, unknown> = dispatched[0].auth.attributes;
    const segmentId = String(attributes.scheduledSegmentId);
    return { auth: dispatched[0].auth, segmentId };
  }

  const interactiveAuth = memberAuth("waka-web", { orgId, userId, memberId }, { webThreadId: threadId });
  const settledHandler = scheduledHook.events["turn.settled"]!;
  const pausedHandler = scheduledHook.events["turn.paused"]!;

  // Case 1: User started the session (initiator = interactive), then a personal scheduled turn runs (current = personal scheduled).
  {
    const { auth: personalAuth, segmentId } = await createScheduledSegment("personal");
    const tgAuth = { ...personalAuth, authenticator: "waka-telegram" as const };
    const ended: string[] = [];
    const cancelled: string[] = [];
    const ctx = {
      session: { auth: { initiator: interactiveAuth, current: tgAuth } },
      end: (reason?: string) => ended.push(reason ?? ""),
      cancel: (reason?: string) => cancelled.push(reason ?? ""),
    } as never;

    await pausedHandler({ data: { turnId: "turn", awaiting: [] } } as never, ctx);
    assert.equal(cancelled.length, 1);
    assert.match(cancelled[0], /Telegram chat/);
    assert.equal(ended.length, 0);

    await settledHandler({ data: { outcome: "completed" } } as never, ctx);
    assert.equal(ended.length, 0, "personal scheduled run must keep the shared session open");
    const row = await db.query.message.findFirst({ where: { id: segmentId } }).then(requireRow);
    assert.equal(row.status, "done");
  }

  // Case 2: Personal scheduled turn started the session (initiator = scheduled), then a normal user turn runs (current = interactive).
  {
    const { auth: personalAuth, segmentId } = await createScheduledSegment("personal");
    const ended: string[] = [];
    const cancelled: string[] = [];
    const ctx = {
      session: { auth: { initiator: personalAuth, current: interactiveAuth } },
      end: (reason?: string) => ended.push(reason ?? ""),
      cancel: (reason?: string) => cancelled.push(reason ?? ""),
    } as never;

    await pausedHandler({ data: {} } as never, ctx);
    await settledHandler({ data: { outcome: "completed" } } as never, ctx);
    assert.equal(cancelled.length, 0, "interactive user turn must not be cancelled when initiator was scheduled");
    assert.equal(ended.length, 0, "interactive user turn must not end the session");
    const row = await db.query.message.findFirst({ where: { id: segmentId } }).then(requireRow);
    assert.equal(row.status, "unknown");
    await db
      .update(tables.message)
      .set({ status: "done", finishedAt: new Date() })
      .where(eq(tables.message.id, segmentId))
      .returning()
      .then(([row]) => requireRow(row));
  }

  // Case 3: Isolated team (org) scheduled turn settles -> ends its disposable session.
  {
    const { auth: orgAuth, segmentId } = await createScheduledSegment("org");
    const tgOrgAuth = { ...orgAuth, authenticator: "waka-telegram" as const };
    const ended: string[] = [];
    const ctx = {
      session: { auth: { initiator: tgOrgAuth, current: tgOrgAuth } },
      end: (reason?: string) => ended.push(reason ?? ""),
      cancel: () => {},
    } as never;

    await settledHandler({ data: { outcome: "completed" } } as never, ctx);
    assert.deepEqual(ended, ["Scheduled run settled."]);
    const row = await db.query.message.findFirst({ where: { id: segmentId } }).then(requireRow);
    assert.equal(row.status, "done");
  }
});

async function dueTelegramRun() {
  const chat = await ensureChat({ platform: "telegram", channelId: telegramThreadId(telegramUserId),
    threadRootId: memberId, organizationId: orgId, chatType: "p2p" });
  const at = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 60_000);
  const reminder = await createReminder({
    organizationId: orgId, createdByUserId: userId, chatId: chat.id, title: "Digest", instruction: "Check.",
    visibility: "personal", timeZone: "UTC", schedule: { kind: "once", at: at.toISOString().slice(0, 16) },
    now: new Date(at.getTime() - 60_000),
  });
  const jobs: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
  await dispatchDueReminders(async job => { jobs.push(job); }, undefined, { reminderIds: [reminder.id] });
  return jobs[0].auth;
}

test("two scheduled slots and three resend requests deliver each Telegram result once", async t => {
  t.mock.property(process, "env", { ...process.env, TELEGRAM_BOT_TOKEN: randomUUID() });
  const { default: telegram, deliverScheduledTelegram } = await import("../channels/telegram");
  const adapter = Reflect.get(telegram, "adapter");
  const actor = { organizationId: orgId, userId };
  const chat = await ensureChat({ organizationId: orgId, platform: "telegram", channelId: telegramThreadId(telegramUserId),
    threadRootId: memberId, chatType: "p2p" });
  const at = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 3_600_000);
  const task = await createReminder({
    organizationId: orgId, createdByUserId: userId, chatId: chat.id, title: "Inventory", instruction: "Count stock.",
    visibility: "personal", timeZone: "UTC", schedule: { kind: "interval", everyMinutes: 60, start: at.toISOString().slice(0, 16) },
    now: new Date(at.getTime() - 60_000),
  });
  let refused = false;
  const results: string[] = [], received: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const { text, chat_id } = JSON.parse(String(init.body));
    assert.equal(String(chat_id), telegramUserId);
    if (refused) return Response.json({ ok: false, description: "Forbidden" }, { status: 403 });
    received.push(text);
    return Response.json({ ok: true, result: {
      message_id: received.length, date: 1780000000, chat: { type: "private", id: Number(telegramUserId) }, text,
    } });
  });
  const tick = (now: Date) => dispatchDueReminders(async ({ auth, occurrenceId }) => {
    const text = "Stock " + (results.length + 1);
    results.push(text);
    const channel = adapter.createAdapterContext({ state: { ...adapter.state, chatId: telegramUserId, chatType: "private" } });
    await deliverScheduledTelegram(auth, String(Reflect.get(auth.attributes, "scheduledSegmentId")), text,
      occurrenceId, telegramUserId, value => channel.telegram.post(value));
  }, now, { reminderIds: [task.id] });
  await tick(at);
  refused = true;
  await tick(new Date(at.getTime() + 3_600_000));
  const runs = async () => (await getReminderDetailForOrg(actor, task.id))!.runs;
  const before = await runs();
  assert.deepEqual(before.map(run => run.status), ["failed", "delivered"]);
  assert.deepEqual(received, ["Stock 1"]);
  refused = false;
  const retry = () => resendResult(actor, task.id, before[0]!.id);
  assert.equal((await Promise.all([retry(), retry()])).filter(result => result.ok).length, 1);
  assert.equal((await retry()).ok, false);
  assert.deepEqual((await runs()).map(run => run.status), ["delivered", "delivered"]);
  assert.deepEqual(results, ["Stock 1", "Stock 2"]);
  assert.deepEqual(received, results);
});

test("a result finished after Telegram was unlinked is kept and delivered once Telegram is linked again", async t => {
  t.mock.property(process, "env", { ...process.env, TELEGRAM_BOT_TOKEN: randomUUID() });
  const { default: telegram, deliverScheduledTelegram } = await import("../channels/telegram");
  const adapter = Reflect.get(telegram, "adapter");
  const auth = await dueTelegramRun();
  const { scheduledReminderId: task, scheduledOccurrenceId: run, scheduledSegmentId: segment } = auth.attributes as Record<string, string>;
  const posts: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const { text } = JSON.parse(String(init.body));
    posts.push(text);
    return Response.json({ ok: true, result: {
      message_id: posts.length, date: 1780000000, chat: { type: "private", id: Number(telegramUserId) }, text,
    } });
  });
  const link = (id: string) => db.update(tables.telegramBinding).set({ telegramUserId: id }).where(eq(tables.telegramBinding.memberId, memberId));
  t.after(() => link(telegramUserId));
  await link("998877666");
  const channel = adapter.createAdapterContext({ state: { ...adapter.state, chatId: telegramUserId, chatType: "private" } });
  await deliverScheduledTelegram(auth, segment, "Stock counted", run, telegramUserId, value => channel.telegram.post(value));
  const actor = { organizationId: orgId, userId };
  const row = (await getReminderDetailForOrg(actor, task))!.runs[0]!;
  assert.deepEqual([row.status, row.reason, row.canResend, posts], ["failed", "telegram_not_linked", true, []]);
  await link(telegramUserId);
  // A conversation-mode run has no recorded audience. Sharing the task later must not share what it found.
  const share = (visibility: string, contextMode: string) =>
    db.update(tables.reminder).set({ visibility, contextMode }).where(eq(tables.reminder.id, task));
  await share("org", "task");
  assert.deepEqual(await resendResult(actor, task, run), { ok: false, error: "result_unavailable" });
  assert.equal((await getReminderDetailForOrg(actor, task))!.runs[0]!.canResend, undefined);
  await share("personal", "conversation");
  assert.deepEqual(posts, []);
  assert.deepEqual(await resendResult(actor, task, run), { ok: true, status: "delivered" });
  assert.equal((await resendResult(actor, task, run)).ok, false);
  assert.deepEqual(posts, ["Stock counted"]);
});

test("Telegram refuses only a whole result. Timeouts, 5xx and a refused tail stay unknown", async t => {
  t.mock.property(process, "env", { ...process.env, TELEGRAM_BOT_TOKEN: randomUUID() });
  const { default: telegram, deliverScheduledTelegram } = await import("../channels/telegram");
  const adapter = Reflect.get(telegram, "adapter");
  const actor = { organizationId: orgId, userId };
  for (const problem of ["timeout", "server", "second", "refused"] as const) {
    await t.test(problem, async t => {
      const auth = await dueTelegramRun();
      const { scheduledReminderId: task, scheduledOccurrenceId: run, scheduledSegmentId: segment } = auth.attributes as Record<string, string>;
      const detail = () => getReminderDetailForOrg(actor, task);
      const channel = adapter.createAdapterContext({ state: { ...adapter.state, chatId: telegramUserId, chatType: "private" } });
      const posts: string[] = [];
      t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
        const { text } = JSON.parse(String(init.body));
        posts.push(text);
        if (problem === "timeout") throw new DOMException("Receipt lost", "TimeoutError");
        if (problem === "second" && posts.length === 1) return Response.json({ ok: true, result: {
          message_id: 1, date: 1780000000, chat: { type: "private", id: Number(telegramUserId) }, text,
        } });
        return Response.json({ ok: false, description: "Rejected" }, { status: problem === "server" ? 503 : 403 });
      });
      const text = problem === "second" ? "Long report. ".repeat(600) : "Private report";
      await deliverScheduledTelegram(auth, segment, text, run, telegramUserId, value => channel.telegram.post(value));
      await finishScheduledRun(segment, null);
      const row = (await detail())!.runs[0]!;
      assert.deepEqual(row.messages, []);
      assert.ok(!JSON.stringify(row).includes("Private report"));
      if (problem === "refused") {
        assert.equal(row.status, "failed");
        assert.equal(row.canResend, true);
        assert.match(posts[1], /saved the result[\s\S]*Send again[\s\S]*tab=runs/);
        const unseen = { ...actor, userId: randomUUID(), role: "admin" };
        assert.equal(await getReminderDetailForOrg(unseen, task), null);
        assert.equal((await resendResult(unseen, task, run)).ok, false);
        t.mock.method(globalThis, "fetch", async () => { throw new Error("No receipt"); });
        assert.deepEqual(await resendResult(actor, task, run), { ok: true, status: "unknown" });
      } else {
        assert.equal(posts.length, problem === "second" ? 2 : 1);
      }
      const after = (await detail())!.runs[0]!;
      assert.equal(after.status, "unknown");
      assert.equal(after.reason, "telegram_delivery_unknown");
      assert.ok(!after.canResend);
      assert.equal((await resendResult(actor, task, run)).ok, false);
    });
  }
});

test("Telegram routes a private continuation button back to its scheduled session", async t => {
  t.mock.property(process, "env", { ...process.env, TELEGRAM_BOT_TOKEN: "test", BETTER_AUTH_SECRET: "fixture" });
  t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true, result: true }));
  const current = await dueTelegramRun();
  const id = randomUUID(), interactionId = randomUUID();
  t.after(() => closeScheduledBudget(interactionId));
  t.mock.method(turnMark, "get", () => ({ unattended: true, activeSinceMs: 0, costUsd: 0,
    checkpoint: { steps: 2, progress: "Stock counted. Prices pending." } }));
  const respond = t.mock.method(sessions, "respond", async () => ({}));
  const post = t.mock.fn(async (input: { text: string; reply_markup: { inline_keyboard: { callback_data: string }[][] } }) => ({ id: "1", ...input }));
  const adapter = Reflect.get(telegramChannel, "adapter"), edits: { text: string; replyMarkup: object }[] = [];
  const ctx = { session: { id, auth: { current } }, state: {},
    telegram: { chatId: telegramUserId, post, editMessageText: async (body: typeof edits[number]) => { edits.push(body); } } };
  await adapter["interaction.opened"]({ data: { interactionId, request: { kind: "budget" } } }, ctx);
  const [card] = post.mock.calls[0].arguments;
  assert.match(card.text, /Stock counted. Prices pending./);
  const data = card.reply_markup.inline_keyboard[0][0].callback_data;
  assert.ok(Buffer.byteLength(data) <= 64);
  const route = telegramChannel.routes.find(candidate => candidate.method === "POST");
  assert.ok(route);
  const request = new Request("https://example.test/eve/v1/telegram", { method: "POST",
    headers: { "x-telegram-bot-api-secret-token": telegramWebhookSecret()! },
    body: JSON.stringify({ callback_query: { data, from: { id: Number(telegramUserId) },
      message: { message_id: 1, chat: { type: "private", id: Number(telegramUserId) } } } }),
  });
  assert.equal((await route.handler(request, {} as never)).status, 200);
  assert.deepEqual(respond.mock.calls[0]?.arguments, [id, [{ interactionId, optionId: "approve", text: "continue" }], { auth: current }]);
  // Eve gives an adapter its own view, which `eve/events` cannot read.
  const view = { ...emptySessionView(), interactions: { [interactionId]: { request: { kind: "budget" }, subject: { turnId: "turn" } } } };
  await adapter["interaction.settled"]({ data: { interactionId, outcome: "accepted", response: { text: "continue" } } }, { ...ctx, view });
  assert.deepEqual([edits.length, edits[0]?.replyMarkup, edits[0]?.text.startsWith(card.text + "\n\n")], [1, { inline_keyboard: [] }, true]);
  const sent: { turnPolicy: unknown }[] = [];
  const say = async (text: string, update_id: number) => {
    const work: Promise<unknown>[] = [];
    await route.handler(new Request(request.url, { method: "POST", headers: request.headers, body: JSON.stringify({ update_id, message: {
      message_id: update_id, date: 1, text, from: { id: Number(telegramUserId), is_bot: false, first_name: "Ana" },
      chat: { type: "private", id: Number(telegramUserId) } } }) }), {
      waitUntil: (task: Promise<unknown>) => work.push(task),
      from: () => ({ send: async (_message: unknown, options: { turnPolicy: unknown }) => { sent.push(options); return { result: async () => ({ outcome: "completed" }) }; } }),
    } as never);
    await Promise.all(work);
  };
  await say("Continue", 2);
  assert.equal(respond.mock.callCount(), 2);
  assert.equal(sent.length, 0, "a typed choice answers the card");
  await say("What is the capital of France?", 3);
  assert.equal(respond.mock.callCount(), 3);
  assert.equal(sent.length, 1, "an ordinary message ends the wait and gets its own turn");
  assert.equal(sent[0].turnPolicy, "steer");
  await closeScheduledBudget(interactionId);
  await say("How many are in stock?", 4);
  assert.deepEqual(sent[1].turnPolicy, { mode: "steer", principal: "retain" });
});

test("a step of a run gets its card in the creator's Telegram chat and shows how it ended", async t => {
  t.mock.property(process, "env", { ...process.env, TELEGRAM_BOT_TOKEN: "test", BETTER_AUTH_SECRET: "fixture" });
  t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true, result: true }));
  const session = { id: randomUUID(), auth: { current: await dueTelegramRun() } }, state = {}, edits: { text: string }[] = [];
  const step = await askedStep(session);
  t.after(() => closeScheduledBudget(step.interactionId));
  const respond = t.mock.method(sessions, "respond", async () => ({}));
  const post = t.mock.fn(async (input: { text: string; reply_markup: { inline_keyboard: { text: string; callback_data: string }[][] } }) => ({ id: "1", ...input }));
  const adapter = Reflect.get(telegramChannel, "adapter");
  const telegram = { chatId: telegramUserId, post, editMessageText: async (body: { text: string }) => { edits.push(body); } };
  await adapter["interaction.opened"](step.opened, { session, view: step.folded, telegram, state });
  const [card] = post.mock.calls[0]!.arguments, buttons = card.reply_markup.inline_keyboard.flat();
  assert.match(card.text, /has a step that needs your approval/);
  assert.deepEqual(buttons.map(button => button.text), ["Only this time", "Always for this task", "Don't allow"]);
  for (const button of buttons) assert.ok(Buffer.byteLength(button.callback_data) <= 64);
  const route = telegramChannel.routes.find(candidate => candidate.method === "POST")!;
  const click = (data: string, from = telegramUserId) => route.handler(new Request("https://example.test/eve/v1/telegram", { method: "POST", headers: { "x-telegram-bot-api-secret-token": telegramWebhookSecret()! },
    body: JSON.stringify({ callback_query: { data, from: { id: Number(from) }, message: { message_id: 1, chat: { type: "private", id: Number(from) } } } }) }), {} as never);
  await click(buttons[0]!.callback_data, "424242");
  assert.equal(respond.mock.callCount(), 0);
  for (let i = 0; i < 2; i++) assert.equal((await click(buttons[0]!.callback_data)).status, 200);
  assert.equal(respond.mock.callCount(), 1, "a double click answers once");
  assert.deepEqual((respond.mock.calls[0]!.arguments as unknown[])[1], [{ interactionId: step.interactionId, optionId: "approve", text: "once" }]);
  await adapter["interaction.settled"](step.settled("once"), { session, view: step.folded, telegram, state });
  assert.match(edits.at(-1)!.text, /Approved for this time\.$/);
});

test("an action refused for want of approval marks the run, whether its policy or the tool itself refused it", async t => {
  t.mock.property(process, "env", { ...process.env, TELEGRAM_BOT_TOKEN: "test" });
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
  const view = requireEve("#protocol/session-projection/session-view.js").snapshotOf(requireEve("#protocol/session-projection/fold.js").emptySessionView());
  const settle = async (data: object) => {
    const current = await dueTelegramRun();
    const id = String((current.attributes as Record<string, unknown>).scheduledSegmentId);
    await scheduledHook.events["call.settled"]!({ type: "call.settled", data: { callId: "call", ...data } } as never, { session: { id: "test", auth: { current } }, view } as never);
    const segment = requireRow(await db.query.message.findFirst({ where: { id }, with: { turn: { columns: { parts: true } } } }));
    return scheduledTriggerOf(readParts(segment.turn.parts))?.approvalRefused;
  };
  const refusal = needsUserApproval({ current: { authenticator: "waka-telegram", attributes: { scheduledOccurrenceId: "occurrence" } } } as never);
  assert.ok(typeof refusal === "object");
  assert.equal(await settle({ outcome: "rejected", cause: { policy: "approval" }, output: { code: "TOOL_EXECUTION_DENIED", message: refusal.reason } }), true);
  assert.equal(await settle({ outcome: "failed", error: { message: refusal.reason } }), true);
  assert.equal(await settle({ outcome: "rejected", cause: { policy: "approval" }, output: { message: "Only the creator can update this document." } }), undefined);
  assert.equal(await settle({ outcome: "completed", output: refusal.reason }), undefined, "text a tool read is not a refusal");
});

test("a request in a Google file comment that waits for its card is not a failed run", async t => {
  t.mock.property(process, "env", { ...process.env, TELEGRAM_BOT_TOKEN: "test" });
  const { attributes } = await dueTelegramRun() as { attributes: Record<string, unknown> };
  const current = { authenticator: "waka-web", principalType: "user", principalId: userId, attributes: { ...attributes, eventRunId: "event", googleCommentFileId: "file" } };
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
  const { emptySessionView, foldLine } = requireEve("#protocol/session-projection/fold.js");
  const { snapshotOf } = requireEve("#protocol/session-projection/session-view.js");
  const view = emptySessionView();
  const paused = { type: "turn.paused", data: { turnId: "turn", awaiting: [{ interactionId: "card" }] } };
  for (const fact of [
    { type: "turn.started", data: { turnId: "turn", follows: null, cause: { deliveryId: "delivery" } } },
    { type: "interaction.opened", data: { interactionId: "card", subject: { turnId: "turn" }, request: { kind: "approval", prompt: "Send?" } } },
    paused,
  ]) foldLine(view, { facts: [fact] }, view.position, { retention: "operational" });
  const cancel = t.mock.fn();
  await scheduledHook.events["turn.paused"]!(paused as never, { session: { id: "test", auth: { current } }, view: snapshotOf(view), cancel } as never);
  assert.equal(cancel.mock.callCount(), 0);
  const row = requireRow(await db.query.message.findFirst({ where: { id: String(attributes.scheduledSegmentId) } }));
  assert.deepEqual([row.status, row.error], ["unknown", null]);
});

test("a hard session limit, approval and sign-in still cancel scheduled turns with a single notice", async t => {
  t.mock.property(process, "env", { ...process.env, TELEGRAM_BOT_TOKEN: "test" });
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
  const { ContextContainer, contextStorage } = requireEve("#context/container.js");
  const { SessionKey } = requireEve("#context/keys.js");
  const { emptySessionView, foldLine } = requireEve("#protocol/session-projection/fold.js");
  const { snapshotOf } = requireEve("#protocol/session-projection/session-view.js");
  const adapter = Reflect.get(telegramChannel, "adapter");
  for (const [kind, hookFirst, locale, expected] of [
    ["budget", true, "en", /usage limit.*smaller.*admin/],
    ["budget", false, "zh", /用量上限.*拆.*管理员/],
    ["budget", true, "de", /Nutzungslimit.*kleinere.*Admin/],
    ["approval", true, "en", /stopped because it needs your approval\.\n\nReply here to continue it\. View this run: http\S+\/reminders\/\S+\?tab=runs&run=\S+$/],
    ["sign-in", false, "en", /hit an error/],
  ] as const) {
    await db.update(tables.user).set({ locale }).where(eq(tables.user.id, userId));
    const current = await dueTelegramRun();
    const id = String((current.attributes as Record<string, unknown>).scheduledSegmentId);
    const row = () => db.query.message.findFirst({ where: { id } }).then(requireRow);
    const turnId = "turn";
    const paused = { type: "turn.paused", data: { turnId, awaiting: [{ interactionId: "pending" }] } } as const;
    const facts = [
      { type: "turn.started", data: { turnId, follows: null, cause: { deliveryId: "delivery" } } },
      { type: "interaction.opened", data: { interactionId: "pending", subject: { turnId }, request: { kind, prompt: "Continue?" } } },
      paused,
    ] as const;
    const view = emptySessionView();
    for (const fact of facts) foldLine(view, { facts: [fact] }, view.position, { retention: "operational" });
    const session = { sessionId: "test", auth: { current } };
    const context = new ContextContainer();
    context.set(SessionKey, session);
    const notices: string[] = [];
    const telegram = { chatId: telegramUserId, async post(text: string) { notices.push(text); return { id: "notice" }; } };
    const channelCtx = { session, view, state: {}, telegram };
    if (kind === "budget") {
      await contextStorage.run(context, () => adapter["interaction.opened"](facts[1], channelCtx));
      assert.deepEqual(notices, [], "a hard cap has no continuation checkpoint");
    }
    const cancel = t.mock.fn();
    const ctx = { session, view: snapshotOf(view), cancel } as never;
    await scheduledHook.events["turn.paused"]!(paused, ctx);
    assert.equal(cancel.mock.callCount(), 1);
    assert.equal((await row()).error, { budget: "turn_limit_reached", approval: "approval_required", "sign-in": null }[kind]);

    const settled = { type: "turn.settled", data: { turnId, outcome: "cancelled" } } as const;
    const hook = () => scheduledHook.events["turn.settled"]!(settled, ctx);
    const channel = () => contextStorage.run(context, () => adapter["turn.settled"](settled, channelCtx));
    if (hookFirst) await hook();
    await Promise.all([channel(), channel()]);
    if (!hookFirst) await hook();
    assert.equal((await row()).status, "failed");
    assert.equal((await row()).error, { budget: "turn_limit_reached", approval: "approval_required", "sign-in": "eve_turn_cancelled" }[kind]);
    assert.equal(notices.length, 1);
    assert.match(notices[0], /Digest/);
    assert.match(notices[0], expected);
  }
});

test("a legacy personal task in an internal Slack channel is refused before dispatch", async t => {
  const email = `${userId}@example.test`;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => slackListenerPage(url) ??
    Response.json(String(url).endsWith("/conversations.info")
      ? { ok: true, channel: { id: "C777", is_channel: true, is_shared: false, is_private: false } }
      : { ok: true, user: { id: "UMEMBER", team_id: slackTeamId, is_restricted: false, profile: { email } } }));
  const at = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 60_000);
  const chat = await ensureChat({ platform: "slack", channelId: "C777:" + slackThreadTs, threadRootId: memberId, organizationId: orgId, chatType: "group" });
  const reminder = await createReminder({ organizationId: orgId, createdByUserId: userId, chatId: chat.id, title: "Digest", instruction: "Post the digest.",
    visibility: "personal", contextMode: "task", timeZone: "UTC", schedule: { kind: "once", at: at.toISOString().slice(0, 16) }, now: new Date(at.getTime() - 60_000) });
  const jobs: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
  await dispatchDueReminders(async job => { jobs.push(job); }, undefined, { reminderIds: [reminder.id] });
  assert.equal(jobs.length, 0);
  const segment = await db.query.message.findFirst({ where: { chatId: chat.id, role: "assistant" } }).then(requireRow);
  assert.equal(segment.error, "slack_task_audience_unavailable");
});

test("a Slack room's recent run outcomes follow the audience recorded by each run; a room that became shared starts empty", async t => {
  t.mock.property(process, "env", { ...process.env, WAKA_LOCAL_BLOB_DIR: "/tmp/scheduled-test-memory", WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: "off" });
  let shared = false;
  let audienceLookups = 0;
  const email = `${userId}@example.test`;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init: RequestInit) => {
    const page = slackListenerPage(url);
    if (page) return page;
    const body = Object.fromEntries(new URLSearchParams(String(init.body)));
    if (String(url).endsWith("/conversations.info")) {
      audienceLookups++;
      return Response.json({ ok: true, channel: { id: body.channel, is_channel: true, is_shared: shared, is_ext_shared: shared, is_private: false } });
    }
    return Response.json({ ok: true, user: { id: "UMEMBER", team_id: slackTeamId, is_restricted: false, profile: { email } } });
  });
  const thread = "C888:" + slackThreadTs;
  const chat = await ensureChat({ platform: "slack", channelId: thread, threadRootId: memberId, organizationId: orgId, chatType: "group" });
  const reminder = await createReminder({ organizationId: orgId, createdByUserId: userId, chatId: chat.id, title: "Room digest", instruction: "Post the digest.",
    visibility: "org", timeZone: "UTC", schedule: { kind: "weekly", minuteOfDay: 540, weekdays: [1] } });
  const base = Math.floor(Date.now() / 60_000) * 60_000;
  const slots: number[] = [];
  async function run(minutesAgo: number) {
    const slot = new Date(base - minutesAgo * 60_000);
    slots.push(slot.getTime());
    await db.$client.query(`UPDATE reminder SET kind = 'interval', "everyMinutes" = 60, weekdays = '{}', "minuteOfDay" = NULL,
      "localStart" = $2::timestamptz AT TIME ZONE "timeZone", "nextRunAt" = $2::timestamptz AT TIME ZONE 'UTC' WHERE id = $1`, [reminder.id, slot]);
    const jobs: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
    await dispatchDueReminders(async job => { jobs.push(job); }, new Date(slot.getTime() + 30_000), { reminderIds: [reminder.id] });
    const job = jobs.find(job => job.target.chatRowId === chat.id);
    if (shared) {
      assert.equal(job, undefined);
      return null;
    }
    assert.ok(job);
    const before = audienceLookups;
    const grant = await memoryGrant("task", { current: job.auth }, new AbortController().signal);
    assert.ok(grant);
    const recalled = await taskMemory.provider.recall["turn.started"]({
      session: { id: "s", auth: { current: job.auth, initiator: job.auth } }, abortSignal: new AbortController().signal, messages: [],
      operationId: randomUUID(), memory: { slot: "task", scope: { key: randomUUID(), namespace: "test", value: grant.scope } }, turn: { id: "t", input: [], sequence: 0 },
    } as never);
    // The recall reuses the grant's room lookup: no extra Slack request.
    assert.equal(audienceLookups - before, 1);
    const text = recalled?.messages.find(message => message.id === "task-recent-runs")?.content ?? "";
    const segment = String((job.auth.attributes as Record<string, unknown>).scheduledSegmentId);
    assert.doesNotMatch(text, /Unseen report/);
    if (minutesAgo === 15) {
      await failScheduledRun(segment, "slack_send_failed", async () => {}, "Unseen report");
      const row = requireRow(await db.query.message.findFirst({ where: { id: segment } }));
      assert.equal(refusedResultOf(row.parts), "Unseen report");
      assert.deepEqual(readParts(row.parts), []);
    } else await finishScheduledRun(segment, null);
    return { audience: grant.scope[4], shown: text.split("\n").filter(line => line.startsWith("- "))
      .map(line => slots.findIndex(time => line.includes(new Date(time).toISOString().slice(11, 16))) + 1) };
  }
  assert.deepEqual(await run(20), { audience: "public", shown: [] });
  assert.deepEqual(await run(15), { audience: "public", shown: [1] });
  shared = true;
  assert.deepEqual(await run(10), null);
  shared = false;
  assert.deepEqual(await run(5), { audience: "public", shown: [2, 1] });
});

test("Teams scheduled deliveries recheck the claimed destination before dispatch and posting", async t => {
  const teamsTenantId = randomUUID(), teamsConnectionId = randomUUID(), serviceUrl = "https://smba.trafficmanager.net/emea/";
  const teamsUserId = "sender", teamsAadObjectId = randomUUID(), email = userId + "@example.test";
  const sender = { id: teamsUserId, aadObjectId: teamsAadObjectId, tenantId: teamsTenantId, email, userPrincipalName: email, userRole: "user" };
  const filesDir = await mkdtemp(join(tmpdir(), "waka-scheduled-teams-"));
  t.after(() => rm(filesDir, { recursive: true, force: true }));
  const profile = { teamsTenantId, teamsConnectionId, teamsUserId, teamsAadObjectId };
  const link = { organizationId: orgId, teamsTenantId, serviceUrl, botId: "bot" };
  await db.insert(tables.teamsConnection).values({ id: teamsConnectionId, ...link });
  t.mock.property(process, "env", {
    ...process.env, WAKA_FLAG_TEAMS_CHANNEL: orgId, BETTER_AUTH_URL: "https://example.test", WAKA_LOCAL_BLOB_DIR: filesDir,
    TEAMS_FILE_CERTIFICATE: "fixture", TEAMS_FILE_PRIVATE_KEY: "fixture",
    TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID(),
  });
  const hook = registerHooks({
    resolve(specifier, context, next) {
      try { return next(specifier, context); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error;
        return next(specifier, { ...context, conditions: [...context.conditions, "import"] });
      }
    },
  });
  t.after(() => hook.deregister());
  const { default: teams } = await import("../channels/teams");
  const { reminderSender } = await import("../schedules/reminders");
  const route = teams.routes[0]!;
  assert.ok(route.transport !== "websocket");
  const request = () => new Request("https://example.test/eve/v1/teams", { method: "POST", body: "{}" });
  assert.equal((await route.handler(request(), {} as never)).status, 401);
  const password = process.env.TEAMS_APP_PASSWORD;
  process.env.TEAMS_APP_PASSWORD = "";
  assert.equal((await route.handler(request(), {} as never)).status, 404);
  process.env.TEAMS_APP_PASSWORD = password;
  const { teamsDestination, readTeamsDestination, deliverTeamsRun, settleTeamsRun, teamsRun } = await import("./teams-scheduled");
  const { teamsHandle } = await import("./teams-directory");
  const { followsTeamsThread, teamsChannelHost } = await import("./teams-history");
  const { teamsMembership } = await import("./teams-member");
  await teamsChannelHost({ orgId, connectionId: teamsConnectionId, room: "room" }, { channelData: { team: { aadGroupId: randomUUID() } } });
  t.mock.method(teamsMembership, "channelMembers", async () => [{ tenantId: teamsTenantId, aadObjectId: teamsAadObjectId, roles: [] }]);
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-history:" + orgId));
  });
  const { requireMember } = await import("./tool-support");
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
  const { createCrossChannelToFn } = requireEve("#channel/cross-channel-receive.js");
  const posts: { path: string; text: string }[] = [];
  const cards: { type: string; path: string }[] = [];
  let revokeOnRateLimit = false;
  let outside = false, lost = false, refused = false, limits = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (new URL(url).hostname === "login.microsoftonline.com") return Response.json({ access_token: "fixture", expires_in: 3600 });
    assert.ok(url.startsWith(serviceUrl));
    if (limits && /members(?:\/sender)?$/.test(new URL(url).pathname)) {
      limits--;
      return new Response(null, { status: 429, headers: { "retry-after": "60" } });
    }
    if (url.endsWith("/members/sender")) return Response.json(sender);
    const roster = outside ? [sender, { ...sender, id: "guest", userRole: "guest" }] : [sender];
    if (new URL(url).pathname.endsWith("/pagedmembers")) return Response.json({ members: roster });
    if (url.endsWith("/members")) return Response.json(roster);
    const body = JSON.parse(String(init.body));
    if (body.attachments) {
      cards.push({ type: body.attachments[0].contentType, path: new URL(url).pathname });
      if (revokeOnRateLimit) {
        outside = true;
        return new Response(null, { status: 429, headers: { "retry-after": "0" } });
      }
      return Response.json({ id: "file-" + cards.length });
    }
    if (body.text === "Project update") {
      assert.deepEqual(body.conversation, { id: "room;messageid=root" });
      assert.equal(body.replyToId, "root");
    }
    posts.push({ path: new URL(url).pathname, text: body.text });
    if (lost) throw new Error("Lost acknowledgement");
    if (refused) return Response.json({ error: {} }, { status: 403 });
    return Response.json({ id: "posted-" + posts.length });
  });
  const inbox = t.mock.fn(async ({ continuationToken }: {
    continuationToken: string;
    command: { auth: NonNullable<Parameters<typeof teamsRun>[0]>; turnPolicy: string; idempotencyKey: string; payload: { state: import("eve/channels/teams").TeamsChannelState } };
  }) => ({ status: "accepted", sessionId: continuationToken }));
  const send = reminderSender(createCrossChannelToFn({ dispatchContinuation: inbox }, [{ ...teams, name: "teams", definition: teams }]));
  const at = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 60_000);
  async function due(scope: "personal" | "groupChat" | "channel", visibility: "personal" | "org", accepted = true, newPost = false) {
    const fields = { ...profile, teamsConversationType: scope,
      teamsConversationId: scope !== "channel" ? scope : newPost ? "room" : "room;messageid=root", teamsReplyToId: scope === "personal" || newPost ? "" : "root" };
    const destination = teamsDestination(fields, newPost)!;
    const chat = await ensureChat({ organizationId: orgId, platform: "teams", threadRootId: memberId,
      chatType: destination.chatType, channelId: destination.channelId });
    const reminder = await createReminder({ organizationId: orgId, createdByUserId: userId, chatId: chat.id,
      title: "Project check", instruction: "Report changes", visibility, timeZone: "UTC",
      schedule: { kind: "once", at: at.toISOString().slice(0, 16) }, now: new Date(at.getTime() - 60_000) });
    const count = inbox.mock.callCount();
    await dispatchDueReminders(send, undefined, { reminderIds: [reminder.id] });
    assert.equal(inbox.mock.callCount(), count + Number(accepted));
    return inbox.mock.calls.at(-1)?.arguments[0];
  }
  const { reminderTools } = await import("../tools/reminders");
  async function createFromTeams(scope: "personal" | "channel") {
    const session = { auth: { current: memberAuth("waka-teams", { orgId, memberId, userId }, {
      ...profile, teamsConversationType: scope, teamsConversationId: scope === "personal" ? "personal" : "room;messageid=root",
      teamsReplyToId: scope === "personal" ? "" : "root",
    }) } };
    const now = new Date();
    const ctx = { session, now, memo: async (_key: unknown, run: () => unknown) => run() } as unknown as import("eve/tools").DynamicContext;
    const tools = await reminderTools(ctx);
    assert.ok(tools);
    const proposal = { kind: "weekly" as const, time: "09:00", weekdays: [1], title: "Team digest", instruction: "Report changes" };
    const approval = tools.schedule_task.approval;
    assert.ok(approval && "request" in approval && typeof approval.request === "function" && typeof approval.prompt === "function");
    assert.equal(await approval.request({ toolInput: proposal, session } as never), "not-applicable");
    assert.match(approval.prompt({ input: proposal, callId: "schedule", toolName: "schedule_task" }), /Report changes/);
    const toolCtx = { session, approval: { responder: { type: "user", id: userId } } } as unknown as import("eve/tools").ToolContext;
    if (scope === "channel") {
      const denied = await approval.request({ toolInput: { ...proposal, visibility: "personal" }, session } as never);
      assert.ok(typeof denied === "object" && denied.type === "denied");
      await assert.rejects(async () => tools.schedule_task.execute({ ...proposal, visibility: "personal" }, toolCtx), /direct chat/);
      outside = true;
      await assert.rejects(async () => tools.schedule_task.execute(proposal, toolCtx), /unavailable/);
      assert.equal(await reminderTools(ctx), null);
      outside = false;
    }
    const created = await tools.schedule_task.execute(proposal, toolCtx);
    assert.ok("task" in created);
    assert.equal(created.task.visibility, scope === "personal" ? "personal" : "org");
    assert.equal(created.task.destination, scope === "personal" ? "Private Microsoft Teams chat with Waka" : "Microsoft Teams · channel (this thread)");
    const list = await tools.list_scheduled_tasks.execute({}, toolCtx);
    assert.ok("tasks" in list);
    assert.ok(list.tasks.some(task => task.id === created.task.id));
    if (scope === "channel") assert.ok(list.tasks.every(task => task.visibility === "org"));
    for (const id of [teamsTenantId, teamsAadObjectId, teamsConnectionId]) assert.ok(!JSON.stringify(list).includes(id));
    const reminder = await db.query.reminder.findFirst({ where: { id: created.task.id } }).then(requireRow);
    assert.ok(reminder.nextRunAt);
    const count = inbox.mock.callCount();
    await dispatchDueReminders(send, new Date(reminder.nextRunAt.getTime() + 1000), { reminderIds: [reminder.id] });
    assert.equal(inbox.mock.callCount(), count + 1);
    return inbox.mock.calls.at(-1)!.arguments[0];
  }
  const dm = await createFromTeams("personal");
  const { teamsSessionAddress } = await import("./teams-directory");
  assert.equal(dm.continuationToken, "teams:" + teamsSessionAddress({ tenantId: teamsTenantId, conversationId: "personal",
    replyToActivityId: null, connectionId: teamsConnectionId, memberId, senderId: teamsUserId }));
  assert.equal(dm.command.turnPolicy, "queue");
  assert.equal(dm.command.auth.principalType, "user");
  assert.equal(dm.command.idempotencyKey, dm.command.auth.attributes.scheduledOccurrenceId);
  const signal = new AbortController().signal;
  assert.deepEqual(await memoryGrant("personal", { current: dm.command.auth }, signal), { scope: [orgId, memberId], writable: false });
  const channel = await createFromTeams("channel");
  const { auth: teamAuth } = channel.command;
  const threaded = readTeamsDestination(String(teamAuth.attributes.threadId))!;
  assert.equal(threaded.fields.teamsConversationId, "room;messageid=root");
  // Previously stored tasks have only a bare room ID. Deliver exactly the address on record.
  const bareFields = { ...threaded.fields, teamsConversationId: "room" };
  assert.deepEqual(readTeamsDestination(JSON.stringify(bareFields))?.fields, bareFields);
  assert.equal(teamsDestination({ ...threaded.fields, teamsReplyToId: "another-root" }), null);
  assert.equal(teamAuth.principalType, "service");
  assert.equal((await requireMember({ current: teamAuth })).memberId, null);
  assert.equal(await memoryGrant("personal", { current: teamAuth }, signal), undefined);
  assert.equal((await memoryGrant("task", { current: teamAuth }, signal))?.writable, true);
  assert.ok(channel.continuationToken.includes(String(teamAuth.attributes.scheduledOccurrenceId)));
  assert.equal(await teamsRun({ ...teamAuth, attributes: { ...teamAuth.attributes,
    scheduledSegmentId: dm.command.auth.attributes.scheduledSegmentId } }), undefined);
  const { fileSender } = await import("../tools/send_file");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  function sendFile(current: typeof teamAuth, path = "report.txt", bytes = Buffer.from("report")) {
    const ctx = { session: { auth: { current } }, abortSignal: signal, getSandbox: async () => ({
      run: async ({ command }: { command: string }) => ({ exitCode: 0, stdout: /realpath -e -- '([^']+)'/.exec(command)?.[1] ?? "", stderr: "" }),
      readFile: async () => new Response(new Uint8Array(bytes)).body,
    }) } as unknown as import("eve/tools").ToolContext;
    return fileSender().execute({ path }, ctx);
  }
  const { chatAudience } = await import("./chat-audience");
  const { default: dynamicDocs } = await import("../tools/docs");
  const { turnConnectors } = await import("../integrations/turn-fixture");
  const { connectedContextInstruction } = await import("../instructions/connected-context");
  const { dynamicEvaluate } = createRequire(createRequire(import.meta.url).resolve("eve/tools"))("#dynamic/definition.js");
  const dynamicContext = (current: typeof teamAuth) => ({ session: { auth: { current } },
    memo: async (_key: unknown, run: () => unknown) => run() }) as unknown as import("eve/tools").DynamicContext;
  assert.deepEqual(await chatAudience({ current: dm.command.auth }), { audience: "direct", teamAllowed: true });
  assert.deepEqual(await chatAudience({ current: teamAuth }), { audience: "group", teamAllowed: true });
  for (const auth of [dm.command.auth, teamAuth]) {
    assert.deepEqual(Object.keys(await dynamicEvaluate(dynamicDocs)(dynamicContext(auth))), ["publish_doc", "list_docs", "read_doc", "export_doc_pdf"]);
  }
  // Scheduled posts to a shared room use team accounts, in tools and in the prompt.
  process.env.OOMOL_PERSONAL_API_KEY = "fixture";
  await db.insert(tables.connection).values({ organizationId: orgId, provider: "notion", accountLabel: "Team wiki", connectedByUserId: userId,
    connectedAccountId: randomUUID(), providerConfigId: "pc", remoteUserId: userId, remoteProjectId: "project", status: "active" });
  assert.ok((await turnConnectors(dynamicContext(teamAuth))).connector_execute_action);
  for (const auth of [dm.command.auth, teamAuth]) {
    assert.match(String((await connectedContextInstruction(dynamicContext(auth)))?.content), /Team wiki/);
  }
  // Team REST APIs follow team accounts. The cloud browser stays closed in shared rooms.
  const { customApisForTurn } = await import("../integrations/api-requests");
  const { default: dynamicBrowser } = await import("../tools/use_browser");
  const { browserMember } = await import("./cloud-browser");
  await db.insert(tables.customApi).values({ organizationId: orgId, createdByUserId: userId, name: "Stock", slug: "stock", baseUrl: "https://example.test",
    authType: "bearer", authMeta: {}, credentialsSealed: "sealed", allowedMethods: ["GET"] });
  assert.deepEqual((await customApisForTurn(dynamicContext(teamAuth)))?.targets.map(api => api.slug), ["stock"]);
  process.env.WAKA_FLAG_CLOUD_BROWSER = orgId;
  await db.update(tables.organization).set({ cloudBrowserEnabled: true }).where(eq(tables.organization.id, orgId));
  assert.ok(await dynamicEvaluate(dynamicBrowser)(dynamicContext(dm.command.auth)));
  assert.equal(await dynamicEvaluate(dynamicBrowser)(dynamicContext(teamAuth)), null);
  await assert.rejects(browserMember({ current: teamAuth }), /not available in this chat/);
  outside = true;
  assert.deepEqual(await chatAudience({ current: teamAuth }), { audience: "unknown", teamAllowed: false });
  outside = false;
  await sendFile(dm.command.auth);
  await sendFile(teamAuth);
  await sendFile(teamAuth, "small.png", png);
  assert.deepEqual(cards, [
    { type: "application/vnd.microsoft.teams.card.file.consent", path: "/emea/v3/conversations/personal/activities" },
    { type: "application/vnd.microsoft.card.hero", path: "/emea/v3/conversations/room%3Bmessageid%3Droot/activities/root" },
    { type: "image/png", path: "/emea/v3/conversations/room%3Bmessageid%3Droot/activities/root" },
  ]);
  await assert.rejects(async () => sendFile(teamAuth, "/member/workspace/private.txt"), /within the session workspace/);
  await assert.rejects(async () => sendFile({ ...teamAuth, attributes: { ...teamAuth.attributes,
    scheduledTurnId: dm.command.auth.attributes.scheduledTurnId } }), /unavailable/);
  await assert.rejects(async () => sendFile({ ...teamAuth, attributes: { ...teamAuth.attributes,
    teamsReplyToId: "new-thread" } }), /unavailable/);
  assert.equal(cards.length, 3);
  const handle = (job: typeof dm) => teamsHandle(teams, job.command.payload.state);
  const { recordScheduledOutcome } = await import("./scheduled-result");
  await recordScheduledOutcome(String(teamAuth.attributes.scheduledSegmentId), "partial");
  await deliverTeamsRun(teamAuth, handle(channel), ["Project update"]);
  assert.deepEqual(posts, [{ path: "/emea/v3/conversations/room%3Bmessageid%3Droot/activities/root", text: "Project update" }]);
  const result = (auth: typeof teamAuth) => db.query.message.findFirst({ where: { id: String(auth.attributes.scheduledSegmentId) } }).then(requireRow);
  const assessment = async (auth: typeof teamAuth) => {
    const segment = await result(auth);
    const trigger = requireRow(await db.query.message.findFirst({ where: { id: segment.turnId! } }));
    return scheduledTriggerOf(readParts(trigger.parts))?.taskOutcome;
  };
  assert.equal((await result(teamAuth)).status, "done");
  assert.equal(await assessment(teamAuth), "partial");
  await deliverTeamsRun(teamAuth, handle(channel), ["Duplicate"]);
  assert.equal(posts.length, 1);
  const group = (await due("groupChat", "org"))!;
  outside = true;
  await deliverTeamsRun(group.command.auth, handle(group), ["Private"]);
  assert.equal((await result(group.command.auth)).error, "teams_recipient_unavailable");
  await due("channel", "org", false);
  outside = false;
  await due("channel", "personal", false);
  assert.equal(posts.length, 1);
  lost = true;
  await deliverTeamsRun(dm.command.auth, handle(dm), ["DM"]);
  assert.equal(posts[1]?.path, "/emea/v3/conversations/personal/activities");
  assert.equal((await result(dm.command.auth)).status, "unknown");
  await deliverTeamsRun(dm.command.auth, handle(dm), ["DM again"]);
  assert.equal(posts.length, 2);
  await settleTeamsRun(dm.command.auth, handle(dm), null);
  assert.equal((await result(dm.command.auth)).status, "unknown");
  assert.equal((await result(dm.command.auth)).error, "teams_delivery_unknown");
  lost = false;
  const quiet = (await due("personal", "personal"))!;
  await settleTeamsRun(quiet.command.auth, handle(quiet), null);
  assert.equal((await result(quiet.command.auth)).status, "done");
  assert.equal(await assessment(quiet.command.auth), "completed");
  assert.equal(posts.length, 2);
  const failure = (await due("groupChat", "org"))!;
  await settleTeamsRun(failure.command.auth, handle(failure), "test_failure");
  assert.match(posts[2]!.text, /Project check[\s\S]*\n\nThe person who created the automation can continue it by replying to this message and mentioning @\S+\. \[View this run\]\(http\S+\/reminders\/\S+\?tab=runs&run=\S+\)$/);
  assert.match(posts[2]!.path, /groupChat\/activities\/root$/);
  assert.equal((await result(failure.command.auth)).status, "failed");
  await assert.rejects(async () => sendFile(teamAuth), /unavailable/); // Already settled.
  // A task for a named channel starts a new post, and people can follow up in its thread.
  const fresh = (await due("channel", "org", true, true))!;
  await deliverTeamsRun(fresh.command.auth, handle(fresh), ["Weekly summary"]);
  assert.deepEqual(posts.pop(), { path: "/emea/v3/conversations/room/activities", text: "Weekly summary" });
  assert.equal((await result(fresh.command.auth)).status, "done");
  assert.equal(await followsTeamsThread({ orgId, connectionId: teamsConnectionId, room: "room" }, "posted-4"), true);
  const limited = (await due("groupChat", "org"))!;
  revokeOnRateLimit = true;
  await assert.rejects(async () => sendFile(limited.command.auth));
  assert.equal(cards.length, 4); // No Connector replay after a guest joined.
  revokeOnRateLimit = false;
  outside = false;
  assert.equal((await result(limited.command.auth)).error, "teams_delivery_unknown");
  await assert.rejects(async () => sendFile(limited.command.auth), /unavailable/);
  assert.equal(cards.length, 4);
  for (const cause of ["refused", "withheld"]) await t.test(`Teams saves a ${cause} first post and delivers it once after the channel is repaired`, async () => {
    const job = (await due("groupChat", "org"))!;
    const auth = job.command.auth;
    const before = posts.length;
    refused = cause === "refused";
    outside = cause === "withheld";
    await deliverTeamsRun(auth, handle(job), ["Weekly update"], "Weekly update");
    refused = outside = false;
    assert.equal(refusedResultOf((await result(auth)).parts), "Weekly update");
    if (cause === "refused") assert.match(posts.at(-1)!.text, /saved the result/);
    else assert.equal(posts.length, before, "a room that failed its check gets no notice either");
    const { scheduledReminderId, scheduledOccurrenceId } = auth.attributes;
    const retry = () => resendResult({ organizationId: orgId, userId }, String(scheduledReminderId), String(scheduledOccurrenceId));
    outside = true;
    assert.equal((await retry()).ok, false);
    outside = false;
    assert.deepEqual(await retry(), { ok: true, status: "delivered" });
    assert.equal(posts.at(-1)!.text, "Weekly update");
    assert.equal((await retry()).ok, false);
  });
  for (const cause of ["timeout", "audience", "refusal"]) {
    await t.test(`preserves the first receipt and reports unknown after a second-part ${cause}`, async () => {
      const job = (await due("groupChat", "org"))!;
      const auth = job.command.auth;
      const before = posts.length;
      function* parts() {
        yield "First";
        lost = cause === "timeout";
        outside = cause === "audience";
        refused = cause === "refusal";
        yield "Second";
      }
      await deliverTeamsRun(auth, handle(job), parts(), "First Second");
      refused = lost = outside = false;
      await deliverTeamsRun(auth, handle(job), ["First", "Second"]);
      await settleTeamsRun(auth, handle(job), null);
      assert.deepEqual(posts.slice(before).map(post => post.text), cause === "audience" ? ["First"] : ["First", "Second"]);
      const segment = await result(auth);
      const trigger = requireRow(await db.query.message.findFirst({ where: { id: segment.turnId! } }));
      const turn = summarizeTurn([trigger, segment].map(row => ({ ...row, parts: readParts(row.parts) })));
      assert.equal(turn.replies, 1);
      assert.deepEqual(runOf({ status: "executed", error: null }, turn), { status: "unknown", reason: "teams_delivery_unknown" });
    });
  }
  await t.test("waits out a rate limit on the member list, and still refuses a room with a guest", async t => {
    const { teamsWait } = await import("./teams-channel-members");
    let afterWait = () => {};
    const sleep = t.mock.method(teamsWait, "sleep", async () => { afterWait(); });
    const waits = () => {
      const delays = sleep.mock.calls.map(call => call.arguments[0]);
      sleep.mock.resetCalls();
      return delays;
    };
    const before = posts.length;
    const texts = () => posts.slice(before).map(post => post.text);

    // Before a model call, for the tools a run gets, for its result and for the notice that it stopped.
    const job = (await due("groupChat", "org"))!;
    const { auth } = job.command;
    limits = 1;
    assert.equal((await requireMember({ current: auth })).orgId, orgId);
    limits = 1;
    assert.deepEqual(await chatAudience({ current: auth }), { audience: "group", teamAllowed: true });
    limits = 1;
    await deliverTeamsRun(auth, handle(job), ["Report"]);
    assert.deepEqual([texts(), (await result(auth)).status], [["Report"], "done"]);
    const stopped = (await due("groupChat", "org"))!;
    limits = 1;
    await settleTeamsRun(stopped.command.auth, handle(stopped), "test_failure");
    assert.equal(texts().length, 2);
    assert.match(texts()[1]!, /Project check/);
    assert.deepEqual(waits(), [60_000, 60_000, 60_000, 60_000]);

    // A guest joined, or the run ended, during the wait.
    const guest = (await due("groupChat", "org"))!;
    limits = 1;
    afterWait = () => { outside = true; };
    await assert.rejects(requireMember({ current: guest.command.auth }), /teams_recipient_unavailable/);
    await deliverTeamsRun(guest.command.auth, handle(guest), ["Report"]);
    assert.equal((await result(guest.command.auth)).error, "teams_recipient_unavailable");
    outside = false;
    assert.equal(waits().length, 1, "a refusal is not checked again");

    // Teams never answers.
    afterWait = () => {};
    const silent = (await due("groupChat", "org"))!;
    limits = 99;
    await deliverTeamsRun(silent.command.auth, handle(silent), ["Report"]);
    limits = 0;
    assert.equal((await result(silent.command.auth)).error, "teams_recipient_unavailable");
    assert.equal(waits().length, 2);
    assert.equal(texts().length, 2);
  });
  await t.test("a scheduled Teams continuation posts an actionable card to the verified personal destination", async t => {
    const { teamsInteractionEvents } = await import("./teams-interactions");
    const job = (await due("personal", "personal"))!;
    const interactionId = randomUUID();
    t.after(() => closeScheduledBudget(interactionId));
    t.mock.method(turnMark, "get", () => ({ unattended: true, activeSinceMs: 0, costUsd: 0,
      checkpoint: { steps: 2, progress: "Stock counted. Prices pending." } }));
    const ctx = { session: { id: randomUUID(), auth: { current: job.command.auth } },
      channel: { state: job.command.payload.state, teams: handle(job) } } as never;
    await teamsInteractionEvents["interaction.opened"]({ data: { interactionId, request: { kind: "budget" } } } as never, ctx);
    assert.deepEqual(cards.at(-1), { type: "application/vnd.microsoft.card.adaptive", path: "/emea/v3/conversations/personal/activities" });
    await teamsInteractionEvents["interaction.settled"]({ data: { interactionId, response: { text: "expired" } } } as never, ctx);
  });
  await t.test("a step of a run gets its card in the creator's private Teams chat and never in a group", async t => {
    const { teamsInteractionEvents } = await import("./teams-interactions");
    const job = (await due("personal", "personal"))!, session = { id: randomUUID(), auth: { current: job.command.auth } };
    const step = await askedStep(session as never);
    t.after(() => closeScheduledBudget(step.interactionId));
    const requests: { method?: string; body: string }[] = [], fetch = globalThis.fetch;
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => { requests.push({ method: init.method, body: String(init.body) }); return fetch(url, init); });
    const ctx = () => ({ session, view: step.view(), channel: { state: job.command.payload.state, teams: handle(job) } }) as never;
    await teamsInteractionEvents["interaction.opened"](step.opened as never, ctx());
    const card = requests.at(-1)!.body;
    for (const label of ["has a step that needs your approval", "Only this time", "Always for this task", "Don't allow"]) assert.ok(card.includes(label), label);
    await teamsInteractionEvents["interaction.settled"](step.settled(STEP_ANSWERS["dont-allow"]) as never, ctx());
    assert.deepEqual([requests.at(-1)!.method, requests.at(-1)!.body.includes("Not allowed. I'll skip this step.")], ["PUT", true]);
    assert.match(requests.at(-1)!.body, /boss@example\.test[\s\S]*All good/, "the card still shows what was asked");

    const group = (await due("groupChat", "org"))!, count = cards.length;
    const other = { id: randomUUID(), auth: { current: group.command.auth } }, unseen = await askedStep(other as never);
    await teamsInteractionEvents["interaction.opened"](unseen.opened as never, { session: other, view: unseen.view(), channel: { state: group.command.payload.state, teams: handle(group) } } as never);
    assert.equal(cards.length, count);
  });
  const postsBeforeRevocation = posts.length;
  const revoked = (await due("groupChat", "org"))!;
  await db.delete(tables.member).where(eq(tables.member.id, memberId));
  await deliverTeamsRun(revoked.command.auth, handle(revoked), ["Revoked"]);
  assert.equal((await result(revoked.command.auth)).error, "teams_recipient_unavailable");
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "admin" });
  const stale = (await due("channel", "org"))!;
  await db.delete(tables.teamsConnection).where(eq(tables.teamsConnection.id, teamsConnectionId));
  await db.insert(tables.teamsConnection).values(link);
  await deliverTeamsRun(stale.command.auth, handle(stale), ["Stale"]);
  assert.equal(posts.length, postsBeforeRevocation);
  await due("channel", "org", false);
});
