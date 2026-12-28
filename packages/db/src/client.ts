import pg from "pg";
import { relationsFilterToSQL, sql, type AnyRelationsFilter, type RelationsFilter } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { relations } from "./relations";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** Disposable database on local Postgres with a waka_test_ name, created by scripts/test-db.mjs. */
function isTestDatabaseUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return LOCAL_HOSTS.has(parsed.hostname) && decodeURIComponent(parsed.pathname.slice(1)).startsWith("waka_test_");
  } catch {
    return false;
  }
}

// Detect node:test's --test parent, per-file children with NODE_TEST_CONTEXT, and direct tsx foo.test.ts runs.
function runningUnderNodeTest(): boolean {
  return (
    Boolean(process.env.NODE_TEST_CONTEXT) ||
    process.execArgv.includes("--test") ||
    /\.test\.[cm]?[jt]sx?$/.test(process.argv[1] ?? "")
  );
}

/** Keep tests on disposable databases. Pure logic tests may run without DATABASE_URL. */
function refuseNonTestDatabaseUnderTest(): void {
  const url = process.env.DATABASE_URL;
  if (!url || !runningUnderNodeTest() || isTestDatabaseUrl(url)) return;
  let target = "an unparsable URL";
  try {
    const parsed = new URL(url);
    target = `${parsed.hostname}/${parsed.pathname.slice(1)}`;
  } catch {}
  throw new Error(
    `Refusing to run tests against DATABASE_URL=${target}: tests need a throwaway local waka_test_* database. ` +
      "Run them through scripts/test-db.mjs, e.g. `pnpm test` or `pnpm with-test-db tsx --test src/foo.test.ts` in the package (docs/testing.md).",
  );
}

refuseNonTestDatabaseUnderTest();

function createDatabase() {
  const types = new pg.TypeOverrides();
  types.setTypeParser(pg.types.builtins.INT8, BigInt);
  types.setTypeParser(pg.types.builtins.TIMESTAMP, (value) => new Date(value + "Z"));
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, types, allowExitOnIdle: true });
  // pg evicts a disconnected idle client and reports its error on the pool.
  pool.on("error", (error) => console.warn("[database] Pool connection closed:", error.message));
  return drizzle({ client: pool, relations });
}

const globalForDb = globalThis as typeof globalThis & { wakaDb?: ReturnType<typeof createDatabase> };
export const db = globalForDb.wakaDb ?? createDatabase();
if (process.env.NODE_ENV !== "production") globalForDb.wakaDb = db;

export type Database = Pick<typeof db, "query" | "insert" | "update" | "delete" | "select" | "execute" | "$count" | "transaction">;

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
type TransactionOptions = NonNullable<Parameters<typeof db.transaction>[1]> & { timeout?: number; maxWait?: number };

async function checkout(maxWait: number): Promise<pg.PoolClient> {
  let expired = false;
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      db.$client.connect().then(client => {
        // The pool may satisfy this request after its caller has timed out.
        if (expired) client.release();
        return client;
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => { expired = true; reject(new Error("Transaction connection wait timed out")); }, maxWait);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Bound interactive work, including time spent outside SQL while holding a row or advisory lock. */
export async function transaction<T>(
  work: (tx: Transaction) => Promise<T>,
  { timeout = 5_000, maxWait = 2_000, ...config }: TransactionOptions = {},
): Promise<T> {
  const client = await checkout(maxWait);
  let discard = false;
  let failConnection!: (error: Error) => void;
  const deadline = new Promise<never>((_, reject) => {
    failConnection = error => { discard = true; reject(error); };
  });
  const timer = setTimeout(() => failConnection(new Error("Transaction timed out")), timeout);
  client.on("error", failConnection);
  try {
    const scoped = drizzle({ client, relations });
    const result = scoped.transaction(async tx => {
      // Bound an in-flight statement on the server, including when its client disconnects.
      await tx.execute(sql`select set_config('statement_timeout', ${String(timeout)}, true), set_config('idle_in_transaction_session_timeout', ${String(timeout)}, true)`);
      return work(tx);
    }, config);
    // Avoid an unhandled rejection if the deadline fires before Drizzle finishes rolling back.
    void result.catch(() => {});
    return await Promise.race([result, deadline]);
  } catch (error) {
    // Postgres's idle_in_transaction_session_timeout shares this deadline; normalize it when it beats the JS timer.
    if (hasDatabaseError(error, "25P03")) {
      discard = true;
      throw new Error("Transaction timed out", { cause: error });
    }
    throw error;
  } finally {
    clearTimeout(timer);
    client.off("error", failConnection);
    // A timed-out callback may resume later. Its connection must never be reused.
    client.release(discard || client.getTransactionStatus() !== "I");
  }
}

/**
 * Run `work` while holding advisory locks, or answer `{ acquired: false }` when another holder has one. The locks belong to
 * a transaction, so Postgres releases them however it ends. Session locks do not survive a transaction pooler such as
 * Neon's pooled URL: the unlock can reach another server connection and leave the lock held. `work` runs outside this
 * transaction, and `timeout` must cover all of it: after that the locks are gone.
 */
export async function withAdvisoryLocks<T>(
  keys: readonly string[],
  work: () => Promise<T>,
  options: { timeout: number; maxWait?: number; sharedKeys?: readonly string[] },
): Promise<{ acquired: true; value: T } | { acquired: false }> {
  const exclusiveSet = new Set(keys.filter(key => key.length > 0));
  const sharedSet = new Set((options.sharedKeys ?? []).filter(key => key.length > 0 && !exclusiveSet.has(key)));
  const ordered = [
    ...[...exclusiveSet].map(key => ({ key, shared: false as const })),
    ...[...sharedSet].map(key => ({ key, shared: true as const })),
  ].sort((a, b) => a.key.localeCompare(b.key));
  return transaction(async tx => {
    for (const { key, shared } of ordered) {
      const { rows } = await tx.execute<{ locked: boolean }>(
        shared
          ? sql`SELECT pg_try_advisory_xact_lock_shared(hashtextextended(${key}, 0)) AS locked`
          : sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) AS locked`,
      );
      if (!rows[0]?.locked) return { acquired: false };
    }
    return { acquired: true, value: await work() };
  }, options);
}

export function requireRow<T>(row: T | undefined): T {
  if (row === undefined) throw new Error("Database record not found");
  return row;
}

export function hasDatabaseError(error: unknown, code: string, constraint?: string): boolean {
  if (!(error instanceof Error)) return false;
  if ("code" in error && error.code === code) return !constraint || ("constraint" in error && error.constraint === constraint);
  return hasDatabaseError(error.cause, code, constraint);
}

export type Where<K extends keyof typeof relations> = RelationsFilter<(typeof relations)[K], typeof relations>;

/** Reuse the same relational predicate in a guarded write or count. */
export function whereSql<K extends keyof typeof relations>(model: K, where: Where<K>) {
  const config = relations[model];
  const filter = relationsFilterToSQL(config.table, where as AnyRelationsFilter, config.relations, relations, undefined);
  return filter.sql && sql.fromList(filter.sql);
}

export function nullable<T>(value: T | null) {
  return value === null ? { isNull: true as const } : { eq: value };
}
