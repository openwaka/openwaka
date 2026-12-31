import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { eq } from "drizzle-orm";

import { createReminder, db, ensureChat, requireRow, tables, WHATSAPP_AWAITING_REPLY } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";

import { getReminderDetailForOrg, listRemindersForOrg } from "./reminders-api";

async function withEnv(patch: Record<string, string | undefined>, fn: () => Promise<void>) {
  const prev = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(patch)) {
    prev.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    await fn();
  } finally {
    for (const [k, v] of prev) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

describe("WAKA_UNIFIED_GOALS_SINCE proven-end filtering for one-time reminders", () => {
  it("applies per-team proven-end rules without hiding active, paused, recurring, or unproven runs, and keeps direct links working", async (t) => {
    const suffix = randomUUID().slice(0, 8);
    const orgAId = await makeTestOrg(`since-a-${suffix}`);
    const orgBId = await makeTestOrg(`since-b-${suffix}`);
    const userA1Id = await makeTestUser(`a1-${suffix}`);
    const userA2Id = await makeTestUser(`a2-${suffix}`);
    const userB1Id = await makeTestUser(`b1-${suffix}`);
    await makeTestMember(orgAId, userA1Id);
    await makeTestMember(orgAId, userA2Id);
    await makeTestMember(orgBId, userB1Id);
    t.after(async () => {
      await dropTestOrgs([orgAId, orgBId]);
      await dropTestUsers([userA1Id, userA2Id, userB1Id]);
    });

    const teamA = { orgId: orgAId, members: [{ userId: userA1Id, memberId: `m-${orgAId}-${userA1Id}` }, { userId: userA2Id, memberId: `m-${orgAId}-${userA2Id}` }] };
    const teamB = { orgId: orgBId, members: [{ userId: userB1Id, memberId: `m-${orgBId}-${userB1Id}` }] };
    const ownerA = { organizationId: teamA.orgId, userId: userA1Id, role: "admin" as const };
    const otherA = { organizationId: teamA.orgId, userId: userA2Id, role: "member" as const };
    const ownerB = { organizationId: teamB.orgId, userId: userB1Id, role: "admin" as const };

    const chatA = await ensureChat({
      organizationId: teamA.orgId,
      platform: "web",
      channelId: `web:${teamA.members[0]!.memberId}:since-test`,
      threadRootId: teamA.members[0]!.memberId,
      chatType: "p2p",
    });
    const chatB = await ensureChat({
      organizationId: teamB.orgId,
      platform: "web",
      channelId: `web:${teamB.members[0]!.memberId}:since-test`,
      threadRootId: teamB.members[0]!.memberId,
      chatType: "p2p",
    });

    const sinceA = new Date("2027-01-10T00:00:00.000Z");
    const sinceB = new Date("2027-01-20T00:00:00.000Z");
    const beforeA = new Date("2027-01-09T23:00:00.000Z");
    const afterA = new Date("2027-01-10T01:00:00.000Z");
    const betweenAB = new Date("2027-01-15T00:00:00.000Z");

    async function seedOnce(input: {
      orgId: string;
      userId: string;
      chatId: string;
      title: string;
      status: "active" | "paused" | "completed" | "cancelled";
      updatedAt: Date;
      pausedFor?: "delivery_failed";
      occurrence?: {
        status: "pending" | "executed" | "failed" | "missed" | "skipped";
        scheduledAt: Date;
        executedAt?: Date | null;
        message?: "null" | "user-only" | { status: "done" | "failed" | "running" | "unknown"; finishedAt: Date | null; error?: string };
        extraAssistant?: { status: "done" | "failed"; finishedAt: Date | null };
      };
    }) {
      const row = await createReminder({
        organizationId: input.orgId,
        createdByUserId: input.userId,
        chatId: input.chatId,
        visibility: "personal",
        title: input.title,
        instruction: `Do ${input.title}`,
        timeZone: "UTC",
        schedule: { kind: "once", at: "2027-01-09T20:00" },
        now: new Date("2027-01-09T18:00:00.000Z"),
      });
      await db
        .update(tables.reminder)
        .set({
          status: input.status,
          nextRunAt: input.status === "active" ? new Date("2027-02-01T09:00:00.000Z") : null,
          board: input.pausedFor ? { taskPausedFor: input.pausedFor, plan: [], log: [] } : null,
          updatedAt: input.updatedAt,
        })
        .where(eq(tables.reminder.id, row.id));

      let occurrenceId: string | null = null;
      if (input.occurrence) {
        let turnId: string | null = null;
        if (input.occurrence.message && input.occurrence.message !== "null" && input.occurrence.message !== "user-only") {
          turnId = randomUUID();
          await db.insert(tables.message).values([
            {
              id: turnId,
              organizationId: input.orgId,
              chatId: input.chatId,
              role: "user",
              parts: [],
              turnId,
              createdAt: beforeA,
            },
            {
              id: randomUUID(),
              organizationId: input.orgId,
              chatId: input.chatId,
              role: "assistant",
              parts: [{ type: "tool-post_message", toolCallId: randomUUID(), state: "output-available", input: { message: `Done ${input.title}` }, output: { ok: true } }],
              status: input.occurrence.message.status,
              error: input.occurrence.message.error ?? null,
              turnId,
              createdAt: beforeA,
              finishedAt: input.occurrence.message.finishedAt,
            },
            ...(input.occurrence.extraAssistant
              ? [{
                  id: randomUUID(),
                  organizationId: input.orgId,
                  chatId: input.chatId,
                  role: "assistant" as const,
                  parts: [],
                  status: input.occurrence.extraAssistant.status,
                  turnId,
                  createdAt: beforeA,
                  finishedAt: input.occurrence.extraAssistant.finishedAt,
                }]
              : []),
          ]);
        } else if (input.occurrence.message === "user-only") {
          // Turn anchor exists, assistant message missing.
          turnId = randomUUID();
          await db.insert(tables.message).values({
            id: turnId,
            organizationId: input.orgId,
            chatId: input.chatId,
            role: "user",
            parts: [],
            turnId,
            createdAt: beforeA,
          });
        }
        const occ = await db
          .insert(tables.reminderOccurrence)
          .values({
            reminderId: row.id,
            scheduledAt: input.occurrence.scheduledAt,
            executedAt: input.occurrence.executedAt ?? null,
            status: input.occurrence.status,
            error: input.occurrence.status === "failed" ? "channel_not_connected" : null,
            messageId: turnId,
          })
          .returning()
          .then(([r]) => requireRow(r));
        occurrenceId = occ.id;
      }
      return { id: row.id, occurrenceId };
    }

    // Team A test matrix:
    const finishedBefore = await seedOnce({
      orgId: teamA.orgId, userId: ownerA.userId, chatId: chatA.id, title: "finished-before",
      status: "completed", updatedAt: beforeA,
      occurrence: { status: "executed", scheduledAt: beforeA, executedAt: beforeA, message: { status: "done", finishedAt: beforeA } },
    });
    const finishedExactlyAt = await seedOnce({
      orgId: teamA.orgId, userId: ownerA.userId, chatId: chatA.id, title: "finished-exact",
      status: "completed", updatedAt: beforeA,
      occurrence: { status: "executed", scheduledAt: beforeA, executedAt: beforeA, message: { status: "done", finishedAt: sinceA } },
    });
    const startedBeforeFinishedAfter = await seedOnce({
      orgId: teamA.orgId, userId: ownerA.userId, chatId: chatA.id, title: "started-before-finished-after",
      status: "completed", updatedAt: beforeA,
      occurrence: { status: "executed", scheduledAt: beforeA, executedAt: beforeA, message: { status: "done", finishedAt: afterA } },
    });
    const finishedAtNull = await seedOnce({
      orgId: teamA.orgId, userId: ownerA.userId, chatId: chatA.id, title: "finished-null",
      status: "completed", updatedAt: beforeA,
      occurrence: { status: "executed", scheduledAt: beforeA, executedAt: beforeA, message: { status: "unknown", finishedAt: null } },
    });
    const awaitingReply = await seedOnce({
      orgId: teamA.orgId, userId: ownerA.userId, chatId: chatA.id, title: "awaiting-whatsapp-reply",
      status: "completed", updatedAt: beforeA,
      occurrence: { status: "executed", scheduledAt: beforeA, executedAt: beforeA, message: { status: "failed", finishedAt: beforeA, error: WHATSAPP_AWAITING_REPLY } },
    });
    const messageGone = await seedOnce({
      orgId: teamA.orgId, userId: ownerA.userId, chatId: chatA.id, title: "message-gone",
      status: "completed", updatedAt: beforeA,
      occurrence: { status: "executed", scheduledAt: beforeA, executedAt: beforeA, message: "null" },
    });
    const assistantGone = await seedOnce({
      orgId: teamA.orgId, userId: ownerA.userId, chatId: chatA.id, title: "assistant-gone",
      status: "completed", updatedAt: beforeA,
      occurrence: { status: "executed", scheduledAt: beforeA, executedAt: beforeA, message: "user-only" },
    });
    const pendingOcc = await seedOnce({
      orgId: teamA.orgId, userId: ownerA.userId, chatId: chatA.id, title: "pending-occ",
      status: "completed", updatedAt: beforeA,
      occurrence: { status: "pending", scheduledAt: beforeA },
    });
    const failedBeforeStart = await seedOnce({
      orgId: teamA.orgId, userId: ownerA.userId, chatId: chatA.id, title: "failed-before-start",
      status: "completed", updatedAt: beforeA,
      occurrence: { status: "failed", scheduledAt: beforeA },
    });
    const missedBefore = await seedOnce({
      orgId: teamA.orgId, userId: ownerA.userId, chatId: chatA.id, title: "missed-before",
      status: "completed", updatedAt: beforeA,
      occurrence: { status: "missed", scheduledAt: beforeA },
    });
    const cancelledBefore = await seedOnce({
      orgId: teamA.orgId, userId: ownerA.userId, chatId: chatA.id, title: "cancelled-before",
      status: "cancelled", updatedAt: beforeA,
    });
    const editedAfter = await seedOnce({
      orgId: teamA.orgId, userId: ownerA.userId, chatId: chatA.id, title: "edited-after",
      status: "completed", updatedAt: afterA,
      occurrence: { status: "executed", scheduledAt: beforeA, executedAt: beforeA, message: { status: "done", finishedAt: beforeA } },
    });
    const resentAfter = await seedOnce({
      orgId: teamA.orgId, userId: ownerA.userId, chatId: chatA.id, title: "resent-after",
      status: "completed", updatedAt: beforeA,
      occurrence: {
        status: "executed", scheduledAt: beforeA, executedAt: beforeA,
        message: { status: "failed", finishedAt: beforeA },
        extraAssistant: { status: "done", finishedAt: afterA },
      },
    });
    const systemPaused = await seedOnce({
      orgId: teamA.orgId, userId: ownerA.userId, chatId: chatA.id, title: "system-paused",
      status: "paused", updatedAt: beforeA, pausedFor: "delivery_failed",
    });
    const recurringCancelledBefore = await createReminder({
      organizationId: teamA.orgId,
      createdByUserId: ownerA.userId,
      chatId: chatA.id,
      visibility: "personal",
      title: "recurring-cancelled-before",
      instruction: "Weekly check",
      timeZone: "UTC",
      schedule: { kind: "weekly", minuteOfDay: 540, weekdays: [1] },
      now: new Date("2027-01-09T18:00:00.000Z"),
    });
    await db
      .update(tables.reminder)
      .set({ status: "cancelled", nextRunAt: null, updatedAt: beforeA })
      .where(eq(tables.reminder.id, recurringCancelledBefore.id));

    // Team B task finished between sinceA and sinceB (2027-01-15)
    const teamBFinished = await seedOnce({
      orgId: teamB.orgId, userId: ownerB.userId, chatId: chatB.id, title: "team-b-between",
      status: "completed", updatedAt: betweenAB,
      occurrence: { status: "executed", scheduledAt: betweenAB, executedAt: betweenAB, message: { status: "done", finishedAt: betweenAB } },
    });

    const allTeamAIds = [
      finishedBefore.id,
      finishedExactlyAt.id,
      startedBeforeFinishedAfter.id,
      finishedAtNull.id,
      awaitingReply.id,
      messageGone.id,
      assistantGone.id,
      pendingOcc.id,
      failedBeforeStart.id,
      missedBefore.id,
      cancelledBefore.id,
      editedAfter.id,
      resentAfter.id,
      systemPaused.id,
      recurringCancelledBefore.id,
    ];

    // 1. Flag OFF -> response completely unchanged even with WAKA_UNIFIED_GOALS_SINCE set
    await withEnv(
      {
        WAKA_FLAG_UNIFIED_GOALS: "0",
        WAKA_UNIFIED_GOALS_SINCE: `${teamA.orgId}=${sinceA.toISOString()},*=${sinceB.toISOString()}`,
      },
      async () => {
        const res = await listRemindersForOrg(ownerA);
        const ids = new Set(res.items.map((item) => item.id));
        for (const id of allTeamAIds) {
          assert.ok(ids.has(id), `flag off must keep ${id}`);
        }
      },
    );

    // 2. Flag ON + per-team timestamps & * fallback
    await withEnv(
      {
        WAKA_FLAG_UNIFIED_GOALS: "1",
        WAKA_UNIFIED_GOALS_SINCE: `${teamA.orgId}=${sinceA.toISOString()},*=${sinceB.toISOString()}`,
      },
      async () => {
        const resA = await listRemindersForOrg(ownerA);
        const idsA = new Set(resA.items.map((item) => item.id));

        // Hidden (proven ended strictly before sinceA):
        for (const hidden of [finishedBefore, failedBeforeStart, missedBefore, cancelledBefore]) {
          assert.equal(idsA.has(hidden.id), false, `expected ${hidden.id} to be hidden`);
        }
        // Listed (not proven ended before sinceA, or active/paused/recurring):
        for (const keptId of [
          finishedExactlyAt.id,
          startedBeforeFinishedAfter.id,
          finishedAtNull.id,
          awaitingReply.id,
          messageGone.id,
          assistantGone.id,
          pendingOcc.id,
          editedAfter.id,
          resentAfter.id,
          systemPaused.id,
          recurringCancelledBefore.id,
        ]) {
          assert.equal(idsA.has(keptId), true, `expected ${keptId} to stay listed`);
        }

        // Team B uses * fallback (sinceB = Jan 20) -> Jan 15 task is hidden
        const resB = await listRemindersForOrg(ownerB);
        assert.equal(resB.items.some((item) => item.id === teamBFinished.id), false, "team B uses * fallback");

        // Owner can still open hidden task via direct link with runId; unauthorized colleague gets null (not found)
        const ownerDetail = await getReminderDetailForOrg(ownerA, finishedBefore.id, finishedBefore.occurrenceId);
        assert.ok(ownerDetail, "owner can open hidden task by ID");
        assert.equal(ownerDetail.id, finishedBefore.id);
        assert.ok(ownerDetail.runs.some((run) => run.id === finishedBefore.occurrenceId), "selected run loaded");

        const unauthorizedDetail = await getReminderDetailForOrg(otherA, finishedBefore.id, finishedBefore.occurrenceId);
        assert.equal(unauthorizedDetail, null, "unauthorized colleague sees not found for hidden task");
      },
    );

    // 3. Two teams with explicit different times: team B earlier than Jan 15 keeps teamBFinished listed
    await withEnv(
      {
        WAKA_FLAG_UNIFIED_GOALS: "1",
        WAKA_UNIFIED_GOALS_SINCE: `${teamA.orgId}=${sinceA.toISOString()},${teamB.orgId}=${sinceA.toISOString()}`,
      },
      async () => {
        const resB = await listRemindersForOrg(ownerB);
        assert.equal(resB.items.some((item) => item.id === teamBFinished.id), true, "team B own time keeps Jan 15 task");
      },
    );

    // 4. Unset WAKA_UNIFIED_GOALS_SINCE hides nothing
    await withEnv(
      {
        WAKA_FLAG_UNIFIED_GOALS: "1",
        WAKA_UNIFIED_GOALS_SINCE: undefined,
      },
      async () => {
        const resA = await listRemindersForOrg(ownerA);
        const idsA = new Set(resA.items.map((item) => item.id));
        for (const id of allTeamAIds) {
          assert.ok(idsA.has(id), `unset WAKA_UNIFIED_GOALS_SINCE must keep ${id}`);
        }
      },
    );
  });

  it("excludes proven pre-launch one-offs before applying REMINDER_LIST_FINISHED so hidden rows do not crowd out visible tasks", async (t) => {
    const suffix = randomUUID().slice(0, 8);
    const orgId = await makeTestOrg(`since-cap-${suffix}`);
    const userId = await makeTestUser(`cap-${suffix}`);
    await makeTestMember(orgId, userId);
    t.after(async () => {
      await dropTestOrgs([orgId]);
      await dropTestUsers([userId]);
    });

    const actor = { organizationId: orgId, userId, role: "admin" as const };
    const memberId = `m-${orgId}-${userId}`;
    const chat = await ensureChat({
      organizationId: orgId,
      platform: "web",
      channelId: `web:${memberId}:cap-test`,
      threadRootId: memberId,
      chatType: "p2p",
    });

    const since = new Date("2027-01-10T00:00:00.000Z");
    const olderCreated = new Date("2027-01-01T00:00:00.000Z");
    const newerHiddenCreated = new Date("2027-01-09T00:00:00.000Z");
    const before = new Date("2027-01-09T12:00:00.000Z");

    // Seed an older visible finished recurring task, then 105 newer pre-launch cancelled one-offs.
    const olderRecurring = await createReminder({
      organizationId: orgId,
      createdByUserId: userId,
      chatId: chat.id,
      visibility: "personal",
      title: "older-recurring-cancelled",
      instruction: "Weekly digest",
      timeZone: "UTC",
      schedule: { kind: "weekly", minuteOfDay: 540, weekdays: [1] },
      now: olderCreated,
    });
    await db
      .update(tables.reminder)
      .set({ status: "cancelled", nextRunAt: null, createdAt: olderCreated, updatedAt: before })
      .where(eq(tables.reminder.id, olderRecurring.id));

    await db.insert(tables.reminder).values(
      Array.from({ length: 105 }, (_, i) => ({
        organizationId: orgId,
        createdByUserId: userId,
        chatId: chat.id,
        visibility: "personal",
        executionMode: "turn",
        contextMode: "task",
        title: `hidden-once-${i}`,
        instruction: "Old one-off",
        kind: "once",
        localStart: before,
        timeZone: "UTC",
        status: "cancelled",
        nextRunAt: null,
        createdAt: newerHiddenCreated,
        updatedAt: before,
      })),
    );

    await withEnv(
      {
        WAKA_FLAG_UNIFIED_GOALS: orgId,
        WAKA_UNIFIED_GOALS_SINCE: `${orgId}=${since.toISOString()}`,
      },
      async () => {
        const res = await listRemindersForOrg(actor);
        assert.equal(res.items.some((item) => item.id === olderRecurring.id), true, "older visible task not crowded out by 105 hidden one-offs");
        assert.equal(res.hasMore, false);
      },
    );
  });
});
