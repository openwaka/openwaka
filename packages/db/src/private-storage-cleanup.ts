import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, lte } from "drizzle-orm";

import { db, type Database } from "./client";
import type { ObjectStore } from "./object-store";
import { chatStateCache as cache } from "./schema";

const QUEUE = "openwaka:private-storage-cleanup";
const BATCH_SIZE = 1000;
const RUN_LIMIT = 10;
const RETRY_MS = 5 * 60_000;

const MEMORY_KEY = /^_eve-memory\/v1\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\.md$/;

/** Accept a team, personal workspace, staged upload, or conversation-file prefix from live database IDs. */
function isWorkspacePrefix(prefix: string): boolean {
  const segments = prefix.split("/");
  if (segments.pop() !== "" || segments.some((segment) => !segment || segment === "." || segment === ".." || segment.includes("\0"))) return false;
  const [orgId, area] = segments;
  return orgId !== "_eve-memory" && (segments.length === 1 || (
    segments.length === 3 && (area === "member" || area === "uploads" || area === "chat-files")
  ));
}

type Target = { prefix: string } | { memoryKeys: string[] };

export type PrivateStorageCleanup = { prefixes?: readonly string[]; memoryKeys?: readonly string[] };

/** Queue server-derived targets in the same transaction that removes the database records needed to find them. */
export async function queuePrivateStorageCleanup(tx: Database, plan: PrivateStorageCleanup): Promise<string[]> {
  const prefixes = [...new Set(plan.prefixes)];
  const memoryKeys = [...new Set(plan.memoryKeys)];
  if (prefixes.some((prefix) => !isWorkspacePrefix(prefix)) || memoryKeys.some((key) => !MEMORY_KEY.test(key))) {
    throw new Error("Invalid private storage cleanup target");
  }
  const targets: Target[] = prefixes.map((prefix) => ({ prefix }));
  for (let start = 0; start < memoryKeys.length; start += BATCH_SIZE) {
    targets.push({ memoryKeys: memoryKeys.slice(start, start + BATCH_SIZE) });
  }
  // A retry must survive an outage and the erasure itself, so these entries have no expiry or foreign key.
  // This queue uses updatedAt as the next eligible attempt time.
  const updatedAt = new Date();
  const rows = targets.map((target) => ({ keyPrefix: QUEUE, cacheKey: randomUUID(), value: JSON.stringify(target), updatedAt }));
  for (let start = 0; start < rows.length; start += BATCH_SIZE) {
    await tx.insert(cache).values(rows.slice(start, start + BATCH_SIZE));
  }
  return rows.map(({ cacheKey }) => cacheKey);
}

async function eraseBatch(objects: ObjectStore, target: Target): Promise<boolean> {
  if ("prefix" in target) {
    if (!isWorkspacePrefix(target.prefix)) throw new Error("Invalid private storage cleanup prefix");
    const keys: string[] = [];
    for await (const { key } of objects.list(target.prefix, { limit: BATCH_SIZE })) {
      if (!key.startsWith(target.prefix)) throw new Error("Object listed outside its cleanup prefix");
      keys.push(key);
    }
    if (keys.length) await objects.deleteMany(keys);
    return keys.length < BATCH_SIZE;
  }
  if (!Array.isArray(target.memoryKeys) || target.memoryKeys.length > BATCH_SIZE || target.memoryKeys.some((key) => !MEMORY_KEY.test(key))) {
    throw new Error("Invalid private memory cleanup keys");
  }
  await objects.deleteMany(target.memoryKeys);
  return true;
}

/** Process one bounded batch per target. Only the scheduled worker can pick up targets from unrelated requests. */
export async function retryPrivateStorageCleanup(
  resolveStore: () => ObjectStore,
  options: { ids?: readonly string[]; now?: Date } = {},
): Promise<void> {
  const { ids, now = new Date() } = options;
  if (ids?.length === 0) return;
  const due = await db.select({ id: cache.cacheKey }).from(cache).where(and(
    eq(cache.keyPrefix, QUEUE), lte(cache.updatedAt, now), ids ? inArray(cache.cacheKey, ids.slice(0, RUN_LIMIT)) : undefined,
  )).orderBy(asc(cache.updatedAt), asc(cache.cacheKey)).limit(RUN_LIMIT);
  if (!due.length) return;
  const objects = resolveStore();
  for (const { id } of due) {
    const target = and(eq(cache.keyPrefix, QUEUE), eq(cache.cacheKey, id));
    // Claiming and setting the retry time are a single write. A crashed worker leaves a retryable row.
    const retryAt = new Date(Math.max(Date.now(), now.getTime()) + RETRY_MS);
    const [claim] = await db.update(cache).set({ updatedAt: retryAt }).where(and(target, lte(cache.updatedAt, now)))
      .returning({ value: cache.value });
    if (!claim) continue;
    const claimed = and(target, eq(cache.updatedAt, retryAt));
    try {
      const complete = await eraseBatch(objects, JSON.parse(claim.value) as Target);
      if (complete) await db.delete(cache).where(claimed);
      else await db.update(cache).set({ updatedAt: new Date() }).where(claimed);
    } catch {
      console.error(JSON.stringify({ event: "waka.deletion.storage_error", scope: "private_storage_cleanup" }));
    }
  }
}
