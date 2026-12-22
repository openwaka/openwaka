import assert from "node:assert/strict";
import { after, test } from "node:test";
import { runInNewContext } from "node:vm";
import { and, eq } from "drizzle-orm";

import { db } from "./client";
import {
  DOC_DATA_HEAD, DOC_DATA_MAX_AGE_MS, DOC_DATA_MAX_BYTES, DocDataFailure, docDataFile, docDataFingerprint, docDataJson, docDataNames, docDataView,
  isDocDataSelection, selectDocRows, withDocData, type DocDataSource,
} from "./doc-data";
import { docDataConfirmation, publishDoc, readDocHtml, readDocPdf, restoreDoc, updateDoc } from "./docs";
import * as tables from "./schema";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser, memoryDocData, MemoryBlobStore } from "@waka/db/testing";

const orgs: string[] = [], users: string[] = [];
after(async () => { await dropTestOrgs(orgs); await dropTestUsers(users); await db.$client.end(); });

async function makeMember(organizationId: string, userId: string, role: "admin" | "member" = "member") {
  await makeTestMember(organizationId, userId);
  const [row] = await db.update(tables.member).set({ role }).where(and(eq(tables.member.organizationId, organizationId), eq(tables.member.userId, userId))).returning();
  return row!.id;
}

const code = (expected: string) => (error: unknown) => error instanceof DocDataFailure && error.code === expected;

test("only approved fields leave a result", () => {
  const output = { page: { items: [
    { id: 1, title: "A", owner: { name: "Ana", email: "ana@example.com" }, tags: ["x", "y"], secret: "s" },
    { id: 2, title: { text: "nested" }, owner: null, tags: [{ id: 1 }] },
    "not a row",
  ] } };
  const selected = selectDocRows(output, { rows: "page.items", fields: ["id", "title", "owner.name", "tags", "gone"] });
  // An object under an approved name was never approved itself.
  assert.deepEqual(selected.rows, [{ id: 1, title: "A", owner: { name: "Ana" }, tags: ["x", "y"] }, { id: 2 }, {}]);
  assert.deepEqual(selected.missing, ["gone"]);
  assert.doesNotMatch(selected.data, /secret|example\.com|nested/);
  assert.deepEqual(selectDocRows([{ a: 1, b: 2 }], { rows: "", fields: ["a"] }).rows, [{ a: 1 }]);
  assert.deepEqual(selectDocRows({ total: { count: 4, more: 1 } }, { rows: "total", fields: ["count"] }).rows, [{ count: 4 }]);
  assert.deepEqual(selectDocRows([], { rows: "", fields: ["a"] }), { rows: [], data: "[]", missing: [] });
  for (const wrong of [null, "text", 3, { items: "text" }, {}]) assert.throws(() => selectDocRows(wrong, { rows: "items", fields: ["a"] }), code("shape"));
  assert.throws(() => selectDocRows([{ a: "x".repeat(DOC_DATA_MAX_BYTES) }], { rows: "", fields: ["a"] }), code("too_large"));
  // The limit counts what is kept, not what the service sent.
  assert.deepEqual(selectDocRows([{ a: 1, b: "x".repeat(DOC_DATA_MAX_BYTES) }], { rows: "", fields: ["a"] }).rows, [{ a: 1 }]);
});

test("a selection is a list of plain field names", () => {
  const valid = (fields: string[], rows = "") => isDocDataSelection({ rows, fields });
  assert.ok(valid(["id", "owner.name", "owner.team", "Deal Name"], "data.items"));
  for (const fields of [[], ["a", "a"], ["owner", "owner.name"], ["a."], [".a"], ["a..b"], ["__proto__.x"], ["a.constructor"], ["a\n"], Array.from({ length: 41 }, (_, i) => "f" + i)]) {
    assert.equal(valid(fields), false, JSON.stringify(fields).slice(0, 60));
  }
  assert.equal(valid(["a"], "x..y"), false);
  assert.equal(({} as Record<string, unknown>).x, undefined);
  selectDocRows([JSON.parse('{"__proto__":{"x":1}}')], { rows: "", fields: ["x"] });
  assert.equal(({} as Record<string, unknown>).x, undefined);
});

test("rows turn stale after their interval and disappear after seven days", () => {
  const now = new Date("2026-05-10T00:00:00Z"), record = { data: '[{"a":1}]', refreshMinutes: 60 };
  const at = (age: number) => docDataView({ ...record, fetchedAt: new Date(now.getTime() - age) }, now);
  assert.deepEqual(at(60 * 60_000), { rows: [{ a: 1 }], updatedAt: "2026-05-09T23:00:00.000Z", stale: false });
  assert.equal(at(60 * 60_000 + 1).stale, true);
  assert.equal(at(DOC_DATA_MAX_AGE_MS).rows.length, 1);
  assert.deepEqual(at(DOC_DATA_MAX_AGE_MS + 1), { rows: [], updatedAt: null, stale: true });
  assert.deepEqual(docDataView({ data: null, fetchedAt: null, refreshMinutes: 60 }, now), { rows: [], updatedAt: null, stale: true });
});

test("rows cannot leave the JSON element", () => {
  const hostile = "</script><script>alert(1)</script><!--<script>\u2028\u2029&amp;]]>";
  const views = { orders: { rows: [{ [hostile]: hostile }], updatedAt: "2026-05-10T00:00:00.000Z", stale: false } };
  const json = docDataJson(views);
  assert.doesNotMatch(json, /[<>&\u2028\u2029]/);
  assert.deepEqual(JSON.parse(json), views);
  const page = withDocData(Buffer.from(`<head>${DOC_DATA_HEAD}</head>`), views).toString();
  assert.equal(page.match(/<\/script/g)?.length, 2);
  // Replacement patterns in the rows are data too.
  assert.ok(withDocData(Buffer.from(DOC_DATA_HEAD), { a: { ...views.orders, rows: ["$1$`$$"] } }).includes("$1$`$$"));
});

test("a downloaded page keeps the reader's frame around itself", () => {
  const file = docDataFile(Buffer.from(`<p title="a&quot;b">"quoted" & <b>bold</b></p>`), `"><script>x</script>`).toString();
  assert.match(file, /frame-src 'none'/);
  assert.match(file, /<iframe sandbox="allow-scripts" title="&quot;>&lt;script>/);
  assert.ok(file.includes(`srcdoc="&lt;p title=&quot;a&amp;quot;b&quot;>&quot;quoted&quot; &amp; &lt;b>bold&lt;/b>&lt;/p>"`));
});

test("definitions compare by meaning; only literal names are read from a page", () => {
  const source: DocDataSource = { name: "a", memberId: "m", connectionId: "c", customApiId: null, mcpServerId: null, operation: "x.list", input: { a: 1, b: { c: 1, d: 2 } }, selection: { rows: "", fields: ["id"] }, refreshMinutes: 60 };
  const other = { ...source, name: "b" };
  assert.equal(docDataFingerprint([source, other]), docDataFingerprint([other, { ...source, input: { b: { d: 2, c: 1 }, a: 1 } }]));
  for (const change of [{ memberId: "n" }, { connectionId: "d" }, { operation: "y" }, { input: { a: 2 } }, { selection: { rows: "r", fields: ["id"] } }, { selection: { rows: "", fields: ["id", "x"] } }, { refreshMinutes: 5 }]) {
    assert.notEqual(docDataFingerprint([source]), docDataFingerprint([{ ...source, ...change }]), JSON.stringify(change));
  }
  assert.deepEqual(docDataNames(`waka.data("orders", f); waka . data ( 'x-1' ,f); waka.data(name, f); waka.data(\`\${n}\`, f); waka.data("orders", g)`), ["orders", "x-1"]);
});

test("the page API calls back on load and on every refresh from the reader only", async () => {
  const [, json, script] = /^<script type="application\/json"[^>]*>(\{\})<\/script><script[^>]*>([\s\S]*)<\/script>$/.exec(DOC_DATA_HEAD)!;
  assert.equal(json, "{}");
  const parent = {}, notices: string[] = [];
  let message: (event: unknown) => void = () => {};
  const view = (n: number) => ({ rows: [{ n }], updatedAt: "2026-05-10T00:00:00.000Z", stale: false });
  const window: Record<string, unknown> = { parent, RTCPeerConnection: class {}, webkitRTCPeerConnection: class {}, WebTransport: class {} };
  const calls: unknown[] = [];
  runInNewContext(script!, {
    window, structuredClone, queueMicrotask, JSON, Object, Set, String, console: { error: () => calls.push("error") },
    addEventListener: (_: string, listener: typeof message) => { message = listener; },
    document: {
      readyState: "complete", documentElement: { lang: "de-DE" }, querySelector: () => null, body: { prepend: (node: { textContent: string }) => notices.push(node.textContent) },
      getElementById: () => ({ textContent: JSON.stringify({ orders: view(1) }) }),
      createElement: () => ({ dataset: {}, setAttribute() {}, isConnected: true, remove: () => notices.push("removed") }),
    },
  });
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection", "WebTransport"]) {
    assert.equal(window[name], undefined);
    assert.equal(Object.getOwnPropertyDescriptor(window, name)?.configurable, false);
  }
  const { data } = window.waka as { data: (name: string, callback: (view: { rows: { n: number }[] }) => void) => void };
  data("orders", () => { throw new Error("broken chart"); });
  data("orders", ({ rows }) => { calls.push(rows[0]!.n); rows[0]!.n = 99; });
  await Promise.resolve();
  const send = (source: unknown, type: string, n: number) => message({ source, data: { type, sources: { orders: view(n) } } });
  send({}, "waka:doc-data", 7);
  send(parent, "other", 8);
  send(parent, "waka:doc-data", 2);
  // One failing callback does not stop the next, and a page cannot edit another callback's rows.
  assert.deepEqual(calls, ["error", 1, "error", 2]);
  assert.deepEqual(notices, []);
  data("missing", ({ rows }) => calls.push(rows.length));
  await Promise.resolve();
  assert.equal(calls.at(-1), 0);
  assert.match(notices[0]!, /^Live-Daten/);
});

async function liveDoc(t: Parameters<typeof memoryDocData>[0], personal = false) {
  const rows = memoryDocData(t);
  const organizationId = await makeTestOrg(), userId = await makeTestUser();
  orgs.push(organizationId); users.push(userId);
  const memberId = await makeMember(organizationId, userId);
  const [account] = await db.insert(tables.connection).values({
    organizationId, provider: "crm", remoteUserId: "remote", accountLabel: "Sales", ownerMemberId: personal ? memberId : null,
  }).returning();
  const source: DocDataSource = {
    name: "orders", memberId, connectionId: account!.id, customApiId: null, mcpServerId: null, operation: "crm.list_orders", input: {},
    selection: { rows: "items", fields: ["id"] }, refreshMinutes: 60,
  };
  const page = (text: string) => Buffer.from(`<!doctype html><html><head><title>Orders</title></head><body><p>${text}</p><script>waka.data("orders", () => {})</script></body></html>`);
  const actor = { organizationId, userId }, blobs = new MemoryBlobStore();
  const publish = (text: string, more: Partial<Parameters<typeof publishDoc>[0]>) => {
    const bytes = page(text);
    return publishDoc({ actor, blobs, bytes, source: bytes, assets: [], sourceFormat: "html", ...more });
  };
  return { rows, actor, blobs, source, publish, memberId };
}

test("sources belong to a version: carried, replaced, removed and restored", async t => {
  const { rows, actor, blobs, source, publish } = await liveDoc(t);
  const names = (versionId: string) => rows.filter(row => row.versionId === versionId).map(row => row.name);
  const first = await publish("one", { title: "Orders", data: [source] });
  const docId = first.doc.id, snapshot = async (version?: number) => Buffer.from((await readDocHtml({ ...actor, docId, version, blobs })).bytes);
  const stored = await snapshot();
  assert.ok(stored.includes(DOC_DATA_HEAD), "the placeholder must survive serialization unchanged");
  assert.ok(stored.indexOf(DOC_DATA_HEAD) < stored.indexOf("<title>"));
  rows[0]!.data = '[{"id":1}]'; rows[0]!.fetchedAt = new Date();

  // Rows of the version that is no longer current are erased, because it may have exposed a field it should not have.
  const second = await publish("two", { docId, expectedVersion: 1 });
  assert.deepEqual(names(second.version.id), ["orders"]);
  assert.equal(rows[0]!.data, null);
  assert.equal((await publish("two", { docId, expectedVersion: 2 })).changed, false);
  // Different rows need a new version even when the page is the same.
  const third = await publish("two", { docId, expectedVersion: 2, data: [{ ...source, name: "orders", refreshMinutes: 5 }] });
  assert.equal(third.version.number, 3);
  assert.equal(third.version.sourceSha256, second.version.sourceSha256);
  const plain = await publish("three", { docId, expectedVersion: 3, data: [] });
  assert.deepEqual(names(plain.version.id), []);
  assert.doesNotMatch((await snapshot()).toString(), /id="waka-doc-data"/);

  await assert.rejects(restoreDoc(actor, docId, 1, 4, blobs), /data_confirmation_required/);
  const confirm = docDataConfirmation(first.version.id, [source], "team", []);
  const restored = await restoreDoc(actor, docId, 1, 4, blobs, confirm);
  assert.deepEqual(names(restored.version.id), ["orders"]);
  assert.equal(rows.at(-1)!.data, null);
  // The same sources again expose nothing new.
  assert.equal((await restoreDoc(actor, docId, 1, 5, blobs)).version.number, 6);
  await assert.rejects(publishDoc({ actor, blobs, title: "Notes", bytes: Buffer.from("<html></html>"), source: Buffer.from("x"), assets: [], data: [source] }), /invalid_doc/);
});

test("more viewers need a confirmation of the exact sources and audience", async t => {
  const { actor, source, publish } = await liveDoc(t);
  const teammate = await makeTestUser(); users.push(teammate);
  const reader = await makeMember(actor.organizationId, teammate);
  const { doc, version } = await publish("one", { title: "Orders", visibility: "specific", data: [source] });
  const confirm = (visibility: "team" | "specific" | "public", members: string[] = [], sources = [source]) => docDataConfirmation(version.id, sources, visibility, members);
  const update = (patch: Parameters<typeof updateDoc>[2]) => updateDoc(actor, doc.id, patch);
  await update({ title: "Orders 2" });
  await assert.rejects(update({ sharedMemberIds: [reader] }), /data_confirmation_required/);
  await update({ sharedMemberIds: [reader], confirmData: confirm("specific", [reader]) });
  await update({ sharedMemberIds: [reader] });
  await update({ sharedMemberIds: [] });
  await assert.rejects(update({ visibility: "public" }), /data_confirmation_required/);
  // An answer for the team is not an answer for everyone, and neither is one for other fields.
  await assert.rejects(update({ visibility: "public", confirmData: confirm("team") }), /data_confirmation_required/);
  await assert.rejects(update({ visibility: "team", confirmData: confirm("team", [], [{ ...source, selection: { rows: "items", fields: ["id", "email"] } }]) }), /data_confirmation_required/);
  await update({ visibility: "team", confirmData: confirm("team") });
  await update({ visibility: "public", confirmData: confirm("public") });
  await update({ visibility: "team" });
  await update({ visibility: "specific", sharedMemberIds: [reader] });
});

test("only the member whose personal account is read can widen access", async t => {
  const { actor, source, publish } = await liveDoc(t, true);
  const adminUser = await makeTestUser(); users.push(adminUser);
  await makeMember(actor.organizationId, adminUser, "admin");
  const { doc, version } = await publish("one", { title: "Mine", visibility: "specific", data: [source] });
  const patch = { visibility: "team" as const, confirmData: docDataConfirmation(version.id, [source], "team", []) };
  await assert.rejects(updateDoc({ ...actor, userId: adminUser }, doc.id, patch), /data_owner_required/);
  assert.equal((await updateDoc(actor, doc.id, patch)).visibility, "team");
});

test("a live Doc's PDF is rendered from current rows and never stored", async t => {
  const { actor, blobs, source, publish } = await liveDoc(t);
  const { doc } = await publish("one", { title: "Orders", data: [source] });
  const pdf = async (n: number) => {
    const { bytes } = await readDocPdf({ ...actor, docId: doc.id, blobs }, async html => Buffer.from(html),
      async () => ({ orders: { rows: [{ id: n }], updatedAt: new Date().toISOString(), stale: false } }));
    return Buffer.from(bytes).toString();
  };
  assert.match(await pdf(1), /"rows":\[\{"id":1\}\]/);
  assert.match(await pdf(2), /"rows":\[\{"id":2\}\]/);
  const keys: string[] = [];
  for await (const object of blobs.objects().list(`${actor.organizationId}/docs/`)) keys.push(object.key);
  assert.equal(keys.some(key => key.endsWith(".pdf")), false);
});
