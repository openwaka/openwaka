import type { CreditUsageAlert } from "@waka/db/credits";
import { db, grantManualCredits, markedUpMicros, readAvailableCredits, readCreditBalance, requireRow, tables } from "@waka/db";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";

import { emptySessionView, foldEvents } from "eve/events";
import type { HookContext } from "eve/hooks";

import { readWorkSummary } from "../../lib/api/billing-usage";
import { holdLowCreditNotice } from "../../lib/billing/low-credit-notice";
import { captureEvents } from "../../lib/event-log-fixture";
import { clearStoppedRequests, saveStoppedRequest } from "../../lib/stopped-requests";
import credits from "../hooks/credits";
import { aisaTools, setAisaAbortSettleGraceMsForTests } from "../tools/aisa";

import { conversationKey, readConversation } from "./aisa-budget";
import { creditNotice, lowCreditNotice, lowCreditScope, readCreditNotice } from "./credit-notice";
import {
  costMicros,
  LOW_BALANCE_BUSY_MESSAGE,
  LOW_BALANCE_LEASE_KEY_PREFIX,
  recordTurnCharge,
  releaseAisaCredits,
  reserveAisaCredits,
  setLowBalanceLeaseTtlMsForTests,
  spendNotification,
} from "./turn-credits";
import { memberAuth, whatsappAuth } from "./whatsapp-auth";

test("records charges once, cancels when either charge exhausts credits, and keeps a positive-balance turn running", async (t) => {
  const events = captureEvents(t);
  const warn = t.mock.method(console, "warn", () => {});
  const orgId = randomUUID();
  const userId = randomUUID();
  const memberId = randomUUID();
  t.after(async () => {
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(eq(tables.user.id, userId));
  });

  await db.insert(tables.organization).values({ id: orgId, name: "Credits test", slug: orgId });
  await db.insert(tables.user).values({ id: userId, name: "Member", email: `${userId}@example.test` });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
  const chat = await db
    .insert(tables.chat)
    .values({
      organizationId: orgId,
      platform: "whatsapp",
      channelId: "test",
      threadRootId: memberId,
      chatType: "p2p",
    })
    .returning()
    .then(([row]) => requireRow(row));
  const turnId = randomUUID();
  const segmentId = randomUUID();
  const data = { organizationId: orgId, chatId: chat.id, turnId, parts: [] };
  await db.insert(tables.message).values({ ...data, id: turnId, role: "user" });
  await db.insert(tables.message).values({ ...data, id: segmentId, role: "assistant", status: "unknown" });
  const auth = { current: whatsappAuth({ orgId, userId, memberId }, { scheduledSegmentId: segmentId }) };
  await grantManualCredits(orgId, BigInt(1_000));

  const base = { auth, sessionId: "session-1", turnId: "turn_0", markup: "1.25" };
  const model = { ...base, chargeId: "model:step-0", costMicrosUsd: costMicros(0.000082, 1_000_000) };
  await Promise.all([recordTurnCharge(model), recordTurnCharge(model)]);
  assert.equal(await readCreditBalance(orgId), BigInt(1_000) - markedUpMicros(82, "1.25"));

  const aisa = { ...base, chargeId: "aisa:step-0", costMicrosUsd: costMicros(3) };
  await recordTurnCharge(aisa);
  await recordTurnCharge(aisa);
  assert.equal(await readCreditBalance(orgId), BigInt(1_000) - markedUpMicros(82, "1.25") - markedUpMicros(3, "1.25"));
  assert.equal(await db.$count(tables.message, and(eq(tables.message.organizationId, orgId), isNotNull(tables.message.costMicrosUsd))), 2);
  assert.equal(await db.$count(tables.message, and(eq(tables.message.organizationId, orgId), eq(tables.message.role, "user"))), 2);

  const balance = await readCreditBalance(orgId);
  await recordTurnCharge({ ...model, chargeId: "model:failed-write", markup: "invalid" });
  assert.equal(await readCreditBalance(orgId), balance);
  assert.equal(await db.$count(tables.message, and(eq(tables.message.organizationId, orgId), isNotNull(tables.message.costMicrosUsd))), 2);
  assert.equal(warn.mock.calls.length, 1);
  assert.equal((await db.query.message.findFirst({ where: { id: segmentId } }).then(requireRow)).status, "unknown");

  const previousBilling = process.env.WAKA_BILLING;
  const previousMarkup = process.env.WAKA_CREDIT_MARKUP;
  t.after(() => {
    if (previousBilling === undefined) delete process.env.WAKA_BILLING;
    else process.env.WAKA_BILLING = previousBilling;
    if (previousMarkup === undefined) delete process.env.WAKA_CREDIT_MARKUP;
    else process.env.WAKA_CREDIT_MARKUP = previousMarkup;
  });
  process.env.WAKA_BILLING = "1";
  process.env.WAKA_CREDIT_MARKUP = "1";

  const cancel = t.mock.fn();
  const ctx = { session: { id: "session-1", auth }, cancel } as unknown as HookContext;
  const usage = (runId: string, costUsd: number) => credits.events["usage.recorded"]!({
    type: "usage.recorded", scope: { turnId: "turn_0" },
    data: { kind: "model", owner: { runId }, usage: { costUsd, inputTokens: 10, outputTokens: 5, cacheReadTokens: 4, cacheWriteTokens: 0 } },
  }, { ...ctx, view: modelView });
  const modelView = foldEvents(emptySessionView(), [
    { type: "model.requested", data: { runId: "positive-balance", owner: { turnId: "turn_0" } } },
    { type: "model.started", data: { runId: "positive-balance", modelId: "anthropic/claude-sonnet-5.5", attempt: 0 } },
  ].map((event, line) => ({ ...event, meta: { position: { line, index: 0 }, at: new Date().toISOString(), endOfLine: true } })) as never);
  await usage("positive-balance", 0.000001);
  assert.equal(await readCreditBalance(orgId), balance - BigInt(1));
  assert.equal(cancel.mock.callCount(), 0);
  // The charge names the model that ran. Charges without a known model, and paid data, name none.
  const models = await db.query.message.findMany({
    where: { organizationId: orgId, model: { isNotNull: true } }, columns: { model: true, inputTokens: true, cachedInputTokens: true, outputTokens: true },
  });
  assert.deepEqual(models, [{ model: "anthropic/claude-sonnet-5.5", inputTokens: 10, cachedInputTokens: 4, outputTokens: 5 }]);

  const settled = {
    type: "call.settled", data: { callId: "drain", outcome: "completed", output: { spentMicros: Number(balance) } },
  } as const;
  const view = foldEvents(emptySessionView(), [
    { type: "call.requested", data: { callId: "drain", capability: { kind: "tool", name: "aisa_run" }, owner: { turnId: "turn_0" } } },
    settled,
  ].map((event, line) => ({ ...event, meta: { position: { line, index: 0 }, at: new Date().toISOString(), endOfLine: true } })));
  await credits.events["call.settled"]!(settled, { ...ctx, view });
  assert.equal(await readCreditBalance(orgId), BigInt(0));
  assert.deepEqual(cancel.mock.calls.map(({ arguments: args }) => args), [["The team has run out of credits."]]);
  const segment = await db.query.message.findFirst({ where: { id: segmentId } }).then(requireRow);
  assert.equal(segment.status, "unknown");
  assert.equal(segment.error, "credits_exhausted");

  await grantManualCredits(orgId, BigInt(2));
  await usage("exhausted-balance", 0.000002);
  assert.equal(await readCreditBalance(orgId), BigInt(0));
  assert.equal(cancel.mock.callCount(), 2);
  assert.deepEqual(events.filter(e => e.eventName === "billing.failed").map(e => e.attributes), [
    { event: "billing.failed", org_id: orgId, reason: "credit_charge_failed" },
  ]);
});

test("reports charges it cannot write and invalid costs without throwing", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const userId = randomUUID();
  const auth = {
    current: whatsappAuth({ orgId: randomUUID(), userId, memberId: randomUUID() }, { scheduledSegmentId: randomUUID() }),
  };
  // The organization itself is gone, so even the unattributed charge chat cannot be written.
  await recordTurnCharge({ auth, sessionId: "session-1", turnId: "turn_0", chargeId: "model:step-0", costMicrosUsd: 10 });
  assert.equal(costMicros(Infinity), 0);
  assert.deepEqual(warn.mock.calls.map(({ arguments: [message] }) => message), [
    "Could not record Eve charge",
    "Skipping invalid Eve charge",
  ]);
});

test("charges still land when the acting account or its scheduled conversation is deleted mid-turn", async (t) => {
  const orgId = randomUUID();
  const userId = randomUUID();
  const memberId = randomUUID();
  t.after(async () => {
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(eq(tables.user.id, userId));
  });
  await db.insert(tables.organization).values({ id: orgId, name: "Deleted mid-turn", slug: orgId });
  await db.insert(tables.user).values({ id: userId, name: "Member", email: `${userId}@example.test` });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
  await grantManualCredits(orgId, BigInt(10_000));
  const web = { current: memberAuth("waka-web", { orgId, userId, memberId }) };
  const scheduled = { current: whatsappAuth({ orgId, userId, memberId }, { scheduledSegmentId: randomUUID() }) };

  // The account is deleted while the turn runs: the user and member rows (and its p2p chats) are gone.
  await db.delete(tables.member).where(eq(tables.member.id, memberId));
  await db.delete(tables.user).where(eq(tables.user.id, userId));

  const interactive = await recordTurnCharge({ auth: web, sessionId: "s-web", turnId: "turn_0", chargeId: "model:a", costMicrosUsd: 1_000, markup: "1" });
  assert.deepEqual(interactive && [interactive.before, interactive.after], [BigInt(10_000), BigInt(9_000)]);
  const fromSchedule = await recordTurnCharge({ auth: scheduled, sessionId: "s-sched", turnId: "turn_0", chargeId: "model:b", costMicrosUsd: 2_000, markup: "1" });
  assert.deepEqual(fromSchedule && [fromSchedule.before, fromSchedule.after], [BigInt(9_000), BigInt(7_000)]);
  assert.equal(await readCreditBalance(orgId), BigInt(7_000));

  const chats = await db.query.chat.findMany({ where: { organizationId: orgId } });
  assert.deepEqual(chats.map((chat) => [chat.platform, chat.channelId, chat.threadRootId]), [["web", "billing:unattributed", ""]]);
  const anchors = await db.query.message.findMany({ where: { organizationId: orgId, role: "user" }, columns: { createdByUserId: true } });
  assert.deepEqual(anchors.map((row) => row.createdByUserId), [null, null]);
});

test("aisa credit holds stop concurrent batches from spending the same balance", async (t) => {
  const orgId = randomUUID();
  t.after(async () => {
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  });
  await db.insert(tables.organization).values({ id: orgId, name: "Concurrent holds", slug: orgId });
  await grantManualCredits(orgId, BigInt(1_000_000));

  // Five sessions each try to hold $0.40 of a $1.00 balance at once: only two fit.
  const results = await Promise.all(Array.from({ length: 5 }, (_, i) =>
    reserveAisaCredits({ orgId, holdId: "call-" + i, micros: BigInt(400_000) })));
  assert.equal(results.filter((r) => r.ok).length, 2);
  assert.deepEqual(await readAvailableCredits(orgId, db, "1.5"), {
    balance: BigInt(1_000_000), held: BigInt(800_000), available: BigInt(200_000),
  });
  // Re-holding the same call replaces its own hold instead of adding to it.
  const granted = results.flatMap((r, i) => r.ok ? ["call-" + i] : []);
  assert.equal((await reserveAisaCredits({ orgId, holdId: granted[0]!, micros: BigInt(400_000) })).ok, true);
  assert.equal((await reserveAisaCredits({ orgId, holdId: "late", micros: BigInt(300_000) })).ok, false);

  await releaseAisaCredits({ orgId, holdId: granted[0]! });
  assert.equal((await reserveAisaCredits({ orgId, holdId: "late", micros: BigInt(300_000) })).ok, true);

  // An expired hold no longer counts.
  await db.execute(sql`UPDATE chat_state_cache SET expires_at = now() - interval '1 second' WHERE key_prefix = ${"aisa-credit-hold:" + orgId}`);
  assert.equal((await readAvailableCredits(orgId)).available, BigInt(1_000_000));
  assert.equal((await reserveAisaCredits({ orgId, holdId: "after-expiry", micros: BigInt(1_000_000) })).ok, true);
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${"aisa-credit-hold:" + orgId}`);
});

test("model.requested cancels the turn once the member is removed, even with billing off", async (t) => {
  const prevBilling = process.env.WAKA_BILLING;
  t.after(() => {
    if (prevBilling === undefined) delete process.env.WAKA_BILLING;
    else process.env.WAKA_BILLING = prevBilling;
  });
  process.env.WAKA_BILLING = "0";
  const orgId = randomUUID();
  const userId = randomUUID();
  const memberId = randomUUID();
  t.after(async () => {
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(eq(tables.user.id, userId));
  });
  await db.insert(tables.organization).values({ id: orgId, name: "Removed mid-turn", slug: orgId });
  await db.insert(tables.user).values({ id: userId, name: "Member", email: `${userId}@example.test` });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
  const session = { id: "web-session", auth: { current: memberAuth("waka-web", { orgId, userId, memberId }) } };
  const request = (cancel: () => void) => credits.events["model.requested"]!(
    { type: "model.requested", data: { owner: { turnId: "turn_0" } } } as never,
    { session, cancel } as unknown as HookContext,
  );

  const active = t.mock.fn();
  await request(active);
  assert.equal(active.mock.callCount(), 0);
  await db.delete(tables.member).where(eq(tables.member.id, memberId));
  const removed = t.mock.fn();
  await request(removed);
  assert.equal(removed.mock.callCount(), 1);
});

test("a charge that crosses the top-up threshold tops up, and one that only alerts does not", () => {
  const trigger = (before: number, after: number, threshold: number | null, alert?: CreditUsageAlert) =>
    spendNotification({ before: BigInt(before), after: BigInt(after) }, threshold === null ? null : BigInt(threshold), alert);
  const alert = { level: 100, remainingMicros: "0" } as const;
  assert.equal(trigger(31, 31, 30), undefined);
  assert.equal(trigger(30, 29, 30), undefined);
  assert.equal(trigger(31, 10, null), undefined);
  assert.deepEqual(trigger(51, 50, 50), { alertOnly: false, alert: undefined });
  assert.deepEqual(trigger(200, 0, 0, alert), { alertOnly: false, alert });
  assert.deepEqual(trigger(31, 0, null, alert), { alertOnly: true, alert });
});

test("charges the member's web chat and notifies only once after a committed threshold crossing", async (t) => {
  const billing = process.env.WAKA_BILLING;
  t.after(() => {
    if (billing === undefined) delete process.env.WAKA_BILLING;
    else process.env.WAKA_BILLING = billing;
  });
  process.env.WAKA_BILLING = "1";
  const orgId = randomUUID();
  const userId = randomUUID();
  const memberId = randomUUID();
  t.after(async () => {
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(eq(tables.user.id, userId));
  });
  await db.insert(tables.organization).values({ id: orgId, name: "Web credits test", slug: orgId,
    autoTopUpAmountMicros: BigInt(2_000), autoTopUpThresholdMicros: BigInt(950), autoTopUpMonthlyLimitMicros: BigInt(20_000_000),
  });
  await db.insert(tables.user).values({ id: userId, name: "Member", email: `${userId}@example.test` });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
  await db.insert(tables.creditGrant).values({ organizationId: orgId, source: "starter", amountMicros: BigInt(1_000), remainingMicros: BigInt(1_000) });
  const webThreadId = `web:${memberId}:chat`;
  const auth = { current: memberAuth("waka-web", { orgId, userId, memberId }, { webThreadId }) };

  const input = { auth, sessionId: "session-web", turnId: "turn_0", chargeId: "model:step-0", costMicrosUsd: 40, markup: "1.25" };
  const delivery = Promise.withResolvers<boolean>();
  const notify = t.mock.fn(() => delivery.promise);
  await Promise.all([recordTurnCharge(input, notify), recordTurnCharge(input, notify)]);
  assert.equal(await readCreditBalance(orgId), BigInt(1_000 - 50));
  await recordTurnCharge({ ...input, chargeId: "model:step-1" }, notify);
  assert.deepEqual(notify.mock.calls.map(call => call.arguments), [[{ organizationId: orgId, alertOnly: false, alert: undefined }]]);
  process.env.WAKA_BILLING = "0";
  await grantManualCredits(orgId, BigInt(51));
  await recordTurnCharge({ ...input, chargeId: "model:disabled" }, notify);
  assert.equal(notify.mock.callCount(), 1);
  delivery.resolve(true);
  process.env.WAKA_BILLING = "1";
  const spend = (id: string, cost: number) => recordTurnCharge({ ...input, markup: "1", chargeId: id, costMicrosUsd: cost }, notify);
  await spend("usage70", 631);
  await spend("usage90", 180);
  await spend("usage100", 91);
  assert.deepEqual(notify.mock.calls.slice(1).map(call => call.arguments), [
    { level: 70, remainingMicros: "270", baselineMicros: "901" },
    { level: 90, remainingMicros: "90", baselineMicros: "901" },
    { level: 100, remainingMicros: "0" },
  ].map(alert => [{ organizationId: orgId, alertOnly: true, alert }]));
  const chats = await db.query.chat.findMany({ where: { organizationId: orgId }, columns: { platform: true, channelId: true, threadRootId: true } });
  assert.deepEqual(chats, [{ platform: "web", channelId: webThreadId, threadRootId: memberId }]);

  // Waka reads some messages and chooses not to answer. They are charged, but a credit alert does not call them handled requests.
  const settle = async (turnId: string, tool: string) => {
    await recordTurnCharge({ ...input, turnId }, notify);
    const settled = { type: "turn.settled", data: { turnId, outcome: "completed" } } as const;
    const view = foldEvents(emptySessionView(), [
      { type: "turn.started", data: { turnId, follows: null, cause: { deliveryId: "delivery" } } },
      { type: "call.requested", data: { callId: "call", owner: { turnId }, capability: { kind: "tool", name: tool }, input: {} } },
      { type: "call.settled", data: { callId: "call", outcome: "completed" } },
      settled,
    ].map((event, line) => ({ ...event, meta: { position: { line, index: 0 }, at: new Date().toISOString(), endOfLine: true } })) as never);
    await credits.events["turn.settled"]!(settled as never, { session: { id: input.sessionId, auth }, view } as never);
  };
  await Promise.all(Array.from({ length: 11 }, (_, i) => settle("asked_" + i, "read_file")));
  await Promise.all([1, 2].map(i => settle("silent_" + i, "no_reply")));
  // Neither does a check that ran before any turn.
  assert.ok(await recordTurnCharge({ ...input, turnId: "check", noTurn: true }, notify));
  assert.equal((await readWorkSummary(orgId))!.requests, 11 + 1);
});

test("the shared chat notice uses the member's stored locale and role on a cancelled zero-balance turn", async (t) => {
  const before = process.env.WAKA_BILLING;
  t.after(() => {
    if (before === undefined) delete process.env.WAKA_BILLING;
    else process.env.WAKA_BILLING = before;
  });
  process.env.WAKA_BILLING = "1";
  const orgId = randomUUID(), userId = randomUUID(), memberId = randomUUID();
  await db.insert(tables.organization).values({ id: orgId, name: "Notice team", slug: orgId });
  await db.insert(tables.user).values({ id: userId, name: "Member", email: `${userId}@example.test`, locale: "pt-BR" });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
  for (const [i, name] of ["Ana", "Bruno"].entries()) {
    const id = randomUUID();
    await db.insert(tables.user).values({ id, name, email: `${id}@example.test` });
    await db.insert(tables.member).values({ id, organizationId: orgId, userId: id, role: "admin", createdAt: new Date(i) });
  }

  const scope = { orgId, userId, memberId };
  const event = { turnId: "turn", outcome: "cancelled" } as const;
  const options = { view: emptySessionView() };
  assert.equal(await creditNotice(event, scope, options), "Sua equipe está sem créditos. Peça a um administrador (Ana, Bruno) para adicionar créditos. Depois da recarga, peça para eu continuar.");
  assert.match(await creditNotice(event, scope, { webMember: { role: "admin", locale: "zh" } }) ?? "", /你的团队积分已用完。请前往\[账单\]\(\/billing\)。/);
  // Credits that run out after the first model call still end in a notice, worded as unfinished work.
  const viewOf = (...more: object[]) => ({ view: foldEvents(emptySessionView(), [
    { type: "turn.started", data: { turnId: "turn", follows: null, cause: { deliveryId: "d" } } },
    { type: "model.requested", data: { runId: "run", owner: { turnId: "turn" } } },
    ...more,
  ].map((fact, line) => ({ ...fact, meta: { position: { line, index: 0 }, at: new Date(line * 1000).toISOString(), endOfLine: true } })) as never) });
  const started = viewOf();
  const content = (phase: string) => ({ type: "content.completed", data: { partId: "part", runId: "run", kind: "text", phase, value: "Text" } });
  assert.equal(await creditNotice(event, scope, viewOf(content("reply"))), null, "a finished answer needs no notice");
  assert.match(await creditNotice(event, scope, viewOf(content("narration"))) ?? "", /parei antes de terminar/);
  assert.equal(await creditNotice(event, scope, started), "Os créditos da sua equipe acabaram e eu parei antes de terminar. Peça a um administrador (Ana, Bruno) para adicionar créditos. Depois da recarga, peça para eu continuar.");
  assert.match(await creditNotice(event, scope, { started: true, webMember: { role: "admin", locale: "zh" } }) ?? "", /还没做完就停止了。请前往\[账单\]\(\/billing\)充值/);
  assert.equal(await creditNotice({ ...event, outcome: "completed" }, scope, options), null);
  assert.equal(await creditNotice(event, { ...scope, memberId: "other" }, options), null);

  // With a saved request every version of the notice says that Waka goes on by itself, and no longer asks for a message.
  t.mock.property(process, "env", { ...process.env, CHANNEL_SECRET_KEY: "credit-notice-tests" });
  t.after(() => clearStoppedRequests({ orgId }));
  await saveStoppedRequest({ orgId, userId, sessionId: "saved", turnId: "turn", auth: memberAuth("waka-web", scope), audience: "direct", url: null, channel: "web",
    requests: [{ turnId: "turn", title: "Report", text: "Report" }] }, new AbortController().signal, 5_000);
  const saved = { ...options, sessionId: "saved" }, begun = { ...started, sessionId: "saved" };
  const alone = {
    en: ["Your team is out of credits.", "I will start on my own if credits arrive within 24 hours. If you no longer need it, send `!stop`.", "I will continue on my own if credits arrive within 24 hours. If you no longer need it, send `!stop`."],
    zh: ["你的团队积分已用完。", "24 小时内积分到账，我会自动开始。不需要了就发送 `!stop`。", "24 小时内积分到账，我会自动继续。不需要了就发送 `!stop`。"],
    "pt-BR": ["Sua equipe está sem créditos.", "Se os créditos chegarem em até 24 horas, vou começar automaticamente. Se não precisar mais, envie `!stop`.", "Se os créditos chegarem em até 24 horas, vou continuar automaticamente. Se não precisar mais, envie `!stop`."],
    de: ["Das Team hat kein Guthaben mehr.", "Wenn innerhalb von 24 Stunden Guthaben eingeht, fange ich von selbst an. Falls Sie es nicht mehr brauchen, senden Sie `!stop`.", "Wenn innerhalb von 24 Stunden Guthaben eingeht, mache ich von selbst weiter. Falls Sie es nicht mehr brauchen, senden Sie `!stop`."],
  };
  for (const [locale, [beginning, empty, unfinished]] of Object.entries(alone)) {
    for (const role of ["member", "admin"]) {
      const webMember = { role, locale };
      const [first, second] = await Promise.all([saved, begun].map((from) => readCreditNotice(event, scope, { ...from, webMember })));
      for (const text of [first!.admin ?? first!.member, await first!.named?.() ?? first!.teams, first!.teams]) {
        assert.ok(text.startsWith(beginning!) && text.endsWith(empty!), text);
      }
      for (const text of [second!.admin ?? second!.member, await second!.named?.() ?? second!.teams, second!.teams]) {
        assert.ok(text.endsWith(unfinished!), text);
        assert.doesNotMatch(text, /ask me to continue|让我继续|说一声|peça para eu continuar|bitten Sie mich dann|bitten Sie mich, weiter|Bitten Sie mich nach|Once it has credits|有积分后|Quando houver/, text);
      }
      for (const { teams } of [first!, second!]) assert.doesNotMatch(teams, /billing|https?:|\]\(|top.?up|add credits|充值|账单|recarga|adicion|aufladen|laden Sie|\bAna\b|Bruno/i, "Teams never asks for payment");
    }
  }
  assert.doesNotMatch((await creditNotice({ ...event, turnId: "other" }, scope, saved))!, /24/, "a turn that was not saved keeps the old text");
  process.env.WAKA_BILLING = "0";
  assert.equal(await creditNotice(event, scope, options), null);
  process.env.WAKA_BILLING = "1";
  await grantManualCredits(orgId, BigInt(10_000_000));
  assert.equal(await creditNotice(event, scope, started), null, "a turn a member stopped while credits remain gets no credits notice");
});

test("a held low-credit warning reaches one admin turn, in both web renderings, and is dropped once credits are added", async (t) => {
  const before = process.env.WAKA_BILLING;
  const orgId = randomUUID(), adminId = randomUUID(), adminMember = randomUUID(), userId = randomUUID(), memberId = randomUUID();
  t.after(async () => {
    if (before === undefined) delete process.env.WAKA_BILLING;
    else process.env.WAKA_BILLING = before;
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(inArray(tables.user.id, [adminId, userId]));
  });
  process.env.WAKA_BILLING = "1";
  await db.insert(tables.organization).values({ id: orgId, name: "Low credit team", slug: orgId });
  await db.insert(tables.user).values([
    { id: adminId, name: "Admin", email: `${adminId}@example.test`, locale: "zh" },
    { id: userId, name: "Member", email: `${userId}@example.test` },
  ]);
  await db.insert(tables.member).values([
    { id: adminMember, organizationId: orgId, userId: adminId, role: "admin" },
    { id: memberId, organizationId: orgId, userId, role: "member" },
  ]);
  await grantManualCredits(orgId, BigInt(1_000_000));
  const admin = { orgId, userId: adminId, memberId: adminMember };
  const member = { orgId, userId, memberId };
  const completed = (turnId: string) => ({ turnId, outcome: "completed" } as const);
  const held = () => db.execute<{ value: string }>(sql`SELECT value FROM chat_state_cache WHERE key_prefix = 'low-credit-notice' AND cache_key = ${orgId}`, "objects");

  assert.equal(await lowCreditNotice(completed("turn-a"), admin, { sessionId: "s" }), null, "nothing is held yet");
  await holdLowCreditNotice(orgId, "low");
  assert.equal(await lowCreditNotice(completed("turn-m"), member, { sessionId: "s" }), null, "members are not told");
  assert.equal(await lowCreditNotice({ turnId: "turn-x", outcome: "cancelled" }, admin, { sessionId: "s" }), null);
  assert.deepEqual(lowCreditScope(whatsappAuth(admin)), admin);
  for (const scheduled of [{ scheduledOccurrenceId: "occ" }, { scheduledSegmentId: "seg" }] as Record<string, string>[]) {
    assert.equal(await lowCreditNotice(completed("turn-s"), lowCreditScope(whatsappAuth(admin, scheduled)), { sessionId: "s" }), null,
      "a personal scheduled run acts as the admin but is not their chat");
  }
  // The live reply claims the warning while the saved history, which read it unclaimed, is still loading its member.
  let live: string | null = null;
  const saved = await lowCreditNotice(completed("turn-a"), admin, { sessionId: "s", webMember: async () => {
    live = await lowCreditNotice(completed("turn-a"), admin, { sessionId: "s", webMember: { role: "admin", locale: "zh" } });
    return { role: "admin", locale: "zh" };
  } });
  assert.equal(live, "你的团队还剩 400 积分。请在 Setall 暂停前到[账单](/billing)充值。");
  assert.equal(saved, live, "both renderings of the turn show it");
  assert.equal(await lowCreditNotice(completed("turn-a"), admin, { sessionId: "s", webMember: { role: "admin", locale: "zh" } }), live,
    "and so does a later reload");
  assert.equal(await lowCreditNotice(completed("turn-b"), admin, { sessionId: "s" }), null, "one turn claims it");

  await holdLowCreditNotice(orgId, "capped");
  assert.match(await lowCreditNotice(completed("turn-b"), admin, { sessionId: "s", webMember: { role: "admin", locale: "en" } }) ?? "",
    /^Auto top-up reached its limit for this billing period\. Your team has 400 credits left\. .*\[Billing\]\(\/billing\)/);

  await holdLowCreditNotice(orgId, "low");
  await grantManualCredits(orgId, BigInt(1));
  assert.equal(await lowCreditNotice(completed("turn-c"), admin, { sessionId: "s" }), null, "credits added since then");
  assert.deepEqual(await held(), []);

  await holdLowCreditNotice(orgId, "low");
  process.env.WAKA_BILLING = "0";
  assert.equal(await lowCreditNotice(completed("turn-d"), admin, { sessionId: "s" }), null);
  assert.equal((await held()).length, 1);
});

test("aisa_run separates budget occupancy from confirmed billing, settles aborted in-flight calls once within grace window, and logs OTLP-independent reconciliation", async (t) => {
  const prevBilling = process.env.WAKA_BILLING;
  const prevMarkup = process.env.WAKA_CREDIT_MARKUP;
  const prevOtel = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  const prevOtelLogs = process.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT;
  t.after(() => {
    setAisaAbortSettleGraceMsForTests();
    if (prevBilling === undefined) delete process.env.WAKA_BILLING;
    else process.env.WAKA_BILLING = prevBilling;
    if (prevMarkup === undefined) delete process.env.WAKA_CREDIT_MARKUP;
    else process.env.WAKA_CREDIT_MARKUP = prevMarkup;
    if (prevOtel === undefined) delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    else process.env.OTEL_EXPORTER_OTLP_ENDPOINT = prevOtel;
    if (prevOtelLogs === undefined) delete process.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT;
    else process.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT = prevOtelLogs;
  });
  process.env.WAKA_BILLING = "1";
  process.env.WAKA_CREDIT_MARKUP = "1";
  delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  delete process.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT;

  const orgId = randomUUID();
  const userId = randomUUID();
  const memberId = randomUUID();
  const sessionId = "sess-secret-id-do-not-log";
  const turnId = randomUUID();
  await db.insert(tables.organization).values({ id: orgId, name: "AIsa Billing", slug: orgId });
  await db.insert(tables.user).values({ id: userId, name: "Member", email: `${userId}@example.test` });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
  await grantManualCredits(orgId, BigInt(100_000));
  t.after(async () => {
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(eq(tables.user.id, userId));
  });

  const auth = { current: memberAuth("waka-web", { orgId, userId, memberId }, { webThreadId: `web:${memberId}:chat` }) };
  const warns: string[] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => { warns.push(args.map(String).join(" ")); });

  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", AISA_API_KEY: "test-aisa-key", AISA_MCP_URL: "https://aisa.test/mcp", WAKA_BILLING: "1", WAKA_CREDIT_MARKUP: "1" };
  const mixedInput = {
    calls: [
      { tool: "search.web", arguments: { q: "one" } },
      { tool: "search.web", arguments: { q: "two" } },
      { tool: "search.web", arguments: { q: "three" } },
    ],
  };
  const midAbortInput = {
    calls: [
      { tool: "search.web", arguments: { q: "mid-one" } },
      { tool: "search.web", arguments: { q: "mid-two" } },
      { tool: "search.web", arguments: { q: "mid-three" } },
    ],
  };
  const slowAbortInput = {
    calls: [
      { tool: "search.web", arguments: { q: "slow-one" } },
      { tool: "search.web", arguments: { q: "slow-two" } },
      { tool: "search.web", arguments: { q: "slow-three" } },
    ],
  };

  // Build quoted turnCalls using real aisa_quote.
  let fetchCalls = 0;
  let batchHandler: (signal?: AbortSignal) => Promise<Response> = async () => {
    throw new Error("unexpected fetch");
  };
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    fetchCalls += 1;
    const payload = JSON.parse(String(init?.body ?? "{}"));
    if (payload.params?.name === "batch_quote") {
      return new Response(JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: {
          structuredContent: {
            results: [
              { call_id: "c1", successful: true, data: { currency: "USD", estimated_cost_micros_usd: 10_000, max_cost_micros_usd: 10_000, estimate_kind: "exact", may_exceed_estimate: false } },
              { call_id: "c2", successful: true, data: { currency: "USD", estimated_cost_micros_usd: 12_000, max_cost_micros_usd: 12_000, estimate_kind: "exact", may_exceed_estimate: false } },
              { call_id: "c3", successful: true, data: { currency: "USD", estimated_cost_micros_usd: 15_000, max_cost_micros_usd: 15_000, estimate_kind: "exact", may_exceed_estimate: false } },
            ],
          },
        },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return batchHandler(init?.signal ?? undefined);
  });

  const makeCtx = (callId: string, abortSignal: AbortSignal) => ({
    callId,
    abortSignal,
    session: { id: sessionId, auth },
    approval: { approved: true },
  });

  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
  const { ContextContainer, contextStorage } = requireEve("#context/container.js");

  await contextStorage.run(new ContextContainer(), async () => {
    const initialTools = aisaTools(env, [], { id: sessionId, auth } as never, turnId)!;
    const mixedQuoteOut = await initialTools.aisa_quote.execute(mixedInput, makeCtx("q1", new AbortController().signal) as never);
    const midAbortQuoteOut = await initialTools.aisa_quote.execute(midAbortInput, makeCtx("q2", new AbortController().signal) as never);
    const slowAbortQuoteOut = await initialTools.aisa_quote.execute(slowAbortInput, makeCtx("q3", new AbortController().signal) as never);
    const turnCalls = [
      { callId: "q1", name: "aisa_quote", state: "completed", input: mixedInput, output: mixedQuoteOut, turnId },
      { callId: "q2", name: "aisa_quote", state: "completed", input: midAbortInput, output: midAbortQuoteOut, turnId },
      { callId: "q3", name: "aisa_quote", state: "completed", input: slowAbortInput, output: slowAbortQuoteOut, turnId },
    ] as never;
    const tools = aisaTools(env, turnCalls, { id: sessionId, auth } as never, turnId)!;
    type AisaRunOut = { ok: boolean; spentMicros: number; billedMicros: number };
    const runAisa = (input: typeof mixedInput, callId: string, signal: AbortSignal) =>
      Promise.resolve(tools.aisa_run.execute(input, makeCtx(callId, signal) as never)) as Promise<AisaRunOut>;
    const convKey = conversationKey({ id: sessionId, auth });

    // 1. Pre-aborted call is never sent, charges 0, logs 0 unreconciled records, and leaves no conversation reservation.
    fetchCalls = 0;
    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(() => runAisa(mixedInput, "call-pre-abort", preAborted.signal));
    assert.equal(fetchCalls, 0);
    assert.equal(await readCreditBalance(orgId), BigInt(100_000));
    assert.equal(warns.length, 0);
    assert.equal((await readConversation(convKey)).reserved, 0);

    // 2. Mixed batch: c1 succeeded (actual 8_000), c2 failed WITH reported cost (2_000), c3 missing (unknown, quoted 15_000).
    // Response has only cf-ray (no upstream request ID) -> matchable MUST be false.
    batchHandler = async () => new Response(JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      result: {
        structuredContent: {
          results: [
            { call_id: "c1", successful: true, customer_cost_micros_usd: 8_000, data: { ok: 1 } },
            { call_id: "c2", successful: false, customer_cost_micros_usd: 2_000, error: { type: "upstream" } },
          ],
        },
      },
    }), { status: 200, headers: { "content-type": "application/json", "cf-ray": "ray-abc-123" } });

    const mixedOut = await runAisa(mixedInput, "call-mixed", new AbortController().signal);
    // Budget includes c3 quote (8_000 + 2_000 + 15_000 = 25_000); billed includes ONLY confirmed actuals (8_000 + 2_000 = 10_000).
    assert.equal(mixedOut.spentMicros, 25_000);
    assert.equal(mixedOut.billedMicros, 10_000);
    assert.equal(warns.length, 1);
    const mixedLog = JSON.parse(warns[0]!);
    assert.equal(mixedLog.event, "waka.billing.aisa_unreconciled");
    assert.equal(mixedLog.orgId, orgId);
    assert.equal(mixedLog.callId, "call-mixed");
    assert.equal(mixedLog.upstreamRequestId, null);
    assert.equal(mixedLog.cfRay, "ray-abc-123");
    assert.equal(mixedLog.matchable, false);
    assert.equal(mixedLog.quotedMicros, 15_000);
    assert.equal(mixedLog.reportedMicros, 10_000);
    assert.equal(mixedLog.unknownCount, 1);
    assert.doesNotMatch(warns[0]!, new RegExp(sessionId));

    // Settle mixed call via call.settled -> deducts ONLY 10_000 (not 25_000).
    const mixedSettled = { type: "call.settled", data: { callId: "call-mixed", outcome: "completed", output: mixedOut } } as const;
    const mixedView = foldEvents(emptySessionView(), [
      { type: "call.requested", data: { callId: "call-mixed", capability: { kind: "tool", name: "aisa_run" }, owner: { turnId } } },
      mixedSettled,
    ].map((event, line) => ({ ...event, meta: { position: { line, index: 0 }, at: new Date().toISOString(), endOfLine: true } })));
    await credits.events["call.settled"]!(mixedSettled, { session: { id: sessionId, auth }, view: mixedView, cancel: () => {} } as unknown as HookContext);
    assert.equal(await readCreditBalance(orgId), BigInt(90_000));
    // Only the missing third receipt still occupies its quote.
    assert.equal((await readAvailableCredits(orgId)).held, BigInt(15_000));
    const [reservation] = await db.execute<{ window_ms: string }>(sql`
      SELECT extract(epoch from (expires_at - updated_at)) * 1000 AS window_ms
      FROM chat_state_cache WHERE key_prefix = ${"aisa-credit-hold:" + orgId}`, "objects");
    assert.equal(Number(reservation?.window_ms), 600_000);
    await db.execute(sql`UPDATE chat_state_cache SET expires_at = now() - interval '1 second' WHERE key_prefix = ${"aisa-credit-hold:" + orgId}`);
    assert.equal((await readAvailableCredits(orgId)).available, BigInt(90_000));

    // 3. Aborted mid-flight, response arrives within grace window with x-request-id -> settles ONCE without call.settled(completed),
    // and duplicate/late call.settled does not double-charge.
    // Both stopped calls that must return a result (here and in 6) get room for the database writes on a busy machine.
    setAisaAbortSettleGraceMsForTests(5_000);
    const midAbort = new AbortController();
    batchHandler = async () => {
      midAbort.abort();
      await new Promise((resolve) => setTimeout(resolve, 20));
      return new Response(JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: {
          structuredContent: {
            results: [
              { call_id: "c1", successful: true, customer_cost_micros_usd: 5_000, data: { ok: 1 } },
              { call_id: "c2", successful: true, customer_cost_micros_usd: 4_000, data: { ok: 2 } },
              { call_id: "c3", successful: false, error: { type: "upstream" } },
            ],
          },
        },
      }), { status: 200, headers: { "content-type": "application/json", "x-request-id": "aisa-req-999" } });
    };
    const abortedOut = await runAisa(midAbortInput, "call-mid-abort", midAbort.signal);
    assert.equal(abortedOut.billedMicros, 9_000);
    assert.equal(await readCreditBalance(orgId), BigInt(81_000));

    // Late call.settled(interrupted) with same callId is idempotent (still 81_000).
    const dupSettled = { type: "call.settled", data: { callId: "call-mid-abort", outcome: "interrupted", output: abortedOut } } as const;
    const dupView = foldEvents(emptySessionView(), [
      { type: "call.requested", data: { callId: "call-mid-abort", capability: { kind: "tool", name: "aisa_run" }, owner: { turnId } } },
      dupSettled,
    ].map((event, line) => ({ ...event, meta: { position: { line, index: 0 }, at: new Date().toISOString(), endOfLine: true } })));
    await credits.events["call.settled"]!(dupSettled, { session: { id: sessionId, auth }, view: dupView, cancel: () => {} } as unknown as HookContext);
    assert.equal(await readCreditBalance(orgId), BigInt(81_000));

    // 4. Aborted mid-flight and the response arrives after the turn stopped waiting -> still billed once, in the background.
    const until = async (done: () => Promise<boolean>) => {
      for (let i = 0; i < 200; i++) {
        if (await done()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.fail("background settlement did not finish");
    };
    setAisaAbortSettleGraceMsForTests(20);
    warns.length = 0;
    const lateAbort = new AbortController();
    let respond!: (response: Response) => void;
    let upstreamSignal: AbortSignal | undefined;
    batchHandler = (fetchSignal) => {
      upstreamSignal = fetchSignal;
      lateAbort.abort();
      return new Promise((resolve) => { respond = resolve; });
    };
    await assert.rejects(() => runAisa(slowAbortInput, "call-late-abort", lateAbort.signal), { name: "AbortError" });
    assert.equal(upstreamSignal?.aborted, false);
    assert.equal(await readCreditBalance(orgId), BigInt(81_000));
    // Eve settles the stopped call without a result.
    const lateSettled = { type: "call.settled", data: { callId: "call-late-abort", outcome: "interrupted" } } as const;
    const lateView = foldEvents(emptySessionView(), [
      { type: "call.requested", data: { callId: "call-late-abort", capability: { kind: "tool", name: "aisa_run" }, owner: { turnId } } },
      lateSettled,
    ].map((event, line) => ({ ...event, meta: { position: { line, index: 0 }, at: new Date().toISOString(), endOfLine: true } })));
    const settleLate = () => credits.events["call.settled"]!(lateSettled, { session: { id: sessionId, auth }, view: lateView, cancel: () => {} } as unknown as HookContext);
    await settleLate();
    assert.deepEqual(await readAvailableCredits(orgId), {
      balance: BigInt(81_000), held: BigInt(37_000), available: BigInt(44_000),
    });
    // Asking for the same lookup before the first request ends must not send or charge it again.
    await until(async () => !!(await readConversation(convKey)).settling?.length);
    fetchCalls = 0;
    await assert.rejects(() => runAisa(slowAbortInput, "call-repeat", new AbortController().signal), /may still finish and be charged/);
    assert.equal(fetchCalls, 0);
    respond(new Response(JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      result: { structuredContent: { results: [
        { call_id: "c1", successful: true, customer_cost_micros_usd: 6_000, data: { ok: 1 } },
        { call_id: "c2", successful: true, customer_cost_micros_usd: 1_000, data: { ok: 2 } },
        { call_id: "c3", successful: false, customer_cost_micros_usd: 0, error: { type: "upstream" } },
      ] } },
    }), { status: 200, headers: { "content-type": "application/json" } }));
    await until(async () => await readCreditBalance(orgId) === BigInt(74_000) && (await readConversation(convKey)).reserved === 0);
    await settleLate();
    assert.equal(await readCreditBalance(orgId), BigInt(74_000));
    assert.equal((await readAvailableCredits(orgId)).held, BigInt(0));
    assert.equal(warns.length, 0);
    assert.deepEqual((await readConversation(convKey)).settling, []);

    // 5. Aborted mid-flight and the upstream never answers -> 0 billed (never charges the quote), unreconciled logged.
    await grantManualCredits(orgId, BigInt(126_000));
    const lostAbort = new AbortController();
    batchHandler = async () => {
      lostAbort.abort();
      await new Promise((resolve) => setTimeout(resolve, 60));
      throw new TypeError("fetch failed");
    };
    await assert.rejects(() => runAisa(slowAbortInput, "call-lost-abort", lostAbort.signal), { name: "AbortError" });
    await until(async () => (await readConversation(convKey)).reserved === 0);
    assert.equal(await readCreditBalance(orgId), BigInt(200_000));
    assert.equal((await readConversation(convKey)).spent, 25_000 + 9_000 + 7_000 + 37_000);
    assert.equal(warns.length, 1);
    const lostLog = JSON.parse(warns[0]!);
    assert.equal(lostLog.event, "waka.billing.aisa_unreconciled");
    assert.equal(lostLog.callId, "call-lost-abort");
    assert.equal(lostLog.matchable, false);
    assert.equal(lostLog.quotedMicros, 37_000);
    assert.equal(lostLog.reportedMicros, 0);
    assert.equal(lostLog.unknownCount, 3);
    assert.equal((await readAvailableCredits(orgId)).held, BigInt(37_000));

    // 6. Aborted while a generated image is being saved -> the cost is already known and still billed once.
    setAisaAbortSettleGraceMsForTests(5_000);
    const imageAbort = new AbortController();
    batchHandler = async () => new Response(JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      result: { structuredContent: { results: [
        { call_id: "c1", successful: true, customer_cost_micros_usd: 3_000, data: { b64_json: "iVBORw0KGgo=" } },
        { call_id: "c2", successful: true, customer_cost_micros_usd: 0, data: { ok: 2 } },
        { call_id: "c3", successful: true, customer_cost_micros_usd: 0, data: { ok: 3 } },
      ] } },
    }), { status: 200, headers: { "content-type": "application/json" } });
    let saving = false;
    const imageCtx = {
      ...makeCtx("call-image-abort", imageAbort.signal),
      getSandbox: async () => ({
        writeFiles: async () => {
          saving = true;
          imageAbort.abort();
          throw imageAbort.signal.reason;
        },
      }),
    };
    await tools.aisa_run.execute(midAbortInput, imageCtx as never);
    assert.equal(saving, true);
    assert.equal(await readCreditBalance(orgId), BigInt(197_000));

    // Only the conversation write may be retried. The upstream batch and team charge must each happen once.
    for (const scenario of ["transient", "lost commit response", "persistent", "stopped"]) {
      await t.test(`conversation budget write failure: ${scenario}`, async (child) => {
        const callId = randomUUID();
        const controller = new AbortController();
        const before = await readConversation(convKey);
        const balance = await readCreditBalance(orgId);
        const persistent = scenario === "persistent" || scenario === "stopped";
        const transaction = db.transaction.bind(db);
        warns.length = fetchCalls = 0;
        batchHandler = async () => {
          if (scenario === "stopped") controller.abort();
          child.mock.method(db, "transaction", async (...args: Parameters<typeof transaction>) => {
            if (scenario === "lost commit response") await transaction(...args);
            throw new Error("budget write failed");
          }, { times: persistent ? 2 : 1 });
          return Response.json({ jsonrpc: "2.0", id: 1, result: { structuredContent: { results: [
            { call_id: "c1", successful: true, customer_cost_micros_usd: 8_000, data: { answer: 42 } },
            { call_id: "c2", successful: false, customer_cost_micros_usd: 2_000, error: { type: "upstream" } },
            { call_id: "c3", successful: true, customer_cost_micros_usd: 0, data: {} },
          ] } } }, { headers: { "x-request-id": "paid-request" } });
        };
        const output = await runAisa(midAbortInput, callId, controller.signal);
        assert.equal(fetchCalls, 1);
        assert.equal(output.billedMicros, 10_000);
        assert.partialDeepStrictEqual(output, { calls: [{ data: { answer: 42 } }] });
        const after = await readConversation(convKey);
        assert.equal(after.reserved, before.reserved + (persistent ? 37_000 : 0));
        assert.equal(after.spent, before.spent + (persistent ? 0 : 10_000));
        assert.equal(warns.length, persistent ? 1 : 0);
        if (persistent) {
          const log = JSON.parse(warns[0]!);
          assert.equal(log.event, "waka.billing.aisa_unreconciled");
          assert.equal(log.reason, "conversation_budget");
          assert.equal(log.callId, callId);
          assert.equal(log.reportedMicros, 10_000);
          assert.equal(log.upstreamRequestId, "paid-request");
          assert.ok(!warns[0]!.includes(sessionId));
        }
        const stopped = controller.signal.aborted;
        assert.equal(await readCreditBalance(orgId), stopped ? balance - BigInt(10_000) : balance);
        const event = { type: "call.settled", data: { callId, outcome: stopped ? "interrupted" : "completed", output } } as const;
        const view = foldEvents(emptySessionView(), [
          { type: "call.requested", data: { callId, capability: { kind: "tool", name: "aisa_run" }, owner: { turnId } } },
          event,
        ].map((item, line) => ({ ...item, meta: { position: { line, index: 0 }, at: new Date().toISOString(), endOfLine: true } })));
        const ctx = { session: { id: sessionId, auth }, view, cancel: () => {} } as unknown as HookContext;
        await credits.events["call.settled"]!(event, ctx);
        await credits.events["call.settled"]!(event, ctx);
        assert.equal(await readCreditBalance(orgId), balance - BigInt(10_000));
      });
    }
  });
});

test("low-balance org turn lease serializes turns at <= $0.50, releases on pause/settle, respects TTL ownership, and skips high balance or card auto-top-up", async (t) => {
  const prevBilling = process.env.WAKA_BILLING;
  const events = captureEvents(t);
  t.after(() => {
    setLowBalanceLeaseTtlMsForTests();
    if (prevBilling === undefined) delete process.env.WAKA_BILLING;
    else process.env.WAKA_BILLING = prevBilling;
  });
  process.env.WAKA_BILLING = "1";

  const orgId = randomUUID();
  const userId = randomUUID();
  const memberId = randomUUID();
  await db.insert(tables.organization).values({ id: orgId, name: "Low Balance", slug: orgId, starterCreditsEligible: false });
  await db.insert(tables.user).values({ id: userId, name: "Member", email: `${userId}@example.test` });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
  await grantManualCredits(orgId, BigInt(300_000)); // $0.30 <= $0.50
  t.after(async () => {
    await db.delete(tables.chatStateLocks).where(and(eq(tables.chatStateLocks.keyPrefix, LOW_BALANCE_LEASE_KEY_PREFIX), eq(tables.chatStateLocks.threadId, orgId)));
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(eq(tables.user.id, userId));
  });

  const auth = { current: memberAuth("waka-web", { orgId, userId, memberId }, { webThreadId: `web:${memberId}:chat` }) };
  const makeHookCtx = (sessionId: string) => {
    const cancelled: string[] = [];
    return {
      cancelled,
      ctx: { session: { id: sessionId, auth }, view: emptySessionView(), cancel: (msg: string) => cancelled.push(msg) } as unknown as HookContext,
    };
  };

  // 1. Concurrent turns at $0.30 -> Turn 1 wins lease, Turn 2 gets LOW_BALANCE_BUSY_MESSAGE (not credits_exhausted).
  const turn1 = makeHookCtx("sess-1");
  const turn2 = makeHookCtx("sess-2");
  await Promise.all([
    credits.events["turn.started"]!({ type: "turn.started", data: { turnId: "t1", cause: { deliveryId: "d" } } } as never, turn1.ctx),
    credits.events["turn.started"]!({ type: "turn.started", data: { turnId: "t2", cause: { deliveryId: "d" } } } as never, turn2.ctx),
  ]);
  const winnerCount = [turn1, turn2].filter((item) => item.cancelled.length === 0).length;
  const loser = [turn1, turn2].find((item) => item.cancelled.length > 0)!;
  assert.equal(winnerCount, 1);
  assert.deepEqual(loser.cancelled, [LOW_BALANCE_BUSY_MESSAGE]);
  assert.ok(events.some((e) => e.attributes.event === "turn.failed" && e.attributes.reason === "low_balance_busy"));
  assert.ok(!events.some((e) => e.attributes.reason === "credits_exhausted"));

  const winnerSession = turn1.cancelled.length === 0 ? "sess-1" : "sess-2";
  const winnerTurnId = turn1.cancelled.length === 0 ? "t1" : "t2";
  const winnerCtx = turn1.cancelled.length === 0 ? turn1.ctx : turn2.ctx;
  const loserSession = turn1.cancelled.length > 0 ? "sess-1" : "sess-2";
  const loserTurnId = turn1.cancelled.length > 0 ? "t1" : "t2";

  // creditNotice surfaces localized low-balance busy notice ONLY for the contending turn (never when the lock holder cancels itself).
  const scope = { orgId, memberId, userId };
  const loserNoticeZh = await creditNotice(
    { turnId: loserTurnId, outcome: "cancelled" },
    scope,
    { webMember: { role: "admin", locale: "zh" }, sessionId: loserSession },
  );
  assert.match(loserNoticeZh ?? "", /团队余额较低且已有其他请求正在运行.*\[账单\]\(\/billing\)/);
  const loserNoticeEnMember = await creditNotice(
    { turnId: loserTurnId, outcome: "cancelled" },
    scope,
    { webMember: { role: "member", locale: "en" }, sessionId: loserSession },
  );
  assert.match(loserNoticeEnMember ?? "", /credit balance is low and another request is already running/);
  assert.equal(
    await creditNotice(
      { turnId: loserTurnId, outcome: "cancelled" },
      scope,
      { started: true, webMember: { role: "admin", locale: "zh" }, sessionId: loserSession },
    ),
    null,
    "a started turn that a member stops must not blame another request, even while one holds the lease",
  );
  assert.equal(
    await creditNotice(
      { turnId: winnerTurnId, outcome: "cancelled" },
      scope,
      { webMember: { role: "admin", locale: "zh" }, sessionId: winnerSession },
    ),
    null,
    "manual cancellation of the lock-holding turn must not misreport low-balance busy",
  );

  // 2. turn.paused releases the lease so another turn can run while waiting for approval;
  // if the paused turn resumes while the other turn holds the lease, model.requested cancels before the paid model call.
  await credits.events["turn.paused"]!({ type: "turn.paused", data: { turnId: winnerTurnId } } as never, winnerCtx);
  const turn3 = makeHookCtx("sess-3");
  await credits.events["turn.started"]!({ type: "turn.started", data: { turnId: "t3", cause: { deliveryId: "d" } } } as never, turn3.ctx);
  assert.deepEqual(turn3.cancelled, []);
  const resumedWinner = makeHookCtx(winnerSession);
  await credits.events["model.requested"]!({ type: "model.requested", data: { runId: "r-resume", owner: { turnId: winnerTurnId } } } as never, resumedWinner.ctx);
  assert.deepEqual(resumedWinner.cancelled, [LOW_BALANCE_BUSY_MESSAGE]);

  // 3. TTL expiry allows takeover, and late settle from old owner NEVER steals the new owner's lease.
  setLowBalanceLeaseTtlMsForTests(40);
  const turn4 = makeHookCtx("sess-4");
  await credits.events["turn.settled"]!({ type: "turn.settled", data: { turnId: "t3", outcome: "completed" } } as never, turn3.ctx as never);
  await credits.events["turn.started"]!({ type: "turn.started", data: { turnId: "t4", cause: { deliveryId: "d" } } } as never, turn4.ctx);
  assert.deepEqual(turn4.cancelled, []);
  await new Promise((r) => setTimeout(r, 70));
  setLowBalanceLeaseTtlMsForTests(60_000);
  const turn5 = makeHookCtx("sess-5");
  await credits.events["turn.started"]!({ type: "turn.started", data: { turnId: "t5", cause: { deliveryId: "d" } } } as never, turn5.ctx);
  assert.deepEqual(turn5.cancelled, []);

  // Late turn.settled from t4 must NOT delete t5's lock.
  await credits.events["turn.settled"]!({ type: "turn.settled", data: { turnId: "t4", outcome: "cancelled" } } as never, turn4.ctx as never);
  const lockRow = await db.query.chatStateLocks.findFirst({ where: { keyPrefix: LOW_BALANCE_LEASE_KEY_PREFIX, threadId: orgId } });
  assert.ok(lockRow, "t5 lease must survive late settle from t4");

  // t5 settles cleanly and clears the lock.
  await credits.events["turn.settled"]!({ type: "turn.settled", data: { turnId: "t5", outcome: "completed" } } as never, turn5.ctx as never);
  assert.equal(await db.query.chatStateLocks.findFirst({ where: { keyPrefix: LOW_BALANCE_LEASE_KEY_PREFIX, threadId: orgId } }), undefined);
  assert.ok(winnerSession);

  // 4. Card auto-top-up enabled bypasses low-balance lock even at $0.30.
  await db.update(tables.organization).set({
    autoTopUpMode: "card",
    autoTopUpAmountMicros: BigInt(10_000_000),
    autoTopUpThresholdMicros: BigInt(1_000_000),
    autoTopUpMonthlyLimitMicros: BigInt(50_000_000),
  }).where(eq(tables.organization.id, orgId));
  const autoA = makeHookCtx("sess-auto-a");
  const autoB = makeHookCtx("sess-auto-b");
  await Promise.all([
    credits.events["turn.started"]!({ type: "turn.started", data: { turnId: "ta", cause: { deliveryId: "d" } } } as never, autoA.ctx),
    credits.events["turn.started"]!({ type: "turn.started", data: { turnId: "tb", cause: { deliveryId: "d" } } } as never, autoB.ctx),
  ]);
  assert.deepEqual(autoA.cancelled, []);
  assert.deepEqual(autoB.cancelled, []);
  assert.equal(await db.query.chatStateLocks.findFirst({ where: { keyPrefix: LOW_BALANCE_LEASE_KEY_PREFIX, threadId: orgId } }), undefined);

  // 5. High balance (> $0.50) without auto-top-up also bypasses lock completely.
  await db.update(tables.organization).set({
    autoTopUpMode: null,
    autoTopUpAmountMicros: null,
    autoTopUpThresholdMicros: null,
    autoTopUpMonthlyLimitMicros: null,
  }).where(eq(tables.organization.id, orgId));
  await grantManualCredits(orgId, BigInt(1_000_000)); // total $1.30 > $0.50
  const highA = makeHookCtx("sess-high-a");
  const highB = makeHookCtx("sess-high-b");
  await Promise.all([
    credits.events["turn.started"]!({ type: "turn.started", data: { turnId: "ha", cause: { deliveryId: "d" } } } as never, highA.ctx),
    credits.events["turn.started"]!({ type: "turn.started", data: { turnId: "hb", cause: { deliveryId: "d" } } } as never, highB.ctx),
  ]);
  assert.deepEqual(highA.cancelled, []);
  assert.deepEqual(highB.cancelled, []);
  assert.equal(await db.query.chatStateLocks.findFirst({ where: { keyPrefix: LOW_BALANCE_LEASE_KEY_PREFIX, threadId: orgId } }), undefined);
});

test("a subagent works on its parent's low-balance lease, and only the parent releases it", async (t) => {
  const prevBilling = process.env.WAKA_BILLING;
  t.after(() => {
    if (prevBilling === undefined) delete process.env.WAKA_BILLING;
    else process.env.WAKA_BILLING = prevBilling;
  });
  process.env.WAKA_BILLING = "1";
  const orgId = randomUUID(), userId = randomUUID(), memberId = randomUUID();
  await db.insert(tables.organization).values({ id: orgId, name: "Low Balance", slug: orgId, starterCreditsEligible: false });
  await db.insert(tables.user).values({ id: userId, name: "Member", email: `${userId}@example.test` });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
  await grantManualCredits(orgId, BigInt(300_000));
  const auth = { current: memberAuth("waka-web", { orgId, userId, memberId }, { webThreadId: `web:${memberId}:chat` }) };
  /** Runs one event of a turn and returns why it cancelled the turn, if it did. */
  const fire = async (name: "turn.started" | "model.requested" | "turn.paused" | "turn.settled", sessionId: string, turnId: string, parent?: string) => {
    const cancelled: string[] = [];
    const session = { id: sessionId, auth, ...(parent && { parent: { sessionId: parent, rootSessionId: parent, callId: "call", turn: { id: "turn-" + parent, sequence: 0 } } }) };
    const data = name === "model.requested" ? { runId: "run", owner: { turnId } } : { turnId, cause: { deliveryId: "d" } };
    await credits.events[name]!({ type: name, data } as never, { session, view: emptySessionView(), cancel: (reason: string) => cancelled.push(reason) } as never);
    return cancelled;
  };
  const lease = () => db.query.chatStateLocks.findFirst({ where: { keyPrefix: LOW_BALANCE_LEASE_KEY_PREFIX, threadId: orgId } });

  assert.deepEqual(await fire("turn.started", "chat", "turn-chat"), []);
  const held = await lease();
  assert.ok(held);
  assert.deepEqual(await fire("turn.started", "browser", "turn-browser", "chat"), []);
  assert.deepEqual(await fire("model.requested", "browser", "turn-browser", "chat"), []);
  // Neither a pause nor the end of the subagent frees the lease: its parent's turn goes on.
  for (const event of ["turn.paused", "turn.settled"] as const) {
    await fire(event, "browser", "turn-browser", "chat");
    assert.equal((await lease())?.token, held.token, event);
  }
  // Another turn of the team stays out, and so does a subagent of that turn.
  assert.deepEqual(await fire("turn.started", "other", "turn-other"), [LOW_BALANCE_BUSY_MESSAGE]);
  assert.deepEqual(await fire("turn.started", "other-browser", "turn-browser", "other"), [LOW_BALANCE_BUSY_MESSAGE]);
  // The end of the parent's turn, also when the person stopped it, frees it.
  await fire("turn.settled", "chat", "turn-chat");
  assert.equal(await lease(), undefined);
  assert.deepEqual(await fire("turn.started", "other", "turn-other"), []);
});

test("a stopped browser run names the reason: no credits, or another request on a low balance", async (t) => {
  const prevBilling = process.env.WAKA_BILLING;
  t.after(() => {
    if (prevBilling === undefined) delete process.env.WAKA_BILLING;
    else process.env.WAKA_BILLING = prevBilling;
  });
  process.env.WAKA_BILLING = "1";
  const createTeam = async (name: string) => {
    const orgId = randomUUID(), userId = randomUUID(), memberId = randomUUID();
    await db.insert(tables.organization).values({ id: orgId, name, slug: orgId, starterCreditsEligible: false });
    await db.insert(tables.user).values({ id: userId, name: "Member", email: `${userId}@example.test` });
    await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
    return { orgId, userId, memberId };
  };
  const view = (settled: object) => foldEvents(emptySessionView(), [
    { type: "model.requested", data: { runId: "run", owner: { turnId: "turn" } } },
    { type: "model.started", data: { runId: "run", modelId: "anthropic/claude-sonnet-5.5", attempt: 0 } },
    { type: "call.requested", data: { callId: "browser", capability: { kind: "tool", name: "use_browser" }, owner: { turnId: "turn" } } },
    { type: "call.settled", data: { callId: "browser", ...settled } },
  ].map((event, line) => ({ ...event, meta: { position: { line, index: 0 }, at: new Date().toISOString(), endOfLine: true } })) as never);
  const stopped = { outcome: "completed", output: { untrusted: true, status: "cancelled", report: null } };
  const finished = { outcome: "completed", output: { untrusted: true, status: "completed", report: "Done" } };
  const interrupted = { outcome: "interrupted" };

  const empty = await createTeam("Empty");
  const unfinished = "Your team ran out of credits, so I stopped before finishing. Ask an admin to add credits. After a top-up, ask me to continue.";
  for (const settled of [stopped, finished, interrupted])
    assert.equal(await creditNotice({ turnId: "turn", outcome: "cancelled" }, empty, { view: view(settled), sessionId: "chat" }), unfinished);

  const low = await createTeam("Low");
  await grantManualCredits(low.orgId, BigInt(300_000));
  const lowNotice = (settled: object) => creditNotice({ turnId: "turn", outcome: "cancelled" }, low, { view: view(settled), sessionId: "chat" });
  assert.equal(await lowNotice(stopped), null);
  // Another request of the team holds the lease.
  await credits.events["turn.started"]!({ type: "turn.started", data: { turnId: "other", cause: { deliveryId: "d" } } } as never, {
    session: { id: "other", auth: { current: memberAuth("waka-web", low, { webThreadId: `web:${low.memberId}:chat` }) } }, view: emptySessionView(), cancel: () => {},
  } as never);
  assert.equal(await lowNotice(stopped), "Your team's credit balance is low and another request is already running. Retry once it finishes or ask an admin to add credits.");
  // Without a stopped browser run, the member may have stopped the turn themselves.
  for (const settled of [finished, interrupted]) assert.equal(await lowNotice(settled), null);
});

test("turn.started cancels queued turns for removed members even with billing off, while allowing valid team scheduled tasks and non-member sessions", async (t) => {
  const prevBilling = process.env.WAKA_BILLING;
  t.after(() => {
    if (prevBilling === undefined) delete process.env.WAKA_BILLING;
    else process.env.WAKA_BILLING = prevBilling;
  });

  const orgId = randomUUID();
  const userId = randomUUID();
  const memberId = randomUUID();
  await db.insert(tables.organization).values({ id: orgId, name: "Revoke test", slug: orgId, starterCreditsEligible: true });
  await db.insert(tables.user).values({ id: userId, name: "Member", email: `${userId}@example.test` });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
  t.after(async () => {
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(eq(tables.user.id, userId));
  });

  // 1. Non-member session (memberScope === null, e.g. eve / eval auth) is ignored without cancelling.
  process.env.WAKA_BILLING = "0";
  const evalCancel = t.mock.fn();
  await credits.events["turn.started"]!({ type: "turn.started" } as never, {
    session: {
      id: "eval-session",
      auth: { current: { authenticator: "eval", principalType: "service", principalId: "eval-bot", attributes: {} } },
    },
    cancel: evalCancel,
  } as unknown as HookContext);
  assert.equal(evalCancel.mock.callCount(), 0);

  // 2. Active member turn passes with billing off.
  const memberCurrent = memberAuth("waka-web", { orgId, userId, memberId });
  const activeCancel = t.mock.fn();
  await credits.events["turn.started"]!({ type: "turn.started" } as never, {
    session: { id: "web-session", auth: { current: memberCurrent } },
    cancel: activeCancel,
  } as unknown as HookContext);
  assert.equal(activeCancel.mock.callCount(), 0);

  // 3. After member removal, queued turn is cancelled EVEN with WAKA_BILLING=0, and also before starter credits with WAKA_BILLING=1.
  await db.delete(tables.member).where(eq(tables.member.id, memberId));
  const revokedOffCancel = t.mock.fn();
  await credits.events["turn.started"]!({ type: "turn.started" } as never, {
    session: { id: "web-session", auth: { current: memberCurrent } },
    cancel: revokedOffCancel,
  } as unknown as HookContext);
  assert.equal(revokedOffCancel.mock.callCount(), 1);

  process.env.WAKA_BILLING = "1";
  const revokedOnCancel = t.mock.fn();
  await credits.events["turn.started"]!({ type: "turn.started" } as never, {
    session: { id: "web-session", auth: { current: memberCurrent } },
    cancel: revokedOnCancel,
  } as unknown as HookContext);
  assert.equal(revokedOnCancel.mock.callCount(), 1);
  // Starter credits must NOT have been granted to an org via a removed member's queued turn.
  assert.equal(await readCreditBalance(orgId), BigInt(0));

  // 4. Valid team-scheduled run (service principal with verified segment + Slack team connection + active creator member) passes with billing off.
  process.env.WAKA_BILLING = "0";
  const creatorUserId = randomUUID();
  const creatorMemberId = randomUUID();
  await db.insert(tables.user).values({ id: creatorUserId, name: "Creator", email: `${creatorUserId}@example.test`, emailVerified: true });
  await db.insert(tables.member).values({ id: creatorMemberId, organizationId: orgId, userId: creatorUserId, role: "admin" });
  t.after(async () => {
    await db.delete(tables.user).where(eq(tables.user.id, creatorUserId));
  });
  const slackTeamId = `T_${randomUUID().slice(0, 8)}`;
  const threadId = "C12345:1700000000.000100";
  const chat = await db
    .insert(tables.chat)
    .values({ organizationId: orgId, platform: "slack", channelId: threadId, threadRootId: creatorMemberId, chatType: "group" })
    .returning()
    .then(([row]) => requireRow(row));
  await db.insert(tables.slackConnection).values({
    organizationId: orgId,
    slackTeamId,
    slackTeamName: "Revoke Test Team",
    appId: "A123",
    botUserId: "U123",
    botTokenSealed: "sealed",
  });
  const schedTurnId = randomUUID();
  const schedSegId = randomUUID();
  await db.insert(tables.message).values([
    { id: schedTurnId, organizationId: orgId, chatId: chat.id, turnId: schedTurnId, role: "user", createdByUserId: creatorUserId, parts: [] },
    { id: schedSegId, organizationId: orgId, chatId: chat.id, turnId: schedTurnId, role: "assistant", status: "unknown", parts: [] },
  ]);
  const schedCancel = t.mock.fn();
  await credits.events["turn.started"]!({ type: "turn.started" } as never, {
    session: {
      id: "sched-session",
      auth: {
        current: {
          authenticator: "waka-slack",
          principalType: "service",
          principalId: `org:${orgId}`,
          attributes: {
            orgId,
            scheduledOccurrenceId: randomUUID(),
            scheduledSegmentId: schedSegId,
            threadId,
            slackTeamId,
          },
        },
      },
    },
    cancel: schedCancel,
  } as unknown as HookContext);
  assert.equal(schedCancel.mock.callCount(), 0);
});

test("Teams charges bind to the requester and the original room only once", async t => {
  const orgId = randomUUID(), memberId = randomUUID(), userId = randomUUID();
  t.after(async () => {
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(eq(tables.user.id, userId));
  });
  await db.insert(tables.organization).values({ id: orgId, name: "Teams billing", slug: orgId });
  await db.insert(tables.user).values({ id: userId, name: "Member", email: userId + "@example.test" });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
  await grantManualCredits(orgId, BigInt(10_000));
  const fields = { teamsConnectionId: randomUUID(), teamsTenantId: randomUUID(), teamsUserId: "sender",
    teamsAadObjectId: randomUUID(), teamsConversationType: "channel", teamsConversationId: "room", teamsReplyToId: "root" };
  const auth = { current: memberAuth("waka-teams", { orgId, memberId, userId }, fields) };
  const entry = { auth, sessionId: randomUUID(), turnId: "turn", chargeId: "model:1", costMicrosUsd: 1000, markup: "1" };
  await recordTurnCharge(entry);
  await recordTurnCharge(entry);
  assert.equal(await readCreditBalance(orgId), BigInt(9_000));
  const chats = await db.query.chat.findMany({ where: { organizationId: orgId } });
  assert.equal(chats.length, 1);
  assert.deepEqual([chats[0].platform, chats[0].chatType, chats[0].threadRootId], ["teams", "group", memberId]);
  assert.deepEqual(JSON.parse(chats[0].channelId), fields);
});
