import { createHash } from "node:crypto";
import * as tables from "./schema";
import { db, requireRow, type Database } from "./client";
import { eq } from "drizzle-orm";



/** whatsapp: a WhatsApp conversation; web: a member's console chat (apps/web/agent/channels/web.ts). */
export type ChatPlatform = "whatsapp" | "web" | "telegram" | "slack" | "imessage" | "email" | "teams";
export type ChatType = "p2p" | "group";

/** The member's main web chat, scoped to that user's membership in a team, or the conversation about one of their jobs. */
export function webThreadId(memberId: string, jobId = "chat") {
  return `web:${memberId}:${jobId}`;
}

/** How many messages a web conversation keeps. Saving one drops the oldest above this, and so does joining two main chats. */
export const WEB_HISTORY_LIMIT = 500;

/** What a job's ID looks like, in PostgreSQL too. */
export const JOB_ID = "^[a-z0-9]{20,40}$";

/** A job is something a member gave Waka to do. The ID of a scheduled task names a job too. */
export function isJobId(value: unknown): value is string {
  return typeof value === "string" && new RegExp(JOB_ID).test(value);
}

/** The member and the job of a job's conversation. Null for every other thread. */
export function jobOfThread(threadId: unknown): { memberId: string; jobId: string } | null {
  const web = parseWebThreadId(threadId);
  return web?.jobId ? { memberId: web.memberId, jobId: web.jobId } : null;
}

/** `chat_state_cache` prefix of a member's job records (apps/web/lib/jobs.ts). The key is the job's ID. */
export function jobPrefix(memberId: string) {
  return `web-job:${memberId}`;
}

/** `chat_state_cache` prefix of the sessions behind a member's private chats with Waka in other chat apps. */
export function privateChatPrefix(memberId: string) {
  return `private-chat:${memberId}`;
}

// A job can have the same ID as a reminder. Never use that job as its private discussion.
const taskDiscussion = /^discuss-([A-Za-z0-9_-]{1,64})$/;

const goalConversation = /^goal-[A-Za-z0-9_-]{24,64}$/;

/** The adapter supplies a fresh, arbitrary ID for ordinary web chats. */
export function webConversationThreadId(memberId: string, conversation: unknown) {
  return webThreadId(memberId, isJobId(conversation) || (typeof conversation === "string" && (goalConversation.test(conversation) || taskDiscussion.test(conversation))) ? conversation : undefined);
}

/** Whose web conversation this is. `conversation` names a goal's, `jobId` a job's, and `taskId` a private task discussion. All are absent or null in the main chat. */
export function parseWebThreadId(threadId: unknown) {
  const match = typeof threadId === "string" && /^web:([^:]+):([^:]+)$/.exec(threadId);
  if (!match || webConversationThreadId(match[1], match[2]) !== threadId) return null;
  const [, memberId, id] = match;
  const taskId = taskDiscussion.exec(id)?.[1];
  return { memberId, ...(taskId && { taskId }), conversation: goalConversation.test(id) ? id : null, ...(isJobId(id) && { jobId: id }) };
}

/** Web channelId of the team chat that holds charge rows whose own conversation no longer exists. */
export const UNATTRIBUTED_CHARGE_CHANNEL = "billing:unattributed";

/** Web channelId of the team chat that holds model charges for periodic scheduled-task summary recommendations. */
export const TASK_SUMMARY_CHARGE_CHANNEL = "billing:task-summary";

/** Id prefix of the content-free anchor and charge rows that record turn charges. */
export const CHARGE_ROW_ID_PREFIX = "eve-";

/** The ID of the charge row of a job that settles after its turn, or with `aisa-job-anchor` of the anchor it gets once that turn is gone. */
export const asyncChargeId = (organizationId: string, jobId: string, kind: "aisa-job" | "aisa-job-anchor" = "aisa-job") =>
  CHARGE_ROW_ID_PREFIX + createHash("sha256").update(JSON.stringify([organizationId, kind, jobId])).digest("hex");

/**
 * Find or create the chat for an inbound message or a due reminder.
 * Store the Chat SDK adapter's channelIdFromThreadId result as an opaque channelId.
 * threadRootId identifies the member or the installation for team-owned Slack Connect tasks and shared Teams rooms.
 * Use the latest inbound message's chatType.
 */
export async function ensureChat(input: {
  organizationId: string;
  platform: ChatPlatform;
  channelId: string;
  threadRootId?: string;
  chatType: ChatType;
}, database: Database = db) {
  const threadRootId = input.threadRootId ?? "";
  const key = {
      organizationId: input.organizationId,
      platform: input.platform,
      channelId: input.channelId,
      threadRootId,
  };
  const existing = await database.query.chat.findFirst({ where: key }).then((row) => row ?? null);
  if (existing) {
    if (existing.chatType === input.chatType) return existing;
    return database.update(tables.chat).set({ chatType: input.chatType }).where(eq(tables.chat.id, existing.id)).returning().then(([row]) => requireRow(row));
  }
  // A concurrent first message may have created the chat. A unique violation would abort a caller's transaction.
  const [created] = await database.insert(tables.chat).values({ ...input, threadRootId }).onConflictDoNothing().returning();
  return created ?? database.query.chat.findFirst({ where: key }).then(requireRow);
}

/**
 * The row of the member's main web chat, which its first charge or task otherwise creates. Whatever ends a membership calls
 * this: history and memory that stay carry only its ID, and deleting the team finds that ID through this row.
 */
export function ensureMainChat(organizationId: string, memberId: string, database: Database) {
  return ensureChat({ organizationId, platform: "web", channelId: webThreadId(memberId), threadRootId: memberId, chatType: "p2p" }, database);
}
