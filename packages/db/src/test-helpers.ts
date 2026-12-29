import type { TestContext } from "node:test";
import type { PoolClient } from "pg";
import * as tables from "./schema";
import { inArray, sql } from "drizzle-orm";
// Test-only helpers. Do not export from index.ts.
import { randomUUID } from "node:crypto";

import { ensureChat, isJobId, jobPrefix, webThreadId, type ChatPlatform, type ChatType } from "./chat";
import { db } from "./client";

/** Create a real organization for the business tables that reference it. */
export async function makeTestOrg(id = `org_${randomUUID()}`): Promise<string> {
  await db.insert(tables.organization).values({ id, name: "test", slug: `t-${id}` }).onConflictDoNothing();
  return id;
}

export async function makeTestSession(input: {
  organizationId?: string;
  platform?: ChatPlatform;
  channelId?: string;
  chatType?: ChatType;
} = {}) {
  const organizationId = await makeTestOrg(input.organizationId);
  return ensureChat({
    organizationId,
    platform: input.platform ?? "whatsapp",
    channelId: input.channelId ?? `whatsapp:test:${randomUUID()}`,
    chatType: input.chatType ?? "p2p",
  });
}

/** Deleting a team cascades to its chats, files and chat tasks. */
export async function dropTestOrgs(ids: Iterable<string>): Promise<void> {
  const list = [...new Set(ids)];
  if (list.length) await db.delete(tables.organization).where(inArray(tables.organization.id, list));
}

/** Create a real user for the business tables that reference it. */
export async function makeTestUser(id = `user_${randomUUID()}`): Promise<string> {
  await db.insert(tables.user).values({ id, name: "test", email: `${id}@test.waka.invalid` }).onConflictDoNothing();
  return id;
}

/** Add a user to the team. Rows such as a WhatsApp binding reference the member row. */
export async function makeTestMember(organizationId: string, userId: string): Promise<void> {
  await db.insert(tables.member).values({ id: `m-${organizationId}-${userId}`, organizationId, userId, role: "member" }).onConflictDoNothing();
}

/** Fill every place that knows a web conversation: the member's own chat, or with `about` the one about that job or goal. `text` tells two apart. */
export async function seedWebConversation(organizationId: string, memberId: string, about?: string, text = "hello") {
  const threadId = webThreadId(memberId, about), expiresAt = new Date(Date.now() + 3_600_000), keyPrefix = "web", id = randomUUID();
  const chat = await ensureChat({ organizationId, platform: "web", channelId: threadId, threadRootId: memberId, chatType: "p2p" });
  await db.insert(tables.message).values({ id, turnId: id, organizationId, chatId: chat.id, role: "user", parts: [] });
  await db.insert(tables.chatStateCache).values([
    ...["active:" + threadId, `next-step:${threadId}`, `uploads:m1:${threadId}`, `answered:i1:${threadId}`, `sign-in-settled:m1:${threadId}`, `receipt:${threadId}:m1`]
      .map((cacheKey) => ({ keyPrefix, cacheKey, value: JSON.stringify(text) })),
    ...(isJobId(about) ? [{ keyPrefix: jobPrefix(memberId), cacheKey: about, value: JSON.stringify({ title: text }) }] : []),
  ]);
  await db.insert(tables.chatStateLists).values({ keyPrefix, listKey: "msg-history:" + threadId, value: text, expiresAt });
  await db.insert(tables.chatStateLocks).values({ keyPrefix, threadId, token: text, expiresAt });
  await db.insert(tables.chatStateQueues).values({ keyPrefix, threadId, value: text, expiresAt });
  await db.insert(tables.chatStateSubscriptions).values({ keyPrefix, threadId });
  return chat;
}

/** Where a web conversation still is, with what it says there. */
export async function webConversation(memberId: string, about?: string): Promise<string[]> {
  const threadId = webThreadId(memberId, about), like = `%${threadId}%`;
  const rows = await db.execute<{ found: string }>(sql`
    SELECT 'chat' AS found FROM chat WHERE "channelId" = ${threadId}
    UNION ALL SELECT split_part(cache_key, ':', 1) || ' ' || value FROM chat_state_cache WHERE cache_key LIKE ${like}
    UNION ALL SELECT 'record ' || value FROM chat_state_cache WHERE key_prefix = ${jobPrefix(memberId)} AND cache_key = ${about ?? ""}
    UNION ALL SELECT 'history ' || value FROM chat_state_lists WHERE list_key LIKE ${like}
    UNION ALL SELECT 'lock ' || token FROM chat_state_locks WHERE thread_id = ${threadId}
    UNION ALL SELECT 'queue ' || value FROM chat_state_queues WHERE thread_id = ${threadId}
    UNION ALL SELECT 'subscription' FROM chat_state_subscriptions WHERE thread_id = ${threadId}
  `, "objects");
  return rows.map(({ found }) => found).sort();
}

export async function dropTestUsers(ids: Iterable<string>): Promise<void> {
  const list = [...new Set(ids)];
  if (list.length) await db.delete(tables.user).where(inArray(tables.user.id, list));
}

/** Lock a chat for tests. Claims, interruptions, checkpoints and finalization all require the lock. */

/**
 * Make every connection behave as behind a transaction pooler such as Neon's pooled URL: statements outside a transaction
 * take turns on two server connections. Answers a function that counts the advisory locks those connections hold.
 */
export async function behindTransactionPooler(t: TestContext) {
  const connect = db.$client.connect.bind(db.$client) as () => Promise<PoolClient>;
  const servers = [await connect(), await connect()] as const;
  let turn = 0;
  t.mock.method(db.$client, "connect", async (callback?: unknown) => {
    // Pool.query checks its connection out through a callback and runs a single statement.
    if (callback) return (connect as (callback: unknown) => unknown)(callback);
    const own = await connect();
    return new Proxy(own, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        if (key !== "query") return value.bind(target);
        return (...args: Parameters<PoolClient["query"]>) => {
          const text = typeof args[0] === "string" ? args[0] : (args[0] as { text: string }).text;
          const pinned = target.getTransactionStatus() === "T" || /^\s*begin/i.test(text);
          return (pinned ? target : servers[turn++ % 2]!).query(...args);
        };
      },
    });
  });
  t.after(() => servers.forEach(server => server.release(true)));
  return async () => {
    // Test files share the database, so the locks of others do not count.
    const pids = await Promise.all(servers.map(async server => (await server.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid));
    const { rows } = await servers[0].query<{ held: number }>(
      "SELECT count(*)::int AS held FROM pg_locks WHERE locktype = 'advisory' AND pid = ANY($1)", [pids]);
    return rows[0]!.held;
  };
}
