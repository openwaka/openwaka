import { db, readParts, scheduledTriggerOf } from "@waka/db";

import { isResumeRunsEnabled } from "../../lib/feature-flags";
import { saveStoppedRun } from "../../lib/stopped-runs";
import { stepsOf } from "./run-steps";

/**
 * Keep what a stopped run did so its creator can continue it. `error` is null for a run that ended normally; it is kept
 * only if it reported unfinished work. True when the run can be continued. Goals, memory upkeep and event handlers have
 * their own way to go on.
 */
export async function keepStoppedRun(segmentId: string, error: string | null): Promise<boolean> {
  try {
    const segment = await db.query.message.findFirst({
      where: { id: segmentId, role: "assistant" }, columns: { error: true },
      with: { turn: { columns: { parts: true }, with: { occurrence: { columns: { id: true }, with: {
        reminder: { columns: { organizationId: true, createdByUserId: true, capMicros: true } },
      } } } } },
    });
    const occurrence = segment?.turn.occurrence;
    const trigger = segment && scheduledTriggerOf(readParts(segment.turn.parts));
    if (!occurrence || !trigger || trigger.executionMode === "memory" || occurrence.reminder.capMicros != null) return false;
    const unfinished = trigger.taskOutcome === "partial" || trigger.taskOutcome === "blocked" ? trigger.taskOutcome : null;
    const reason = error ? segment.error ?? error : unfinished && trigger.approvalRefused ? "approval_required" : unfinished;
    const { organizationId: orgId, createdByUserId: userId } = occurrence.reminder;
    if (!reason || !userId || !await isResumeRunsEnabled(orgId)) return false;
    const run = stepsOf(segmentId);
    await saveStoppedRun({ orgId, userId }, occurrence.id, {
      reason, waitingFor: run?.waitingFor, dropped: run?.dropped ?? 0,
      steps: run && run.steps.map(({ name, input, outcome }) => ({ name, input, outcome })),
    });
    return true;
  } catch {
    console.warn("Could not keep a stopped scheduled run", { segmentId });
    return false;
  }
}
