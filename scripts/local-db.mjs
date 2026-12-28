// Disposable databases on a local Postgres, shared by e2e (stack.mjs, waka_e2e_<run>) and unit tests (test-db.mjs,
// waka_test_<run>). Only local hosts are accepted; the root .env DATABASE_URL supplies the user, password and port,
// and the database name is replaced.
import { migrateDatabase } from "../packages/db/scripts/migrate.mjs";
import pg from "pg";


export const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const FALLBACK_URL = "postgresql://waka:waka@localhost:5432/waka";

/** baseUrl's user, password and port with the database name replaced by `database`. Throws when baseUrl is not local. */
export function localDatabaseUrl(baseUrl, database) {
  const url = new URL(baseUrl || FALLBACK_URL);
  if (!LOCAL_HOSTS.has(url.hostname)) throw new Error(`refusing non-local DATABASE_URL host ${url.hostname}`);
  url.pathname = `/${database}`;
  url.search = "";
  return url.toString();
}

export async function withAdmin(databaseUrl, fn) {
  const url = new URL(databaseUrl);
  url.pathname = "/postgres";
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** Fails with a clear message when nothing answers at DATABASE_URL: the repository no longer starts a database itself. */
export async function ensurePostgres(databaseUrl) {
  try {
    await withAdmin(databaseUrl, (c) => c.query("select 1"));
  } catch (error) {
    const url = new URL(databaseUrl);
    throw new Error(
      `no Postgres is reachable at ${url.hostname}:${url.port || 5432} (${error instanceof Error ? error.message : error}). ` +
        "Run a local Postgres and point DATABASE_URL in the root .env at it (for example postgresql://waka:waka@localhost:5432/waka).",
    );
  }
}

/** Creates an empty database in UTC, as in production, and migrates it to the current Drizzle baseline. */
export async function createMigratedDatabase(databaseUrl) {
  const database = new URL(databaseUrl).pathname.slice(1);
  await withAdmin(databaseUrl, async (c) => {
    await c.query(`CREATE DATABASE "${database}"`);
    // Some columns have no time zone, and a local server often runs in the zone of its machine.
    await c.query(`ALTER DATABASE "${database}" SET timezone TO 'UTC'`);
  });
  await migrateDatabase(databaseUrl);
}

export async function dropDatabase(databaseUrl) {
  const database = new URL(databaseUrl).pathname.slice(1);
  await withAdmin(databaseUrl, (c) => c.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`));
}
