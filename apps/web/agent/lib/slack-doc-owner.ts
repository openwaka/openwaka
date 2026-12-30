import { db, DocError, tables, teamDocPublisher, type Database } from "@waka/db";
import { createHash } from "node:crypto";
import { slackThreadTarget } from "./slack-auth";
import type { MemberAuth } from "./tool-support";

const digest = (...fields: string[]) => createHash("sha256").update(JSON.stringify(fields)).digest("hex");

function sender(auth: MemberAuth, orgId: string) {
  const attrs = auth.current?.attributes;
  if (!attrs || typeof attrs.slackTeamId !== "string" || !attrs.slackTeamId) return;
  const address = attrs.scheduledOccurrenceId ? attrs.threadId : attrs.slackThreadId;
  if (typeof address !== "string") return;
  const { channelId } = slackThreadTarget(address);
  const channel = digest(orgId, attrs.slackTeamId, channelId);
  const owner = !attrs.scheduledOccurrenceId && attrs.slackExternalSender === "true" &&
    typeof attrs.slackUserId === "string" && attrs.slackUserId ? digest(channel, attrs.slackUserId) : null;
  return { channel, owner };
}

type Task = Pick<typeof tables.reminder.$inferSelect, "id" | "title" | "instruction" | "organizationId">;

// An installation task can be edited by someone else in the channel. A changed instruction or
// destination must not inherit Doc access from the original request.
const taskKey = (task: Task, channel: string) => ({
  keyPrefix: "openwaka:slack-doc-task:" + task.organizationId,
  cacheKey: digest(task.id, channel, task.title, task.instruction),
});

export async function rememberSlackDocOwner(tx: Database, auth: MemberAuth, task: Task) {
  const guest = sender(auth, task.organizationId);
  if (!guest?.owner) return;
  await tx.insert(tables.chatStateCache).values({
    ...taskKey(task, guest.channel), value: guest.owner, expiresAt: new Date(Date.now() + 180 * 86_400_000),
  });
}

/** Called after the ordinary membership and audience checks, including on delivery. */
async function ownerForRequest(auth: MemberAuth, organizationId: string) {
  const guest = sender(auth, organizationId);
  const attrs = auth.current?.attributes;
  if (!guest || !attrs) return null;
  if (!attrs.scheduledOccurrenceId) return guest.owner;
  if (typeof attrs.scheduledReminderId !== "string" || typeof attrs.scheduledTurnId !== "string" ||
      typeof attrs.scheduledOccurrenceId !== "string" || typeof attrs.scheduledChatId !== "string") return null;
  const occurrence = await db.query.reminderOccurrence.findFirst({
    where: { id: attrs.scheduledOccurrenceId, messageId: attrs.scheduledTurnId, status: "executed",
      reminder: { id: attrs.scheduledReminderId, organizationId, chatId: attrs.scheduledChatId,
        visibility: "org", executionMode: "turn", createdByUserId: { isNull: true } } },
    columns: { id: true }, with: { reminder: { columns: { id: true, organizationId: true, title: true, instruction: true } } },
  });
  if (!occurrence?.reminder) return null;
  const record = await db.query.chatStateCache.findFirst({
    where: { ...taskKey(occurrence.reminder, guest.channel), expiresAt: { gt: new Date() } }, columns: { value: true },
  });
  return record?.value ?? null;
}

export async function slackGuestPublisher(auth: MemberAuth, organizationId: string, creating = false) {
  const owner = await ownerForRequest(auth, organizationId);
  if (!owner && !creating) throw new DocError("not_found");
  return teamDocPublisher(organizationId, undefined, owner);
}
