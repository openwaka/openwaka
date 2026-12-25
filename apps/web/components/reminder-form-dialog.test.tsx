import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { reminderFormSubmissionMeta, shouldShowReminderTargetSelector } from "@/components/reminder-form-dialog";
import { formatBudgetInput, parseBudgetInput } from "@/lib/reminder-budget";
import type { ReminderItem } from "@/lib/state";

function sampleReminder(overrides: Partial<ReminderItem> = {}): ReminderItem {
  return {
    id: "rem_1",
    title: "Daily check",
    instruction: "Check updates.",
    schedule: { kind: "weekly", time: "09:00", weekdays: [1, 2, 3, 4, 5, 6, 7] },
    timeZone: "Asia/Shanghai",
    channel: "web",
    chatId: "chat_1",
    chatType: "p2p",
    visibility: "personal",
    contextMode: "conversation",
    aisaBudgetMicros: null,
    createdBy: { id: "user_1", name: "Ada", image: null },
    mine: true,
    canManage: true,
    runCount: 0,
    status: "active",
    nextRunAt: "2026-12-11T01:00:00.000Z",
    createdAt: "2026-12-10T01:00:00.000Z",
    weeklyFrom: null,
    simulationHistory: [],
    ...overrides,
  };
}

describe("ReminderFormDialog helpers", () => {
  it("shows the target selector only for create and duplicate when at least two channels are available", () => {
    const item = sampleReminder();
    assert.equal(shouldShowReminderTargetSelector({ kind: "create" }, ["web"]), false);
    assert.equal(shouldShowReminderTargetSelector({ kind: "duplicate", item }, ["web"]), false);
    assert.equal(shouldShowReminderTargetSelector({ kind: "create" }, ["web", "whatsapp"]), true);
    assert.equal(shouldShowReminderTargetSelector({ kind: "duplicate", item }, ["web", "whatsapp"]), true);
    assert.equal(shouldShowReminderTargetSelector({ kind: "edit", item }, ["web"]), false);
    assert.equal(shouldShowReminderTargetSelector({ kind: "edit", item }, ["web", "whatsapp"]), false);
  });

  it("saves console create and duplicate as personal task-mode reminders, and preserves existing metadata on edit", () => {
    const chatConversationTask = sampleReminder({
      channel: "slack",
      chatId: "chat_slack_1",
      chatType: "p2p",
      visibility: "personal",
      contextMode: "conversation",
    });
    const teamTask = sampleReminder({
      channel: "whatsapp",
      chatId: "chat_wa_group",
      chatType: "group",
      visibility: "org",
      contextMode: "task",
    });

    assert.deepEqual(reminderFormSubmissionMeta({ kind: "create" }), {
      chatId: null,
      visibility: "personal",
      contextMode: "task",
    });
    assert.deepEqual(reminderFormSubmissionMeta({ kind: "duplicate", item: chatConversationTask }), {
      chatId: null,
      visibility: "personal",
      contextMode: "task",
    });
    assert.deepEqual(reminderFormSubmissionMeta({ kind: "duplicate", item: teamTask }), {
      chatId: null,
      visibility: "personal",
      contextMode: "task",
    });
    assert.deepEqual(reminderFormSubmissionMeta({ kind: "edit", item: chatConversationTask }), {
      chatId: "chat_slack_1",
      visibility: "personal",
      contextMode: "conversation",
    });
    assert.deepEqual(reminderFormSubmissionMeta({ kind: "edit", item: teamTask }), {
      chatId: "chat_wa_group",
      visibility: "org",
      contextMode: "task",
    });
  });
});

describe("scheduled task budget precision", () => {
  it("round-trips the full micro-dollar range without changing the authorized amount", () => {
    for (const amount of [null, 0, 1, 49, 50, 120000, 123456, 1000001, Number.MAX_SAFE_INTEGER]) {
      assert.deepEqual(parseBudgetInput(formatBudgetInput(amount)), { ok: true, micros: amount });
    }
    assert.equal(formatBudgetInput(49), "0.000049");
    assert.equal(formatBudgetInput(120000), "0.12");
    assert.equal(formatBudgetInput(0), "0.00");
    for (const input of ["0.0000001", "-1", "1e2", "9007199254.740992"]) {
      assert.deepEqual(parseBudgetInput(input), { ok: false });
    }
  });
});
