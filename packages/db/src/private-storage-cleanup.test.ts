import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";

import { db, transaction } from "./client";
import { queuePrivateStorageCleanup, retryPrivateStorageCleanup } from "./private-storage-cleanup";
import { chatStateCache } from "./schema";
import { MemoryBlobStore } from "./testing";

after(() => db.$client.end());

test("cleanup can roll back, claim bounded batches once, and finish in another worker", async (t) => {
  const org = `${randomUUID()}.equipe:legado`;
  const member = "a+antigo.旧";
  const prefix = `${org}/member/${member}/`;
  const objects = new MemoryBlobStore().objects();
  for (let i = 0; i < 1001; i++) await objects.put(prefix + i, Buffer.from("erase"));
  const kept = `${org}/member/${member}-other/keep`;
  await objects.put(kept, Buffer.from("keep"));

  let rolledBack: string[] = [];
  await assert.rejects(transaction(async (tx) => {
    rolledBack = await queuePrivateStorageCleanup(tx, { prefixes: [prefix] });
    throw new Error("abort erasure transaction");
  }), /abort erasure transaction/);
  assert.equal(rolledBack.length, 1);
  await retryPrivateStorageCleanup(() => assert.fail("A rolled back target must be invisible"), { ids: rolledBack });

  const [id] = await transaction((tx) => queuePrivateStorageCleanup(tx, { prefixes: [prefix] }));
  assert.ok(id);
  const match = eq(chatStateCache.cacheKey, id);
  t.after(() => db.delete(chatStateCache).where(match));
  let startDelete!: () => void;
  let releaseDelete!: () => void;
  const attempted = new Promise<void>((resolve) => { startDelete = resolve; });
  const release = new Promise<void>((resolve) => { releaseDelete = resolve; });
  const deleteMany = objects.deleteMany.bind(objects);
  const remove = t.mock.method(objects, "deleteMany", async (keys: string[]) => {
    startDelete();
    await release;
    await deleteMany(keys);
  });
  const work = retryPrivateStorageCleanup(() => objects, { ids: [id] });
  try {
    await Promise.race([attempted, work.then(() => assert.fail("Expected the first worker to delete objects"))]);
    await retryPrivateStorageCleanup(() => objects, { ids: [id] });
    assert.equal(remove.mock.callCount(), 1);
    assert.equal(remove.mock.calls[0]?.arguments[0].length, 1000);
  } finally {
    releaseDelete();
  }
  await work;

  const due = new Date("2000-01-01T00:00:00Z");
  // Make only this test's continuation due to the worker that polls the whole shared test database.
  assert.equal((await db.update(chatStateCache).set({ updatedAt: due }).where(match).returning()).length, 1);
  await retryPrivateStorageCleanup(() => objects, { now: due });
  assert.equal(remove.mock.calls[1]?.arguments[0].length, 1);
  assert.equal(await db.$count(chatStateCache, match), 0);
  assert.ok(await objects.head(kept));
});
