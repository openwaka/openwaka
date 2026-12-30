import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { inArray } from "drizzle-orm";

import { db, transaction } from "./client";
import { chatStateCache } from "./schema";
import { endQueuedSessions, queueSessionEnds } from "./session-ends";

after(() => db.$client.end());

test("sessions are queued with the deletion, ended once, and tried again later when that fails", async (t) => {
  const [ends, fails, rolledBack] = [randomUUID(), randomUUID(), randomUUID()];
  t.after(() => db.delete(chatStateCache).where(inArray(chatStateCache.cacheKey, [ends, fails, rolledBack])));
  await assert.rejects(transaction(async (tx) => {
    await queueSessionEnds(tx, [rolledBack]);
    throw new Error("abort the deletion");
  }));
  await transaction((tx) => queueSessionEnds(tx, [ends, fails, ends]));
  await queueSessionEnds(db, [ends]);

  const now = new Date(), tried: string[] = [];
  let broken = true;
  const end = async (id: string) => {
    if (id !== ends && id !== fails && id !== rolledBack) throw new Error("Another test's session");
    tried.push(id);
    if (id === fails && broken) throw new Error("The host did not answer");
  };
  await endQueuedSessions(end, now);
  assert.deepEqual(tried.splice(0).sort(), [ends, fails].sort());
  await endQueuedSessions(end, now);
  assert.deepEqual(tried, [], "the one that failed waits for its next attempt");
  broken = false;
  await endQueuedSessions(end, new Date(now.getTime() + 5 * 60_000));
  assert.deepEqual(tried.splice(0), [fails]);
  await endQueuedSessions(end, new Date(now.getTime() + 3_600_000));
  assert.deepEqual(tried, []);
});
