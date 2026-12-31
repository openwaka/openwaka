import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import pg from "pg";
import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { dropDatabase, localDatabaseUrl, withAdmin } from "../../../scripts/local-db.mjs";
import { migrateDatabase } from "./migrate.mjs";

// The baseline contains the four original SQL files, separated by statement breakpoints.
// Only the obsolete generator comment was removed from the first file. Pin the SQL bytes independently of the journal.
const history = [
  ["20261201120000_init", "61b6a33174b4d7b394cb88f18d4bfe0f99428e9a41b7563c723c53b582554622"],
  ["20261202120000_whatsapp_login", "494e1e26f33f47272bc6b27a3a450566b19582360287151679dee45387686406"],
  ["20261202130000_slack_connection", "5e1eb0d6438524a01ea53f833fa3630cecbd3279bba931954fccbcbeb7a3c22e"],
  ["20261202150000_team_time_zone", "baac5ae8f675d3758d6c4ede75223f6cd86ceca44e29c2e8f0728f6eed091053"],
];
const baselineName = "20261203094909_baseline";
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
// Migrations added after the baseline apply normally once the baseline is adopted.
const later = readMigrationFiles({ migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)) }).slice(1);
const isDdl = (text) => /(?:^|\n)\s*(CREATE|ALTER|DROP|TRUNCATE)\s/i.test(text);
const laterDdl = later.length ? ['CREATE SCHEMA IF NOT EXISTS "drizzle"', ...later.flatMap((migration) => migration.sql.filter(isDdl).map((text) => text.trim().split("\n")[0]))] : [];

test("adopts only the four completed migrations, preserving application objects and rows", async (t) => {
  const name = "waka_test_adopt_" + randomUUID().replaceAll("-", "");
  const url = localDatabaseUrl(process.env.DATABASE_URL, name);
  await withAdmin(url, (admin) => admin.query(`CREATE DATABASE "${name}"`));
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  t.after(async () => { await client.end(); await dropDatabase(url); });
  await client.query("CREATE TABLE _prisma_migrations (migration_name text, checksum text, finished_at timestamptz, rolled_back_at timestamptz)");
  const baseline = await readFile(new URL(`../drizzle/${baselineName}/migration.sql`, import.meta.url), "utf8");
  const files = baseline.split("\n--> statement-breakpoint\n");
  assert.deepEqual(files.map(sha256), history.map(([, checksum]) => checksum));
  for (const [index, [migration, checksum]] of history.entries()) {
    await client.query(files[index]);
    await client.query("INSERT INTO _prisma_migrations VALUES ($1, $2, now(), null)", [migration, index === 0 ? "dcbbe5b88ad2176dd62449b43ff28a739601f95b7e71d387b9d96b49e4617c1e" : checksum]);
  }
  await client.query("UPDATE _prisma_migrations SET finished_at = NULL WHERE migration_name = $1", [history[3][0]]);
  await assert.rejects(migrateDatabase(url), /Unexpected _prisma_migrations/);
  assert.equal((await client.query("SELECT to_regnamespace('drizzle') AS schema")).rows[0].schema, null);
  await client.query("UPDATE _prisma_migrations SET finished_at = now() WHERE finished_at IS NULL");
  await client.query("INSERT INTO organization(id, name, slug) VALUES ('existing', 'Old team', 'old-team')");

  await client.query(`INSERT INTO "user"(id, name, email, "updatedAt") VALUES
    ('admin', 'Admin', 'admin@example.test', now()), ('member', 'Member', 'member@example.test', now())`);
  await client.query(`INSERT INTO member(id, "userId", "organizationId", role) VALUES
    ('a', 'admin', 'existing', 'admin'), ('m', 'member', 'existing', 'member')`);
  await client.query(`INSERT INTO credit_grant(id, "organizationId", source, "amountMicros", "remainingMicros", "createdAt")
    VALUES ('starter', 'existing', 'starter', 100, 0, '2026-01-02T03:04:05Z')`);

  const objects = () => client.query(`SELECT oid, xmin::text AS revision, relname FROM pg_class
    WHERE relnamespace = 'public'::regnamespace ORDER BY oid`).then((r) => r.rows);
  const journal = () => client.query("SELECT * FROM drizzle.__drizzle_migrations ORDER BY id").then((r) => r.rows);
  const before = await objects();
  const queries = t.mock.method(pg.Client.prototype, "query").mock;
  const ddl = () => queries.calls
    .map(({ arguments: [query] }) => (typeof query === "string" ? query : query.text).trim())
    .filter(isDdl);
  await Promise.all([migrateDatabase(url), migrateDatabase(url)]);
  assert.deepEqual(ddl().map(text => text.split("\n")[0]), [
    'CREATE SCHEMA IF NOT EXISTS "drizzle"',
    'CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (',
    ...laterDdl,
  ]);
  // Adoption keeps every existing object; a later migration may alter a table in place or drop/replace an index, but never recreates a table.
  const droppedIndexes = new Set(
    later.flatMap((migration) => migration.sql).flatMap((statement) =>
      [...statement.matchAll(/DROP\s+INDEX\s+(?:IF\s+EXISTS\s+)?"?([^"\s;]+)"?/gi)].map((match) => match[1]),
    ),
  );
  const adopted = await objects();
  if (later.length === 0) assert.deepEqual(adopted, before);
  else assert.deepEqual(
    before.filter(({ relname }) => !droppedIndexes.has(relname)).map(({ oid, relname }) => ({ oid, relname })),
    adopted.filter(({ oid }) => before.some((row) => row.oid === oid)).map(({ oid, relname }) => ({ oid, relname })),
  );
  const applied = await journal();
  assert.equal(applied.length, 1 + later.length);
  assert.equal(applied[0].name, baselineName);
  assert.equal(applied[0].hash, sha256(baseline));
  assert.deepEqual(applied.slice(1).map((row) => row.name), later.map((migration) => migration.name));
  assert.equal((await client.query("SELECT name FROM organization WHERE id = 'existing'")).rows[0].name, "Old team");
  assert.deepEqual((await client.query('SELECT id, "starterCreditsGrantedAt" FROM "user" ORDER BY id')).rows, [
    { id: "admin", starterCreditsGrantedAt: new Date("2026-01-02T03:04:05Z") },
    { id: "member", starterCreditsGrantedAt: null },
  ]);
  assert.equal((await client.query('SELECT "starterCreditsEligible" FROM organization WHERE id = $1', ["existing"])).rows[0].starterCreditsEligible, true);
  queries.resetCalls();
  await migrateDatabase(url);
  assert.deepEqual(ddl(), []);
  assert.deepEqual(await journal(), applied);
  assert.deepEqual(await objects(), adopted);
});

test("the switch for Slack replies keeps channel opt-ins and external rows, and clears the stored default", async (t) => {
  const name = "waka_test_replies_" + randomUUID().replaceAll("-", "");
  const url = localDatabaseUrl(process.env.DATABASE_URL, name);
  await withAdmin(url, (admin) => admin.query(`CREATE DATABASE "${name}"`));
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  t.after(async () => { await client.end(); await dropDatabase(url); });
  const migrations = readMigrationFiles({ migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)) });
  const index = migrations.findIndex((migration) => migration.name === "20261223065424_slack_reply_all_channels");
  const apply = async (list) => { for (const statement of list.flatMap((migration) => migration.sql)) await client.query(statement); };
  assert.ok(index > 0);
  await apply(migrations.slice(0, index));
  await client.query("INSERT INTO organization(id, name, slug) VALUES ('team', 'Team', 'team')");
  await client.query(`INSERT INTO slack_connection(id, "organizationId", "slackTeamId", "slackTeamName", "appId", "botUserId", "botTokenSealed", "updatedAt")
    VALUES ('slack', 'team', 'T1', 'Team', 'A1', 'U1', 'sealed', now())`);
  await client.query(`INSERT INTO slack_channel_policy
    (id, organization_id, slack_team_id, slack_channel_id, reply_without_mention, default_model, allow_external_prompt, thread_reply_mode, new_posts_mode) VALUES
    ('on', 'team', 'T1', 'C1', true, NULL, false, 'preview', 'preview'),
    ('plain', 'team', 'T1', 'C2', false, NULL, false, 'preview', 'preview'),
    ('model', 'team', 'T1', 'C3', false, 'google/gemini-4-neon', false, 'preview', 'preview'),
    ('prompt', 'team', 'T1', 'C4', false, NULL, true, 'auto', 'preview'),
    ('replies', 'team', 'T1', 'C5', false, NULL, false, 'auto', 'preview'),
    ('posts', 'team', 'T1', 'C6', false, NULL, false, 'preview', 'auto')`);
  await apply([migrations[index]]);
  const { rows } = await client.query("SELECT id, reply_without_mention AS replies FROM slack_channel_policy ORDER BY slack_channel_id");
  assert.deepEqual(rows.map((row) => [row.id, row.replies]),
    [["on", true], ["plain", null], ["model", null], ["prompt", false], ["replies", false], ["posts", false]]);
  assert.equal((await client.query("SELECT default_model FROM slack_channel_policy WHERE id = 'model'")).rows[0].default_model, "google/gemini-4-neon");
  assert.equal((await client.query("SELECT reply_without_mention AS replies FROM slack_connection")).rows[0].replies, false);
  await client.query("INSERT INTO slack_channel_policy(id, organization_id, slack_team_id, slack_channel_id) VALUES ('new', 'team', 'T1', 'C7')");
  assert.equal((await client.query("SELECT reply_without_mention AS replies FROM slack_channel_policy WHERE id = 'new'")).rows[0].replies, null);
});

test("runs dismissed from Activity before its table existed stay dismissed", async (t) => {
  const name = "waka_test_activity_" + randomUUID().replaceAll("-", "");
  const url = localDatabaseUrl(process.env.DATABASE_URL, name);
  await withAdmin(url, (admin) => admin.query(`CREATE DATABASE "${name}"`));
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  t.after(async () => { await client.end(); await dropDatabase(url); });
  const migrations = readMigrationFiles({ migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)) });
  const index = migrations.findIndex((migration) => migration.name === "20261225092532_activity_item");
  const apply = async (list) => { for (const statement of list.flatMap((migration) => migration.sql)) await client.query(statement); };
  assert.ok(index > 0);
  await apply(migrations.slice(0, index));
  await client.query("INSERT INTO organization(id, name, slug) VALUES ('team', 'Team', 'team')");
  await client.query(`INSERT INTO "user"(id, name, email, "updatedAt") VALUES ('ada', 'Ada', 'ada@example.test', now()), ('gone', 'Gone', 'gone@example.test', now())`);
  await client.query(`INSERT INTO member(id, "userId", "organizationId", role) VALUES ('m', 'ada', 'team', 'member')`);
  await client.query(`INSERT INTO chat(id, "organizationId", platform, "channelId", "chatType") VALUES ('chat', 'team', 'web', 'web:m', 'p2p')`);
  for (const owner of ["ada", "gone"]) {
    await client.query(`INSERT INTO reminder(id, "organizationId", "createdByUserId", "chatId", title, instruction, kind, "localStart", "timeZone", visibility, "updatedAt")
      VALUES ($1, 'team', $1, 'chat', 'Report', 'Do it', 'once', now(), 'UTC', 'personal', now())`, [owner]);
  }
  for (const [id, owner] of [["dismissed", "ada"], ["expired", "ada"], ["left", "gone"], ["open", "ada"]]) {
    await client.query(`INSERT INTO reminder_occurrence(id, "reminderId", "scheduledAt", status) VALUES ($1, $2, now() + random() * interval '1 day', 'missed')`, [id, owner]);
  }
  const cache = (key, expires) => client.query(`INSERT INTO chat_state_cache(key_prefix, cache_key, value, expires_at, updated_at)
    VALUES ('openwaka:activity-dismissed', $1, '1', now() + $2::interval, '2026-12-20T03:04:05Z')`, [key, expires]);
  await cache("ada/dismissed", "2 days");
  await cache("ada/expired", "-1 minute");
  await cache("gone/left", "2 days");
  // Someone else's key for a run that is not theirs.
  await cache("gone/open", "2 days");
  await cache("ada/unknown", "2 days");
  await apply([migrations[index]]);
  const { rows } = await client.query(`SELECT "organizationId", "userId", kind, outcome, "occurrenceId", at::text FROM activity_item`);
  assert.deepEqual(rows, [{ organizationId: "team", userId: "ada", kind: "run", outcome: "dismissed", occurrenceId: "dismissed", at: "2026-12-20 03:04:05" }]);
  assert.equal((await client.query("SELECT count(*)::int AS count FROM chat_state_cache")).rows[0].count, 5, "the old rows stay");
});

test("existing teams start with personal custom tools off during migration, while new teams default to on", async (t) => {
  const name = "waka_test_personal_tools_" + randomUUID().replaceAll("-", "");
  const url = localDatabaseUrl(process.env.DATABASE_URL, name);
  await withAdmin(url, (admin) => admin.query(`CREATE DATABASE "${name}"`));
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  t.after(async () => { await client.end(); await dropDatabase(url); });
  const migrations = readMigrationFiles({ migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)) });
  const index = migrations.findIndex((migration) => migration.name === "20261230122207_personal_custom_tools");
  const apply = async (list) => { for (const statement of list.flatMap((migration) => migration.sql)) await client.query(statement); };
  assert.ok(index > 0);
  await apply(migrations.slice(0, index));
  await client.query("INSERT INTO organization(id, name, slug) VALUES ('existing', 'Existing team', 'existing-team')");
  await apply([migrations[index]]);
  assert.equal(
    (await client.query('SELECT "allowMemberCustomTools" FROM organization WHERE id = $1', ["existing"])).rows[0].allowMemberCustomTools,
    false,
  );
  await client.query("INSERT INTO organization(id, name, slug) VALUES ('fresh', 'New team', 'new-team')");
  assert.equal(
    (await client.query('SELECT "allowMemberCustomTools" FROM organization WHERE id = $1', ["fresh"])).rows[0].allowMemberCustomTools,
    true,
  );
});
