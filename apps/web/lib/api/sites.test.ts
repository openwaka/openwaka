import assert from "node:assert/strict";
import { after, test } from "node:test";
import { members, separateDatabase, testSite } from "./site-fixture";
import { randomUUID } from "node:crypto";
import { captureProductEvents } from "../analytics/capture-fixture";
import { docDataResponse, docDetailResponse, docDeleteResponse, docManageResponse, docRestoreResponse, docSitePreviewDiscardResponse, docSitePreviewPromoteResponse } from "./docs-api";
import { siteFiles, unpackSite } from "./site-source";
import { createSitePreview, publishSite, syncAllSites, syncTeamSites } from "./sites";
import { lockOrganization } from "../auth/team-limit";
import { createEventTrigger, eveMemoryObjectKey, webThreadId, db, docDataConfirmation, docDataSources, siteDatabase, siteMigrationStatements, tables, transaction, readDoc, readDocPdf, readDocSource, listDocs, withDeletionLock } from "@waka/db";
import { eq } from "drizzle-orm";
import { TestClient, makeTestOrg, dropTestOrgs, dropTestUsers } from "@waka/db/testing";


after(() => db.$client.end());

const file = (path: string, content: string) => ({ path, bytes: Buffer.from(content) });
const migration = file("migrations/002_records.sql", `
CREATE TABLE records (id int primary key, account text NOT NULL, value text);
CREATE TABLE internal (id int);
CREATE TABLE typed (account uuid);
INSERT INTO typed VALUES ('00000000-0000-4000-8000-000000000001');
INSERT INTO records VALUES (1,'A','one'), (2,'B','two');
INSERT INTO internal VALUES (1);`);

test("Site SQL recognizes nested comments, quoted strings and dollar bodies, and checks every statement", () => {
  const sql = `/* a; /* nested */ */ CREATE TYPE state AS ENUM ('don''t;'); -- ;
    INSERT INTO t VALUES ($body$x; DROP TABLE t;$body$); UPDATE t SET v = $$;$$;
    CREATE UNIQUE INDEX "i;" ON t(v); ALTER TYPE state ADD VALUE 'pending';
    ALTER TABLE t ADD COLUMN x numeric(5,2); ALTER TABLE t ADD CONSTRAINT c CHECK (x>0);`;
  assert.equal(siteMigrationStatements(sql).length, 7);
  for (const bad of ["DROP TABLE t", "DELETE FROM t", "ALTER TABLE t ADD COLUMN a int, DROP COLUMN b",
    "CREATE FUNCTION x()", "SET ROLE other", "TRUNCATE t", "ALTER TABLE t DISABLE ROW LEVEL SECURITY"]) {
    assert.throws(() => siteMigrationStatements("INSERT INTO t VALUES ('a;'); " + bad), e => String(e).includes(bad));
  }
});

test("Postgres policies isolate clients without filters, default deny and preserve applied migrations", async t => {
  const uri = await separateDatabase(t);
  const site = siteDatabase(uri);
  await site.migrate([members, migration]);
  await site.migrate([members, migration]);
  await assert.rejects(site.migrate([members, file(migration.path, migration.bytes + " ")]), /already ran/);
  const client = new TestClient({ connectionString: site.connection });
  await client.connect();
  try {
    const rows = async (sql: string) => (await client.query(sql)).rows;
    assert.deepEqual(await rows("SELECT * FROM records"), []);
    await client.query("SET waka.role='client'; SET waka.account='A'");
    assert.deepEqual(await rows("SELECT id FROM records"), [{ id: 1 }]);
    assert.deepEqual(await rows("SELECT * FROM internal"), []);
    await assert.rejects(rows("INSERT INTO records VALUES (3,'B','bad')"), /row-level/);
    await assert.rejects(rows("UPDATE records SET account = 'B'"), /row-level/);
    assert.deepEqual(await rows("UPDATE records SET value='ok' RETURNING id"), [{ id: 1 }]);
    assert.deepEqual(await rows("DELETE FROM records RETURNING id"), [{ id: 1 }]);
    await assert.rejects(rows("SELECT * FROM waka_private.members"), /permission denied/);
    assert.deepEqual(await rows("SELECT * FROM typed"), []);
    await client.query("SET waka.account='00000000-0000-4000-8000-000000000001'");
    assert.equal((await rows("SELECT * FROM typed")).length, 1);
    await client.query("SET waka.account='A'");
    assert.deepEqual(await rows("SELECT * FROM records"), []);
    await client.query("SET waka.role='team'");
    assert.deepEqual(await rows("SELECT * FROM records"), [{ id: 2, account: "B", value: "two" }]);
    assert.deepEqual(await rows("SELECT * FROM internal"), [{ id: 1 }]);
  } finally { await client.end(); }
  assert.equal((await site.data("select generate_series(1,300)", false)).count, 200);
  await assert.rejects(site.data("select 1;delete from records", false));
  await assert.rejects(site.data("WITH changed AS (DELETE FROM records RETURNING *) SELECT * FROM changed", false));
  const change = "UPDATE records SET value='new'";
  assert.equal((await site.data(change, true)).count, 1);
  await assert.rejects(site.data(change, true, 2), /count changed/);
  assert.deepEqual((await site.data("SELECT value FROM records", false)).rows, [{ value: "two" }]);
  await site.data(change, true, 1);
  assert.deepEqual((await site.data("SELECT value FROM records", false)).rows, [{ value: "new" }]);
});

test("Site sources protect the starter, reject unsafe paths and require membership checks", () => {
  const page = file("app/page.tsx", "await requireMember()");
  for (const path of [".env", ".env.local", "app/../lib/db.ts", "node_modules/a.ts", "lib/node_modules/a.ts", ".next/a.ts",
    "app/api/another/route.ts", "next.config.js", "app/x/page.tsx", "lib/actions.ts"]) {
    assert.throws(() => siteFiles([page, file(path, '"use server"; // nothing')]), /Invalid|requireMember/);
  }
  for (const code of ['const text = "requireTeam()"', "const ok = true; // requireMember()", "/* requireTeam() */"]) {
    assert.throws(() => siteFiles([page, file("app/nested/page.tsx", code)]), /requireMember/);
    assert.throws(() => siteFiles([page, file("lib/actions.ts", '"use server"; ' + code)]), /requireMember/);
  }
  assert.ok(siteFiles([file("app/page.tsx", "const a = <p>don't</p>;\nawait requireMember();\nconst b = <p>What's new</p>;")]));
  const link = { ...file("lib/other.ts", ""), type: "symlink" };
  assert.throws(() => siteFiles([page, link]), /Invalid/);
  assert.throws(() => siteFiles([page, ...Array.from({ length: 400 }, (_, i) => file("lib/" + i + ".ts", ""))]), /400/);
  const files = siteFiles([page, file("package.json", "bad"), file("lib/auth.ts", "bad"), file("lib/waka.ts", "bad")]);
  assert.match(files.find(f => f.path === "lib/waka.ts")!.bytes.toString(), /formId/);
  assert.ok(!files.some(f => f.bytes.toString() === "bad"));
});

test("publication checks both sign-in addresses and returns the shared-domain URL to readers", async t => {
  const org = await makeTestOrg(), user = randomUUID();
  t.after(async () => { await dropTestOrgs([org]); await dropTestUsers([user]); });
  await db.insert(tables.user).values({ id: user, email: user + "@example.com", emailVerified: true, name: "Member" });
  await db.insert(tables.member).values({ id: user, organizationId: org, userId: user, role: "member" });
  const { publish, calls, blobs } = await testSite(t, org, user);
  process.env.WAKA_SITES_DOMAIN = "sites.example.org";
  const { doc } = await publish();
  const detail = await (await docDetailResponse(doc.id, user, undefined, blobs)).json();
  assert.match(detail.siteUrl, /^https:\/\/[a-z0-9]{25}\.sites\.example\.org$/);
  assert.deepEqual(calls.trustedOrigins, [detail.siteUrl]);
  assert.deepEqual(calls.liveChecks, [`waka-site-${doc.id}.vercel.app`, new URL(detail.siteUrl).hostname]);
  process.env.WAKA_SITES_DOMAIN = "";
  const restored = await (await docDetailResponse(doc.id, user, undefined, blobs)).json();
  assert.equal(restored.siteUrl, `https://waka-site-${doc.id}.vercel.app`);
});

test("a failed first publication can resume using the reserved Doc identity", async t => {
  const org = await makeTestOrg(), user = randomUUID();
  t.after(async () => { await dropTestOrgs([org]); await dropTestUsers([user]); });
  await db.insert(tables.user).values({ id: user, email: user + "@example.com", emailVerified: true, name: "Member" });
  await db.insert(tables.member).values({ id: user, organizationId: org, userId: user, role: "member" });
  const { actor, blobs, calls, member, page, publish, uri } = await testSite(t, org, user);
  calls.fail = true;
  await assert.rejects(publish(), /Retry with docId .* and expectedVersion 0/);
  const pending = await db.query.doc.findFirst({ where: { organizationId: org } });
  assert.ok(pending);
  assert.equal((await listDocs(actor)).total, 0);
  assert.equal(await db.query.eventSource.findFirst({ where: { id: "site_" + pending.id } }), undefined);
  // The Site may be live although its version was never saved, so its sign-in list still follows the team.
  await siteDatabase(uri).sync([{ email: user + "@example.com" }, { email: "left@example.com" }]);
  await syncTeamSites(org, db);
  assert.equal(await member("left@example.com"), undefined);
  assert.equal((await member(user + "@example.com")).role, "team");
  calls.projects = false;
  await syncTeamSites(org, db);
  Object.assign(calls, { projects: true, fail: false });
  const result = await publishSite({ actor, docId: pending.id, expectedVersion: 0, files: [page], blobs });
  assert.equal(result.doc.id, pending.id);
  assert.equal(result.version.number, 1);
  assert.equal((await listDocs(actor)).total, 1);
});

test("everyone on a Site's list gets a sign-in account, and existing accounts stay as they are", async t => {
  const org = await makeTestOrg(), user = randomUUID();
  t.after(async () => { await dropTestOrgs([org]); await dropTestUsers([user]); });
  await db.insert(tables.user).values({ id: user, email: user + "@example.com", emailVerified: true, name: "Member" });
  await db.insert(tables.member).values({ id: user, organizationId: org, userId: user, role: "member" });
  const { publish, uri } = await testSite(t, org, user);
  const run = async (sql: string) => {
    const client = new TestClient({ connectionString: uri });
    await client.connect();
    try { return (await client.query(sql)).rows; } finally { await client.end(); }
  };
  const accounts = () => run(`SELECT name, email, "emailVerified" AS verified, role FROM neon_auth."user" ORDER BY email`);
  await run(`CREATE SCHEMA neon_auth; CREATE TABLE neon_auth."user" (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL, email text NOT NULL UNIQUE, "emailVerified" boolean NOT NULL, role text);
    INSERT INTO neon_auth."user" (name, email, "emailVerified", role) VALUES ('Ana', 'ana@example.com', true, 'user')`);
  await publish();
  await siteDatabase(uri).sync(null, [{ email: "Ana@example.com", account: "A" }, { email: "leo@example.com", account: "B" }]);
  await siteDatabase(uri).sync(null);
  assert.deepEqual((await accounts()).filter(row => row.email !== user + "@example.com"), [
    { name: "Ana", email: "ana@example.com", verified: true, role: "user" },
    { name: "leo@example.com", email: "leo@example.com", verified: false, role: "user" },
  ]);
  assert.ok((await accounts()).some(row => row.email === user + "@example.com"), "teammates can sign in by email too");
});

test("a Site keeps approved code and stored data across build failure, access changes and restore, and deletes hosting first", async t => {
  const org = await makeTestOrg(), users = Array.from({ length: 4 }, () => randomUUID());
  t.after(async () => { await dropTestOrgs([org]); await dropTestUsers(users); });
  const [owner, admin, reader] = users;
  const email = (id: string) => id + "@example.com";
  for (const id of users) {
    await db.insert(tables.user).values({ id, email: email(id), emailVerified: id !== users[3], name: "Member" });
    await db.insert(tables.member).values({ id, organizationId: org, userId: id, role: id === admin ? "admin" : "member" });
  }
  const { actor, blobs, calls, member, page, publish, uri } = await testSite(t, org, owner);
  const events = captureProductEvents(t);
  const first = await publish([page, migration]);
  const created = await events.next();
  assert.equal(created.event, "waka_artifact_created");
  assert.equal(created.properties.source_format, "app");
  assert.ok(!JSON.stringify(created).includes("Test Site"));
  const docId = first.doc.id;
  const event = { organizationId: org, sourceId: "site_" + docId };
  const handler = await db.query.eventHandler.findFirst({ where: event });
  assert.equal(handler?.handlerType, "script");
  assert.equal(handler?.deliveryChannel, "web");
  assert.match(handler!.scriptSource!, /summary/);
  assert.match(handler!.scriptSource!, /link/);
  const input = { docId, actor, expectedVersion: 1, blobs, files: [file("app/page.tsx", "await requireTeam()"), migration] };
  assert.equal((await member(email(reader))).role, "team");
  assert.equal(await member(email(users[3])), undefined);
  assert.equal((await listDocs(actor)).items[0]?.kind, "site");
  const detail = await (await docDetailResponse(docId, reader, undefined, blobs)).json();
  assert.equal(detail.siteUrl, "https://waka-site-" + docId + ".vercel.app");
  assert.equal(detail.kind, "site");
  await assert.rejects(docDetailResponse(docId, null, undefined, blobs), /not_found/);
  await assert.rejects(docDataResponse({ docId, userId: reader }), /site_data_unsupported/);
  await assert.rejects(readDocPdf({ docId, ...actor, blobs }, async () => Buffer.alloc(0)), /site_pdf/);
  await assert.rejects(docManageResponse(actor, docId, { visibility: "public", confirmPublic: true }), /site_requires_sign_in/);
  await docManageResponse(actor, docId, { visibility: "specific", sharedMemberIds: [reader] });
  assert.equal((await member(email(reader))).role, "team");
  await docManageResponse(actor, docId, { sharedMemberIds: [] });
  assert.equal(await member(email(reader)), undefined);
  for (const id of [owner, admin]) assert.equal((await member(email(id))).role, "team");
  await assert.rejects(docDetailResponse(docId, reader, undefined, blobs), /not_found/);
  await docManageResponse(actor, docId, { visibility: "team" });
  assert.equal((await member(email(reader))).role, "team");
  await siteDatabase(uri).sync(null, [{ email: "client@example.com", account: "A" }]);
  await syncAllSites();
  assert.equal((await member(email(reader))).role, "team");
  assert.equal((await member("client@example.com")).account, "A");
  await assert.rejects(publishSite({ ...input, actor: { ...actor, userId: reader } }), /forbidden/);
  await withDeletionLock("waka:delete-org:" + org, async () => {
    await assert.rejects(publishSite(input), /in progress/);
  });
  calls.fail = true;
  const people = [{ email: "new@example.com", account: "B" }];
  await assert.rejects(publishSite({ ...input, people }), /compile failure/);
  assert.equal(await member(people[0].email), undefined);
  assert.equal((await readDoc({ ...actor, docId })).currentVersion, 1);
  calls.fail = false;
  assert.equal((await publishSite({ ...input, people })).version.number, 2);
  assert.equal((await member(people[0].email)).account, "B");
  await assert.rejects(publishSite(input), /version_conflict/);
  // A team that is no longer enabled keeps access changes and removal, and gets no new versions.
  const enabled = process.env.WAKA_SITES_ORGS;
  process.env.WAKA_SITES_ORGS = "";
  await assert.rejects(publishSite({ ...input, expectedVersion: 2 }), /not enabled/);
  await syncTeamSites(org, db);
  process.env.WAKA_SITES_ORGS = enabled;
  await siteDatabase(uri).data("UPDATE internal SET id=42", true, 1);
  const restored = await docRestoreResponse(actor, docId, { confirmRestore: true, version: 1, expectedVersion: 2 }, blobs);
  assert.deepEqual(await restored.json(), { id: docId, version: 3, storedDataRestored: false });
  assert.equal(calls.builds, 4);
  assert.deepEqual((await db.query.eventHandler.findMany({ where: event })).map(h => h.id), [handler!.id]);
  const { source } = await readDocSource({ ...actor, docId, blobs });
  assert.deepEqual((await unpackSite(source)).find(f => f.path === page.path)?.bytes, page.bytes);
  assert.deepEqual((await siteDatabase(uri).data("SELECT * FROM internal", false)).rows, [{ id: 42 }]);
  process.env.WAKA_SITES_ORGS = "";
  const extra = await createEventTrigger(actor, { sourceId: event.sourceId }, { title: "Orders", instruction: "Summarize orders." });
  const [chat] = await db.insert(tables.chat).values({
    organizationId: org, platform: "web", channelId: webThreadId(owner), chatType: "p2p", threadRootId: owner,
  }).returning();
  const memoryKey = eveMemoryObjectKey("task", [org, extra.handlerId, "org", "web", "direct", chat.id]);
  await blobs.objects().put(memoryKey, Buffer.from("field unit"));
  calls.removalError = true;
  await assert.rejects(docDeleteResponse(actor, docId, blobs), /retry/);
  assert.equal((await readDoc({ ...actor, docId })).currentVersion, 3);
  await db.insert(tables.docDomain).values({ hostname: "site-delete.example", organizationId: org, docId });
  assert.ok(await blobs.objects().head(memoryKey));
  calls.removalError = false;
  await docDeleteResponse(actor, docId, blobs);
  assert.equal(await blobs.objects().head(memoryKey), null);
  assert.deepEqual(calls.removed, ["api.vercel.com", "console.neon.tech"]);
  assert.equal(await db.query.docDomain.findFirst({ where: { hostname: "site-delete.example" } }), undefined);
  await assert.rejects(docDeleteResponse(actor, docId, blobs), /not_found/);
  assert.equal(calls.removed.length, 2);
  assert.equal(await db.query.eventSource.findFirst({ where: { id: event.sourceId } }), undefined);
  assert.equal(await db.query.eventHandler.findFirst({ where: event }), undefined);
});

test("Site previews isolate database and manager-only access, and promote or discard cleanly", async t => {
  const org = await makeTestOrg(), users = Array.from({ length: 3 }, () => randomUUID());
  t.after(async () => { await dropTestOrgs([org]); await dropTestUsers(users); });
  const [owner, admin, teammate] = users;
  const email = (id: string) => id + "@example.com";
  for (const id of users) {
    await db.insert(tables.user).values({ id, email: email(id), emailVerified: true, name: "Member" });
    await db.insert(tables.member).values({ id, organizationId: org, userId: id, role: id === admin ? "admin" : "member" });
  }
  const { actor, blobs, calls, member, page, publish, uri, previewUri } = await testSite(t, org, owner);
  const first = await publish([page, migration]);
  const docId = first.doc.id;
  await siteDatabase(uri).sync(null, [{ email: "client@example.com", account: "A" }]);
  await siteDatabase(uri).data("UPDATE records SET value='live-only' WHERE id=1", true, 1);

  const updatedPage = file("app/page.tsx", "export default async function Page(){ await requireMember(); return 'v2'; }");
  const migration3 = file("migrations/003_notes.sql", "CREATE TABLE notes (id int primary key, account text NOT NULL, body text); INSERT INTO notes VALUES (1, 'A', 'preview-seed');");

  // Non-manager teammate cannot create preview.
  await assert.rejects(createSitePreview({ actor: { organizationId: org, userId: teammate }, docId, expectedVersion: 1, changes: "Add notes", files: [updatedPage, migration, migration3], blobs }), /forbidden/);

  // Create preview: deploys preview target & Neon preview branch, does NOT touch live version or live DB.
  const preview = await createSitePreview({ actor, docId, expectedVersion: 1, changes: "Add notes view", files: [updatedPage, migration, migration3], blobs });
  assert.equal(preview.previewUrl, "https://waka-prev-" + docId + ".vercel.app");
  assert.equal(calls.previewBuilds, 1);
  assert.equal(calls.builds, 1, "creating a preview never triggers a production build");
  assert.equal(calls.previewBranch, true);
  assert.equal(calls.previewAlias, "waka-prev-" + docId + ".vercel.app");
  assert.equal((await readDoc({ ...actor, docId })).currentVersion, 1);

  // Only creator and admins can sign in to preview; clients and non-admin teammates are excluded.
  assert.equal((await member(email(owner), true)).role, "team");
  assert.equal((await member(email(admin), true)).role, "team");
  assert.equal(await member(email(teammate), true), undefined);
  assert.equal(await member("client@example.com", true), undefined);
  // Live DB still has client and teammate intact.
  assert.equal((await member("client@example.com", false)).account, "A");
  assert.equal((await member(email(teammate), false)).role, "team");

  // Mutating preview DB never affects live DB.
  await siteDatabase(previewUri).data("UPDATE records SET value='mutated-in-preview' WHERE id=1", true, 1);
  assert.deepEqual((await siteDatabase(uri).data("SELECT value FROM records WHERE id=1", false)).rows, [{ value: "live-only" }]);

  // Reader API exposes sitePreview ONLY to creator/admin, never to non-admin teammate.
  const ownerDetail = await (await docDetailResponse(docId, owner, undefined, blobs)).json();
  assert.equal(ownerDetail.sitePreview?.previewUrl, preview.previewUrl);
  assert.equal(ownerDetail.sitePreview?.changes, "Add notes view");
  const teammateDetail = await (await docDetailResponse(docId, teammate, undefined, blobs)).json();
  assert.equal(teammateDetail.sitePreview, null);

  // Demoting admin and syncing immediately revokes their preview sign-in too.
  await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, admin));
  await syncTeamSites(org, db);
  assert.equal(await member(email(admin), true), undefined);
  assert.equal((await member(email(owner), true)).role, "team");
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, admin));

  // Discard preview cleans up alias, Neon preview branch and blobs without touching live.
  await assert.rejects(docSitePreviewDiscardResponse({ organizationId: org, userId: teammate }, docId, blobs), /forbidden/);
  const discarded = await (await docSitePreviewDiscardResponse(actor, docId, blobs)).json();
  assert.deepEqual(discarded, { discarded: true });
  assert.equal(calls.previewBranch, false);
  assert.equal(calls.previewAlias, "");
  assert.equal((await (await docDetailResponse(docId, owner, undefined, blobs)).json()).sitePreview, null);
  assert.equal((await readDoc({ ...actor, docId })).currentVersion, 1);

  // Create a fresh preview, verify failed rebuild clears stale metadata & orphaned branch, and pin sourceSha256 on promote.
  const firstPreview = await createSitePreview({ actor, docId, expectedVersion: 1, changes: "Draft 1", files: [updatedPage, migration, migration3], blobs });
  calls.previewFail = true;
  await assert.rejects(createSitePreview({ actor, docId, expectedVersion: 1, changes: "Broken draft", files: [updatedPage, migration, migration3], blobs }), /compile failure/);
  calls.previewFail = false;
  assert.equal(calls.previewBranch, false, "failed preview creation cleans up the preview branch");
  assert.equal((await (await docDetailResponse(docId, owner, undefined, blobs)).json()).sitePreview, null, "failed rebuild clears stale preview card");

  const finalPreview = await createSitePreview({ actor, docId, expectedVersion: 1, changes: "Ship notes view", files: [updatedPage, migration, migration3], blobs });
  assert.equal(finalPreview.sourceSha256, firstPreview.sourceSha256);
  await assert.rejects(docSitePreviewPromoteResponse({ organizationId: org, userId: teammate }, docId, { expectedVersion: 1, sourceSha256: finalPreview.sourceSha256 }, blobs), /forbidden/);
  await assert.rejects(docSitePreviewPromoteResponse(actor, docId, { expectedVersion: 9, sourceSha256: finalPreview.sourceSha256 }, blobs), /version_conflict/);
  await assert.rejects(docSitePreviewPromoteResponse(actor, docId, { expectedVersion: 1, sourceSha256: "0".repeat(64) }, blobs), /version_conflict/);
  const promoted = await (await docSitePreviewPromoteResponse(actor, docId, { expectedVersion: 1, sourceSha256: finalPreview.sourceSha256 }, blobs)).json();
  assert.deepEqual(promoted, { id: docId, version: 2, siteUrl: "https://waka-site-" + docId + ".vercel.app" });
  assert.equal(calls.builds, 2);
  assert.equal(calls.previewBranch, false);
  assert.equal((await (await docDetailResponse(docId, owner, undefined, blobs)).json()).sitePreview, null);
  assert.deepEqual((await siteDatabase(uri).data("SELECT value FROM records WHERE id=1", false)).rows, [{ value: "live-only" }]);
  assert.deepEqual((await siteDatabase(uri).data("SELECT body FROM notes WHERE id=1", false)).rows, [{ body: "preview-seed" }]);
  assert.equal((await member("client@example.com", false)).account, "A");
});

test("WAKA_SITES_ORGS=paid and WAKA_SITES_MAX_PER_ORG gate team access and Site count", async t => {
  const org = await makeTestOrg(), owner = randomUUID();
  t.after(async () => { await dropTestOrgs([org]); await dropTestUsers([owner]); });
  await db.insert(tables.user).values({ id: owner, email: owner + "@example.com", emailVerified: true, name: "Owner" });
  await db.insert(tables.member).values({ id: owner, organizationId: org, userId: owner, role: "admin" });
  const { actor, blobs, calls, page, publish } = await testSite(t, org, owner);

  // With billing on and WAKA_SITES_ORGS=paid, a free org is blocked until it has paid credits/subscription.
  process.env.WAKA_BILLING = "1";
  process.env.WAKA_SITES_ORGS = "paid";
  await assert.rejects(publish([page]), /not enabled/);

  await db.insert(tables.creditGrant).values({
    id: randomUUID(), organizationId: org, source: "top_up", amountMicros: BigInt(10_000_000), remainingMicros: BigInt(10_000_000),
    stripeInvoiceId: "in_" + randomUUID(),
  });

  // Cap at 1 Site per team: a failed first build does not burn the slot, a new publish succeeds, and retrying the failed Doc is refused.
  process.env.WAKA_SITES_MAX_PER_ORG = "1";
  calls.fail = true;
  let failedDocId = "";
  await assert.rejects(publish([page]), (err: Error) => {
    failedDocId = /Retry with docId ([\w-]+)/.exec(err.message)?.[1] ?? "";
    return Boolean(failedDocId);
  });
  calls.fail = false;

  const first = await publish([page]);
  assert.equal((await publishSite({ actor, docId: first.doc.id, expectedVersion: 1, files: [page], blobs })).version.number, 2);
  await assert.rejects(publish([page]), /limit of 1 Sites with sign-in/);
  await assert.rejects(publishSite({ actor, docId: failedDocId, expectedVersion: 0, files: [page], blobs }), /limit of 1 Sites with sign-in/);
  await docDeleteResponse(actor, first.doc.id, blobs);
  const replacement = await publish([page]);
  assert.equal(replacement.version.number, 1);
  delete process.env.WAKA_SITES_MAX_PER_ORG;
});

test("membership changes and Site access sync do not block on an in-flight Site build", async t => {
  const org = await makeTestOrg(), users = [randomUUID(), randomUUID()];
  t.after(async () => { await dropTestOrgs([org]); await dropTestUsers(users); });
  const [owner, teammate] = users;
  const email = (id: string) => id + "@example.com";
  for (const id of users) {
    await db.insert(tables.user).values({ id, email: email(id), emailVerified: true, name: "Member" });
    await db.insert(tables.member).values({ id, organizationId: org, userId: id, role: id === owner ? "admin" : "member" });
  }
  const { actor, blobs, member, page, publish } = await testSite(t, org, owner);
  const first = await publish([page]);
  const docId = first.doc.id;
  assert.equal((await member(email(teammate))).role, "team");

  // Intercept the second Vercel deployment call and pause mid-build.
  let enteredBuild!: () => void;
  let finishBuild!: () => void;
  const inBuild = new Promise<void>(resolve => { enteredBuild = resolve; });
  const resumeBuild = new Promise<void>(resolve => { finishBuild = resolve; });
  const originalFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url instanceof Request ? url.url : url);
    if (u.includes("api.vercel.com/v13/deployments") && init?.method === "POST") {
      enteredBuild();
      await resumeBuild;
    }
    return originalFetch(url, init);
  });

  const buildPromise = publishSite({
    actor, docId, expectedVersion: 1,
    files: [file("app/page.tsx", "export default async function Page(){ await requireMember(); return 'v2'; }")],
    people: [{ email: "client@example.com", account: "North" }],
    blobs,
  });
  await inBuild;

  // Deleting the Site mid-build is cleanly rejected by the per-Site lock.
  await assert.rejects(docDeleteResponse(actor, docId, blobs), /in progress/);

  // Removing a teammate under lockOrganization + syncTeamSites completes immediately during the build.
  await transaction(async tx => {
    await lockOrganization(tx, org);
    await tx.delete(tables.member).where(eq(tables.member.id, teammate));
    await syncTeamSites(org, tx);
  }, { timeout: 5_000 });
  assert.equal(await member(email(teammate)), undefined, "removed teammate loses Site access immediately during build");

  // Finish the build: version 2 commits, new client is added, and the removed teammate stays removed.
  finishBuild();
  const updated = await buildPromise;
  assert.equal(updated.version.number, 2);
  assert.equal(await member(email(teammate)), undefined, "post-build sync keeps removed teammate out");
  assert.equal((await member("client@example.com")).account, "North");
});

test("pre-build sync never writes back a removed teammate, personal live-data restore checks owner before deploy, and mid-build rename rolls back", async t => {
  const org = await makeTestOrg(), users = [randomUUID(), randomUUID()];
  t.after(async () => { await dropTestOrgs([org]); await dropTestUsers(users); });
  const [owner, admin] = users;
  const email = (id: string) => id + "@example.com";
  for (const id of users) {
    await db.insert(tables.user).values({ id, email: email(id), emailVerified: true, name: "Member" });
    await db.insert(tables.member).values({ id, organizationId: org, userId: id, role: id === admin ? "admin" : "member" });
  }
  const { actor, blobs, calls, member, page } = await testSite(t, org, owner);

  // 1. Publish v1 with a personal live-data source owned by `owner`.
  const [conn] = await db.insert(tables.connection).values({
    organizationId: org, provider: "crm", ownerMemberId: owner, accountLabel: "Owner CRM", status: "active",
    remoteUserId: "remote", connectedAccountId: "conn-personal-1", providerConfigId: "config", remoteProjectId: "project",
  }).returning();
  const personalSource = [{
    name: "orders", memberId: owner, connectionId: conn!.id, customApiId: null, mcpServerId: null,
    operation: "crm.list_orders", input: {}, selection: { rows: "items", fields: ["id"] }, refreshMinutes: 60,
  }];
  const livePage = file("app/page.tsx", `import { requireMember } from "@/lib/member";\nimport { liveData } from "@/lib/waka";\nexport default async function Page(){ await requireMember(); await liveData("orders"); return null; }`);
  const confirmV1 = await docDataConfirmation(null, personalSource, "team", []);
  const v1 = await publishSite({ actor, blobs, title: "Owner Portal", files: [livePage], data: personalSource, confirmData: confirmV1 });
  const docId = v1.doc.id;
  assert.equal(calls.liveDeployment, "build-1");

  // Publish v2 without live data.
  const v2 = await publishSite({ actor, docId, expectedVersion: 1, blobs, files: [page], data: [] });
  assert.equal(v2.version.number, 2);
  assert.equal(calls.liveDeployment, "build-2");

  // 2. Another admin restoring v1 (with owner's personal live data) is refused with data_owner_required BEFORE any Vercel deploy.
  const buildsBeforeRestore = calls.builds;
  const v1Sources = await docDataSources(v1.version.id);
  const restoreConfirm = await docDataConfirmation(v1.version.id, v1Sources, "team", []);
  await assert.rejects(
    docRestoreResponse({ organizationId: org, userId: admin }, docId, { confirmRestore: true, version: 1, expectedVersion: 2, confirmData: restoreConfirm }, blobs),
    /data_owner_required/,
  );
  assert.equal(calls.builds, buildsBeforeRestore, "data_owner_required must fail before triggering any Vercel deployment");

  // 3. Removing a teammate after publishSite starts (during Neon lookup) followed by a failed build never writes them back.
  const third = randomUUID();
  t.after(() => dropTestUsers([third]));
  await db.insert(tables.user).values({ id: third, email: email(third), emailVerified: true, name: "Leaving" });
  await db.insert(tables.member).values({ id: third, organizationId: org, userId: third, role: "member" });
  await syncTeamSites(org, db);
  assert.equal((await member(email(third))).role, "team");

  let removedDuringNeon = false;
  const baseFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url instanceof Request ? url.url : url);
    if (!removedDuringNeon && u.includes("console.neon.tech") && u.includes("/connection_uri")) {
      removedDuringNeon = true;
      await transaction(async tx => {
        await lockOrganization(tx, org);
        await tx.delete(tables.member).where(eq(tables.member.id, third));
        await syncTeamSites(org, tx);
      });
    }
    return baseFetch(url, init);
  });
  calls.fail = true;
  await assert.rejects(publishSite({ actor, docId, expectedVersion: 2, blobs, files: [page] }), /compile failure/);
  calls.fail = false;
  assert.equal(removedDuringNeon, true);
  assert.equal(await member(email(third)), undefined, "removed teammate must stay removed even after a failed build");

  // 4. Renaming the Doc mid-build rejects with version_conflict AND rolls back Vercel to the previous deployment (build-2).
  let enteredBuild!: () => void;
  let finishBuild!: () => void;
  const inBuild = new Promise<void>(resolve => { enteredBuild = resolve; });
  const resumeBuild = new Promise<void>(resolve => { finishBuild = resolve; });
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url instanceof Request ? url.url : url);
    if (u.includes("api.vercel.com/v13/deployments") && init?.method === "POST") {
      enteredBuild();
      await resumeBuild;
    }
    return baseFetch(url, init);
  });
  const renameBuild = publishSite({ actor, docId, expectedVersion: 2, blobs, files: [page] });
  await inBuild;
  await docManageResponse(actor, docId, { title: "Renamed Portal" });
  finishBuild();
  await assert.rejects(renameBuild, /version_conflict/);
  assert.equal(calls.liveDeployment, "build-2", "Vercel must roll back to build-2 when publishDoc rejects after deploy");
  assert.ok(calls.rollbacks.includes("build-2"));
});

test("Site publish and preview set Neon Auth application name only after success and never fail when config update errors", async t => {
  const org = await makeTestOrg(), user = randomUUID();
  t.after(async () => { await dropTestOrgs([org]); await dropTestUsers([user]); });
  await db.insert(tables.user).values({ id: user, email: user + "@example.com", emailVerified: true, name: "Owner" });
  await db.insert(tables.member).values({ id: user, organizationId: org, userId: user, role: "owner" });
  const { actor, blobs, calls, page, publish } = await testSite(t, org, user);
  const warnings = t.mock.method(console, "warn", () => {});

  // 1. Failed initial deploy never sets Neon Auth app name.
  calls.fail = true;
  await assert.rejects(publish(), /compile failure/);
  assert.deepEqual(calls.authAppNames, []);
  calls.fail = false;

  // 2. First successful publish sets production auth app name to the Site title (even if auth/config errors, publish still succeeds).
  const pending = await db.query.doc.findFirst({ where: { organizationId: org } });
  assert.ok(pending);
  calls.authConfigFail = true;
  const v1 = await publishSite({ actor, docId: pending.id, expectedVersion: 0, files: [page], blobs });
  assert.equal(v1.version.number, 1);
  assert.deepEqual(calls.authAppNames, []);
  assert.equal(warnings.mock.calls.length, 1);
  assert.equal(warnings.mock.calls[0]?.arguments[0], "Failed to update Site auth application name");

  // 3. Subsequent publish succeeds and updates production auth app name cleanly.
  calls.authConfigFail = false;
  const v2 = await publishSite({ actor, docId: v1.doc.id, expectedVersion: 1, files: [page], blobs });
  assert.equal(v2.version.number, 2);
  assert.deepEqual(calls.authAppNames, [{ branch: "production", name: "Test Site" }]);

  // 4. Failed preview build never updates preview auth app name.
  calls.previewFail = true;
  await assert.rejects(
    createSitePreview({ actor, docId: v1.doc.id, expectedVersion: 2, changes: "Try preview", files: [page], blobs }),
    /compile failure/,
  );
  assert.deepEqual(calls.authAppNames, [{ branch: "production", name: "Test Site" }]);
  calls.previewFail = false;

  // 5. Preview auth/config error logs warning without failing or tearing down the preview.
  calls.authConfigFail = true;
  const previewWithWarn = await createSitePreview({ actor, docId: v1.doc.id, expectedVersion: 2, changes: "Preview with warn", files: [page], blobs });
  assert.equal(previewWithWarn.previewUrl, "https://waka-prev-" + v1.doc.id + ".vercel.app");
  assert.equal(warnings.mock.calls.length, 2);
  assert.deepEqual(calls.authAppNames, [{ branch: "production", name: "Test Site" }]);

  // 6. Successful preview sets preview branch auth app name to the Site title.
  calls.authConfigFail = false;
  const preview = await createSitePreview({ actor, docId: v1.doc.id, expectedVersion: 2, changes: "Preview ok", files: [page], blobs });
  assert.equal(preview.previewUrl, "https://waka-prev-" + v1.doc.id + ".vercel.app");
  assert.deepEqual(calls.authAppNames, [
    { branch: "production", name: "Test Site" },
    { branch: "preview", name: "Test Site" },
  ]);

  // 7. Rolling back a rejected publishDoc commit (version_conflict mid-build) never updates auth app name.
  const countBeforeConflict = calls.authAppNames.length;
  const baseFetch = globalThis.fetch;
  let enteredBuild!: () => void;
  let finishBuild!: () => void;
  const inBuild = new Promise<void>(resolve => { enteredBuild = resolve; });
  const resumeBuild = new Promise<void>(resolve => { finishBuild = resolve; });
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url instanceof Request ? url.url : url);
    if (u.includes("api.vercel.com/v13/deployments") && init?.method === "POST") {
      enteredBuild();
      await resumeBuild;
    }
    return baseFetch(url, init);
  });
  const renameBuild = publishSite({ actor, docId: v1.doc.id, expectedVersion: 2, blobs, files: [page] });
  await inBuild;
  await docManageResponse(actor, v1.doc.id, { title: "Renamed Mid-Build" });
  finishBuild();
  await assert.rejects(renameBuild, /version_conflict/);
  assert.equal(calls.authAppNames.length, countBeforeConflict);
});

test("Site publish and preview support renaming atomically while preserving old-title conflict checks", async t => {
  const org = await makeTestOrg(), user = randomUUID();
  t.after(async () => { await dropTestOrgs([org]); await dropTestUsers([user]); });
  await db.insert(tables.user).values({ id: user, email: user + "@example.com", emailVerified: true, name: "Owner" });
  await db.insert(tables.member).values({ id: user, organizationId: org, userId: user, role: "owner" });
  const { actor, blobs, calls, page, publish } = await testSite(t, org, user);

  const v1 = await publish([page, migration]);
  const docId = v1.doc.id;
  assert.equal(v1.doc.title, "Test Site");
  assert.equal(calls.lastDeployTitle, "Test Site");

  // 1. Failed deploy with a new title leaves Waka DB title, version, and Neon Auth app name unchanged.
  calls.fail = true;
  await assert.rejects(
    publishSite({ actor, docId, expectedVersion: 1, title: "Client room", blobs, files: [page, migration] }),
    /compile failure/,
  );
  calls.fail = false;
  assert.equal((await readDoc({ ...actor, docId })).doc.title, "Test Site");
  assert.equal((await readDoc({ ...actor, docId })).currentVersion, 1);
  assert.deepEqual(calls.authAppNames, [{ branch: "production", name: "Test Site" }]);

  // 2. Successful publishSite update with a new title deploys WAKA_SITE_TITLE, saves title atomically, and updates Neon Auth name.
  const v2 = await publishSite({ actor, docId, expectedVersion: 1, title: "Client room", blobs, files: [page, migration] });
  assert.equal(v2.version.number, 2);
  assert.equal(v2.doc.title, "Client room");
  assert.equal(calls.lastDeployTitle, "Client room");
  assert.equal((await readDoc({ ...actor, docId })).doc.title, "Client room");
  const snapshotStream = await blobs.objects().openStream(`${org}/docs/${docId}/${v2.version.id}/index.html`);
  assert.ok(snapshotStream);
  const snapshotHtml = await new Response(snapshotStream.body).text();
  assert.match(snapshotHtml, /<title>Client room<\/title>/);
  assert.deepEqual(calls.authAppNames.at(-1), { branch: "production", name: "Client room" });

  // 3. Preview with a new title deploys preview with WAKA_SITE_TITLE, sets preview Neon Auth name, and keeps live title untouched until promote.
  const preview = await createSitePreview({ actor, docId, expectedVersion: 2, title: "Client lounge", changes: "Rename to Client lounge", files: [page, migration], blobs });
  assert.equal(preview.title, "Client lounge");
  assert.equal(preview.baseTitle, "Client room");
  assert.equal(calls.lastPreviewTitle, "Client lounge");
  assert.deepEqual(calls.authAppNames.at(-1), { branch: "preview", name: "Client lounge" });
  assert.equal((await readDoc({ ...actor, docId })).doc.title, "Client room");
  const detail = await (await docDetailResponse(docId, user, undefined, blobs)).json();
  assert.equal(detail.sitePreview?.title, "Client lounge");

  // Discarding the preview leaves the live title untouched.
  await docSitePreviewDiscardResponse(actor, docId, blobs);
  assert.equal((await readDoc({ ...actor, docId })).doc.title, "Client room");

  // Promoting a rename preview applies the new title live, in Waka DB, and in production Neon Auth.
  const preview2 = await createSitePreview({ actor, docId, expectedVersion: 2, title: "Client lounge", changes: "Rename to Client lounge", files: [page, migration], blobs });
  const promotedRes = await docSitePreviewPromoteResponse(actor, docId, { expectedVersion: 2, sourceSha256: preview2.sourceSha256 }, blobs);
  assert.equal((await promotedRes.json()).version, 3);
  assert.equal(calls.lastDeployTitle, "Client lounge");
  assert.equal((await readDoc({ ...actor, docId })).doc.title, "Client lounge");
  assert.deepEqual(calls.authAppNames.at(-1), { branch: "production", name: "Client lounge" });

  // 4. Concurrent rename while a rename preview is pending blocks promote with version_conflict.
  const preview3 = await createSitePreview({ actor, docId, expectedVersion: 3, title: "Preview Title", changes: "Rename again", files: [page, migration], blobs });
  await docManageResponse(actor, docId, { title: "Web Renamed Title" });
  await assert.rejects(
    docSitePreviewPromoteResponse(actor, docId, { expectedVersion: 3, sourceSha256: preview3.sourceSha256 }, blobs),
    /version_conflict/,
  );
  await docSitePreviewDiscardResponse(actor, docId, blobs);

  // 5. Concurrent rename mid-build while publishSite is renaming rejects against OLD title, rolls back Vercel, and skips Neon Auth update.
  const authCountBeforeConflict = calls.authAppNames.length;
  const baseFetch = globalThis.fetch;
  let enteredBuild!: () => void;
  let finishBuild!: () => void;
  const inBuild = new Promise<void>(resolve => { enteredBuild = resolve; });
  const resumeBuild = new Promise<void>(resolve => { finishBuild = resolve; });
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url instanceof Request ? url.url : url);
    if (u.includes("api.vercel.com/v13/deployments") && init?.method === "POST") {
      enteredBuild();
      await resumeBuild;
    }
    return baseFetch(url, init);
  });
  const liveBefore = calls.liveDeployment;
  const conflictingRename = publishSite({ actor, docId, expectedVersion: 3, title: "My Rename", blobs, files: [page, migration] });
  await inBuild;
  await docManageResponse(actor, docId, { title: "Concurrent Rename" });
  finishBuild();
  await assert.rejects(conflictingRename, /version_conflict/);
  assert.equal(calls.liveDeployment, liveBefore);
  assert.equal((await readDoc({ ...actor, docId })).doc.title, "Concurrent Rename");
  assert.equal(calls.authAppNames.length, authCountBeforeConflict);
});
