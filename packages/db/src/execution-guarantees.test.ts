import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, it } from "node:test";

import { db, hasDatabaseError, requireRow, transaction } from "./client.ts";
import { sql } from "drizzle-orm";
import { createReminder, ensureOccurrence } from "./reminder.ts";
import { scheduledTriggerParts, startScheduledTurn, pollDueReminders } from "./reminder-run.ts";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestSession, makeTestUser } from "@waka/db/testing";

const orgId = `org_${randomUUID()}`;
const creator = `user_${randomUUID()}`;

before(async () => {
  await makeTestOrg(orgId);
  await makeTestUser(creator);
  await makeTestMember(orgId, creator);
});

after(async () => {
  await dropTestOrgs([orgId]);
  await dropTestUsers([creator]);
  await db.$client.end();
});

it("claims an Eve occurrence once and keeps the outcome unknown until Eve reports it", async () => {
  const reminder = await createReminder({
    organizationId: orgId, visibility: "personal", createdByUserId: creator, title: "admission",
    instruction: "say hi", timeZone: "Asia/Shanghai", schedule: { kind: "once", at: "2099-01-01T09:00" },
  });
  const chat = await makeTestSession({ organizationId: orgId, platform: "whatsapp", chatType: "p2p" });
  const occurrence = await ensureOccurrence(reminder.id, new Date(Date.now() - 1000));
  const parts = scheduledTriggerParts({
    reminderId: reminder.id, title: reminder.title, instruction: reminder.instruction, scheduledAt: occurrence.scheduledAt, timeZone: "Asia/Shanghai",
  });
  const input = { occurrenceId: occurrence.id, organizationId: orgId, chatId: chat.id, parts, createdByUserId: creator };
  const starts = await Promise.all([startScheduledTurn(input), startScheduledTurn(input)]);
  assert.equal(starts.filter(Boolean).length, 1);
  const started = starts.find((row) => row !== null)!;
  const stored = await db.query.reminderOccurrence.findFirst({ where: { id: occurrence.id } }).then(requireRow);
  assert.equal(stored.status, "executed");
  assert.equal(stored.messageId, started.turnId);
  const rows = await db.query.message.findMany({ where: { chatId: chat.id }, orderBy: { seq: "asc" } });
  assert.deepEqual(rows.map(({ role, status }) => [role, status]), [["user", null], ["assistant", "unknown"]]);
  const { outcomes } = await pollDueReminders({ reminderIds: [reminder.id] });
  assert.deepEqual(outcomes, []);
  assert.equal(await startScheduledTurn(input), null);
});

it("rolls back an expired callback and prevents writes when that callback resumes", async () => {
  const id = randomUUID();
  let resume!: () => void;
  const paused = new Promise<void>(resolve => { resume = resolve; });
  let finish!: () => void;
  const finished = new Promise<void>(resolve => { finish = resolve; });
  let resumedError: unknown;
  try {
    await assert.rejects(transaction(async tx => {
      await tx.execute(sql`INSERT INTO organization (id, name, slug) VALUES (${id}, 'before', ${id})`);
      await paused;
      try {
        await tx.execute(sql`INSERT INTO organization (id, name, slug) VALUES (${id + "-late"}, 'after', ${id + "-late"})`);
      } catch (error) {
        resumedError = error;
      } finally {
        finish();
      }
    }, { timeout: 500 }), /Transaction timed out/);
  } finally {
    resume();
  }
  await finished;
  assert.ok(resumedError);
  assert.equal(await db.query.organization.findFirst({ where: { id: { in: [id, id + "-late"] } } }), undefined);
});

it("normalizes Postgres idle-in-transaction timeout when it fires before the JS timer", async () => {
  const id = randomUUID();
  let resume!: () => void;
  const paused = new Promise<void>(resolve => { resume = resolve; });
  let finish!: () => void;
  const finished = new Promise<void>(resolve => { finish = resolve; });
  let resumedError: unknown;
  try {
    await assert.rejects(
      transaction(async tx => {
        await tx.execute(sql`SET LOCAL idle_in_transaction_session_timeout = '50ms'`);
        await tx.execute(sql`INSERT INTO organization (id, name, slug) VALUES (${id}, 'pg-before', ${id})`);
        await paused;
        try {
          await tx.execute(sql`INSERT INTO organization (id, name, slug) VALUES (${id + "-late"}, 'pg-after', ${id + "-late"})`);
        } catch (error) {
          resumedError = error;
        } finally {
          finish();
        }
      }, { timeout: 5_000 }),
      (error: unknown) => {
        assert.match(String(error), /Transaction timed out/);
        assert.equal(hasDatabaseError(error, "25P03"), true);
        return true;
      },
    );
  } finally {
    resume();
  }
  await finished;
  assert.ok(resumedError);
  assert.equal(await db.query.organization.findFirst({ where: { id: { in: [id, id + "-late"] } } }), undefined);
  // Confirm the terminated connection was discarded rather than returned to the pool.
  await transaction(async tx => { await tx.execute(sql`SELECT 1`); });
});

it("returns a late pool checkout without starting the expired transaction", async () => {
  const pool = db.$client;
  const max = pool.options.max;
  pool.options.max = 1;
  const held = await pool.connect();
  let started = false;
  try {
    await assert.rejects(transaction(async () => { started = true; }, { maxWait: 30 }), /connection wait timed out/);
  } finally {
    held.release();
    pool.options.max = max;
  }
  await transaction(async tx => { await tx.execute(sql`SELECT 1`); });
  assert.equal(started, false);
});
