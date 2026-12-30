import { createHash, createHmac } from "node:crypto";
import pg from "pg";
import type { DocAsset } from "./doc-source";
import { siteDataRow } from "./site-data-json";

export class SiteSqlError extends Error {}
type Person = { email: string; name?: string; account?: string };
export type SitePerson = { email: string; account: string };

// Keep calendar dates out of the local time zone, including inside PostgreSQL arrays.
const dateArrayOid = 1182, textArrayOid: number = 1009;
const siteQueryTypes = new pg.TypeOverrides();
siteQueryTypes.setTypeParser(pg.types.builtins.DATE, value => value);
siteQueryTypes.setTypeParser(dateArrayOid, pg.types.getTypeParser(textArrayOid, "text"));

// Keep the original text for Postgres and a second view containing only top-level syntax.
// The extended query protocol also requires exactly one statement per Parse message.
function statements(sql: string) {
  const result: { text: string; syntax: string }[] = [];
  let start = 0, syntax = "", depth = 0, i = 0;
  const finish = () => {
    if (syntax.trim()) result.push({ text: sql.slice(start, i).trim(), syntax: syntax.trim().replace(/\s+/g, " ") });
    start = i + 1;
    syntax = "";
  };
  const invalid = () => new SiteSqlError("Invalid or unterminated SQL statement: " + sql.slice(start, start + 300));
  while (i < sql.length) {
    const char = sql[i]!;
    if (sql.startsWith("--", i)) {
      while (i < sql.length && !/[\r\n]/.test(sql[i]!)) i++;
      syntax += " ";
    } else if (sql.startsWith("/*", i)) {
      let level = 1;
      i += 2;
      while (i < sql.length && level) {
        if (sql.startsWith("/*", i)) { level++; i += 2; }
        else if (sql.startsWith("*/", i)) { level--; i += 2; }
        else i++;
      }
      if (level) throw invalid();
      syntax += " ";
    } else if (char === "'" || char === '"') {
      const escapes = char === "'" && /\be$/i.test(sql.slice(0, i));
      i++;
      for (;;) {
        if (i >= sql.length) throw invalid();
        if (escapes && sql[i] === "\\") { i += 2; continue; }
        if (sql[i++] !== char) continue;
        if (sql[i] !== char) break;
        i++;
      }
      if (!depth) syntax += char === '"' ? "identifier" : "?";
    } else if (char === "$" && !/[\w$]/.test(sql[i - 1] ?? "")) {
      const tag = /^\$(?:[a-z_][\w]*)?\$/i.exec(sql.slice(i))?.[0];
      if (!tag) { syntax += "$"; i++; continue; }
      const end = sql.indexOf(tag, i + tag.length);
      if (end < 0) throw invalid();
      i = end + tag.length;
      if (!depth) syntax += "?";
    } else {
      if (char === ";") {
        if (depth) throw invalid();
        finish();
      } else if (char === "(") { if (!depth++) syntax += "()"; }
      else if (char === ")") { if (--depth < 0) throw invalid(); }
      else if (!depth) syntax += char;
      i++;
    }
  }
  if (depth) throw invalid();
  finish();
  return result;
}

export function siteMigrationStatements(sql: string) {
  return statements(sql).map(({ text, syntax }) => {
    const basic = /^(?:create (?:table |(?:unique )?index |type [\w.]+ as enum\s*\(\)$)|insert into |update )/i;
    const add = /^alter (?:table (?:only )?[\w.]+ add (?:column|constraint) |type [\w.]+ add value )/i;
    if (!basic.test(syntax) && !(add.test(syntax) && !syntax.includes(",")))
      throw new SiteSqlError(`Unsupported Site migration statement: "${text}"`);
    return text;
  });
}

export function siteDatabase(uri: string) {
  const url = new URL(uri);
  // Roles are cluster-wide. Disposable test databases share a server, unlike hosted Sites.
  const suffix = /^\/waka_test_[a-z0-9_]+$/.test(url.pathname) ? "_" + url.pathname.slice(1) : "";
  const login = "site_app" + suffix, owner = "site_schema" + suffix;
  const password = createHmac("sha256", url.password).update("site_app:" + url.hostname + url.pathname).digest("hex");
  url.username = login;
  url.password = password;
  const connection = url.toString();

  async function run<T>(work: (client: pg.Client) => Promise<T>, asMember = false) {
    const client = new pg.Client({ connectionString: asMember ? connection : uri, connectionTimeoutMillis: 10_000 });
    await client.connect();
    try { return await work(client); }
    finally { await client.end(); }
  }
  async function migrate(files: DocAsset[]) {
    const migrations = files.filter(f => f.path.startsWith("migrations/")).sort((a, b) => a.path.localeCompare(b.path))
      .map(({ path, bytes }) => ({ path, hash: createHash("sha256").update(bytes).digest("hex"),
        queries: siteMigrationStatements(Buffer.from(bytes).toString()) }));
    await run(async client => {
      await client.query("BEGIN");
      const roles = (await client.query("SELECT rolname FROM pg_roles WHERE rolname = ANY($1)", [[login, owner]])).rows;
      if (!roles.some(r => r.rolname === login)) await client.query(`CREATE ROLE ${login} LOGIN NOBYPASSRLS PASSWORD '${password}'`);
      if (!roles.some(r => r.rolname === owner)) await client.query(`CREATE ROLE ${owner} NOLOGIN NOBYPASSRLS`);
      await client.query(`
        GRANT ${owner} TO CURRENT_USER;
        REVOKE CREATE ON SCHEMA public FROM PUBLIC;
        GRANT USAGE, CREATE ON SCHEMA public TO ${owner};
        GRANT USAGE ON SCHEMA public TO ${login};
        CREATE SCHEMA IF NOT EXISTS waka_private;
        REVOKE ALL ON SCHEMA waka_private FROM PUBLIC;
        CREATE TABLE IF NOT EXISTS waka_private.migrations (path text PRIMARY KEY, hash text NOT NULL);
        COMMIT`);
      const applied = new Map((await client.query("SELECT path, hash FROM waka_private.migrations")).rows.map(row => [row.path, row.hash]));
      for (const { path, hash } of migrations) {
        if (applied.has(path) && applied.get(path) !== hash)
          throw new SiteSqlError(`${path} already ran. Restore its exact bytes and add a new migration.`);
      }
      for (const { path, hash, queries } of migrations) {
        if (applied.has(path)) continue;
        await client.query("BEGIN");
        await client.query("SET LOCAL statement_timeout = '15s'");
        if (path !== "migrations/001_members.sql") await client.query(`SET LOCAL ROLE ${owner}`);
        try {
          for (const text of queries) await client.query({ text, name: createHash("sha256").update(text).digest("hex").slice(0, 40) });
        } catch (error) {
          throw new SiteSqlError(`Check ${path} (Postgres ${(error as pg.DatabaseError).code ?? "error"}).`);
        }
        await client.query("RESET ROLE");
        await client.query("INSERT INTO waka_private.migrations VALUES ($1, $2)", [path, hash]);
        await client.query("COMMIT");
      }
      await client.query(`BEGIN;
        CREATE OR REPLACE FUNCTION waka_private.lookup_member(address text)
        RETURNS TABLE(email text, name text, role text, account text)
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
        AS 'SELECT m.email, m.name, m.role, m.account FROM waka_private.members m WHERE m.email = lower(address)';
        REVOKE ALL ON FUNCTION waka_private.lookup_member(text) FROM PUBLIC;
        GRANT USAGE ON SCHEMA waka_private TO ${login};
        GRANT EXECUTE ON FUNCTION waka_private.lookup_member(text) TO ${login};
        CREATE TABLE IF NOT EXISTS waka_private.used_tickets (id uuid PRIMARY KEY, expires_at timestamptz NOT NULL);
        CREATE INDEX IF NOT EXISTS used_tickets_expiry ON waka_private.used_tickets (expires_at);
        CREATE OR REPLACE FUNCTION waka_private.consume_ticket(ticket_id uuid, expires_ms bigint, address text)
        RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
        DECLARE expiry timestamptz := to_timestamp(expires_ms / 1000.0);
        BEGIN
          DELETE FROM waka_private.used_tickets WHERE expires_at <= clock_timestamp();
          INSERT INTO waka_private.used_tickets (id, expires_at)
            SELECT ticket_id, expiry WHERE expiry > clock_timestamp() AND expiry <= clock_timestamp() + interval '2 minutes'
            ON CONFLICT DO NOTHING;
          RETURN FOUND AND EXISTS (SELECT FROM waka_private.lookup_member(address) WHERE role = 'team');
        END $$;
        REVOKE ALL ON FUNCTION waka_private.consume_ticket(uuid, bigint, text) FROM PUBLIC;
        GRANT EXECUTE ON FUNCTION waka_private.consume_ticket(uuid, bigint, text) TO ${login};
        SET LOCAL ROLE ${owner}`);
      const tables = await client.query(`SELECT quote_ident(c.relname) AS name,
        EXISTS(SELECT FROM pg_attribute WHERE attrelid = c.oid AND attname = 'account' AND NOT attisdropped) AS scoped
        FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')`);
      for (const { name, scoped } of tables.rows) {
        const allowed = "current_setting('waka.role', true) = 'team'" + (scoped
          ? " OR (current_setting('waka.role', true) = 'client' AND account::text = nullif(current_setting('waka.account', true), ''))" : "");
        await client.query(`ALTER TABLE public.${name} ENABLE ROW LEVEL SECURITY;
          DROP POLICY IF EXISTS site_access ON public.${name};
          CREATE POLICY site_access ON public.${name} FOR ALL TO ${login} USING (${allowed}) WITH CHECK (${allowed});
          GRANT SELECT, INSERT, UPDATE, DELETE ON public.${name} TO ${login}`);
      }
      await client.query(`GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO ${login}; COMMIT`);
    });
  }

  async function sync(team: Person[] | null, add: SitePerson[] = [], remove: string[] = [], deploy?: () => Promise<void>, { clearClients = false } = {}) {
    return run(async client => {
      // A first publication that stopped before its migrations has no members yet.
      if (!(await client.query("SELECT to_regclass('waka_private.members') AS found")).rows[0].found) return [];
      await client.query("BEGIN");
      if (clearClients) await client.query("DELETE FROM waka_private.members");
      else if (team) await client.query("DELETE FROM waka_private.members WHERE role = 'team'");
      const removed = remove.length ? (await client.query<{ email: string }>(
        "DELETE FROM waka_private.members WHERE role = 'client' AND email = ANY($1) RETURNING email", [remove])).rows.map(row => row.email) : [];
      for (const [role, people] of [["team", team ?? []], ["client", add]] as const) {
        if (!people.length) continue;
        const result = await client.query(`INSERT INTO waka_private.members (email, name, role, account)
          SELECT lower(email), coalesce(name, email), $1, account FROM jsonb_to_recordset($2::jsonb) AS p(email text, name text, account text)
          ON CONFLICT (email) DO UPDATE SET name=excluded.name, role=excluded.role, account=excluded.account
          WHERE waka_private.members.role <> 'team'`, [role, JSON.stringify(people)]);
        if (result.rowCount !== people.length) throw new SiteSqlError("A team member cannot also be a client.");
      }
      // Sign-up is off, so only an address that already has a sign-in account gets an email code.
      if ((await client.query(`SELECT to_regclass('neon_auth."user"') AS found`)).rows[0].found)
        await client.query(`INSERT INTO neon_auth."user" (name, email, "emailVerified", role)
          SELECT name, email, false, 'user' FROM waka_private.members ON CONFLICT (email) DO NOTHING`);
      // Keep new invitations invisible to the previous deployment if the build fails.
      await deploy?.();
      await client.query("COMMIT");
      return removed;
    });
  }

  async function data(statement: string, change: boolean, approvedCount?: number) {
    const parts = statements(statement);
    if (parts.length !== 1 || !(change ? /^(insert into|update|delete from) /i : /^(select|with) /i).test(parts[0]!.syntax))
      throw new SiteSqlError(change ? "Give one INSERT, UPDATE or DELETE statement." : "Give one read-only SELECT statement.");
    return run(async client => {
      await client.query(change ? "BEGIN" : "BEGIN READ ONLY");
      await client.query("SET LOCAL statement_timeout = '5s'; SET LOCAL waka.role = 'team'");
      const text = parts[0]!.text;
      const result = await client.query({
        text: change ? text : `SELECT * FROM (\n${text}\n) AS result LIMIT 200`,
        name: "site_data",
        types: change ? undefined : siteQueryTypes,
      });
      const count = result.rowCount ?? 0;
      if (approvedCount !== undefined && approvedCount !== count) throw new SiteSqlError("Row count changed. Request approval again.");
      await client.query(change && approvedCount !== undefined ? "COMMIT" : "ROLLBACK");
      return { count, rows: change ? [] : result.rows.map(siteDataRow) };
    }, true);
  }
  async function isMember(email: string) {
    return run(async client => (await client.query("SELECT 1 FROM waka_private.lookup_member($1)", [email])).rowCount === 1, true);
  }
  return { connection, migrate, sync, data, isMember };
}
