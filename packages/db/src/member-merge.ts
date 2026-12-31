import { and, desc, eq, gt, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";

import { ensureMainChat, jobPrefix, parseWebThreadId, WEB_HISTORY_LIMIT, webThreadId } from "./chat";
import type { Database } from "./client";
import { webConversationOf, WEB_STATE } from "./deletion";
import type { ObjectStore } from "./object-store";
import * as tables from "./schema";

const COPY_BATCH = 8;
const MCP_SERVER_NAME_MAX = 40;
const CUSTOM_API_NAME_MAX = 60;

function renamedForCollision(name: string, taken: ReadonlySet<string>, maxChars: number, caseInsensitive: boolean): string {
  const key = (value: string) => caseInsensitive ? value.toLowerCase() : value;
  const base = Array.from(name);
  for (let n = 2; ; n += 1) {
    const suffix = ` (${n})`;
    const suffixChars = Array.from(suffix);
    const prefix = base.slice(0, Math.max(1, maxChars - suffixChars.length)).join("").trimEnd();
    const candidate = `${prefix}${suffix}`;
    if (!taken.has(key(candidate))) return candidate;
  }
}

async function movePersonalCustomTools(tx: Database, organizationId: string, fromMemberId: string, toMemberId: string) {
  const existingMcp = await tx.select({ name: tables.mcpServer.name }).from(tables.mcpServer)
    .where(and(eq(tables.mcpServer.organizationId, organizationId), eq(tables.mcpServer.ownerMemberId, toMemberId)));
  const takenMcp = new Set(existingMcp.map((r) => r.name));
  const incomingMcp = await tx.select({ id: tables.mcpServer.id, name: tables.mcpServer.name }).from(tables.mcpServer)
    .where(and(eq(tables.mcpServer.organizationId, organizationId), eq(tables.mcpServer.ownerMemberId, fromMemberId)))
    .orderBy(tables.mcpServer.createdAt, tables.mcpServer.id);
  for (const row of incomingMcp) {
    const name = takenMcp.has(row.name) ? renamedForCollision(row.name, takenMcp, MCP_SERVER_NAME_MAX, false) : row.name;
    takenMcp.add(name);
    await tx.update(tables.mcpServer).set({ ownerMemberId: toMemberId, name }).where(eq(tables.mcpServer.id, row.id));
  }

  const existingApis = await tx.select({ name: tables.customApi.name }).from(tables.customApi)
    .where(and(eq(tables.customApi.organizationId, organizationId), eq(tables.customApi.ownerMemberId, toMemberId)));
  const takenApis = new Set(existingApis.map((r) => r.name.toLowerCase()));
  const incomingApis = await tx.select({ id: tables.customApi.id, name: tables.customApi.name }).from(tables.customApi)
    .where(and(eq(tables.customApi.organizationId, organizationId), eq(tables.customApi.ownerMemberId, fromMemberId)))
    .orderBy(tables.customApi.createdAt, tables.customApi.id);
  for (const row of incomingApis) {
    const lower = row.name.toLowerCase();
    const name = takenApis.has(lower) ? renamedForCollision(row.name, takenApis, CUSTOM_API_NAME_MAX, true) : row.name;
    takenApis.add(name.toLowerCase());
    await tx.update(tables.customApi).set({ ownerMemberId: toMemberId, name }).where(eq(tables.customApi.id, row.id));
  }
}

/** Team records that name a user and carry their own organizationId. member-merge.test.ts fails when a new one is missing. */
const AUTHORED = [
  [tables.chatParticipant, tables.chatParticipant.addedByUserId, "addedByUserId"],
  [tables.connection, tables.connection.connectedByUserId, "connectedByUserId"],
  [tables.connectionMemberAccess, tables.connectionMemberAccess.grantedByUserId, "grantedByUserId"],
  [tables.customApi, tables.customApi.createdByUserId, "createdByUserId"],
  [tables.doc, tables.doc.createdByUserId, "createdByUserId"],
  [tables.docMemberAccess, tables.docMemberAccess.grantedByUserId, "grantedByUserId"],
  [tables.eventHandler, tables.eventHandler.createdByUserId, "createdByUserId"],
  [tables.eventSource, tables.eventSource.createdByUserId, "createdByUserId"],
  [tables.mcpServer, tables.mcpServer.createdByUserId, "createdByUserId"],
  [tables.message, tables.message.createdByUserId, "createdByUserId"],
  [tables.reminder, tables.reminder.createdByUserId, "createdByUserId"],
  [tables.skillSubmission, tables.skillSubmission.createdByUserId, "createdByUserId"],
] as const satisfies readonly (readonly [PgTable & { organizationId: PgColumn }, PgColumn, string])[];

/**
 * Give everything one user owns in a team to another user who is the same person. The caller proves that, holds the team
 * lock, and copies the files first. A target who is not on the team takes over the membership itself, so whatever refers
 * to it stays valid. A target already on the team keeps their own membership and role.
 */
export async function mergeMember(
  tx: Database,
  input: { organizationId: string; from: { userId: string; memberId: string }; to: { userId: string; memberId?: string } },
): Promise<void> {
  const { organizationId, from, to } = input;
  for (const [table, column, field] of AUTHORED) {
    await tx.update(table as PgTable).set({ [field]: to.userId })
      .where(and(eq(table.organizationId, organizationId), eq(column, from.userId)));
  }
  const docs = tx.select({ id: tables.doc.id }).from(tables.doc).where(eq(tables.doc.organizationId, organizationId));
  await tx.update(tables.docVersion).set({ createdByUserId: to.userId })
    .where(and(eq(tables.docVersion.createdByUserId, from.userId), inArray(tables.docVersion.docId, docs)));
  const reminders = tx.select({ id: tables.reminder.id }).from(tables.reminder).where(eq(tables.reminder.organizationId, organizationId));
  await tx.update(tables.reminderOccurrence).set({ triggeredByUserId: to.userId })
    .where(and(eq(tables.reminderOccurrence.triggeredByUserId, from.userId), inArray(tables.reminderOccurrence.reminderId, reminders)));

  // A saved website sign-in refers to the membership by its user, so set it aside while that changes.
  const signIn = tables.browserSignIn;
  const signIns = await tx.delete(signIn).where(and(eq(signIn.organizationId, organizationId), eq(signIn.userId, from.userId))).returning();
  /** The target's own sign-in for a site stays. */
  const moveSignIns = async () => {
    if (signIns.length) await tx.insert(signIn).values(signIns.map(row => ({ ...row, userId: to.userId }))).onConflictDoNothing();
  };

  const member = tables.member;
  if (!to.memberId) {
    await tx.update(member).set({ userId: to.userId }).where(eq(member.id, from.memberId));
    await moveSignIns();
    return;
  }
  await moveSignIns();

  // Without a membership of the target, these follow the one it takes over.
  const items = tables.activityItem;
  await tx.update(items).set({ userId: to.userId }).where(and(eq(items.organizationId, organizationId), eq(items.userId, from.userId)));
  await tx.update(tables.connection).set({ ownerMemberId: to.memberId }).where(eq(tables.connection.ownerMemberId, from.memberId));
  await movePersonalCustomTools(tx, organizationId, from.memberId, to.memberId);
  const consent = tables.reminderToolConsent;
  await tx.update(consent).set({ approvedByUserId: to.userId })
    .where(and(eq(consent.organizationId, organizationId), eq(consent.approvedByUserId, from.userId)));
  await tx.update(tables.docVersionSource).set({ memberId: to.memberId }).where(eq(tables.docVersionSource.memberId, from.memberId));
  await tx.update(tables.eventSource).set({ ownerMemberId: to.memberId }).where(eq(tables.eventSource.ownerMemberId, from.memberId));
  // Skip accounts already shared with the target. Their old rows go with the old membership.
  const access = tables.connectionMemberAccess;
  const shared = tx.select({ id: access.connectionId }).from(access).where(eq(access.memberId, to.memberId));
  await tx.update(access).set({ memberId: to.memberId })
    .where(and(eq(access.memberId, from.memberId), notInArray(access.connectionId, shared)));
  // Nobody shares an account with themselves.
  await tx.execute(sql`
    DELETE FROM connection_member_access a USING connection c
    WHERE c.id = a."connectionId" AND a."memberId" = ${to.memberId} AND c."ownerMemberId" = a."memberId"
  `);

  const readers = tables.docMemberAccess;
  const readable = tx.select({ id: readers.docId }).from(readers).where(eq(readers.memberId, to.memberId));
  await tx.update(readers).set({ memberId: to.memberId })
    .where(and(eq(readers.memberId, from.memberId), notInArray(readers.docId, readable)));
  // A Doc's creator always has access and is never listed as a reader.
  const own = tx.select({ id: tables.doc.id }).from(tables.doc)
    .where(and(eq(tables.doc.organizationId, organizationId), eq(tables.doc.createdByUserId, to.userId)));
  await tx.delete(readers).where(and(eq(readers.memberId, to.memberId), inArray(readers.docId, own)));

  const people = tables.chatParticipant;
  const joined = tx.select({ id: people.chatId }).from(people).where(eq(people.memberId, to.memberId));
  await tx.update(people).set({ memberId: to.memberId })
    .where(and(eq(people.memberId, from.memberId), notInArray(people.chatId, joined)));

  // Private chats name their member. Tasks and handlers follow when the target already has the same conversation.
  const chat = tables.chat;
  const chats = await tx.select().from(chat).where(and(eq(chat.organizationId, organizationId), eq(chat.threadRootId, from.memberId)));
  for (const row of chats) {
    // The main chat, a goal's or a job's.
    const channelId = parseWebThreadId(row.channelId)?.memberId === from.memberId ? webThreadId(to.memberId, row.channelId.split(":")[2]) : row.channelId;
    const existing = await tx.query.chat.findFirst({
      where: { organizationId, platform: row.platform, channelId, threadRootId: to.memberId }, columns: { id: true },
    });
    if (existing) {
      await tx.update(tables.reminder).set({ chatId: existing.id }).where(eq(tables.reminder.chatId, row.id));
      await tx.update(tables.eventHandler).set({ targetChatId: existing.id }).where(eq(tables.eventHandler.targetChatId, row.id));
    } else {
      await tx.update(chat).set({ channelId, threadRootId: to.memberId }).where(eq(chat.id, row.id));
    }
  }
  await moveConversations(tx, from.memberId, to.memberId);
  await ensureMainChat(organizationId, from.memberId, tx);
  const ownedChats = tx.select({ id: chat.id }).from(chat).where(and(eq(chat.organizationId, organizationId), eq(chat.threadRootId, to.memberId)));
  await tx.delete(people).where(and(eq(people.memberId, to.memberId), inArray(people.chatId, ownedChats)));
  await tx.delete(member).where(eq(member.id, from.memberId));
}

/**
 * What `chat_state_*` holds of the member's web conversations, which nobody can open once the membership is gone. Both may have
 * asked about the same team task: the target's own conversation stays. Their main chats become one.
 */
async function moveConversations(tx: Database, from: string, to: string) {
  const [old, next] = [webThreadId(from, ""), webThreadId(to, "")];
  // One sequence numbers the messages of all chats, so the two histories read in the order they were written.
  const lists = tables.chatStateLists, history = (memberId: string) => "msg-history:" + webThreadId(memberId);
  await tx.update(lists).set({ listKey: history(to) }).where(and(eq(lists.keyPrefix, "web"), eq(lists.listKey, history(from))));
  for (const { table, key } of WEB_STATE) {
    const moved = sql`replace(${key}, ${old}, ${next})`, chosen = sql`key_prefix = 'web' AND ${webConversationOf(key, from)} IS NOT NULL`;
    await tx.execute(sql`UPDATE ${table} SET ${key} = ${moved} WHERE ${chosen} AND ${moved} NOT IN (SELECT ${key} FROM ${table} WHERE key_prefix = 'web')`);
    await tx.execute(sql`DELETE FROM ${table} WHERE ${chosen}`);
  }
  const cache = tables.chatStateCache;
  const kept = tx.select({ id: cache.cacheKey }).from(cache).where(eq(cache.keyPrefix, jobPrefix(to)));
  await tx.update(cache).set({ keyPrefix: jobPrefix(to) }).where(and(eq(cache.keyPrefix, jobPrefix(from)), notInArray(cache.cacheKey, kept)));
  await tx.delete(cache).where(eq(cache.keyPrefix, jobPrefix(from)));
  // Together the main chats can exceed the limit. Expired messages take no place and are deleted too: nobody can read them, and
  // they would only wait for the next message in any chat. A message saved between this and the commit comes on top of the limit,
  // until the next one is saved. That is accepted: it is the person's own message, and a lock on every message is not worth it.
  const joined = and(eq(lists.keyPrefix, "web"), eq(lists.listKey, history(to)));
  const newest = tx.select({ seq: lists.seq }).from(lists).where(and(joined, or(isNull(lists.expiresAt), gt(lists.expiresAt, sql`now()`))))
    .orderBy(desc(lists.seq)).limit(WEB_HISTORY_LIMIT);
  await tx.delete(lists).where(and(joined, notInArray(lists.seq, newest)));
}

/**
 * Copy one user's personal files in a team to another user's. A different file already at the target path stays, and the
 * incoming one goes under `folder`. Safe to repeat. Returns a cleanup for after the merge has committed, which
 * leaves any file written in the meantime.
 */
export async function copyMemberFiles(objects: ObjectStore, organizationId: string, fromUserId: string, toUserId: string, folder: "from-slack" | "from-teams"): Promise<() => Promise<void>> {
  const source = `${organizationId}/member/${fromUserId}/`;
  const target = `${organizationId}/member/${toUserId}/`;
  const files: { key: string; etag: string }[] = [];
  for await (const { key, etag } of objects.list(source)) files.push({ key, etag });
  async function inBatches(work: (file: { key: string; etag: string }) => Promise<void>) {
    for (let start = 0; start < files.length; start += COPY_BATCH) await Promise.all(files.slice(start, start + COPY_BATCH).map(work));
  }
  await inBatches(async ({ key, etag }) => {
    let path = target + key.slice(source.length);
    for (let taken = await objects.head(path); taken; taken = await objects.head(path)) {
      if (taken.etag === etag) return;
      path = `${target}${folder}/${path.slice(target.length)}`;
    }
    const copied = await objects.copy(key, path, { ifSourceMatch: etag });
    if (copied.status !== "copied") throw new Error("Could not copy a personal file");
  });
  return () => inBatches(async ({ key, etag }) => {
    if ((await objects.head(key))?.etag === etag) await objects.delete(key);
  });
}
