import { isDeepStrictEqual } from "node:util";

import { cancelReminder, editReminder, effectiveContextMode, scheduleFromColumns, tables } from "@waka/db";
import { assertLockedReminderUpdateAllowed, type ReminderActor } from "@waka/db/reminder-management";
import { captureProductEvent } from "./analytics/product-server";
import { captureQuiet, closeQuestion } from "./quiet-tasks";
import { clearFailureNoticeState, clearKeepSnooze } from "./task-summaries";
import { endsConsents } from "../agent/lib/scheduled-consent";
import { clearTaskConsents, readTaskConsents, type TaskConsent } from "../agent/lib/scheduled-consent-store";

type Row = typeof tables.reminder.$inferSelect;
type Actor = { organizationId: string; userId: string | null };
type Source = "web" | "agent";

function frequency(row: Row) {
  if (row.kind === "once") return "once";
  if (row.kind === "interval" && row.everyMinutes !== null && row.everyMinutes < 1440) return "multiple_per_day";
  if ((row.kind === "interval" && row.everyMinutes === 1440) || (row.kind === "weekly" && row.weekdays?.length === 7)) return "daily";
  return "less_than_daily";
}

export function captureReminderCreated(row: Row, channel: string | undefined, source: Source, entryPoint: "chat" | "form" | "duplicate" | "setup" | "start" | "tools_page" | "api", approvedActions = 0) {
  captureProductEvent("waka_scheduled_task_created", {
    userId: row.createdByUserId, orgId: row.organizationId, source, key: row.id, at: row.createdAt,
  }, {
    channel, schedule_kind: row.kind, frequency_band: frequency(row), visibility: row.visibility,
    context_mode: effectiveContextMode(row), entry_point: entryPoint,
    budget_mode: row.aisaBudgetMicros === null ? "default" : row.aisaBudgetMicros === 0 ? "zero" : "capped",
    approved_action_count: approvedActions,
  });
}

export async function editTrackedReminder(
  actor: Actor, source: Source, channel: string | undefined, ...[id, patch, now, guard, automaticPause]: Parameters<typeof editReminder>
) {
  let before: Row | undefined;
  let approvals: [before: TaskConsent[], after: TaskConsent[]] = [[], []];
  const after = await editReminder(id, patch, now, async (locked, tx) => {
    before = locked;
    // Every edit passes here, from chat and the console alike. A chat edit then saves what its own card showed.
    const held = await readTaskConsents(id, tx);
    if (held.length && endsConsents(locked, patch, held.map(consent => consent.approvedByUserId), actor.userId)) await clearTaskConsents(id, tx);
    await guard?.(locked, tx);
    approvals = [held, await readTaskConsents(id, tx)];
  }, automaticPause);
  if (!before || !after) return after;
  const changes = [];
  if (before.title !== after.title || before.instruction !== after.instruction) changes.push("content");
  if (JSON.stringify(scheduleFromColumns(before)) !== JSON.stringify(scheduleFromColumns(after))) changes.push("timing");
  if (before.visibility !== after.visibility || before.chatId !== after.chatId || effectiveContextMode(before) !== effectiveContextMode(after)) changes.push("audience");
  if (before.aisaBudgetMicros !== after.aisaBudgetMicros) changes.push("budget");
  if (before.status !== after.status) changes.push("status");
  if (!isDeepStrictEqual(...approvals)) changes.push("approvals");
  // A question that stays open here still ends at the next slot, which sees that the task was changed.
  if (await closeQuestion(id, now ?? new Date()).catch(() => false)) {
    captureQuiet(after, channel, patch.status === "paused" ? "paused" : "kept", changes.some(change => change !== "status") ? "edit" : source === "web" ? "console" : "chat");
  }
  if (changes.length) {
    await clearFailureNoticeState(id).catch(() => {});
    if (changes.some((change) => change !== "status") || (before.status === "paused" && patch.status === "active")) {
      await clearKeepSnooze(id).catch(() => {});
    }
    const action = before.status !== after.status && patch.status === "paused" ? "pause"
      : before.status === "paused" && patch.status === "active" ? "resume" : "update";
    captureProductEvent("waka_scheduled_task_changed", { userId: actor.userId, orgId: actor.organizationId, source, at: after.updatedAt }, {
      action, change_group: changes.length === 1 ? changes[0] : "multiple", frequency_band: frequency(after), approved_action_count: approvals[1].length,
      channel: after.chatId === null ? "whatsapp" : channel,
    });
  }
  return after;
}

export function cancelTrackedReminder(actor: ReminderActor, source: Source, channel: string | undefined, id: string, visibility: string,
  reply?: { version: string; sourceId: string }) {
  return cancelReminder(id, visibility, (row) => {
    captureProductEvent("waka_scheduled_task_changed", {
      userId: actor.userId, orgId: actor.organizationId, source, key: row.id + ":cancel", at: row.updatedAt,
    }, { action: "cancel", change_group: "status", frequency_band: frequency(row), channel });
  }, async (locked, tx) => {
    if (reply && (locked.status !== "active" || String(locked.scheduleVersion) !== reply.version ||
        !await tx.query.eventHandler.findFirst({ where: { organizationId: actor.organizationId, reminderId: id, sourceId: reply.sourceId,
          status: "active", instruction: locked.instruction }, columns: { id: true } }))) {
      throw new Error("This check no longer owns the reminder. Use no_reply.");
    }
    await assertLockedReminderUpdateAllowed(tx, actor, locked);
    await clearTaskConsents(id, tx);
  });
}
