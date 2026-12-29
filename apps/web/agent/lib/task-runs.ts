import { db, recentRunOutcomes, recordRunAudience, type RunAudience } from "@waka/db";
import type { MemoryRecallMessage, MemoryTurnStartedContext } from "eve/memory";

import { recentRunsText } from "./scheduled-run";

/**
 * Recent run outcomes for a task-mode run, recalled with its task memory. The task slot's scope is the run's own
 * authorization, resolved once for this turn (memory-scope.ts): organization, task, visibility, platform, audience type
 * and destination chat. Record that audience on this run's trigger, then show only earlier runs recorded with the same
 * audience. A failure here never fails the turn: the run continues without the list.
 */
export async function taskRunRecall(ctx: MemoryTurnStartedContext): Promise<MemoryRecallMessage[]> {
  const scope = ctx.memory.scope.value;
  if (ctx.session.auth.current?.attributes.eventRunId !== undefined) return [];
  const occurrenceId = ctx.session.auth.current?.attributes.scheduledOccurrenceId;
  if (!Array.isArray(scope) || scope.length !== 6 || typeof occurrenceId !== "string") return [];
  const [orgId, reminderId, visibility, platform, audience, chatId] = scope as string[];
  if (visibility !== "personal" && visibility !== "org") return [];
  try {
    const occurrence = await db.query.reminderOccurrence.findFirst({
      where: { id: occurrenceId, reminderId, status: "executed" },
      columns: { messageId: true },
      with: { reminder: { columns: { organizationId: true, timeZone: true } } },
    });
    if (!occurrence?.messageId || occurrence.reminder.organizationId !== orgId) return [];
    const run: RunAudience = { visibility, platform, audience, chatId };
    await recordRunAudience(occurrence.messageId, orgId, run);
    const runs = await recentRunOutcomes(reminderId, occurrenceId, run);
    return [{ id: "task-recent-runs", content: recentRunsText(runs, occurrence.reminder.timeZone) }];
  } catch {
    console.warn("Could not load recent scheduled runs", { occurrenceId });
    return [];
  }
}
