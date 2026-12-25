import { hasDatabaseError, requireRow, whereSql } from "./client";

import * as tables from "./schema";

import { and, eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import { db } from "./client.ts";
import { ensureChat } from "./chat.ts";
import { runReminderNow } from "./reminder-management.ts";
import {
  advanceReminderNextRunAt,
  createReminder,
  editReminder,
  ensureOccurrence,
} from "./reminder.ts";
import {
  pollDueReminders,
  scheduledTriggerParts,
  startScheduledTurn,
  type ScheduledRunJob,
} from "./reminder-run.ts";
import { whatsappThreadId } from "./whatsapp.ts";
import { wallToInstant, type Schedule } from "./reminder-schedule.ts";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";

const orgId = `org_${randomUUID()}`;
const creator = `user_${randomUUID()}`;
const memberId = `m-${orgId}-${creator}`;
const teamNumber = "5511900000000";
const phoneNumberId = "987654321";
const creatorWa = "5511988880001";
const env = {
  WHATSAPP_PHONE_NUMBER_ID: phoneNumberId,
  WHATSAPP_DISPLAY_NUMBER: "15550001111",
  WHATSAPP_ACCESS_TOKEN: "test-token",
  WHATSAPP_APP_SECRET: "test-secret",
  WHATSAPP_VERIFY_TOKEN: "test-verify-token",
};
const originalEnv = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
const SH = "Asia/Shanghai";
const sh = (y: number, m: number, d: number, h: number, mi: number) => wallToInstant({ year: y, month: m, day: d, hour: h, minute: mi }, SH);
const DAILY_9: Schedule = { kind: "weekly", minuteOfDay: 9 * 60, weekdays: [1, 2, 3, 4, 5, 6, 7] };

before(async () => {
  Object.assign(process.env, env);
  await makeTestOrg(orgId);
  await makeTestUser(creator);
  await makeTestMember(orgId, creator);
  // The creator linked their own WhatsApp account to the team number: tasks run in that private conversation.
  await db.insert(tables.whatsappBinding).values({ memberId, waUserId: creatorWa, boundAt: new Date(), teamNumber });
});

after(async () => {
  // Deleting a team cascades to tasks, occurrences, chats, messages and channels.
  await dropTestOrgs([orgId]);
  await dropTestUsers([creator]);
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await db.$client.end();
});

async function seed(input: { title: string; schedule: Schedule; now: Date; chatId?: string | null; status?: string }) {
  const reminder = await createReminder({
    organizationId: orgId,
    createdByUserId: input.chatId ? null : creator,
    chatId: input.chatId ?? null,
    visibility: input.chatId ? "org" : "personal",
    title: input.title,
    instruction: `do ${input.title}`,
    timeZone: SH,
    schedule: input.schedule,
    now: input.now,
  });
  if (input.status && input.status !== "active") {
    await db.update(tables.reminder).set({ status: input.status }).where(eq(tables.reminder.id, reminder.id)).returning().then(([row]) => requireRow(row));
  }
  return reminder;
}

function collector() {
  const jobs: ScheduledRunJob[] = [];
  return { jobs, dispatch: (job: ScheduledRunJob) => void jobs.push(job) };
}

async function creatorChat() {
  return ensureChat({ organizationId: orgId, platform: "whatsapp", channelId: whatsappThreadId(phoneNumberId, creatorWa), threadRootId: memberId, chatType: "p2p" });
}

async function start(job: ScheduledRunJob) {
  const chat = await creatorChat();
  const started = await startScheduledTurn({
    occurrenceId: job.occurrenceId,
    organizationId: orgId,
    chatId: chat.id,
    parts: scheduledTriggerParts(job),
    createdByUserId: job.createdByUserId,
  });
  if (started) await db.update(tables.message).set({ status: "done" }).where(eq(tables.message.id, started.segmentId)).returning().then(([row]) => requireRow(row));
  return started;
}

describe("scheduled task scheduler", { concurrency: 1 }, () => {
  it("hands a due one-shot to the digital employee once, across ticks and parallel callers, then completes it", async () => {
    const created = sh(2026, 11, 4, 9, 0);
    const reminder = await seed({ title: "once", schedule: { kind: "once", at: "2026-11-04T10:00" }, now: created });
    assert.equal(reminder.nextRunAt?.toISOString(), sh(2026, 11, 4, 10, 0).toISOString());
    const early = collector();
    await pollDueReminders({ now: sh(2026, 11, 4, 9, 59), reminderIds: [reminder.id], dispatch: early.dispatch });
    assert.equal(early.jobs.length, 0);

    const due = collector();
    const now = sh(2026, 11, 4, 10, 1);
    // Two scheduler instances materialize one occurrence. Redispatch it every tick while pending until it starts. The agent deduplicates by ID.
    await Promise.all([
      pollDueReminders({ now, reminderIds: [reminder.id], dispatch: due.dispatch }),
      pollDueReminders({ now, reminderIds: [reminder.id], dispatch: due.dispatch }),
    ]);
    await pollDueReminders({ now: new Date(now.getTime() + 30_000), reminderIds: [reminder.id], dispatch: due.dispatch });
    assert.equal(new Set(due.jobs.map((item) => item.occurrenceId)).size, 1);
    const job = due.jobs[0]!;
    assert.equal(job.scheduledAt.toISOString(), sh(2026, 11, 4, 10, 0).toISOString());
    assert.equal(job.instruction, "do once");
    assert.equal(job.target.platform, "whatsapp");
    assert.equal("repeating" in job, false, "the job does not say whether its task repeats: auto mode has one rule for every task");

    const started = await start(job);
    assert.ok(started);
    const trigger = await db.query.message.findFirst({ where: { id: started.turnId } }).then(requireRow);
    assert.equal(trigger.role, "user");
    assert.equal(trigger.turnId, trigger.id);
    assert.equal(trigger.createdByUserId, creator);
    assert.deepEqual((trigger.parts as Array<{ type: string }>).map((part) => part.type), ["data-scheduled-trigger"]);
    const occurrence = await db.query.reminderOccurrence.findFirst({ where: { id: job.occurrenceId } }).then(requireRow);
    assert.equal(occurrence.status, "executed");
    assert.equal(occurrence.messageId, started.turnId);
    const done = await db.query.reminder.findFirst({ where: { id: reminder.id } }).then(requireRow);
    assert.equal(done.status, "completed");
    assert.equal(done.nextRunAt, null);
    // Once started, stop dispatching. Starting the same job again performs no writes.
    const later = collector();
    await pollDueReminders({ now: new Date(now.getTime() + 60_000), reminderIds: [reminder.id], dispatch: later.dispatch });
    assert.equal(later.jobs.length, 0);
    assert.equal(await start(job), null);
  });

  it("records why a run did not start and never dispatches without a channel", async () => {
    const now = sh(2026, 11, 4, 9, 0);
    // A task whose creator never linked WhatsApp has nowhere to be delivered.
    const stranger = `user_${randomUUID()}`;
    await makeTestUser(stranger);
    await makeTestMember(orgId, stranger);
    try {
      const unlinked = await createReminder({
        organizationId: orgId, createdByUserId: stranger, visibility: "personal", title: "unlinked", instruction: "do unlinked",
        timeZone: SH, schedule: { kind: "once", at: "2026-11-04T09:30" }, now,
      });
      const { jobs, dispatch } = collector();
      const result = await pollDueReminders({ now: sh(2026, 11, 4, 9, 31), reminderIds: [unlinked.id], dispatch });
      assert.deepEqual(result.outcomes.map((row) => [row.outcome, row.reason]), [["failed", "whatsapp_not_linked"]]);
      assert.equal(jobs.length, 0);
      assert.equal((await db.query.reminder.findFirst({ where: { id: unlinked.id } }).then(requireRow)).status, "completed");
    } finally {
      await dropTestUsers([stranger]);
    }

    // Not in a dispatching process (no dispatch).
    const web = await seed({ title: "web", schedule: { kind: "once", at: "2026-11-04T09:30" }, now });
    const outside = await pollDueReminders({ now: sh(2026, 11, 4, 9, 31), reminderIds: [web.id] });
    assert.deepEqual(outside.outcomes.map((row) => row.reason), ["scheduled_runner_unavailable"]);
  });

  it("dispatches a WhatsApp chat task to that chat", async () => {
    const now = sh(2026, 11, 4, 9, 0);
    const chat = await creatorChat();
    const reminder = await createReminder({
      organizationId: orgId, createdByUserId: creator, chatId: chat.id, visibility: "personal", title: "chat", instruction: "do chat",
      timeZone: SH, schedule: DAILY_9, now,
    });
    const { jobs, dispatch } = collector();
    await pollDueReminders({ now: sh(2026, 11, 5, 9, 1), reminderIds: [reminder.id], dispatch });
    assert.equal(jobs.length, 1);
    assert.deepEqual(jobs[0]!.target, {
      platform: "whatsapp",
      organizationId: orgId,
      chatRowId: chat.id,
      threadId: chat.channelId,
      phoneNumberId,
      memberId,
      waUserId: creatorWa,
      userId: creator,
    });
    assert.equal(jobs[0]!.createdByUserId, creator);

  });

  it("lets a chat task keep its creator and checks visibility and schedule columns", async () => {
    const chat = await ensureChat({ organizationId: orgId, platform: "whatsapp", channelId: `whatsapp:${teamNumber}:${randomUUID()}`, chatType: "p2p" });
    const both = await db.insert(tables.reminder).values({
        organizationId: orgId,
        createdByUserId: creator,
        chatId: chat.id,
        visibility: "org",
        title: "both",
        instruction: "x",
        timeZone: SH,
        kind: "once",
        localStart: new Date(Date.UTC(2099, 0, 1, 9, 0)),
      }).returning().then(([row]) => requireRow(row));
    assert.equal(both.createdByUserId, creator);
    assert.equal(both.chatId, chat.id);
    await assert.rejects(
      db.insert(tables.reminder).values({
          organizationId: orgId,
          createdByUserId: creator,
          visibility: "team",
          title: "bad",
          instruction: "x",
          timeZone: SH,
          kind: "once",
          localStart: new Date(Date.UTC(2099, 0, 1, 9, 0)),
        }).returning().then(([row]) => requireRow(row)),
      (error: unknown) => hasDatabaseError(error, "23514", "reminder_visibility_check"),
    );
    await assert.rejects(
      db
        .insert(tables.reminder)
        .values({
          organizationId: orgId,
          createdByUserId: creator,
          visibility: "personal",
          title: "fast",
          instruction: "x",
          timeZone: SH,
          kind: "interval",
          everyMinutes: 9,
          localStart: new Date(),
        })
        .returning()
        .then(([row]) => requireRow(row)),
      (error: unknown) => hasDatabaseError(error, "23514", "reminder_schedule_check"),
    );
    await assert.rejects(
      db
        .insert(tables.reminderOccurrence)
        .values({ reminderId: both.id, scheduledAt: new Date(), triggeredByUserId: creator })
        .returning()
        .then(([row]) => requireRow(row)),
      (error: unknown) => hasDatabaseError(error, "23514", "reminder_occurrence_trigger_check"),
    );
    const manual = await ensureOccurrence(both.id, new Date(), { triggeredByUserId: creator });
    assert.equal(manual.trigger, "manual");
    assert.equal(manual.triggeredByUserId, creator);
  });

  it("stops polling once the process is shutting down", async () => {
    const reminder = await seed({ title: "closing", schedule: DAILY_9, now: sh(2026, 11, 3, 12, 0) });
    const { jobs, dispatch } = collector();
    const result = await pollDueReminders({ now: sh(2026, 11, 4, 9, 0), reminderIds: [reminder.id], dispatch, accepting: () => false });
    assert.deepEqual(result.outcomes, []);
    assert.equal(jobs.length, 0);
  });

  it("keeps a dispatched run pending until Eve admits the occurrence", async () => {
    const now = sh(2026, 11, 4, 9, 0);
    const reminder = await seed({ title: "takeover", schedule: DAILY_9, now: sh(2026, 11, 3, 12, 0) });
    const first = collector();
    await pollDueReminders({ now, reminderIds: [reminder.id], dispatch: first.dispatch });
    assert.equal(first.jobs.length, 1);
    // If the instance holding the job dies before starting, the occurrence stays pending. Any instance can dispatch it on the next tick without resetting it.
    assert.equal((await db.query.reminderOccurrence.findFirst({ where: { id: first.jobs[0]!.occurrenceId } }).then(requireRow)).status, "pending");
    const second = collector();
    await pollDueReminders({ now: sh(2026, 11, 4, 9, 1), reminderIds: [reminder.id], dispatch: second.dispatch });
    assert.equal(second.jobs.length, 1);
    assert.equal(second.jobs[0]!.occurrenceId, first.jobs[0]!.occurrenceId);
    assert.ok(await start(second.jobs[0]!));
    // The first caller starts the run. A late caller makes no changes, and later ticks stop dispatching it.
    assert.equal(await start(first.jobs[0]!), null);
    const third = collector();
    await pollDueReminders({ now: sh(2026, 11, 4, 9, 2), reminderIds: [reminder.id], dispatch: third.dispatch });
    assert.equal(third.jobs.length, 0);
    assert.equal((await db.query.reminderOccurrence.findFirst({ where: { id: first.jobs[0]!.occurrenceId } }).then(requireRow)).status, "executed");
    assert.equal(await db.$count(tables.message, whereSql("message", { occurrence: { reminderId: reminder.id } })), 1);
  });

  it("retries a run that failed before starting, then gives up with the reason", async () => {
    const reminder = await seed({ title: "retry", schedule: DAILY_9, now: sh(2026, 11, 3, 12, 0) });
    const { jobs, dispatch } = collector();
    await pollDueReminders({ now: sh(2026, 11, 4, 9, 0), reminderIds: [reminder.id], dispatch });
    const job = jobs.at(-1)!;
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const { outcomes } = await pollDueReminders({
        now: sh(2026, 11, 4, 9, 0), reminderIds: [reminder.id],
        dispatch() { throw new Error("chat_lookup_failed"); },
      });
      assert.equal(outcomes[0]?.outcome, attempt === 5 ? "failed" : null);
    }
    const stored = await db.query.reminderOccurrence.findFirst({ where: { id: job.occurrenceId } }).then(requireRow);
    assert.equal(stored.status, "failed");
    assert.equal(stored.error, "chat_lookup_failed");
    assert.equal(stored.claimGeneration, 5);
  });

  it("reuses a pending or recent manual run across concurrent requests and keeps the scheduled slot separate", async (t) => {
    const now = new Date(Math.floor(Date.now() / 60_000) * 60_000);
    t.mock.timers.enable({ apis: ["Date"], now });
    const reminder = await seed({ title: "manual", schedule: DAILY_9, now });
    const scheduled = await ensureOccurrence(reminder.id, now);
    const runNow = () => runReminderNow({ organizationId: orgId, userId: creator }, reminder);

    const results = await Promise.all([runNow(), runNow()]);
    const manual = await db.query.reminderOccurrence.findMany({ where: { reminderId: reminder.id, trigger: "manual" } });
    assert.equal(manual.length, 1);
    const [first] = manual;
    assert.equal(first.triggeredByUserId, creator);
    assert.notEqual(first.id, scheduled.id);
    assert.deepEqual(results.filter((result) => result.ok && !result.reused), [
      { ok: true, reused: false, occurrenceId: first.id, deferred: true, status: "pending" },
    ]);
    assert.deepEqual(results.filter((result) => result.ok && result.reused), [
      { ok: true, reused: true, occurrenceId: first.id, deferred: true, status: "pending" },
    ]);

    const older = new Date(now.getTime() - 61_000);
    await db
      .update(tables.reminderOccurrence)
      .set({ createdAt: older })
      .where(eq(tables.reminderOccurrence.id, first.id))
      .returning()
      .then(([row]) => requireRow(row));
    assert.deepEqual(await runNow(), { ok: true, reused: true, occurrenceId: first.id, deferred: true, status: "pending" });
    await db
      .update(tables.reminderOccurrence)
      .set({ status: "executed", executedAt: now })
      .where(eq(tables.reminderOccurrence.id, first.id))
      .returning()
      .then(([row]) => requireRow(row));
    assert.deepEqual(await runNow(), { ok: true, reused: true, occurrenceId: first.id, deferred: false, status: "unknown" });
    t.mock.timers.tick(61_000);
    const later = await runNow();
    assert.ok(later.ok);
    assert.notEqual(later.occurrenceId, first.id);
    assert.deepEqual(await runReminderNow({ organizationId: orgId, userId: randomUUID(), role: "admin" }, reminder),
      { ok: false, error: "not_found" });
    await db.update(tables.reminder).set({ status: "paused" }).where(eq(tables.reminder.id, reminder.id));
    assert.deepEqual(await runNow(), { ok: false, error: "not_runnable" });
    assert.equal(await db.$count(tables.reminderOccurrence, and(eq(tables.reminderOccurrence.reminderId, reminder.id), eq(tables.reminderOccurrence.trigger, "manual"))), 2);
  });

  it("records each slot skipped while the scheduler was down as missed, at most 50, and runs the latest within the grace window", async () => {
    const reminder = await seed({ title: "missed", schedule: DAILY_9, now: sh(2026, 8, 1, 12, 0) });
    const { jobs, dispatch } = collector();
    // The scheduler stopped on August 2 and resumed on November 4 at 09:05.
    await pollDueReminders({ now: sh(2026, 11, 4, 9, 5), reminderIds: [reminder.id], dispatch });
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0]!.scheduledAt.toISOString(), sh(2026, 11, 4, 9, 0).toISOString());
    const missed = await db.query.reminderOccurrence.findMany({ where: { reminderId: reminder.id, status: "missed" }, orderBy: { scheduledAt: "asc" } });
    assert.equal(missed.length, 50);
    assert.equal(missed.at(-1)!.scheduledAt.toISOString(), sh(2026, 11, 3, 9, 0).toISOString());
    const after = await db.query.reminder.findFirst({ where: { id: reminder.id } }).then(requireRow);
    assert.equal(after.nextRunAt?.toISOString(), sh(2026, 11, 5, 9, 0).toISOString());
  });

  it("marks a weekly slot from days ago missed and advances to the next week", async () => {
    const reminder = await seed({
      title: "stale weekly", schedule: { kind: "weekly", minuteOfDay: 9 * 60, weekdays: [3] },
      now: sh(2026, 11, 3, 12, 0),
    });
    const { dispatch, jobs } = collector();
    const result = await pollDueReminders({ now: sh(2026, 11, 7, 9, 0), reminderIds: [reminder.id], dispatch });
    assert.deepEqual(result, { outcomes: [], missed: 1 });
    assert.deepEqual(jobs, []);
    assert.deepEqual(await db.query.reminderOccurrence.findMany({ where: { reminderId: reminder.id }, columns: { scheduledAt: true, status: true } }), [{ scheduledAt: sh(2026, 11, 4, 9, 0), status: "missed" }]);
    const updated = await db.query.reminder.findFirst({ where: { id: reminder.id } }).then(requireRow);
    assert.deepEqual(updated.nextRunAt, sh(2026, 11, 11, 9, 0));
  });

  it("limits interval catch-up to half the interval and completes a missed one-shot", async () => {
    const now = sh(2026, 11, 4, 8, 0);
    const interval = await seed({ title: "stale interval", schedule: { kind: "interval", everyMinutes: 30, start: "2026-11-04T09:00" }, now });
    const once = await seed({ title: "stale once", schedule: { kind: "once", at: "2026-11-04T08:10" }, now });
    const { dispatch, jobs } = collector();
    const result = await pollDueReminders({ now: sh(2026, 11, 4, 9, 16), reminderIds: [interval.id, once.id], dispatch });
    assert.deepEqual(result, { outcomes: [], missed: 2 });
    assert.deepEqual(jobs, []);
    const updates = await db.query.reminder.findMany({ where: { id: { in: [interval.id, once.id] } }, orderBy: { title: "asc" }, columns: { status: true, nextRunAt: true } });
    assert.deepEqual(updates, [
      { status: "active", nextRunAt: sh(2026, 11, 4, 9, 30) },
      { status: "completed", nextRunAt: null },
    ]);
  });

  it("does not record weekend slots of a workday task as missed", async () => {
    const reminder = await seed({
      title: "workdays",
      schedule: { kind: "weekly", minuteOfDay: 9 * 60, weekdays: [1, 2, 3, 4, 5] },
      now: sh(2026, 11, 6, 8, 0), // Friday
    });
    const { dispatch } = collector();
    await pollDueReminders({ now: sh(2026, 11, 10, 9, 5), reminderIds: [reminder.id], dispatch }); // The following Tuesday
    const rows = await db.query.reminderOccurrence.findMany({ where: { reminderId: reminder.id }, orderBy: { scheduledAt: "asc" } });
    assert.deepEqual(
      rows.map((row) => [row.scheduledAt.toISOString(), row.status]),
      [
        [sh(2026, 11, 6, 9, 0).toISOString(), "missed"],
        [sh(2026, 11, 9, 9, 0).toISOString(), "missed"],
        [sh(2026, 11, 10, 9, 0).toISOString(), "pending"],
      ],
    );
  });

  it("keeps an edit made while the scheduler was materializing a slot", async () => {
    const reminder = await seed({ title: "edit", schedule: DAILY_9, now: sh(2026, 11, 3, 12, 0) });
    const stale = await db.query.reminder.findFirst({ where: { id: reminder.id } }).then(requireRow);
    const edited = await editReminder(reminder.id, { schedule: { kind: "weekly", minuteOfDay: 18 * 60, weekdays: [1, 2, 3, 4, 5, 6, 7] } }, sh(2026, 11, 4, 9, 0));
    assert.equal(edited?.nextRunAt?.toISOString(), sh(2026, 11, 4, 18, 0).toISOString());
    // A scheduler recomputation against an old version must not overwrite the current version.
    await advanceReminderNextRunAt(stale, sh(2026, 11, 4, 9, 1));
    const kept = await db.query.reminder.findFirst({ where: { id: reminder.id } }).then(requireRow);
    assert.equal(kept.nextRunAt?.toISOString(), sh(2026, 11, 4, 18, 0).toISOString());
  });

  it("skips a run that was waiting for the chat lock when the task got paused", async () => {
    const reminder = await seed({ title: "queued-pause", schedule: DAILY_9, now: sh(2026, 11, 3, 12, 0) });
    const { jobs, dispatch } = collector();
    await pollDueReminders({ now: sh(2026, 11, 4, 9, 0), reminderIds: [reminder.id], dispatch });
    await editReminder(reminder.id, { status: "paused" }, sh(2026, 11, 4, 9, 0));
    assert.equal(await start(jobs[0]!), null);
    const stored = await db.query.reminderOccurrence.findFirst({ where: { id: jobs[0]!.occurrenceId } }).then(requireRow);
    assert.equal(stored.status, "skipped");
    assert.equal(stored.messageId, null);
  });

  it("pausing skips the queued run, and resuming starts from the next slot without backfill", async () => {
    const reminder = await seed({ title: "pause", schedule: DAILY_9, now: sh(2026, 11, 3, 12, 0) });
    const occurrence = await ensureOccurrence(reminder.id, sh(2026, 11, 4, 9, 0));
    await editReminder(reminder.id, { status: "paused" }, sh(2026, 11, 4, 8, 0));
    const { jobs, dispatch } = collector();
    const result = await pollDueReminders({ now: sh(2026, 11, 4, 9, 1), reminderIds: [reminder.id], dispatch });
    assert.deepEqual(result.outcomes.map((row) => row.outcome), ["skipped"]);
    assert.equal(jobs.length, 0);
    assert.equal((await db.query.reminderOccurrence.findFirst({ where: { id: occurrence.id } }).then(requireRow)).status, "skipped");
    const resumed = await editReminder(reminder.id, { status: "active" }, sh(2026, 11, 6, 12, 0));
    assert.equal(resumed?.nextRunAt?.toISOString(), sh(2026, 11, 7, 9, 0).toISOString());
  });

  it("skips a run that was still pending when the task got paused, instead of running it late on resume", async () => {
    const reminder = await seed({ title: "pending-pause", schedule: DAILY_9, now: sh(2026, 11, 3, 12, 0) });
    // Run now created a pending occurrence, but the task was paused before it was claimed.
    const occurrence = await ensureOccurrence(reminder.id, sh(2026, 11, 4, 8, 0));
    await editReminder(reminder.id, { status: "paused" }, sh(2026, 11, 4, 8, 0));
    const { jobs, dispatch } = collector();
    await pollDueReminders({ now: sh(2026, 11, 4, 8, 1), reminderIds: [reminder.id], dispatch });
    await editReminder(reminder.id, { status: "active" }, sh(2026, 11, 6, 12, 0));
    await pollDueReminders({ now: sh(2026, 11, 6, 12, 1), reminderIds: [reminder.id], dispatch });
    assert.equal(jobs.length, 0);
    assert.equal((await db.query.reminderOccurrence.findFirst({ where: { id: occurrence.id } }).then(requireRow)).status, "skipped");
  });

  it("completes a one-time task resumed after its time instead of leaving it active with no next run", async () => {
    const reminder = await seed({ title: "once-pause", schedule: { kind: "once", at: "2026-11-04T10:00" }, now: sh(2026, 11, 4, 9, 0) });
    await editReminder(reminder.id, { status: "paused" }, sh(2026, 11, 4, 9, 30));
    const resumed = await editReminder(reminder.id, { status: "active" }, sh(2026, 11, 4, 11, 0));
    assert.equal(resumed?.status, "completed");
    assert.equal(resumed?.nextRunAt, null);
    // Resuming before the due time reactivates the task.
    const early = await seed({ title: "once-pause-early", schedule: { kind: "once", at: "2026-11-04T10:00" }, now: sh(2026, 11, 4, 9, 0) });
    await editReminder(early.id, { status: "paused" }, sh(2026, 11, 4, 9, 10));
    const back = await editReminder(early.id, { status: "active" }, sh(2026, 11, 4, 9, 20));
    assert.equal(back?.status, "active");
    assert.equal(back?.nextRunAt?.toISOString(), sh(2026, 11, 4, 10, 0).toISOString());
  });

  it("passes over a slot without a row and without touching when the task was changed", async () => {
    const reminder = await seed({ title: "pass-over", schedule: DAILY_9, now: sh(2026, 11, 3, 12, 0) });
    const { jobs, dispatch } = collector();
    const asked: string[] = [];
    const passOver = (pass: boolean) => async (row: { id: string }, slot: Date) => {
      asked.push(row.id + " " + slot.toISOString());
      return pass;
    };
    // Two slots are due after an outage. Neither runs, and neither counts as missed.
    const passed = await pollDueReminders({ now: sh(2026, 11, 5, 9, 1), reminderIds: [reminder.id], dispatch, passOver: passOver(true) });
    assert.deepEqual([passed.missed, jobs.length], [0, 0]);
    assert.deepEqual(asked, [`${reminder.id} ${sh(2026, 11, 5, 9, 0).toISOString()}`]);
    assert.equal(await db.$count(tables.reminderOccurrence, eq(tables.reminderOccurrence.reminderId, reminder.id)), 0);
    const after = await db.query.reminder.findFirst({ where: { id: reminder.id } }).then(requireRow);
    assert.equal(after.nextRunAt?.toISOString(), sh(2026, 11, 6, 9, 0).toISOString());
    assert.equal(after.updatedAt.getTime(), reminder.updatedAt.getTime());
    await pollDueReminders({ now: sh(2026, 11, 6, 9, 0), reminderIds: [reminder.id], dispatch, passOver: passOver(false) });
    assert.equal(jobs.length, 1);
  });

  it("runs an interval task on its own cadence and a run-now occurrence alongside it", async () => {
    const reminder = await seed({ title: "interval", schedule: { kind: "interval", everyMinutes: 30, start: "2026-11-04T10:00" }, now: sh(2026, 11, 4, 9, 50) });
    const { jobs, dispatch } = collector();
    await pollDueReminders({ now: sh(2026, 11, 4, 10, 0), reminderIds: [reminder.id], dispatch });
    await start(jobs[0]!);
    await pollDueReminders({ now: sh(2026, 11, 4, 10, 10), reminderIds: [reminder.id], dispatch });
    assert.equal(jobs.length, 1);
    // Run now inserts a pending occurrence.
    await ensureOccurrence(reminder.id, sh(2026, 11, 4, 10, 12));
    await pollDueReminders({ now: sh(2026, 11, 4, 10, 12), reminderIds: [reminder.id], dispatch });
    assert.equal(jobs.length, 2);
    await start(jobs[1]!);
    await pollDueReminders({ now: sh(2026, 11, 4, 10, 30), reminderIds: [reminder.id], dispatch });
    assert.equal(jobs.length, 3);
    assert.equal(jobs[2]!.scheduledAt.toISOString(), sh(2026, 11, 4, 10, 30).toISOString());
    // Running an interval task manually does not complete it.
    assert.equal((await db.query.reminder.findFirst({ where: { id: reminder.id } }).then(requireRow)).status, "active");
  });
});
