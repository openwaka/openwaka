import * as tables from "./schema";
import { db, requireRow, type Database } from "./client";
import { eq } from "drizzle-orm";



/** whatsapp: a WhatsApp conversation; web: a member's console chat (apps/web/agent/channels/web.ts). */
export type ChatPlatform = "whatsapp" | "web" | "telegram" | "slack" | "imessage" | "teams";
export type ChatType = "p2p" | "group";

/** The member's own web chat, scoped to that user's membership in a team, or the conversation about one of their jobs. */
export function webThreadId(memberId: string, jobId = "chat") {
  return `web:${memberId}:${jobId}`;
}

/** A job is something a member gave Waka to do. The ID of a scheduled task names a job too. */
export function isJobId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9]{20,40}$/.test(value);
}

/** The member and the job of a job's conversation. Null for a member's own web chat and for anything else. */
export function jobOfThread(threadId: unknown): { memberId: string; jobId: string } | null {
  const [platform, memberId, jobId, ...rest] = typeof threadId === "string" ? threadId.split(":") : [];
  return platform === "web" && memberId && isJobId(jobId) && !rest.length ? { memberId, jobId } : null;
}

/** Whether a thread is one of this member's web conversations: their own chat, or one about a job. */
export function isWebThreadOf(memberId: string, threadId: unknown): threadId is string {
  return threadId === webThreadId(memberId) || jobOfThread(threadId)?.memberId === memberId;
}

/** `chat_state_cache` prefix of a member's job records (apps/web/lib/jobs.ts). The key is the job's ID. */
export function jobPrefix(memberId: string) {
  return `web-job:${memberId}`;
}

/** `chat_state_cache` prefix of the sessions behind a member's private chats with Waka in other chat apps. */
export function privateChatPrefix(memberId: string) {
  return `private-chat:${memberId}`;
}

/** Web channelId of the team chat that holds charge rows whose own conversation no longer exists. */
export const UNATTRIBUTED_CHARGE_CHANNEL = "billing:unattributed";

/** Id prefix of the content-free anchor and charge rows that record turn charges. */
export const CHARGE_ROW_ID_PREFIX = "eve-";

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
