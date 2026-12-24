import { db, refusedResultOf, resolveScheduledTarget } from "@waka/db";

/** A normal delivery is bound to its turn. A saved result follows the current task without moving the original turn. */
export async function scheduledRecipient(orgId: string, id: string, status?: "unknown" | "failed") {
  const segment = await db.query.message.findFirst({
    where: { id, organizationId: orgId, role: "assistant", ...(status && { status }) },
    columns: { turnId: true, chatId: true, status: true, parts: true },
    with: {
      turn: { columns: { createdByUserId: true, parts: true } },
      chat: { columns: { platform: true, channelId: true, threadRootId: true } },
    },
  });
  if (!segment || !refusedResultOf(segment.parts)) return segment;
  const run = await db.query.reminderOccurrence.findFirst({
    where: { messageId: segment.turnId, status: "executed" },
    columns: { id: true }, with: { reminder: { columns: {
      organizationId: true, createdByUserId: true, status: true, chatId: true, executionMode: true, visibility: true,
    } } },
  });
  const task = run?.reminder;
  if (!task || task.status === "cancelled" || task.organizationId !== orgId || task.createdByUserId !== segment.turn.createdByUserId) return;
  const resolved = await resolveScheduledTarget(task);
  if (!resolved.ok) return;
  if (resolved.target.chatRowId === segment.chatId) return segment;
  const chat = await db.query.chat.findFirst({
    where: { id: resolved.target.chatRowId, organizationId: orgId },
    columns: { platform: true, channelId: true, threadRootId: true },
  });
  if (chat) return { ...segment, chatId: resolved.target.chatRowId, chat };
}
