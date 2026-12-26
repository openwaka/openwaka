import { db } from "@waka/db";

import { memberScope, type MemberAuth } from "./tool-support";

/**
 * The task of a scheduled run as it is now, for authority a person gave the task. Null once it is cancelled, or when the
 * run does not have the identity its task runs with. A completed one-off task still belongs to its claimed occurrence.
 */
export async function liveScheduledTask(auth: MemberAuth) {
  const scope = memberScope(auth);
  const { scheduledOccurrenceId: occurrenceId, scheduledReminderId: reminderId } = auth.current?.attributes ?? {};
  if (!scope || typeof occurrenceId !== "string" || typeof reminderId !== "string") return null;
  const occurrence = await db.query.reminderOccurrence.findFirst({
    where: { id: occurrenceId, reminderId, status: "executed" },
    columns: {},
    with: {
      reminder: {
        columns: {
          id: true, organizationId: true, createdByUserId: true, visibility: true, executionMode: true, status: true, kind: true,
          capMicros: true, aisaBudgetMicros: true,
        },
      },
    },
  });
  const task = occurrence?.reminder;
  if (!task || task.organizationId !== scope.orgId || task.executionMode !== "turn" || task.status === "cancelled") return null;
  const identityMatches = task.visibility === "personal" ? scope.userId !== null && task.createdByUserId === scope.userId
    : task.visibility === "org" && scope.userId === null;
  return identityMatches ? task : null;
}
