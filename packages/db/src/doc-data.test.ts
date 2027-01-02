import assert from "node:assert/strict";
import { after, test } from "node:test";
import { runInNewContext } from "node:vm";
import { and, eq } from "drizzle-orm";

import { db } from "./client";
import {
  DOC_DATA_HEAD, DOC_DATA_MAX_AGE_MS, DOC_DATA_MAX_BYTES, DocDataFailure, docDataFingerprint, docDataJson, docDataNames, docDataView,
  isDocDataSelection, selectDocRows, siteDataView, withDocData, type DocDataSource,
} from "./doc-data";
import { claimDocData, docDataSources, liveDocVersions, pruneDocData, settleDocData, dropConnectionDocData, stopConnectionDocData, stopServiceDocData } from "./doc-data-store";
import { docDataConfirmation, publishDoc, readDocHtml, readDocPdf, restoreDoc, updateDoc } from "./docs";
import { saveCustomApiOverrides, updateCustomApi } from "./custom-api";
import { setConnectionToolPolicy } from "./connector-tool-policy";
import { sealMcpOAuth, updateMcpServer, withMcpOAuthLock } from "./mcp-server";
import * as tables from "./schema";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser, MemoryBlobStore } from "@waka/db/testing";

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
  // A plain object with an empty `values` list and no `majorDimension` is still a plain object, not a sheet range.
  assert.deepEqual(selectDocRows({ range: "2026-Q1", values: [] }, { rows: "", fields: ["range"] }).rows, [{ range: "2026-Q1" }]);
});

test("tabular spreadsheet rows use the first row as headers, ignore unselected columns and isolate clients", () => {
  const sheet = {
    range: "Ads!A1:I6",
    majorDimension: "ROWS",
    values: [
      ["client", "date", "spend", "Avg. CPC", "", 2026, "notes", "notes", "internal_margin"],
      ["Northwind", "2026-12-01", "120", "1.25", "gap", "q4", "n1", "n2", "45%", "extra_unheaded"],
      [],
      ["", "   ", null],
      ["Acme", "2026-12-01", "80"],
      ["Northwind", "2026-12-02"],
    ],
  };
  const selection = { rows: "values", fields: ["client", "date", "spend"], accountField: "client" };
  const selected = selectDocRows(sheet, selection);
  assert.deepEqual(selected.rows, [
    { client: "Northwind", date: "2026-12-01", spend: "120" },
    { client: "Acme", date: "2026-12-01", spend: "80" },
    { client: "Northwind", date: "2026-12-02" },
  ]);
  assert.deepEqual(selected.missing, []);
  assert.doesNotMatch(selected.data, /Avg\. CPC|internal_margin|45%|extra_unheaded|notes/);

  // Direct `rows: ""` on a single ValueRange and single-range `batch_get` both produce the same rows.
  assert.deepEqual(selectDocRows(sheet, { ...selection, rows: "" }).rows, selected.rows);
  const singleBatch = { spreadsheetId: "sheet-1", valueRanges: [sheet] };
  assert.deepEqual(selectDocRows(singleBatch, { ...selection, rows: "valueRanges" }).rows, selected.rows);
  assert.deepEqual(selectDocRows(singleBatch, { ...selection, rows: "" }).rows, selected.rows);
  assert.deepEqual(selectDocRows({ range: "Sheet1!A1:C1", majorDimension: "ROWS", values: [["client", "date", "spend"]] }, selection), { rows: [], data: "[]", missing: [] });

  // Multi-range batch_get, empty batch_get, indexed paths, COLUMNS majorDimension, and missing values fail cleanly with "shape".
  const multiBatch = { spreadsheetId: "sheet-1", valueRanges: [sheet, { range: "Sheet2!A1:B2", majorDimension: "ROWS", values: [["client", "spend"], ["Acme", "50"]] }] };
  assert.throws(() => selectDocRows(multiBatch, { ...selection, rows: "valueRanges" }), code("shape"));
  assert.throws(() => selectDocRows(multiBatch, { ...selection, rows: "" }), code("shape"));
  assert.throws(() => selectDocRows({ spreadsheetId: "sheet-1", valueRanges: [] }, { ...selection, rows: "" }), code("shape"));
  assert.throws(() => selectDocRows(singleBatch, { ...selection, rows: "valueRanges.0.values" }), code("shape"));
  assert.throws(() => selectDocRows({ ...sheet, majorDimension: "COLUMNS" }, selection), code("shape"));
  assert.throws(() => selectDocRows({ range: "Sheet1!A1:C1", majorDimension: "ROWS" }, { ...selection, rows: "" }), code("shape"));
  assert.throws(() => selectDocRows({ range: "Sheet1!A1:C1", majorDimension: "ROWS" }, selection), code("shape"));

  // Missing, duplicated, empty/whitespace, dotted or prototype selected columns, and mixed row types fail with "shape".
  const invalidCases: [unknown, Parameters<typeof selectDocRows>[1]][] = [
    [[["date", "spend"], ["2026-12-01", "120"]], { rows: "", fields: ["client", "spend"], accountField: "client" }],
    [[["date", "spend"], ["2026-12-01", "120"]], { rows: "", fields: ["date", "spend"], accountField: "client" }],
    [[["client", "date"]], { rows: "", fields: ["client", "spend"], accountField: "client" }],
    [[["client", "spend", "spend"], ["Northwind", "100", "120"]], { rows: "", fields: ["client", "spend"] }],
    [[["client", "client", "spend"], ["Northwind", "Acme", "120"]], { rows: "", fields: ["client", "spend"], accountField: "client" }],
    [[["client", "Avg. CPC"], ["Northwind", "1.25"]], { rows: "", fields: ["client", "Avg. CPC"] }],
    [[["client", ""], ["Northwind", "x"]], { rows: "", fields: ["client", ""] }],
    [[["client", "   "], ["Northwind", "x"]], { rows: "", fields: ["client", "   "] }],
    [[["client", "__proto__", "spend"], ["Northwind", "x", "120"]], { rows: "", fields: ["client", "__proto__"] }],
    [[["client", "spend"], { client: "Northwind", spend: "120" }], { rows: "", fields: ["client", "spend"] }],
  ];
  for (const [bad, sel] of invalidCases) {
    assert.throws(() => selectDocRows(bad, sel), code("shape"), JSON.stringify(bad));
  }

  // Server-side client isolation keeps Northwind and Acme completely separate.
  const now = new Date("2026-12-29T15:00:00Z");
  const record = { data: selected.data, fetchedAt: now, refreshMinutes: 60, lastError: null, selection };
  const northwind = siteDataView(record, { role: "client", account: "Northwind" }, now);
  const acme = siteDataView(record, { role: "client", account: "Acme" }, now);
  assert.deepEqual(northwind.rows, [
    { client: "Northwind", date: "2026-12-01", spend: "120" },
    { client: "Northwind", date: "2026-12-02" },
  ]);
  assert.deepEqual(acme.rows, [{ client: "Acme", date: "2026-12-01", spend: "80" }]);
  assert.equal(JSON.stringify(northwind.rows).includes("Acme"), false);
  assert.equal(JSON.stringify(acme.rows).includes("Northwind"), false);
});

test("fields named like built-in object members stay on their own row", () => {
  const names = ["toString", "valueOf", "hasOwnProperty"] as const;
  const row = Object.fromEntries(names.map(name => [name, { label: name }]));
  const fields = names.map(name => `${name}.label`);
  assert.ok(isDocDataSelection({ rows: "", fields }));
  const { rows, data, missing } = selectDocRows([row, {}], { rows: "", fields });
  for (const name of names) assert.ok(!Object.hasOwn(Object.prototype[name], "label"), name);
  assert.equal(data, JSON.stringify([row, {}]));
  assert.deepEqual(rows, [row, {}]);
  assert.deepEqual(missing, []);
  const nested = { counts: { toString: { total: 2, today: 1 } } };
  assert.deepEqual(selectDocRows([nested], { rows: "", fields: ["counts.toString.total", "counts.toString.today"] }).rows, [nested]);
  const plain = Object.fromEntries(names.map(name => [name, 1]));
  assert.deepEqual(selectDocRows([plain], { rows: "", fields: [...names] }).rows, [plain]);
  assert.deepEqual(selectDocRows([[...names], [1, 1, 1]], { rows: "", fields: [...names] }).rows, [plain]);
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
  const [, json, script] = /^<meta http-equiv="x-dns-prefetch-control" content="off"[^>]*><script type="application\/json"[^>]*>(\{\})<\/script><script[^>]*>([\s\S]*)<\/script>$/.exec(DOC_DATA_HEAD)!;
  assert.equal(json, "{}");
  const states: unknown[] = [], parent = { postMessage: (data: unknown) => states.push(data) }, notices: string[] = [];
  type Policy = Record<"createHTML" | "createScript" | "createScriptURL", (value: string, type?: string, sink?: string) => string | null>;
  let policy: Policy | undefined;
  const trustedTypes = { createPolicy: (name: string, rules: Policy) => { assert.equal(name, "default"); policy = rules; } };
  let message: (event: unknown) => void = () => {};
  const view = (n: number) => ({ rows: [{ n }], updatedAt: "2026-05-10T00:00:00.000Z", stale: false });
  const window: Record<string, unknown> = { parent, RTCPeerConnection: class {}, webkitRTCPeerConnection: class {}, WebTransport: class {}, MediaMetadata: class {}, trustedTypes };
  const calls: unknown[] = [], made: unknown[] = [];
  class Document {
    write() {} writeln() {}
    static parseHTML() {} static parseHTMLUnsafe() {}
    createElement(...args: unknown[]) { made.push(args); } createElementNS(...args: unknown[]) { made.push(args); }
  }
  class DOMImplementation { createDocument(...args: unknown[]) { made.push(args); } }
  class CustomElementRegistry { define(...args: unknown[]) { made.push(args); } }
  class Element { setHTML() {} streamAppendHTMLUnsafe() {} insertAdjacentHTML() {} }
  const page = { Document, DOMImplementation, CustomElementRegistry, Element, ShadowRoot: class {}, DocumentFragment: class {}, HTMLTemplateElement: class {}, Range: class {} };
  runInNewContext(script!, {
    ...page, RegExp, TypeError, window, trustedTypes, location: { href: "https://waka.example/p/1/raw" }, structuredClone, queueMicrotask, JSON, Reflect, Object, Set, String, console: { error: () => calls.push("error") },
    addEventListener: (_: string, listener: typeof message) => { message = listener; },
    document: {
      readyState: "complete", documentElement: { lang: "de-DE" }, querySelector: () => null, body: { prepend: (node: { textContent: string }) => notices.push(node.textContent) },
      getElementById: () => ({ textContent: JSON.stringify({ orders: view(1) }) }),
      createElement: () => ({ dataset: {}, setAttribute() {}, isConnected: true, remove: () => notices.push("removed") }),
    },
  });
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection", "WebTransport", "MediaMetadata", "XSLTProcessor"]) {
    assert.equal(window[name], undefined);
    assert.equal(Object.getOwnPropertyDescriptor(window, name)?.configurable, false);
  }
  for (const method of ["write", "writeln"] as const) {
    assert.equal(Document.prototype[method], undefined);
    const descriptor = Object.getOwnPropertyDescriptor(Document.prototype, method);
    assert.equal(descriptor?.writable, false);
    assert.equal(descriptor?.configurable, false);
  }
  for (const create of [policy!.createHTML, policy!.createScript, policy!.createScriptURL]) {
    assert.equal(create("example"), null);
    assert.equal(create("example", "type", ""), null);
  }
  assert.equal(policy!.createScriptURL("example.js", "TrustedScriptURL", "HTMLScriptElement src"), "example.js");
  // No way to an element that loads by itself or holds a fresh window; ordinary page code is untouched.
  for (const [html, sink] of [["<p>", "Document write"], ["<IFrame src=x>", "Element innerHTML"], ["a<LINK\nrel=x>", "Element innerHTML"], ["<link/rel=x>", "Element outerHTML"], ["<x:link rel='x'/>", "DOMParser parseFromString"], ["<fencedframe>", "Element innerHTML"], ["<!ENTITY x '&#105;frame'>", "DOMParser parseFromString"]] as const) {
    assert.equal(policy!.createHTML(html, "TrustedHTML", sink), "", html);
  }
  for (const html of ["<b>1</b>", "&lt;link >", "<links>", "See: link here", "<li>nk"]) assert.equal(policy!.createHTML(html, "TrustedHTML", "Element innerHTML"), html);
  const other = new Document(), registry = new CustomElementRegistry(), text = (value: string) => ({ reads: 0, toString() { return this.reads++ ? "link" : value; } });
  for (const name of ["link", "LINK", "iframe", "frame", "object", "embed", "fencedframe", text("link")]) assert.throws(() => other.createElement(name), /cannot create/);
  assert.throws(() => other.createElementNS("http://www.w3.org/1999/xhtml", "x:link"), /cannot create/);
  assert.throws(() => new DOMImplementation().createDocument("http://www.w3.org/1999/xhtml", "link", null), /cannot create/);
  other.createElement(text("p")); other.createElementNS("svg", "linearGradient"); new DOMImplementation().createDocument(null, null);
  registry.define("x-link", Element, { extends: "link" });
  assert.deepEqual(made.map(args => [...args as unknown[]]), [["p"], ["svg", "linearGradient"], [null, ""], ["x-link", Element]]);
  assert.throws(() => { "use strict"; Document.prototype.createElement = () => {}; }, TypeError);
  assert.deepEqual([Object.getOwnPropertyNames(Element.prototype), "parseHTML" in Document, "parseHTMLUnsafe" in Document], [["constructor", "insertAdjacentHTML"], false, true]);
  assert.equal(policy!.createScript("x()", "TrustedScript", "Location href"), null);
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
  assert.deepEqual({ ...states.at(-1) as object }, { type: "waka:doc-data-state", missing: false });
  const empty: object[] = [];
  data("missing", view => empty.push({ ...view, rows: view.rows.length }));
  await Promise.resolve();
  assert.deepEqual(empty.map(view => ({ ...view })), [{ rows: 0, updatedAt: null, stale: true }]);
  assert.match(notices[0]!, /^Live-Daten/);
  assert.deepEqual({ ...states.at(-1) as object }, { type: "waka:doc-data-state", missing: true });
});

async function liveDoc(personal = false) {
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
  const publish = async (text: string, more: Partial<Parameters<typeof publishDoc>[0]>) => {
    const bytes = page(text);
    const confirmData = more.docId ? undefined : await docDataConfirmation(null, more.data ?? [], more.visibility ?? "team", []);
    return publishDoc({ actor, blobs, bytes, source: bytes, assets: [], sourceFormat: "html", confirmData, ...more });
  };
  /** As if a refresh had just finished. */
  const fill = (versionId: string, fetchedAt = new Date()) => db.update(tables.docVersionSource).set({ data: '[{"id":1}]', fetchedAt }).where(eq(tables.docVersionSource.versionId, versionId));
  const rowsOf = async (versionId: string) => (await docDataSources(versionId)).map(row => [row.name, row.data] as const);
  return { actor, blobs, source, publish, memberId, fill, rowsOf };
}

test("sources belong to a version: carried, replaced, removed and restored", async () => {
  const { actor, blobs, source, publish, fill, rowsOf } = await liveDoc();
  const first = await publish("one", { title: "Orders", data: [source] });
  const docId = first.doc.id, snapshot = async (version?: number) => Buffer.from((await readDocHtml({ ...actor, docId, version, blobs })).bytes);
  const stored = await snapshot();
  assert.ok(stored.includes(DOC_DATA_HEAD), "the placeholder must survive serialization unchanged");
  assert.ok(stored.indexOf(DOC_DATA_HEAD) < stored.indexOf("<title>"));
  await fill(first.version.id);

  // Rows of the version that is no longer current are erased, because it may have exposed a field it should not have.
  const second = await publish("two", { docId, expectedVersion: 1 });
  assert.deepEqual(await rowsOf(second.version.id), [["orders", null]]);
  assert.deepEqual(await rowsOf(first.version.id), [["orders", null]]);
  // A viewer who opened the old version a moment ago cannot bring its rows back.
  const [old] = await docDataSources(first.version.id);
  assert.equal(await claimDocData(old!, new Date(Date.now() + 60_000)), false);
  assert.equal((await publish("two", { docId, expectedVersion: 2 })).changed, false);
  // Different rows need a new version even when the page is the same.
  const change = { docId, expectedVersion: 2, data: [{ ...source, refreshMinutes: 5 }] };
  await assert.rejects(publish("two", change), /data_confirmation_required/);
  const third = await publish("two", { ...change, confirmData: await docDataConfirmation(second.version.id, change.data, "team", []) });
  assert.equal(third.version.number, 3);
  assert.equal(third.version.sourceSha256, second.version.sourceSha256);
  const plain = await publish("three", { docId, expectedVersion: 3, data: [] });
  assert.deepEqual(await rowsOf(plain.version.id), []);
  assert.deepEqual([...await liveDocVersions([first.version.id, plain.version.id])], [first.version.id]);
  assert.doesNotMatch((await snapshot()).toString(), /id="waka-doc-data"/);

  await assert.rejects(restoreDoc(actor, docId, 1, 4, blobs), /data_confirmation_required/);
  const confirm = await docDataConfirmation(first.version.id, [source], "team", []);
  const restored = await restoreDoc(actor, docId, 1, 4, blobs, confirm);
  assert.deepEqual(await rowsOf(restored.version.id), [["orders", null]]);
  // The same sources again expose nothing new.
  assert.equal((await restoreDoc(actor, docId, 1, 5, blobs)).version.number, 6);
  await assert.rejects(publishDoc({ actor, blobs, title: "Notes", bytes: Buffer.from("<html></html>"), source: Buffer.from("x"), assets: [], data: [source] }), /invalid_doc/);
});

test("more viewers need a confirmation of the exact sources and audience", async () => {
  const { actor, source, publish } = await liveDoc();
  const teammate = await makeTestUser(); users.push(teammate);
  const reader = await makeMember(actor.organizationId, teammate);
  const { doc, version } = await publish("one", { title: "Orders", visibility: "specific", data: [source] });
  const confirm = (visibility: "team" | "specific" | "public", members: string[] = [], sources = [source]) => docDataConfirmation(version.id, sources, visibility, members);
  const update = (patch: Parameters<typeof updateDoc>[2]) => updateDoc(actor, doc.id, patch);
  await update({ title: "Orders 2" });
  await assert.rejects(update({ sharedMemberIds: [reader] }), /data_confirmation_required/);
  await update({ sharedMemberIds: [reader], confirmData: await confirm("specific", [reader]) });
  await update({ sharedMemberIds: [reader] });
  await update({ sharedMemberIds: [] });
  await assert.rejects(update({ visibility: "public" }), /data_confirmation_required/);
  // An answer for the team is not an answer for everyone, and neither is one for other fields.
  await assert.rejects(update({ visibility: "public", confirmData: await confirm("team") }), /data_confirmation_required/);
  await assert.rejects(update({ visibility: "team", confirmData: await confirm("team", [], [{ ...source, selection: { rows: "items", fields: ["id", "email"] } }]) }), /data_confirmation_required/);
  await update({ visibility: "team", confirmData: await confirm("team") });
  await update({ visibility: "public", confirmData: await confirm("public") });
  await update({ visibility: "team" });
  await update({ visibility: "specific", sharedMemberIds: [reader] });
});

test("only the member whose personal account is read can widen access", async () => {
  const { actor, source, publish } = await liveDoc(true);
  const adminUser = await makeTestUser(); users.push(adminUser);
  await makeMember(actor.organizationId, adminUser, "admin");
  const { doc, version } = await publish("one", { title: "Mine", visibility: "specific", data: [source] });
  const patch = { visibility: "team" as const, confirmData: await docDataConfirmation(version.id, [source], "team", []) };
  await assert.rejects(updateDoc({ ...actor, userId: adminUser }, doc.id, patch), /data_owner_required/);
  assert.equal((await updateDoc(actor, doc.id, patch)).visibility, "team");
});

test("a live Doc's PDF is rendered from current rows and never stored", async () => {
  const { actor, blobs, source, publish } = await liveDoc();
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

test("losing the account, the member or the team deletes the rows, and only theirs", async () => {
  const a = await liveDoc(true), b = await liveDoc();
  const left = await a.publish("one", { title: "A", visibility: "specific", data: [a.source] }), other = await b.publish("one", { title: "B", data: [b.source] });
  await a.fill(left.version.id); await b.fill(other.version.id);
  const kept = [["orders", '[{"id":1}]']];
  await db.delete(tables.member).where(eq(tables.member.id, a.memberId));
  assert.deepEqual(await a.rowsOf(left.version.id), []);
  assert.deepEqual(await b.rowsOf(other.version.id), kept);
  await db.delete(tables.connection).where(eq(tables.connection.id, b.source.connectionId!));
  assert.deepEqual(await b.rowsOf(other.version.id), []);
  // The page itself survives, without data.
  assert.equal((await readDocHtml({ ...b.actor, docId: other.doc.id, blobs: b.blobs })).version.number, 1);

  const c = await liveDoc(), d = await liveDoc();
  const third = await c.publish("one", { title: "C", data: [c.source] }), fourth = await d.publish("one", { title: "D", data: [d.source] });
  await c.fill(third.version.id); await d.fill(fourth.version.id);
  await db.delete(tables.organization).where(eq(tables.organization.id, c.actor.organizationId));
  assert.deepEqual(await c.rowsOf(third.version.id), []);
  assert.deepEqual(await d.rowsOf(fourth.version.id), kept);
});

test("withdrawing access erases rows in the same transaction and drops a refresh in flight", async () => {
  const { source, publish, fill, rowsOf, memberId, actor } = await liveDoc();
  const [server] = await db.insert(tables.mcpServer).values({ organizationId: actor.organizationId, name: "Desk", url: "https://desk.example/mcp" }).returning();
  const [api] = await db.insert(tables.customApi).values({ organizationId: actor.organizationId, name: "Api", slug: "api", baseUrl: "https://api.example/v1", allowedMethods: ["GET"], authType: "bearer", authMeta: {} }).returning();
  const none = { connectionId: null, customApiId: null, mcpServerId: null };
  const data = [source, { ...source, ...none, name: "tickets", mcpServerId: server!.id }, { ...source, ...none, name: "stock", customApiId: api!.id }];
  const { version } = await publish("one", { title: "Orders", data });
  const filled = async () => (await rowsOf(version.id)).filter(([, rows]) => rows !== null).map(([name]) => name);
  const connectionId = source.connectionId!;
  const stops: [string, () => Promise<unknown>][] = [
    ["orders", () => setConnectionToolPolicy({ connectionId, actionId: source.operation, mode: "ask", updatedByUserId: actor.userId })],
    ["orders", () => setConnectionToolPolicy({ connectionId, actionId: source.operation, mode: "off", updatedByUserId: actor.userId })],
    ["orders", () => db.transaction(tx => stopConnectionDocData(tx, connectionId, { ownerMemberId: "someone-else" }))],
    ["stock", () => db.transaction(tx => saveCustomApiOverrides(tx, api!, actor.userId, [{ actionId: "GET", mode: "ask" }]))],
    ["stock", () => db.transaction(tx => updateCustomApi(tx, api!, { allowedMethods: ["POST"] }))],
    ["stock", () => db.transaction(tx => updateCustomApi(tx, api!, { allowedMethods: ["GET"], enabled: false }))],
    ["tickets", () => updateMcpServer(actor.organizationId, server!.id, { enabled: false })],
  ];
  for (const [name, stop] of stops) {
    await fill(version.id);
    assert.deepEqual(await filled(), ["orders", "stock", "tickets"]);
    const [record] = (await docDataSources(version.id)).filter(row => row.name === name), claim = new Date(Date.now() + 60_000);
    assert.ok(await claimDocData(record!, claim));
    await stop();
    assert.deepEqual(await filled(), ["orders", "stock", "tickets"].filter(other => other !== name), String(stop));
    assert.equal(await settleDocData(record!, claim, { data: "[]", fetchedAt: new Date(), nextAttemptAt: new Date(), lastError: null }), false);
  }
  await fill(version.id);
  // Changes that keep reading allowed leave the rows alone.
  await setConnectionToolPolicy({ connectionId, actionId: source.operation, mode: "auto", updatedByUserId: actor.userId });
  await setConnectionToolPolicy({ connectionId, actionId: "crm.delete_order", mode: "off", updatedByUserId: actor.userId });
  await db.transaction(tx => stopConnectionDocData(tx, connectionId, { ownerMemberId: memberId }));
  await db.transaction(tx => updateCustomApi(tx, api!, { enabled: true, baseUrl: "https://api.example/v2" }));
  await updateMcpServer(actor.organizationId, server!.id, { enabled: true, name: "Desk 2" });
  assert.deepEqual(await filled(), ["orders", "stock", "tickets"]);
  // The same name at another host is a service nobody approved.
  await db.transaction(tx => updateCustomApi(tx, api!, { baseUrl: "https://elsewhere.example/v1" }));
  await updateMcpServer(actor.organizationId, server!.id, { url: "https://elsewhere.example/mcp" });
  assert.deepEqual((await rowsOf(version.id)).map(([name]) => name), ["orders"]);
  await db.transaction(async tx => { await stopServiceDocData(tx, { customApiId: api!.id }, true); });
});

test("a new sign-in to an API or MCP server deletes its sources, a token refresh does not", async () => {
  process.env.CHANNEL_SECRET_KEY ??= "doc-data-test-secret-32-characters";
  const { source, publish, rowsOf, actor } = await liveDoc(), { organizationId } = actor;
  const none = { connectionId: null, customApiId: null, mcpServerId: null };
  const [api] = await db.insert(tables.customApi).values({ organizationId, name: "Api", slug: "api", baseUrl: "https://api.example/v1", allowedMethods: ["GET"], authType: "bearer", authMeta: {}, credentialsSealed: "one" }).returning();
  const [keyed, signed] = await db.insert(tables.mcpServer).values([
    { organizationId, name: "Keyed", url: "https://keyed.example/mcp", headersCiphertext: "one" },
    { organizationId, name: "Signed", url: "https://signed.example/mcp", oauthCiphertext: sealMcpOAuth({ signedInBy: "ana" }) },
  ]).returning();
  const data = [{ ...source, ...none, name: "api", customApiId: api!.id }, { ...source, ...none, name: "keyed", mcpServerId: keyed!.id }, { ...source, ...none, name: "signed", mcpServerId: signed!.id }];
  const { version } = await publish("one", { title: "Orders", data });
  const names = async () => (await rowsOf(version.id)).map(([name]) => name);
  const signIn = (state: object) => withMcpOAuthLock(organizationId, signed!.id, async () => ({ value: null, next: state }));
  const confirm = () => docDataConfirmation(version.id, data, "team", []);
  const before = await confirm();
  await signIn({ signedInBy: "ana", grant: { tokens: "refreshed" } });
  assert.deepEqual([await names(), await confirm()], [["api", "keyed", "signed"], before]);
  await signIn({ signedInBy: "ben" });
  assert.deepEqual(await names(), ["api", "keyed"]);
  assert.notEqual(await confirm(), before);
  await updateMcpServer(organizationId, keyed!.id, { headersCiphertext: "two", oauthCiphertext: null });
  assert.deepEqual(await names(), ["api"]);
  await db.transaction(tx => updateCustomApi(tx, api!, { name: "Api", credentialsSealed: "two" }));
  assert.deepEqual(await names(), []);
});

test("an answer counts for the sign-in it was given for, also when someone reconnects during publication", async () => {
  const { actor, blobs, source, publish, rowsOf } = await liveDoc();
  const connectionId = source.connectionId!, data = [source];
  const reconnect = (connectedAccountId: string, client: Pick<typeof db, "update"> = db) => client.update(tables.connection).set({ connectedAccountId }).where(eq(tables.connection.id, connectionId));
  await reconnect("first");
  const stale = await docDataConfirmation(null, data, "team", []);
  await assert.rejects(publish("one", { title: "Orders", data, confirmData: undefined }), /data_confirmation_required/);
  await reconnect("second");
  await assert.rejects(publish("one", { title: "Orders", data, confirmData: stale }), /data_confirmation_required/);
  assert.equal(await db.$count(tables.doc, eq(tables.doc.organizationId, actor.organizationId)), 0);
  const { doc, version } = await publish("one", { title: "Orders", data });
  assert.equal((await rowsOf(version.id)).length, 1);

  // Someone else is signing in: their transaction holds the account while a new version without `data` is published.
  let publication: ReturnType<typeof publishDoc>;
  const bytes = Buffer.from("<!doctype html><html><head></head><body>two</body></html>");
  await db.transaction(async tx => {
    await reconnect("third", tx);
    await dropConnectionDocData(tx, connectionId);
    publication = publishDoc({ actor, blobs, bytes, source: bytes, assets: [], sourceFormat: "html", docId: doc.id, expectedVersion: 1 });
    await new Promise(resolve => setTimeout(resolve, 300));
  });
  assert.deepEqual(await rowsOf((await publication!).version.id), []);
});

test("a live page cannot be published with a tag that loads by itself or holds a new window", async () => {
  const { actor, blobs, source, publish } = await liveDoc();
  const html = (body: string) => Buffer.from(`<!doctype html><html><head></head><body>${body}</body></html>`);
  const attempt = async (body: string, data: DocDataSource[]) => publishDoc({ actor, blobs, title: "T", bytes: html(body), source: html(body), assets: [], sourceFormat: "html", data, confirmData: await docDataConfirmation(null, data, "team", []) });
  for (const body of ['<link rel="prerender" href="#">', '<link rel="icon" href="data:,">', "<fencedframe></fencedframe>", '<script>box.innerHTML = "<iframe src=x>"</script>', "<svg><style><!--</style><link rel=x>--></style></svg>"]) {
    await assert.rejects(attempt(body, [source]), /unsupported_resources/, body);
  }
  await attempt('<p title="a">&lt;link rel="x"></p><script>if (1 < 2) draw("<links>")</script>', [source]);
  // Without live data there is nothing to protect.
  await attempt('<link rel="icon" href="data:,">', []);
  await publish("one", { title: "Orders", data: [source] });
});

test("the table refuses ambiguous accounts, fast refreshes and oversized rows; old rows are pruned", async () => {
  const { source, publish, fill, rowsOf } = await liveDoc();
  const { version } = await publish("one", { title: "Orders", data: [source] });
  const refused = (name: string) => (error: unknown) => (error as { cause?: { constraint?: string } }).cause?.constraint === `doc_version_source_${name}_check`;
  const update = (set: Partial<typeof tables.docVersionSource.$inferInsert>) => db.update(tables.docVersionSource).set(set).where(eq(tables.docVersionSource.versionId, version.id));
  await assert.rejects(update({ connectionId: null }), refused("account"));
  await assert.rejects(update({ refreshMinutes: 4 }), refused("refresh"));
  await assert.rejects(update({ data: "é".repeat(DOC_DATA_MAX_BYTES / 2 + 1) }), refused("data"));
  await update({ data: JSON.stringify([{ id: "\u0000" }]) });
  const now = new Date();
  await fill(version.id, new Date(now.getTime() - DOC_DATA_MAX_AGE_MS + 60_000));
  await pruneDocData(now);
  assert.equal((await rowsOf(version.id))[0]![1], '[{"id":1}]');
  await fill(version.id, new Date(now.getTime() - DOC_DATA_MAX_AGE_MS - 60_000));
  assert.ok(await pruneDocData(now) >= 1);
  assert.equal((await rowsOf(version.id))[0]![1], null);
});
