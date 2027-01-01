import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { eq } from "drizzle-orm";

import { createReminder, db, ensureChat, onceInstant, startScheduledTurn, tables, webThreadId } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { cancelReminderForOrg, updateReminderForOrg } from "./reminders-api";

async function fixture(t: TestContext, enabled = true) {
  const organizationId = await makeTestOrg(), userId = await makeTestUser();
  t.after(async () => { await dropTestOrgs([organizationId]); await dropTestUsers([userId]); });
  t.mock.property(process, "env", { ...process.env, WAKA_FLAG_UNIFIED_GOALS: enabled ? organizationId : "0" });
  await makeTestMember(organizationId, userId);
  const memberId = `m-${organizationId}-${userId}`, actor = { organizationId, userId, memberId, role: "member" };
  const chat = await ensureChat({ organizationId, platform: "web", channelId: webThreadId(memberId), threadRootId: memberId, chatType: "p2p" });
  return async (age = 0) => {
    const now = new Date(Date.now() - age * 60_000);
    const at = new Date(now.getTime() - 60_000).toISOString().slice(0, 16);
    const row = await createReminder({ organizationId, createdByUserId: userId, chatId: chat.id, title: "Parcel", instruction: "Collect parcel",
      visibility: "personal", timeZone: "UTC", schedule: { kind: "once", at }, now: new Date(now.getTime() - 120_000) });
    const [slot] = await db.insert(tables.reminderOccurrence).values({ reminderId: row.id, scheduledAt: onceInstant(row)! }).returning();
    const start = () => startScheduledTurn({ occurrenceId: slot.id, organizationId, chatId: chat.id, createdByUserId: userId, parts: [], now });
    const finish = (segmentId: string) => db.update(tables.message).set({ status: "done", finishedAt: new Date(),
      parts: [{ type: "tool-post_message", toolCallId: "sent", state: "output-available", input: { message: "Parcel" }, output: { ok: true } }] })
      .where(eq(tables.message.id, segmentId));
    const read = () => db.query.reminder.findFirst({ where: { id: row.id } });
    const check = () => updateReminderForOrg(actor, row.id, { status: "paused" }, new Date(), true);
    const clear = (marked = true) => cancelReminderForOrg(actor, row.id, marked);
    return { row, start, finish, read, check, clear, actor };
  };
}

test("checking a reminder before, during or after admission cannot cancel a delivered reminder", async t => {
  const make = await fixture(t);
  const early = await make();
  assert.ok((await early.check()).ok);
  assert.equal(await early.start(), null);
  assert.equal((await early.read())?.status, "paused");

  const f = await make(), started = await f.start();
  assert.ok(started);
  const underway = await f.read();
  const busy = { ok: false, error: "reminder_sending" };
  assert.deepEqual(await f.check(), busy);
  assert.deepEqual(await f.clear(), busy);
  assert.deepEqual(await f.read(), underway);
  await f.finish(started.segmentId);
  for (const action of [f.clear, f.check]) {
    const result = await action();
    assert.ok(result.ok);
    assert.equal(result.reminder.status, "completed");
    assert.deepEqual(await f.read(), underway);
  }
  assert.equal(await f.start(), null);
  const restored = await updateReminderForOrg(f.actor, f.row.id, { schedule: { kind: "once", at: new Date(Date.now() + 86400000).toISOString().slice(0, 16) } });
  assert.ok(restored.ok);
  assert.equal(restored.reminder.id, f.row.id);
  assert.equal(restored.reminder.status, "active");
  assert.deepEqual(await f.clear(), { ok: false, error: "conflict" });
  assert.equal((await f.read())?.status, "active");
});

test("a check racing a scheduled start or finish leaves at most one send and keeps the completed row", async t => {
  const make = await fixture(t);
  const f = await make();
  const [check, started] = await Promise.all([f.check(), f.start()]);
  if (!started) {
    assert.ok(check.ok);
    assert.equal((await f.read())?.status, "paused");
  } else {
    assert.deepEqual(check, { ok: false, error: "reminder_sending" });
    await f.finish(started.segmentId);
    assert.equal((await f.read())?.status, "completed");
  }
  assert.equal(await f.start(), null);
  for (const clear of [true, false]) {
    const g = await make(), run = await g.start();
    assert.ok(run);
    const [result] = await Promise.all([clear ? g.clear() : g.check(), g.finish(run.segmentId)]);
    if (!result.ok) assert.equal(result.error, "reminder_sending");
    assert.equal((await g.read())?.status, "completed");
    assert.equal(await g.start(), null);
  }
});

test("stalled reminders can be cleared after thirty minutes and explicit cancellation stays available", async t => {
  const make = await fixture(t);
  for (const age of [29, 30]) {
    const f = await make(age);
    assert.ok(await f.start());
    if (age === 29) assert.deepEqual(await f.clear(), { ok: false, error: "reminder_sending" });
    assert.ok((await f.clear(age === 30)).ok);
    assert.equal((await f.read())?.status, "cancelled");
  }
});

test("the completion marker has no effect outside the rollout", async t => {
  const f = await (await fixture(t, false))();
  assert.ok(await f.start());
  assert.ok((await f.clear()).ok);
  assert.equal((await f.read())?.status, "cancelled");
});
