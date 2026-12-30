import * as tables from "./schema";
import { db, requireRow } from "./client";
import { and, eq, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { after, test } from "node:test";

import { MemoryBlobStore, makeTestOrg, makeTestUser, makeTestMember, dropTestOrgs, dropTestUsers } from "@waka/db/testing";
import { teamDocPublisher, teamDocReader, openDocHtml, listDocVersions, listDocAccessMembers, publishDoc as publishSnapshot, readDocCarryForwardAttachments, readDocSource, readDoc, readDocHtml, readDocPdf, listDocs, listDocAttachments, openDocAttachment, restoreDoc, updateDoc, deleteDoc, pruneDocArtifacts, validateDocHtml, DOC_MAX_BYTES } from "./docs";
import { readFile } from "node:fs/promises";
import { DOC_FONT_BASE64, DOC_FONT_FACE } from "./doc-font";
import { DOC_UI_KIT } from "./doc-ui-kit";
const orgs: string[] = [], users: string[] = [];
async function setup() {
  const organizationId = await makeTestOrg(); orgs.push(organizationId);
  const userId = await makeTestUser(); users.push(userId); await makeTestMember(organizationId, userId);
  return { actor: { organizationId, userId }, blobs: new MemoryBlobStore() };
}
const html = (s: string) => Buffer.from(`<!doctype html><html><body>${s}</body></html>`);
const publishDoc = (input: Omit<Parameters<typeof publishSnapshot>[0], "source" | "assets"> & { source?: Uint8Array; assets?: import("./doc-source").DocAsset[] }) => publishSnapshot({ ...input, source: input.source ?? Buffer.from(new TextDecoder().decode(input.bytes).replace(/<[^>]*>/g, "") || "fixture"), assets: input.assets ?? [] });
after(async () => { await dropTestOrgs(orgs); await dropTestUsers(users); await db.$client.end(); });
test("immutable versions, no-op, concurrent stale edits, restore and rename", async () => {
  const s = await setup(); const a = await publishDoc({ ...s, title: "文档", bytes: html("one") });
  const id = a.doc.id;
  const unchanged = await publishDoc({ ...s, docId: id, expectedVersion: 1, bytes: html("one") });
  assert.equal(unchanged.changed, false);
  const race = await Promise.allSettled(["two", "three"].map(v => publishDoc({ ...s, docId: id, expectedVersion: 1, bytes: html(v) })));
  assert.equal(race.filter(r => r.status === "fulfilled").length, 1);
  assert.match(String((race.find(r => r.status === "rejected") as PromiseRejectedResult).reason), /version_conflict/);
  await assert.rejects(publishDoc({ ...s, docId: id, bytes: html("x") }), /invalid_doc/);
  await assert.rejects(publishDoc({ ...s, docId: id, expectedVersion: 2, title: "rename", bytes: html("x") }), /invalid_doc/);
  await updateDoc(s.actor, id, { title: "新标题" });
  const r = await restoreDoc(s.actor, id, 1, 2, s.blobs); assert.equal(r.version.number, 3);
  const old = await readDocHtml({ docId: id, version: 1, userId: s.actor.userId, blobs: s.blobs });
  assert.equal(Buffer.from(old.bytes).toString(), html("one").toString()); assert.equal(old.doc.title, "新标题");
  assert.equal((await listDocs(s.actor, { query: "新标题", limit: 1 })).items.length, 1);
  await assert.rejects(listDocs(s.actor, { offset: -1 }), /invalid_doc/);
});
test("PDF exports cache a rendered snapshot by version and check access before reading the cache", async (t) => {
  const { actor, blobs } = await setup();
  const first = await publishDoc({ actor, blobs, title: "Report", bytes: html("first") });
  const docId = first.doc.id;
  const pdf = Buffer.from("%PDF-1.7 fixture");
  const render = t.mock.fn(async (bytes: Uint8Array) => {
    assert.equal(Buffer.from(bytes).toString(), html("first").toString());
    return pdf;
  });
  const input = { docId, userId: actor.userId, blobs };
  const pdfKey = `${actor.organizationId}/docs/${docId}/${first.version.id}/index.pdf`;
  assert.equal((await readDocPdf(input, render)).version.id, first.version.id);
  assert.equal(Buffer.from((await blobs.objects().get(pdfKey))!.bytes).toString(), pdf.toString());

  // A cache hit needs neither the original HTML object nor a new render.
  await blobs.objects().delete(pdfKey.replace(/pdf$/, "html"));
  assert.deepEqual(Buffer.from((await readDocPdf(input, render)).bytes), pdf);
  assert.equal(render.mock.callCount(), 1);
  await assert.rejects(readDocPdf({ docId, blobs }, render), /not_found/);
  await updateDoc(actor, docId, { visibility: "public" });
  assert.deepEqual(Buffer.from((await readDocPdf({ docId, blobs, snapshot: first.version.sourceSha256 }, render)).bytes), pdf);

  const second = await publishDoc({ actor, blobs, docId, expectedVersion: 1, bytes: html("second") });
  const nextPdf = Buffer.from("%PDF-1.7 second");
  assert.deepEqual(Buffer.from((await readDocPdf(input, async (bytes) => {
    assert.equal(Buffer.from(bytes).toString(), html("second").toString());
    return nextPdf;
  })).bytes), nextPdf);
  assert.equal((await readDocPdf({ ...input, version: 1 }, render)).version.id, first.version.id);
  assert.equal(render.mock.callCount(), 1);
  await assert.rejects(readDocPdf({ docId, blobs, snapshot: first.version.sourceSha256 }, render), /not_found/);

  await deleteDoc(actor, docId, blobs);
  assert.equal(await blobs.objects().get(pdfKey), null);
  assert.equal(await blobs.objects().get(pdfKey.replace(first.version.id, second.version.id)), null);
});
test("team services can publish and revise team-owned Docs without a member or cross-team access", async () => {
  const s = await setup(), other = await setup();
  const actor = teamDocPublisher(s.actor.organizationId);
  const create = { ...s, actor, title: "Notes", bytes: html("one") };
  const { doc } = await publishDoc(create);
  assert.equal(doc.createdByUserId, null);
  assert.equal((await listDocs(actor)).items[0].canManage, true);
  assert.equal((await readDoc({ ...actor, docId: doc.id })).canManage, true);
  assert.equal((await readDoc({ ...teamDocReader(actor.organizationId), docId: doc.id })).canManage, false);
  const edit = { ...s, actor, docId: doc.id, expectedVersion: 1, bytes: html("two") };
  await assert.rejects(publishDoc({ ...edit, actor: teamDocPublisher(other.actor.organizationId) }), /not_found/);
  await assert.rejects(publishDoc({ ...edit, actor: JSON.parse(JSON.stringify(actor)) }), /not_found/);
  assert.equal((await publishDoc(edit)).version.createdByUserId, null);
  const owned = await publishDoc({ ...create, actor: s.actor });
  await assert.rejects(publishDoc({ ...edit, docId: owned.doc.id }), /forbidden/);
});

test("membership, sharing, anonymous history, cross-team isolation and revocation", async () => {
  const s = await setup(), other = await setup(); const a = await publishDoc({ ...s, title: "private", bytes: html("one") });
  const id = a.doc.id;
  await assert.rejects(readDoc({ docId: id }), /not_found/);
  const reader = teamDocReader(s.actor.organizationId);
  assert.equal((await listDocs(reader)).items[0].canManage, false);
  const source = await readDocSource({ ...reader, docId: id, blobs: s.blobs });
  assert.equal(source.canManage, false);
  assert.equal(source.member, false);
  assert.equal(Buffer.from(source.source).toString(), "one");
  await assert.rejects(readDoc({ ...teamDocReader(other.actor.organizationId), docId: id }), /not_found/);
  await assert.rejects(readDoc({ ...JSON.parse(JSON.stringify(reader)), docId: id }), /not_found/);
  await assert.rejects(publishDoc({ ...other, docId: id, expectedVersion: 1, bytes: html("bad") }), /not_found/);
  const member = await makeTestUser(); users.push(member); await makeTestMember(s.actor.organizationId, member);
  assert.equal((await readDoc({ docId: id, userId: member })).canManage, false);
  await assert.rejects(updateDoc({ ...s.actor, userId: member }, id, { visibility: "public" }), /forbidden/);
  await updateDoc(s.actor, id, { visibility: "public" });
  assert.equal((await readDoc({ docId: id })).member, false);
  await assert.rejects(readDoc({ docId: id, version: 1 }), /not_found/);
  await assert.rejects(readDoc({ docId: id, userId: other.actor.userId, organizationId: other.actor.organizationId }), /not_found/);
  await updateDoc(s.actor, id, { visibility: "team" }); await assert.rejects(readDoc({ docId: id }), /not_found/);
  await db
    .delete(tables.member)
    .where(
      and(eq(tables.member.organizationId, s.actor.organizationId), eq(tables.member.userId, s.actor.userId)),
    )
    .returning()
    .then(([row]) => requireRow(row));
  await assert.rejects(publishDoc({ ...s, docId: id, expectedVersion: 1, bytes: html("bad") }), /not_found/);
});
test("integrity failures, deletion and orphan cleanup preserve live versions", async () => {
  const s = await setup(); const a = await publishDoc({ ...s, title: "cleanup", bytes: html("one") });
  const liveKey = `${s.actor.organizationId}/docs/${a.doc.id}/${a.version.id}/index.html`;
  await s.blobs.objects().put(liveKey, html("corrupt"));
  await assert.rejects(readDocHtml({ docId: a.doc.id, userId: s.actor.userId, blobs: s.blobs }), /missing_file/);
  const orphan = `${s.actor.organizationId}/docs/missing/version/index.html`;
  await s.blobs.objects().put(orphan, html("orphan"));
  assert.equal((await pruneDocArtifacts(s.blobs)).removed, 0);
  assert.equal((await pruneDocArtifacts(s.blobs, { now: new Date(Date.now() + 25 * 3600000) })).removed, 1);
  assert.ok(await s.blobs.objects().get(liveKey));
  await deleteDoc(s.actor, a.doc.id, s.blobs);
  await assert.rejects(readDoc({ docId: a.doc.id, userId: s.actor.userId }), /not_found/);
  assert.equal(await s.blobs.objects().get(liveKey), null);
  const next = await publishDoc({ ...s, title: "cascade", bytes: html("body") });
  await db.delete(tables.organization).where(eq(tables.organization.id, s.actor.organizationId)).returning().then(([row]) => requireRow(row));
  assert.equal(await db.$count(tables.docVersion, eq(tables.docVersion.docId, next.doc.id)), 0);
  assert.equal((await pruneDocArtifacts(s.blobs, { now: new Date(Date.now() + 25 * 3600000) })).removed, 2);
});
test("schema checks and HTML size/encoding validation", async () => {
  const s = await setup(); const a = await publishDoc({ ...s, title: "constraints", bytes: html("body") });
  await assert.rejects(db.update(tables.doc).set({ visibility: sql`'hidden'` }).where(eq(tables.doc.id, a.doc.id)).returning().then(([row]) => requireRow(row)));
  await assert.rejects(db.update(tables.docVersion).set({ number: 0 }).where(eq(tables.docVersion.id, a.version.id)).returning().then(([row]) => requireRow(row)));
  await assert.rejects(db.update(tables.docVersion).set({ size: 0 }).where(eq(tables.docVersion.id, a.version.id)).returning().then(([row]) => requireRow(row)));
  assert.throws(() => validateDocHtml(new Uint8Array(DOC_MAX_BYTES + 1)), /invalid_doc/);
  assert.throws(() => validateDocHtml(Buffer.from([0xff, 0xfe])), /invalid_doc/);
  assert.throws(() => validateDocHtml(Buffer.from("plain text")), /invalid_doc/);
});
test("failed uploads expose no version; failed deletion revokes before retry cleanup", async () => {
  const s = await setup(); const objects = s.blobs.objects();
  const put = objects.put.bind(objects);
  objects.put = async (...args) => { await put(...args); throw new Error("upload response lost"); };
  await assert.rejects(publishDoc({ ...s, title: "not committed", bytes: html("body") }), /upload response lost/);
  assert.equal((await listDocs(s.actor)).items.length, 0);
  objects.put = put;
  const a = await publishDoc({ ...s, title: "delete outage", bytes: html("body") });
  await updateDoc(s.actor, a.doc.id, { visibility: "public" });
  const remove = objects.deleteMany.bind(objects);
  objects.deleteMany = async () => { throw new Error("storage down"); };
  assert.deepEqual(await deleteDoc(s.actor, a.doc.id, s.blobs), { deleted: true, cleanupPending: true });
  await assert.rejects(readDoc({ docId: a.doc.id }), /not_found/);
  objects.deleteMany = remove;
  assert.equal((await pruneDocArtifacts(s.blobs, { now: new Date(Date.now() + 25 * 3600000) })).removed, 3);
});
test("creator deletion preserves history and current team admins can manage", async () => {
  const s = await setup(); const a = await publishDoc({ ...s, title: "orphan", bytes: html("body") });
  const admin = await makeTestUser(); users.push(admin); await makeTestMember(s.actor.organizationId, admin);
  await db
    .update(tables.member)
    .set({ role: "admin" })
    .where(and(eq(tables.member.organizationId, s.actor.organizationId), eq(tables.member.userId, admin)))
    .returning()
    .then(([row]) => requireRow(row));
  await db.delete(tables.user).where(eq(tables.user.id, s.actor.userId)).returning().then(([row]) => requireRow(row));
  const read = await readDoc({ docId: a.doc.id, userId: admin });
  assert.equal(read.doc.createdByUserId, null); assert.equal(read.version.createdByUserId, null); assert.equal(read.canManage, true);
  await updateDoc({ ...s.actor, userId: admin }, a.doc.id, { title: "managed" });
});

test("publication preflight rejects blocked static resources and allows inline documents", () => {
  for (const markup of ['<script>const sample=1;</script>', '<div onclick="run()">text</div>', '<script src="https://example.test/a.js"></script>', '<img src="local.png">', '<img src="http&#58;//example.test/a.png">', '<style>@import "x.css";</style>', '<style>body{background:url(https://example.test/x)}</style>', '<iframe srcdoc="hello"></iframe>', '<form action="/submit"></form>']) {
    assert.throws(() => validateDocHtml(html(markup)), /unsupported_resources/);
  }
  validateDocHtml(html('<style>body{color:red}</style><img src="https://example.test/a.png"><img src="data:image/png;base64,AA=="><a href="https://example.test">Source</a><script defer src="https://waka.test/docs-runtime/v1/mermaid.min.js"></script><script defer src="https://waka.test/docs-runtime/v1/ui.js"></script><!-- <img src=remote> -->'), { allowedRuntimeOrigin: "https://waka.test" });
  for (const src of ["/docs-runtime/v1/ui.js", "/docs-runtime/v2/ui.js", "https://waka.test/docs-runtime/v2/ui.js"]) {
    validateDocHtml(html(`<script defer src="${src}"></script>`), { allowedRuntimeOrigin: "https://waka.test" });
  }
  assert.throws(() => validateDocHtml(html('<script defer src="https://evil.test/docs-runtime/v1/ui.js"></script>'), { allowedRuntimeOrigin: "https://waka.test" }), /unsupported_resources/);
});
test("directory sorts all publications before pagination and filters within the team", async () => {
  const s = await setup();
  const first = await publishDoc({ ...s, title: "First", bytes: html("one") });
  const second = await publishDoc({ ...s, title: "Second", bytes: html("two") });
  await db.update(tables.doc).set({ createdAt: new Date("2020-01-01") }).where(eq(tables.doc.id, first.doc.id)).returning().then(([row]) => requireRow(row));
  await publishDoc({ ...s, docId: first.doc.id, expectedVersion: 1, bytes: html("updated") });
  await updateDoc(s.actor, first.doc.id, { visibility: "public" });
  const updated = await listDocs(s.actor, { sort: "updated", limit: 1 });
  assert.equal(updated.items[0]?.id, first.doc.id); assert.equal(updated.total, 2); assert.equal(updated.nextOffset, 1);
  assert.equal((await listDocs(s.actor, { sort: "updated", limit: 1, offset: 1 })).items[0]?.id, second.doc.id);
  assert.equal((await listDocs(s.actor, { sort: "created" })).items[0]?.id, second.doc.id);
  assert.equal((await listDocs(s.actor, { visibility: "public", creator: s.actor.userId, query: "first" })).total, 1);
  assert.equal((await listDocs(s.actor, { creator: "other" })).total, 0);
  await assert.rejects(listDocs(s.actor, { sort: "invalid" }), /invalid_doc/);
});


test("HTML preflight handles unclosed CSS URLs and deep markup without backtracking or recursion", () => {
  const started = performance.now();
  assert.throws(() => validateDocHtml(html(`<style>${"url(".repeat(250_000)}</style>`)), /unsupported_resources/);
  assert.ok(performance.now() - started < 5000, "one MiB of malformed CSS must not monopolize the process");
  validateDocHtml(html("<div>".repeat(20_000) + "text" + "</div>".repeat(20_000)));
  assert.throws(() => validateDocHtml(html('<script src="data:text/javascript,alert(1)"></script>')), /unsupported_resources/);
});

test("literal title search agrees across sorts, totals and pages", async () => {
  const s = await setup();
  for (const title of ["Alpha", "Beta", "50% off", "a_b", "a-b", String.raw`a\b`]) await publishDoc({ ...s, title, bytes: html("body") });
  for (const query of ["%", "_", "\\"]) {
    for (const sort of ["created", "updated"]) {
      const result = await listDocs(s.actor, { query, sort, limit: 1 });
      assert.equal(result.total, 1); assert.equal(result.items.length, 1); assert.equal(result.nextOffset, null);
      assert.ok(result.items[0]!.title.includes(query));
    }
  }
});

test("uncertain upload outcomes are retained for the grace-period sweep", async () => {
  const s = await setup(); const objects = s.blobs.objects(), put = objects.put.bind(objects);
  let uploaded = "";
  objects.put = async (...args) => { uploaded = args[0]; await put(...args); throw new Error("response lost"); };
  await assert.rejects(publishDoc({ ...s, title: "uncertain", bytes: html("body") }), /response lost/);
  assert.ok(await objects.get(uploaded));
  assert.equal((await pruneDocArtifacts(s.blobs)).removed, 0);
  assert.equal((await pruneDocArtifacts(s.blobs, { now: new Date(Date.now() + 25 * 3600000) })).removed, 1);
});

test("sweep ignores files outside the exact published HTML key shape", async () => {
  const s = await setup();
  const keys = ["skills/docs/guide/v1/README.md", `${s.actor.organizationId}/docs/a/b/notes.txt`];
  for (const key of keys) await s.blobs.objects().put(key, html("keep"));
  assert.equal((await pruneDocArtifacts(s.blobs, { now: new Date(Date.now() + 25 * 3600000) })).removed, 0);
  for (const key of keys) assert.ok(await s.blobs.objects().get(key));
});

test("restore uses verified historical bytes without reapplying current resource preflight", async () => {
  const s = await setup(); const first = await publishDoc({ ...s, title: "history", bytes: html("first") });
  const historical = html('<img src="old-policy.png">');
  const { sha256Hex } = await import("./blob-store");
  await s.blobs.objects().put(`${s.actor.organizationId}/docs/${first.doc.id}/${first.version.id}/index.html`, historical);
  await db
    .update(tables.docVersion)
    .set({ size: historical.length, sha256: sha256Hex(historical) })
    .where(eq(tables.docVersion.id, first.version.id))
    .returning()
    .then(([row]) => requireRow(row));
  await publishDoc({ ...s, docId: first.doc.id, expectedVersion: 1, bytes: html("current") });
  const restored = await restoreDoc(s.actor, first.doc.id, 1, 2, s.blobs);
  assert.equal(restored.version.number, 3);
  assert.equal(Buffer.from((await readDocHtml({ ...s, docId: first.doc.id, userId: s.actor.userId })).bytes).toString(), historical.toString());
});

test("Markdown source and images survive read/restore; fingerprints detect every changed object", async () => {
  const s = await setup();
  const source = Buffer.from('# 原稿\r\n\r\n![chart](./assets/chart.png)\r\n');
  const assets = [{ path: 'assets/chart.png', bytes: Buffer.from('fixture image bytes') }];
  const a = await publishDoc({ ...s, title: 'Source', source, assets, bytes: html('rendered') });
  const args = { docId: a.doc.id, userId: s.actor.userId, blobs: s.blobs };
  assert.deepEqual(Buffer.from((await readDocSource(args)).source), source);
  const unchanged = await publishDoc({ ...s, docId: a.doc.id, expectedVersion: 1, source, assets, bytes: html('different renderer') });
  assert.equal(unchanged.changed, false);
  const changedAssets = [{ ...assets[0]!, bytes: Buffer.from('new image') }];
  const b = await publishDoc({ ...s, docId: a.doc.id, expectedVersion: 1, source, assets: changedAssets, bytes: html('rendered') });
  assert.equal(b.version.number, 2);
  await assert.rejects(publishDoc({ ...s, docId: a.doc.id, expectedVersion: 1, source, assets: changedAssets, bytes: html('rendered') }), /version_conflict/);
  await restoreDoc(s.actor, a.doc.id, 1, 2, s.blobs);
  assert.deepEqual((await readDocSource(args)).assets, assets);
  const base = `${s.actor.organizationId}/docs/${a.doc.id}/${a.version.id}/`;
  await s.blobs.objects().put(base + 'assets/extra.png', Buffer.from('extra'));
  await assert.rejects(readDocSource({ ...args, version: 1 }), /missing_file/);
  await s.blobs.objects().delete(base + 'assets/extra.png');
  await s.blobs.objects().put(base + 'source.md', Buffer.from('# corrupted'));
  await assert.rejects(restoreDoc(s.actor, a.doc.id, 1, 3, s.blobs), /missing_file/);
  await updateDoc(s.actor, a.doc.id, { visibility: 'public' });
  await assert.rejects(readDocSource({ docId: a.doc.id, blobs: s.blobs }), /not_found/);
  await deleteDoc(s.actor, a.doc.id, s.blobs);
  const leftovers = []; for await (const obj of s.blobs.objects().list(`${s.actor.organizationId}/docs/${a.doc.id}/`)) leftovers.push(obj);
  assert.equal(leftovers.length, 0);
});

test("File attachments: immutable versions, attachment-only updates, removal, restore, access control, integrity and cleanup", async () => {
  const s = await setup(), other = await setup();
  const source = Buffer.from("# Quarterly Summary\n\nSee attached CSV tables.\n");
  const csvA1 = Buffer.from("sku,units\nA1,120\n");
  const csvB1 = Buffer.from("sku,note\nB1,ok\n");
  const v1 = await publishDoc({
    ...s,
    title: "CSV Report",
    source,
    attachments: [
      { path: "attachments/summary.csv", bytes: csvA1 },
      { path: "attachments/audit.csv", bytes: csvB1 },
    ],
    bytes: html("<p>v1</p>"),
    allowedRuntimeOrigin: "https://waka.test",
  });
  assert.equal(v1.version.number, 1);
  assert.throws(() => validateDocHtml(html('<script defer src="https://waka.test/docs-runtime/v2/attachments.js"></script>'), { allowedRuntimeOrigin: "https://waka.test" }), /unsupported_resources/);

  const listed1 = await listDocAttachments({ docId: v1.doc.id, userId: s.actor.userId, blobs: s.blobs });
  assert.deepEqual(listed1, [
    { name: "audit.csv", size: csvB1.byteLength },
    { name: "summary.csv", size: csvA1.byteLength },
  ]);

  // Identical source + attachments is a no-op.
  const noop = await publishDoc({
    ...s,
    docId: v1.doc.id,
    expectedVersion: 1,
    source,
    attachments: [
      { path: "attachments/audit.csv", bytes: csvB1 },
      { path: "attachments/summary.csv", bytes: csvA1 },
    ],
    bytes: html("v1-re-rendered"),
  });
  assert.equal(noop.changed, false);

  // Attachment-only change creates a new immutable version.
  const csvA2 = Buffer.from("sku,units\nA1,240\n");
  const v2 = await publishDoc({
    ...s,
    docId: v1.doc.id,
    expectedVersion: 1,
    source,
    attachments: [{ path: "attachments/summary.csv", bytes: csvA2 }],
    bytes: html("v2"),
  });
  assert.equal(v2.changed, true);
  assert.equal(v2.version.number, 2);

  // Historical v1 and latest v2 stream their exact immutable bytes; snapshot pin serves v1 for a stale member reader even without ?version=.
  const stream1 = await openDocAttachment({ docId: v1.doc.id, version: 1, userId: s.actor.userId, name: "summary.csv", blobs: s.blobs });
  assert.equal(await new Response(stream1.body).text(), csvA1.toString());
  const staleMemberStream = await openDocAttachment({ docId: v1.doc.id, snapshot: v1.version.sourceSha256, userId: s.actor.userId, name: "summary.csv", blobs: s.blobs });
  assert.equal(await new Response(staleMemberStream.body).text(), csvA1.toString());
  const stream2 = await openDocAttachment({ docId: v1.doc.id, userId: s.actor.userId, name: "summary.csv", blobs: s.blobs });
  assert.equal(await new Response(stream2.body).text(), csvA2.toString());
  await assert.rejects(openDocAttachment({ docId: v1.doc.id, userId: s.actor.userId, name: "audit.csv", blobs: s.blobs }), /not_found/);

  // Explicit removal produces a new version with empty attachments.
  const v3 = await publishDoc({ ...s, docId: v1.doc.id, expectedVersion: 2, source, attachments: [], bytes: html("v3") });
  assert.equal(v3.changed, true);
  assert.equal(v3.version.number, 3);
  assert.deepEqual(await listDocAttachments({ docId: v1.doc.id, userId: s.actor.userId, blobs: s.blobs }), []);

  // Restore v1 carries forward v1's exact attachments into v4.
  const v4 = await restoreDoc(s.actor, v1.doc.id, 1, 3, s.blobs);
  assert.equal(v4.version.number, 4);
  assert.deepEqual(await listDocAttachments({ docId: v1.doc.id, userId: s.actor.userId, blobs: s.blobs }), listed1);
  const restoredSrc = await readDocSource({ docId: v1.doc.id, userId: s.actor.userId, blobs: s.blobs });
  assert.deepEqual(restoredSrc.attachments.map(a => a.path), ["attachments/audit.csv", "attachments/summary.csv"]);
  assert.deepEqual(Buffer.from(restoredSrc.attachments[1]!.bytes), csvA1);

  // Access control: private rejects anonymous and other org; public allows latest only; revocation blocks immediately.
  await assert.rejects(listDocAttachments({ docId: v1.doc.id, blobs: s.blobs }), /not_found/);
  await assert.rejects(openDocAttachment({ docId: v1.doc.id, name: "summary.csv", blobs: s.blobs }), /not_found/);
  await assert.rejects(openDocAttachment({ docId: v1.doc.id, userId: other.actor.userId, organizationId: other.actor.organizationId, name: "summary.csv", blobs: s.blobs }), /not_found/);
  await updateDoc(s.actor, v1.doc.id, { visibility: "public" });
  assert.deepEqual(await listDocAttachments({ docId: v1.doc.id, blobs: s.blobs }), listed1);
  // Restored v4 shares v1's sourceSha256, so anonymous download with v1's snapshot pin succeeds while latest is v4.
  const pubStream = await openDocAttachment({ docId: v1.doc.id, snapshot: v1.version.sourceSha256, name: "audit.csv", blobs: s.blobs });
  assert.equal(await new Response(pubStream.body).text(), csvB1.toString());
  // Stale anonymous snapshot pin (pointing at non-latest v2) is denied with not_found (neither old history nor new bytes).
  await assert.rejects(openDocAttachment({ docId: v1.doc.id, snapshot: v2.version.sourceSha256, name: "summary.csv", blobs: s.blobs }), /not_found/);
  await assert.rejects(openDocAttachment({ docId: v1.doc.id, snapshot: "not-a-sha256", name: "audit.csv", blobs: s.blobs }), /invalid_doc/);
  await assert.rejects(openDocAttachment({ docId: v1.doc.id, version: 1, name: "audit.csv", blobs: s.blobs }), /not_found/);
  for (const badName of ["../audit.csv", "a..csv", "trailing.", ".hidden.csv", "sub/a.csv", "a\\b.pdf", "bad\nname.pdf", "quote\"a.docx"]) {
    await assert.rejects(openDocAttachment({ docId: v1.doc.id, name: badName, blobs: s.blobs }), /invalid_doc/);
  }
  await updateDoc(s.actor, v1.doc.id, { visibility: "team" });
  await assert.rejects(openDocAttachment({ docId: v1.doc.id, name: "audit.csv", blobs: s.blobs }), /not_found/);

  // Integrity check detects extra or tampered attachment objects.
  const baseV1 = `${s.actor.organizationId}/docs/${v1.doc.id}/${v1.version.id}/`;
  await s.blobs.objects().put(baseV1 + "attachments/extra.csv", Buffer.from("a,b\n1,2\n"));
  await assert.rejects(readDocSource({ docId: v1.doc.id, version: 1, userId: s.actor.userId, blobs: s.blobs }), /missing_file/);
  await s.blobs.objects().delete(baseV1 + "attachments/extra.csv");
  await s.blobs.objects().put(baseV1 + "attachments/summary.csv", Buffer.from("tampered\n"));
  await assert.rejects(restoreDoc(s.actor, v1.doc.id, 1, 4, s.blobs), /missing_file/);

  // Validation rejects bad names, separators, traversal, leading/trailing dots, control chars, empty files, and case-insensitive duplicates;
  // allows generic formats (CSV, PDF, DOCX, DOC, XLSX, extensionless), safe Unicode basenames, spaces, and preserves exact opaque bytes.
  await assert.rejects(publishDoc({ ...s, title: "Bad1", source, attachments: [{ path: "attachments/trailing.", bytes: csvA1 }], bytes: html("x") }), /invalid_doc/);
  await assert.rejects(publishDoc({ ...s, title: "Bad2", source, attachments: [{ path: "attachments/bad\nname.pdf", bytes: csvA1 }], bytes: html("x") }), /invalid_doc/);
  await assert.rejects(publishDoc({ ...s, title: "Bad3", source, attachments: [{ path: "attachments/sub/a.docx", bytes: csvA1 }], bytes: html("x") }), /invalid_doc/);
  await assert.rejects(publishDoc({ ...s, title: "Bad4", source, attachments: [{ path: "attachments/empty.pdf", bytes: Buffer.alloc(0) }], bytes: html("x") }), /invalid_doc/);
  await assert.rejects(publishDoc({ ...s, title: "Bad5", source, attachments: [{ path: "attachments/Dup.pdf", bytes: csvA1 }, { path: "attachments/dup.PDF", bytes: csvB1 }], bytes: html("x") }), /invalid_doc/);
  const utf16BomCrlf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("a,b\r\n1,2\r\n", "utf16le")]);
  const gbkLikeBytes = Buffer.from([0xef, 0xbb, 0xbf, 0xc9, 0xcc, 0xc6, 0xb7, 0x2c, 0x31, 0x0d, 0x0a]);
  const pdfBytes = Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n%%EOF\n", "latin1");
  const docxBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00, 0x00, 0xff]);
  const docBytes = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0xfe]);
  const readmeBytes = Buffer.from("extensionless release note\n");
  const genericDoc = await publishDoc({
    ...s,
    title: "Multi-format Attachments",
    source,
    attachments: [
      { path: "attachments/商品底表.csv", bytes: gbkLikeBytes },
      { path: "attachments/Q4 Report (Final).CSV", bytes: utf16BomCrlf },
      { path: "attachments/合同审查.pdf", bytes: pdfBytes },
      { path: "attachments/方案说明.docx", bytes: docxBytes },
      { path: "attachments/旧版协议.doc", bytes: docBytes },
      { path: "attachments/README", bytes: readmeBytes },
    ],
    bytes: html("generic"),
  });
  assert.deepEqual(
    await listDocAttachments({ docId: genericDoc.doc.id, userId: s.actor.userId, blobs: s.blobs }),
    [
      { name: "Q4 Report (Final).CSV", size: utf16BomCrlf.byteLength },
      { name: "README", size: readmeBytes.byteLength },
      { name: "合同审查.pdf", size: pdfBytes.byteLength },
      { name: "商品底表.csv", size: gbkLikeBytes.byteLength },
      { name: "方案说明.docx", size: docxBytes.byteLength },
      { name: "旧版协议.doc", size: docBytes.byteLength },
    ],
  );
  for (const [name, expected] of [
    ["商品底表.csv", gbkLikeBytes],
    ["Q4 Report (Final).CSV", utf16BomCrlf],
    ["合同审查.pdf", pdfBytes],
    ["方案说明.docx", docxBytes],
    ["旧版协议.doc", docBytes],
    ["README", readmeBytes],
  ] as const) {
    const stream = await openDocAttachment({ docId: genericDoc.doc.id, userId: s.actor.userId, name, blobs: s.blobs });
    assert.deepEqual(Buffer.from(await new Response(stream.body).arrayBuffer()), expected);
  }
  await deleteDoc(s.actor, genericDoc.doc.id, s.blobs);

  // Orphan attachment cleanup sweeps attachments/<valid-name> (including PDF/DOCX/Unicode) after grace period, ignores invalid/other prefixes.
  const orphanPdf = `${s.actor.organizationId}/docs/missing/version/attachments/合同审查.pdf`;
  const ignoredDot = `${s.actor.organizationId}/docs/missing/version/attachments/.hidden`;
  const ignoredOther = `${s.actor.organizationId}/docs/missing/version/other/keep.txt`;
  await s.blobs.objects().put(orphanPdf, pdfBytes);
  await s.blobs.objects().put(ignoredDot, Buffer.from("keep"));
  await s.blobs.objects().put(ignoredOther, Buffer.from("keep"));
  assert.equal((await pruneDocArtifacts(s.blobs, { now: new Date(Date.now() + 25 * 3600000) })).removed, 1);
  assert.equal(await s.blobs.objects().get(orphanPdf), null);
  assert.ok(await s.blobs.objects().get(ignoredDot));
  assert.ok(await s.blobs.objects().get(ignoredOther));
  await s.blobs.objects().deleteMany([ignoredDot, ignoredOther]);

  // Deleting the doc removes all versioned attachments too.
  await deleteDoc(s.actor, v1.doc.id, s.blobs);
  const remaining = []; for await (const obj of s.blobs.objects().list(`${s.actor.organizationId}/docs/${v1.doc.id}/`)) remaining.push(obj);
  assert.equal(remaining.length, 0);
});

test("readDocCarryForwardAttachments enforces centralized edit authorization before version check and blob reads", async () => {
  const s = await setup(), other = await setup();
  const memberId = await makeTestUser(); users.push(memberId); await makeTestMember(s.actor.organizationId, memberId);
  const adminId = await makeTestUser(); users.push(adminId); await makeTestMember(s.actor.organizationId, adminId);
  await db
    .update(tables.member)
    .set({ role: "admin" })
    .where(and(eq(tables.member.organizationId, s.actor.organizationId), eq(tables.member.userId, adminId)))
    .returning()
    .then(([row]) => requireRow(row));
  const departedId = await makeTestUser(); users.push(departedId);

  const fileA = Buffer.from("sku,price\nA1,10\n");
  const fileB = Buffer.from("%PDF-1.4\n%%EOF\n");
  const v1 = await publishDoc({
    ...s,
    title: "Authority Order",
    source: Buffer.from("# v1"),
    attachments: [{ path: "attachments/a.csv", bytes: fileA }],
    bytes: html("v1"),
  });
  const v2 = await publishDoc({
    ...s,
    docId: v1.doc.id,
    expectedVersion: 1,
    source: Buffer.from("# v2"),
    attachments: [{ path: "attachments/b.pdf", bytes: fileB }],
    bytes: html("v2"),
  });

  // Spy blob store that counts any read/list/head attempts.
  let blobReads = 0;
  const rawObjects = s.blobs.objects();
  const spyObjects = Object.create(rawObjects) as typeof rawObjects;
  spyObjects.head = async (...args) => { blobReads += 1; return rawObjects.head(...args); };
  spyObjects.get = async (...args) => { blobReads += 1; return rawObjects.get(...args); };
  spyObjects.list = async function* (...args) { blobReads += 1; yield* rawObjects.list(...args); };
  const spyBlobs = { ...s.blobs, objects: () => spyObjects } as typeof s.blobs;

  // Invalid inputs fail before any blob reads.
  await assert.rejects(readDocCarryForwardAttachments({ actor: s.actor, docId: v1.doc.id, expectedVersion: 0, blobs: spyBlobs }), /invalid_doc/);
  await assert.rejects(readDocCarryForwardAttachments({ actor: s.actor, docId: v1.doc.id, expectedVersion: 2, title: "rename", blobs: spyBlobs }), /invalid_doc/);

  // Cross-org and non-member actors fail with not_found before any blob reads.
  await assert.rejects(readDocCarryForwardAttachments({ actor: other.actor, docId: v1.doc.id, expectedVersion: 2, blobs: spyBlobs }), /not_found/);
  await assert.rejects(readDocCarryForwardAttachments({ actor: other.actor, docId: v1.doc.id, expectedVersion: 999, blobs: spyBlobs }), /not_found/);
  await assert.rejects(readDocCarryForwardAttachments({ actor: { organizationId: s.actor.organizationId, userId: departedId }, docId: v1.doc.id, expectedVersion: 2, blobs: spyBlobs }), /not_found/);

  // Normal member (not creator, not admin) gets forbidden even for stale or nonexistent expectedVersion, with zero blob reads.
  const memberActor = { organizationId: s.actor.organizationId, userId: memberId };
  await assert.rejects(readDocCarryForwardAttachments({ actor: memberActor, docId: v1.doc.id, expectedVersion: 2, blobs: spyBlobs }), /forbidden/);
  await assert.rejects(readDocCarryForwardAttachments({ actor: memberActor, docId: v1.doc.id, expectedVersion: 1, blobs: spyBlobs }), /forbidden/);
  await assert.rejects(readDocCarryForwardAttachments({ actor: memberActor, docId: v1.doc.id, expectedVersion: 999, blobs: spyBlobs }), /forbidden/);

  // Authorized editors (creator and org admin) get version_conflict for stale or nonexistent expectedVersion before reading blobs.
  const adminActor = { organizationId: s.actor.organizationId, userId: adminId };
  await assert.rejects(readDocCarryForwardAttachments({ actor: s.actor, docId: v1.doc.id, expectedVersion: 1, blobs: spyBlobs }), /version_conflict/);
  await assert.rejects(readDocCarryForwardAttachments({ actor: s.actor, docId: v1.doc.id, expectedVersion: 999, blobs: spyBlobs }), /version_conflict/);
  await assert.rejects(readDocCarryForwardAttachments({ actor: adminActor, docId: v1.doc.id, expectedVersion: 1, blobs: spyBlobs }), /version_conflict/);
  assert.equal(blobReads, 0, "authorization and version checks must not read any blobs");

  // Authorized editors with current expectedVersion read and return verified attachments.
  const carried = await readDocCarryForwardAttachments({ actor: adminActor, docId: v1.doc.id, expectedVersion: 2, blobs: spyBlobs });
  assert.equal(carried.doc.id, v1.doc.id);
  assert.equal(carried.version.id, v2.version.id);
  assert.deepEqual(carried.attachments.map(a => a.path), ["attachments/b.pdf"]);
  assert.deepEqual(Buffer.from(carried.attachments[0]!.bytes), fileB);
  assert.ok(blobReads > 0);

  // Tampered stored v2 attachment fails integrity verification with missing_file (while normal member still gets forbidden first).
  await rawObjects.put(`${s.actor.organizationId}/docs/${v1.doc.id}/${v2.version.id}/attachments/b.pdf`, Buffer.from("corrupt"));
  blobReads = 0;
  await assert.rejects(readDocCarryForwardAttachments({ actor: memberActor, docId: v1.doc.id, expectedVersion: 2, blobs: spyBlobs }), /forbidden/);
  assert.equal(blobReads, 0);
  await assert.rejects(readDocCarryForwardAttachments({ actor: s.actor, docId: v1.doc.id, expectedVersion: 2, blobs: spyBlobs }), /missing_file/);
});

test("publishDoc enforces expectedVisibility inside the locked transaction without changing Web restore", async () => {
  const s = await setup();
  await assert.rejects(
    publishDoc({ ...s, title: "Bad Create", expectedVisibility: "team", bytes: html("bad") }),
    /invalid_doc/,
  );

  const v1 = await publishDoc({ ...s, title: "Visibility Guard", bytes: html("v1") });
  const beforeKeys: string[] = [];
  for await (const obj of s.blobs.objects().list(`${s.actor.organizationId}/docs/${v1.doc.id}/`)) beforeKeys.push(obj.key);

  // Team -> public before commit fails closed with visibility_conflict, creates no v2, and cleans up candidate blobs.
  await updateDoc(s.actor, v1.doc.id, { visibility: "public" });
  await assert.rejects(
    publishDoc({ ...s, docId: v1.doc.id, expectedVersion: 1, expectedVisibility: "team", bytes: html("v2-unconfirmed") }),
    /visibility_conflict/,
  );
  assert.equal((await readDoc({ docId: v1.doc.id, userId: s.actor.userId })).currentVersion, 1);
  const afterConflictKeys: string[] = [];
  for await (const obj of s.blobs.objects().list(`${s.actor.organizationId}/docs/${v1.doc.id}/`)) afterConflictKeys.push(obj.key);
  assert.deepEqual(afterConflictKeys, beforeKeys);

  // Matching expectedVisibility succeeds, and Web restore on a public doc remains unaffected.
  const v2 = await publishDoc({ ...s, docId: v1.doc.id, expectedVersion: 1, expectedVisibility: "public", bytes: html("v2-confirmed") });
  assert.equal(v2.version.number, 2);
  const restored = await restoreDoc(s.actor, v1.doc.id, 1, 2, s.blobs);
  assert.equal(restored.version.number, 3);
  assert.equal(restored.doc.visibility, "public");
});

test("specific access filters every artifact, aggregate and write before and after revocation", async () => {
  const { actor, blobs } = await setup(), foreign = await setup();
  const { organizationId } = actor;
  const peer = { organizationId, userId: await makeTestUser() };
  const admin = { organizationId, userId: await makeTestUser() };
  users.push(peer.userId, admin.userId);
  const id = crypto.randomUUID();
  await db.insert(tables.member).values([{ ...peer, id, role: "member" }, { ...admin, id: crypto.randomUUID(), role: "admin" }]);
  const service = teamDocPublisher(organizationId);
  const source = html('<select><option>All</option></select><script>document.title = "Sales"</script>');
  const create = { actor, blobs, title: "Sales", source, bytes: source, sourceFormat: "html", visibility: "specific",
    attachments: [{ path: "attachments/data.csv", bytes: Buffer.from("data") }] } as const;
  const { doc, version } = await publishDoc({ ...create, attachments: [...create.attachments] });
  const docId = doc.id, input = { docId, blobs };
  assert.equal(version.sourceFormat, "html");
  for (const manager of [actor, admin]) {
    assert.equal((await readDoc({ ...input, ...manager })).canManage, true);
    assert.equal((await listDocs(manager, { visibility: "specific" })).total, 1);
  }
  for (const reader of [peer, service, teamDocReader(organizationId)]) {
    for (const sort of ["created", "updated"]) {
      assert.deepEqual(await listDocs(reader, { sort }), { items: [], nextOffset: null, creators: [], total: 0 });
    }
  }
  for (const reader of [peer, service, {}, foreign.actor]) {
    const denied = { ...input, ...reader };
    await assert.rejects(readDoc(denied), /not_found/);
    await assert.rejects(readDocSource(denied), /not_found/);
    await assert.rejects(openDocHtml(denied), /not_found/);
    await assert.rejects(openDocAttachment({ ...denied, name: "data.csv" }), /not_found/);
    await assert.rejects(readDocPdf(denied, async () => assert.fail()), /not_found/);
  }
  await assert.rejects(listDocVersions(peer, docId), /not_found/);
  await assert.rejects(updateDoc(peer, docId, { visibility: "public" }), /not_found/);
  await assert.rejects(publishDoc({ ...input, actor: service, expectedVersion: 1, bytes: html("edit") }), /not_found/);
  await assert.rejects(publishDoc({ ...create, attachments: [], actor: service }), /invalid_doc/);
  const foreignMember = await db.query.member.findFirst({ where: foreign.actor });
  await assert.rejects(updateDoc(actor, docId, { sharedMemberIds: [id, foreignMember!.id] }), /invalid_doc/);
  assert.deepEqual(await listDocAccessMembers(actor, docId), []);
  const owner = await db.query.member.findFirst({ where: actor });
  await updateDoc(actor, docId, { sharedMemberIds: [id, id, owner!.id] });
  assert.deepEqual((await listDocAccessMembers(admin, docId)).map(m => m.memberId), [id]);
  assert.equal((await readDoc({ ...input, ...peer })).canManage, false);
  assert.equal((await listDocs(peer, { visibility: "specific", sort: "updated" })).items[0].id, docId);
  await assert.rejects(deleteDoc(peer, docId, blobs), /forbidden/);
  await assert.rejects(updateDoc(peer, docId, { sharedMemberIds: [] }), /forbidden/);
  await assert.rejects(restoreDoc(peer, docId, 1, 1, blobs), /forbidden/);
  const next = html("<script>document.title='Updated'</script>");
  const edit = await publishDoc({ ...input, actor, expectedVisibility: "specific", expectedVersion: 1, sourceFormat: "html", source: next, bytes: next });
  assert.equal(edit.doc.id, docId);
  assert.equal(edit.doc.visibility, "specific");
  assert.equal((await readDocSource({ ...input, ...peer })).text, next.toString());
  assert.equal((await restoreDoc(actor, docId, 1, 2, blobs)).version.sourceFormat, "html");
  await readDocPdf({ ...input, ...peer }, async (_, format) => { assert.equal(format, "html"); return Buffer.from("pdf"); });
  await updateDoc(admin, docId, { sharedMemberIds: [] });
  await assert.rejects(readDocPdf({ ...input, ...peer }, async () => assert.fail()), /not_found/);
  for (const visibility of ["team", "public"] as const) {
    await updateDoc(actor, docId, { visibility: "specific", sharedMemberIds: [id] });
    await updateDoc(actor, docId, { visibility });
    assert.equal(await db.$count(tables.docMemberAccess, eq(tables.docMemberAccess.docId, docId)), 0);
  }
  await updateDoc(admin, docId, { visibility: "specific", sharedMemberIds: [id] });
  await db.delete(tables.member).where(eq(tables.member.id, owner!.id));
  await assert.rejects(readDoc({ ...input, ...actor }), /not_found/);
  await db.delete(tables.member).where(eq(tables.member.id, id));
  await makeTestMember(organizationId, peer.userId);
  await assert.rejects(readDoc({ ...input, ...peer }), /not_found/);
});

test("the same source in a new format creates a distinct version and restores its original format", async () => {
  const { actor, blobs } = await setup();
  const source = html("Same source");
  const input = { actor, blobs, bytes: source, source };
  const first = await publishDoc({ ...input, title: "Format" });
  const docId = first.doc.id;
  const edit = { ...input, docId, sourceFormat: "html" as const };
  const second = await publishDoc({ ...edit, expectedVersion: 1 });
  assert.equal(second.version.number, 2);
  assert.notEqual(second.version.sourceSha256, first.version.sourceSha256);
  assert.equal((await publishDoc({ ...edit, expectedVersion: 2 })).changed, false);
  assert.equal((await restoreDoc(actor, docId, 1, 2, blobs)).version.sourceFormat, "markdown");
  assert.equal((await readDocSource({ ...actor, blobs, docId, version: 2 })).format, "html");
});

test("HTML snapshots carry one UI kit between the charset and the author's tags; Markdown snapshots do not", async () => {
  const { actor, blobs } = await setup();
  const kit = /<(style|script) data-waka-ui-kit="">/g;
  const source = Buffer.from(`<!doctype html><html lang="en"><head><title>Status</title><meta charset="gbk"><style>.author{color:red}</style><script>window.author = 1</script></head><body><main class="waka-doc"><select><option>All</option></select></main></body></html>`);
  const publish = (bytes: Buffer, title = "Status") => publishDoc({ actor, blobs, title, source: bytes, bytes, sourceFormat: "html" });
  const snapshot = async (docId: string) => Buffer.from((await readDocHtml({ ...actor, docId, blobs })).bytes).toString();
  const { doc, version } = await publish(source);
  const text = await snapshot(doc.id);
  const order = ['<meta charset="utf-8">', '<style data-waka-ui-kit="">', '<script data-waka-ui-kit="">', "<title>", "<style>.author", "<script>window.author", "</head>"].map(part => text.indexOf(part));
  assert.ok(order[0]! >= 0 && order[0]! + '<meta charset="utf-8">'.length <= 64, text.slice(0, 80));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.equal(text.match(kit)?.length, 2);
  // The kit is inert under the frame's policy: nothing to fetch, no code from strings, and no early end tag.
  // The inline font is its one url().
  assert.doesNotMatch(DOC_UI_KIT.replace(DOC_FONT_FACE, ""), /https?:|url\(|@import|\beval\b|new Function|\bfetch\(|XMLHttpRequest|localStorage/);
  assert.equal(DOC_UI_KIT.match(/<\/(?:style|script)/g)?.length, 2);
  validateDocHtml(Buffer.from(text), { format: "html" });
  // The author's source stays as written, and a downloaded snapshot published again has one kit.
  assert.equal((await readDocSource({ ...actor, docId: doc.id, blobs })).text, source.toString());
  assert.equal(version.size, Buffer.byteLength(text));
  const again = await snapshot((await publish(Buffer.from(text), "Copy")).doc.id);
  assert.equal(again, text);

  const markdown = await publishDoc({ actor, blobs, title: "Notes", bytes: html("<p>Notes</p>") });
  assert.doesNotMatch(await snapshot(markdown.doc.id), /waka-ui-kit/);
});

test("the UI kit has the colors and the font of the light console theme", async () => {
  const [console_, font] = await Promise.all([
    readFile(new URL("../../../apps/web/app/globals.css", import.meta.url), "utf8"),
    readFile(new URL("../../../apps/web/components/fonts/inter.woff2", import.meta.url)),
  ]);
  const light = /:root \{[^}]*\}/.exec(console_)![0];
  const token = (css: string, name: string) => new RegExp(`[\\s;{]--${name}:\\s*([^;}]+)`).exec(css)?.[1];
  for (const [kit, theme] of [
    ["waka-bg", "background"], ["waka-surface", "card"], ["waka-surface-subtle", "row-hover"], ["waka-surface-hover", "accent"], ["waka-neutral-bg", "muted"],
    ["waka-border", "border"], ["waka-border-subtle", "divider-subtle"], ["waka-border-strong", "input"], ["waka-border-hover", "input-hover"],
    ["waka-text", "foreground"], ["waka-text-secondary", "muted-foreground"], ["waka-text-muted", "muted-foreground"], ["waka-neutral-dot", "subtle-foreground"],
    ["waka-accent", "primary"], ["waka-accent-hover", "primary-hover"], ["waka-accent-soft", "sidebar-selected"], ["chart-1", "chart-1"],
    ["waka-success-text", "success"], ["waka-success-dot", "success-dot"], ["waka-warning-text", "warning"], ["waka-warning-bg", "warning-bg"],
    ["waka-warning-dot", "warning-dot"], ["waka-danger-text", "destructive"], ["waka-info-text", "primary"],
    ["waka-radius-sm", "r-sm"], ["waka-radius-md", "r-md"], ["waka-radius-lg", "r-xl"],
  ] as const) {
    assert.ok(token(light, theme), theme);
    assert.equal(token(DOC_UI_KIT, kit), token(light, theme), `--${kit} differs from --${theme} in globals.css`);
  }
  assert.equal(token(DOC_UI_KIT, "waka-accent"), "#1029d6");
  assert.match(DOC_UI_KIT, /:where\(html\)\{[^}]*font:15px\/1\.55 Inter,/);
  assert.ok(DOC_UI_KIT.includes(DOC_FONT_FACE) && DOC_FONT_FACE.includes("font-family:Inter;"));
  assert.ok(DOC_FONT_BASE64 === font.toString("base64"), "Inter changed. Put the output of `base64 < apps/web/components/fonts/inter.woff2 | tr -d '\\n'` in DOC_FONT_BASE64 (packages/db/src/doc-font.ts).");
});

test("interactive snapshots allow inline controls and reject network resources and embedded contexts", () => {
  const validate = (bytes: Buffer) => validateDocHtml(bytes, { format: "html" });
  validate(html(`<style>div{background:url(#a)}</style><select></select><button>Go</button><input><svg></svg><canvas></canvas>
    <a href="https://example.org">Link</a><img src="data:image/png;base64,AA=="><script>const tag = "<iframe>"</script>`));
  for (const bad of [
    '<script src="/docs-runtime/v1/ui.js"></script>', '<script src="https://example.org"></script>', '<img src="https://example.org">',
    '<iframe>', '<object>', '<embed>', '<form>', '<base>', '<template><img src="//example.org"></template>',
    '<meta http-equiv="Refresh">', '<style>@import "theme.css"</style>', '<style>div{background:url(https://example.org)}</style>',
    '<p style="background:url(//example.org)">', '<link rel="preconnect" href="//example.org">',
    '<svg><use xlink:href="https://example.org"></use></svg>', '<img srcset="data:image/png;base64,AA== 1x, https://example.org 2x">',
  ]) assert.throws(() => validate(html(bad)), /unsupported_resources|invalid_doc/, bad);
  for (const bad of [Buffer.from("<!-- <html></html> -->"), html("\0"), Buffer.from([255]), html("x".repeat(2 ** 21))]) {
    assert.throws(() => validate(bad), /invalid_doc/);
  }
  for (const bad of ['<script>alert(1)</script>', '<button onclick="go()">Go</button>']) {
    assert.throws(() => validateDocHtml(html(bad)), /unsupported_resources/);
  }
});
