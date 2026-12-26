import { db } from "@waka/db";
import { sql } from "drizzle-orm";
import type { TestContext } from "node:test";

/** Holds a lock until the test ends: the background run works on every team's jobs, and test files share one database. */
export async function aloneInBackground(t: TestContext) {
  const locked = Promise.withResolvers<void>();
  const done = Promise.withResolvers<void>();
  const held = db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(73210)`);
    locked.resolve();
    await done.promise;
  });
  t.after(async () => {
    done.resolve();
    await held;
  });
  await Promise.race([locked.promise, held]);
}
