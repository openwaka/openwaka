import { DocError, db, docDataConfirmation, docDataSources, publishDoc, readDocHtml, tables } from "@waka/db";
import { makeTestOrg, makeTestUser, makeTestMember, dropTestOrgs, dropTestUsers, MemoryBlobStore } from "@waka/db/testing";
import { eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";

import { captureProductEvents } from "../analytics/capture-fixture";
import { exportDocPdf } from "./doc-pdf";
import { DOC_FRAME_SCRIPT_PATH, withDocFrameScript } from "./doc-frame";
import { DOC_ROBOTS_HEADER, DOC_ROBOTS_METADATA, docsListResponse, docAttachmentResponse, docContentCsp, docHtmlContentCsp, docDataResponse, docDetailResponse, docFileHeaders, docFileResponse, docInlineFailure, docJson, docManageResponse, docFailure, docSnapshotParam, docVersionParam, docRestoreResponse } from "./docs-api";
const organizationId = randomUUID(), userId = randomUUID();
after(async () => { await db.delete(tables.organization).where(eq(tables.organization.id, organizationId)); await db.delete(tables.user).where(eq(tables.user.id, userId)); await db.$client.end(); });
test("public response hides internal metadata, requires consent and confines HTML", async t => {
  const events = captureProductEvents(t);
  await db.insert(tables.organization).values({ id: organizationId, name: "Docs", slug: organizationId });
  await db.insert(tables.user).values({ id: userId, name: "Owner", email: `${userId}@test.invalid` });
  await db.insert(tables.member).values({ id: randomUUID(), organizationId, userId, role: "member" });
  const actor = { organizationId, userId, role: "admin" }, blobs = new MemoryBlobStore();
  const csv = Buffer.from("\uFEFFsku,price\r\nA1,19.99\r\n");
  const pdf = Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n%%EOF\n", "latin1");
  const html = '<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>文档</title></head><body>Hello</body></html>';
  const d = await publishDoc({
    actor,
    blobs,
    title: "中文's doc",
    source: Buffer.from("Hello"),
    assets: [],
    attachments: [
      { path: "attachments/商品底表 (Q4).CSV", bytes: csv },
      { path: "attachments/合同审查.pdf", bytes: pdf },
    ],
    bytes: Buffer.from(html),
  });
  const id = d.doc.id;
  assert.equal((await docManageResponse(actor, id, { visibility: "public" })).status, 400);
  await docManageResponse(actor, id, { visibility: "public", confirmPublic: true });
  const changed = await events.next();
  assert.equal(changed.event, "waka_doc_visibility_changed");
  assert.equal(changed.properties.from_scope, "team");
  assert.equal(changed.properties.to_scope, "public");
  assert.equal(changed.distinct_id, userId);
  await docManageResponse(actor, id, { visibility: "public", confirmPublic: true });
  await events.none();
  const response = await docDetailResponse(id, null, undefined, blobs); const body = await response.json();
  assert.equal(body.siteUrl, null);
  assert.equal(body.viewerRelation, "visitor");
  assert.equal((await (await docDetailResponse(id, userId, undefined, blobs)).json()).viewerRelation, "creator");
  assert.equal(body.organizationId, undefined); assert.equal(body.organizationName, undefined); assert.equal(body.canManage, false);
  assert.equal((await (await docDetailResponse(id, userId, undefined, blobs)).json()).organizationName, "Docs");
  assert.equal(body.version.createdByUserId, undefined);
  assert.equal(body.attachmentsStatus, "available");
  assert.deepEqual(body.attachments, [
    { name: "合同审查.pdf", size: pdf.byteLength },
    { name: "商品底表 (Q4).CSV", size: csv.byteLength },
  ]);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const attachment = await docAttachmentResponse({ blobs, docId: id, userId: null, snapshot: d.version.sourceSha256, name: "商品底表 (Q4).CSV" });
  assert.equal(attachment.headers.get("content-type"), "application/octet-stream");
  assert.equal(attachment.headers.get("cache-control"), "private, no-store");
  assert.equal(attachment.headers.get("x-content-type-options"), "nosniff");
  assert.equal(attachment.headers.get("referrer-policy"), "no-referrer");
  assert.equal(
    attachment.headers.get("content-disposition"),
    `attachment; filename="____ (Q4).CSV"; filename*=UTF-8''%E5%95%86%E5%93%81%E5%BA%95%E8%A1%A8%20%28Q4%29.CSV`,
  );
  assert.deepEqual(Buffer.from(await attachment.arrayBuffer()), csv);
  const pdfResponse = await docAttachmentResponse({ blobs, docId: id, userId: null, snapshot: d.version.sourceSha256, name: "合同审查.pdf" });
  assert.equal(pdfResponse.headers.get("content-type"), "application/octet-stream");
  assert.equal(pdfResponse.headers.get("x-content-type-options"), "nosniff");
  assert.equal(
    pdfResponse.headers.get("content-disposition"),
    `attachment; filename="attachment.pdf"; filename*=UTF-8''%E5%90%88%E5%90%8C%E5%AE%A1%E6%9F%A5.pdf`,
  );
  assert.deepEqual(Buffer.from(await pdfResponse.arrayBuffer()), pdf);
  await assert.rejects(docAttachmentResponse({ blobs, docId: id, userId: null, version: 1, name: "商品底表 (Q4).CSV" }), /not_found/);
  await assert.rejects(docAttachmentResponse({ blobs, docId: id, userId: null, snapshot: "0".repeat(64), name: "商品底表 (Q4).CSV" }), /not_found/);
  await assert.rejects(docAttachmentResponse({ blobs, docId: id, userId, name: "../escape.csv" }), /invalid_doc/);
  assert.throws(() => docSnapshotParam(new URL("https://waka.test?snapshot=not-hex")), /invalid_doc/);
  assert.equal(docSnapshotParam(new URL(`https://waka.test?snapshot=${d.version.sourceSha256}`)), d.version.sourceSha256);
  const file = await docFileResponse({ blobs, docId: id, userId: null, mode: "attachment", origin: "https://waka.test" });
  const csp = file.headers.get("content-security-policy")!;
  assert.match(csp, /sandbox allow-downloads allow-scripts allow-popups/); assert.ok(csp.includes('script-src https://waka.test/docs-runtime/v1/ui.js https://waka.test/docs-runtime/v1/mermaid.min.js https://waka.test/docs-runtime/v2/ui.js')); assert.doesNotMatch(csp, /unsafe-inline[^;]*script-src|script-src[^;]*unsafe-inline|allow-same-origin/); assert.match(csp, /connect-src 'none'/);
  assert.match(file.headers.get("content-disposition")!, /^attachment;.*%27/);
  assert.doesNotMatch(csp, /allow-modals|doc-reader/);
  assert.equal(file.headers.get("content-length"), String(Buffer.byteLength(html)));
  assert.equal(await file.text(), html);
  assert.match(csp, /frame-ancestors 'self'/);
  assert.doesNotMatch(csp, /allow-top-navigation/);
  // The reader page frames the snapshot: the same sandbox, plus one script that hands attachment clicks to the page.
  const framed = await docFileResponse({ blobs, docId: id, userId: null, mode: "frame", snapshot: d.version.sourceSha256, origin: "https://waka.test" });
  const framedCsp = framed.headers.get("content-security-policy")!;
  assert.ok(framedCsp.includes(`https://waka.test${DOC_FRAME_SCRIPT_PATH}`));
  assert.doesNotMatch(framedCsp, /allow-modals|allow-same-origin|allow-top-navigation/);
  assert.match(framedCsp, /connect-src 'none'/);
  assert.match(framedCsp, /frame-ancestors 'self'/);
  assert.match(framed.headers.get("content-disposition")!, /^inline;/);
  assert.equal(framed.headers.get("content-length"), null);
  assert.equal(await framed.text(), html.replace('<meta charset="utf-8">', `<meta charset="utf-8"><script defer src="${DOC_FRAME_SCRIPT_PATH}"></script>`));
  assert.equal(Buffer.from((await readDocHtml({ blobs, docId: id, userId: null, snapshot: d.version.sourceSha256 })).bytes).toString(), html);
  const stale = { blobs, docId: id, userId: null, snapshot: "0".repeat(64) };
  await assert.rejects(docFileResponse(stale), /not_found/);
  await assert.rejects(readDocHtml(stale), /not_found/);
  await assert.rejects(docFileResponse({ blobs, docId: id, userId: null, mode: "frame", version: 1 }), /not_found/);
  await assert.rejects(docDetailResponse(id, null, 1), /not_found/);
  await assert.rejects(docRestoreResponse(actor, id, { version: 1, expectedVersion: 1 }, blobs), /invalid_doc/);
  const objects = blobs.objects();
  const streamingStore = Object.create(objects);
  let cancelled = false;
  streamingStore.openStream = async () => ({
    size: 1,
    body: new ReadableStream({ cancel() { cancelled = true; } }),
  });
  const mismatch = { ...blobs, objects: () => streamingStore } as typeof blobs;
  await assert.rejects(docFileResponse({ blobs: mismatch, docId: id, userId }), error => {
    assert.equal(docFailure(error).status, 410);
    return true;
  });
  assert.equal(cancelled, true);
  await docManageResponse(actor, id, { visibility: "team" });
  await assert.rejects(docFileResponse({ blobs, docId: id, userId: null }), /not_found/);
  await assert.rejects(docAttachmentResponse({ blobs, docId: id, userId: null, name: "商品底表 (Q4).CSV" }), /not_found/);
  assert.equal(await docFailure(new Error("secret connection string")).text(), '{"error":"doc_unavailable"}');
  assert.equal(docFailure(new DocError("visibility_conflict")).status, 409);
  assert.equal(docFailure(new DocError("render_timeout")).status, 422);
  for (const value of ["0", "-1", "1x", "1.5"]) assert.throws(() => docVersionParam(new URL(`https://waka.test?version=${value}`)), /invalid_doc/);
});

test("the framed reader adds its script when the charset declaration spans storage chunks", async () => {
  const html = '<!doctype html><html><head><meta charset="utf-8"><title>文档</title></head><body>快照</body></html>';
  const bytes = Buffer.from(html);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of [bytes.subarray(0, 33), bytes.subarray(33, 62), bytes.subarray(62)]) controller.enqueue(chunk);
      controller.close();
    },
  });
  assert.equal(await new Response(withDocFrameScript(body)).text(), html.replace('<meta charset="utf-8">', `<meta charset="utf-8"><script defer src="${DOC_FRAME_SCRIPT_PATH}"></script>`));
});

test("an alias can load only the pinned scripts on the reader and publishing hosts", () => {
  const csp = docContentCsp("https://alias.test", "https://published.test");
  assert.deepEqual(csp.split("; ").find(part => part.startsWith("script-src "))?.split(" ").slice(1), [
    "https://alias.test/docs-runtime/v1/ui.js", "https://alias.test/docs-runtime/v1/mermaid.min.js", "https://alias.test/docs-runtime/v2/ui.js",
    "https://published.test/docs-runtime/v1/ui.js", "https://published.test/docs-runtime/v1/mermaid.min.js", "https://published.test/docs-runtime/v2/ui.js",
  ]);
});

test("docDetailResponse resolves readDoc once and lists attachments from that exact resolved version ID", async () => {
  const orgId = randomUUID(), uid = randomUUID();
  try {
    await db.insert(tables.organization).values({ id: orgId, name: "RaceDocs", slug: orgId });
    await db.insert(tables.user).values({ id: uid, name: "Owner", email: `${uid}@test.invalid` });
    await db.insert(tables.member).values({ id: randomUUID(), organizationId: orgId, userId: uid, role: "admin" });
    const actor = { organizationId: orgId, userId: uid }, blobs = new MemoryBlobStore();
    const v1Csv = Buffer.from("sku,v\nA,1\n");
    const v2Csv = Buffer.from("sku,v\nA,2\n");
    const v1 = await publishDoc({
      actor,
      blobs,
      title: "Race Check",
      source: Buffer.from("# v1"),
      assets: [],
      attachments: [{ path: "attachments/v1-only.csv", bytes: v1Csv }],
      bytes: Buffer.from("<html><body>v1</body></html>"),
    });
    const objects = blobs.objects();
    const racingObjects = Object.create(objects) as typeof objects;
    const listedPrefixes: string[] = [];
    let publishedDuringRead = false;
    racingObjects.list = async function* (prefix: string, options?: Parameters<typeof objects.list>[1]) {
      listedPrefixes.push(prefix);
      if (!publishedDuringRead) {
        publishedDuringRead = true;
        // Simulate v2 publishing right after readDoc resolved v1.
        await publishDoc({
          actor,
          blobs,
          docId: v1.doc.id,
          expectedVersion: 1,
          source: Buffer.from("# v2"),
          assets: [],
          attachments: [{ path: "attachments/v2-only.csv", bytes: v2Csv }],
          bytes: Buffer.from("<html><body>v2</body></html>"),
        });
      }
      yield* objects.list(prefix, options);
    };
    const racingBlobs = { ...blobs, objects: () => racingObjects } as typeof blobs;
    const detail = await (await docDetailResponse(v1.doc.id, uid, undefined, racingBlobs)).json();
    assert.equal(detail.version.number, 1);
    assert.equal(detail.version.snapshot, v1.version.sourceSha256);
    assert.equal(detail.attachmentsStatus, "available");
    assert.deepEqual(detail.attachments, [{ name: "v1-only.csv", size: v1Csv.byteLength }]);
    assert.deepEqual(listedPrefixes, [`${orgId}/docs/${v1.doc.id}/${v1.version.id}/attachments/`]);
  } finally {
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(eq(tables.user.id, uid));
  }
});

test("docDetailResponse degrades attachment listing failures and absent blob store to unavailable without masking readDoc authorization", async () => {
  const orgId = randomUUID(), otherOrgId = randomUUID(), uid = randomUUID(), otherUid = randomUUID();
  try {
    await db.insert(tables.organization).values({ id: orgId, name: "ResilientDocs", slug: orgId });
    await db.insert(tables.organization).values({ id: otherOrgId, name: "OtherDocs", slug: otherOrgId });
    await db.insert(tables.user).values({ id: uid, name: "Owner", email: `${uid}@test.invalid` });
    await db.insert(tables.user).values({ id: otherUid, name: "Outsider", email: `${otherUid}@test.invalid` });
    await db.insert(tables.member).values({ id: randomUUID(), organizationId: orgId, userId: uid, role: "admin" });
    await db.insert(tables.member).values({ id: randomUUID(), organizationId: otherOrgId, userId: otherUid, role: "admin" });

    const actor = { organizationId: orgId, userId: uid }, blobs = new MemoryBlobStore();
    const pdf = Buffer.from("%PDF-1.4\n%%EOF\n", "latin1");
    const v1 = await publishDoc({
      actor,
      blobs,
      title: "Resilience Check",
      source: Buffer.from("# v1"),
      assets: [],
      attachments: [],
      bytes: Buffer.from("<html><body>v1</body></html>"),
    });
    const v2 = await publishDoc({
      actor,
      blobs,
      docId: v1.doc.id,
      expectedVersion: 1,
      source: Buffer.from("# v2"),
      assets: [],
      attachments: [{ path: "attachments/report.pdf", bytes: pdf }],
      bytes: Buffer.from("<html><body>v2</body></html>"),
    });

    // Healthy v1 (genuinely 0 attachments) is explicitly "available", distinct from "unavailable".
    const emptyOk = await (await docDetailResponse(v1.doc.id, uid, 1, blobs)).json();
    assert.equal(emptyOk.attachmentsStatus, "available");
    assert.deepEqual(emptyOk.attachments, []);

    // Absent blob runtime (null, undefined, or null-returning factory) still serves authorized metadata with attachmentsStatus: "unavailable".
    for (const absentBlobs of [null, undefined, () => null] as const) {
      const res = await docDetailResponse(v1.doc.id, uid, undefined, absentBlobs);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.id, v1.doc.id);
      assert.equal(body.version.number, 2);
      assert.equal(body.canManage, true);
      assert.equal(body.attachmentsStatus, "unavailable");
      assert.deepEqual(body.attachments, []);
    }

    // Throwing blob-store factory (e.g. misconfigured S3 env) runs only after readDoc authorization and degrades to "unavailable".
    let factoryCalls = 0;
    const throwingFactory = () => {
      factoryCalls += 1;
      throw new Error("S3 bucket configured without region");
    };
    await assert.rejects(docDetailResponse(v1.doc.id, null, undefined, throwingFactory), /not_found/);
    await assert.rejects(docDetailResponse(v1.doc.id, otherUid, undefined, throwingFactory), /not_found/);
    assert.equal(factoryCalls, 0, "unauthorized requests must fail before initializing the blob store");
    const factoryFailRes = await docDetailResponse(v1.doc.id, uid, undefined, throwingFactory);
    assert.equal(factoryFailRes.status, 200);
    assert.equal(factoryCalls, 1);
    const factoryFailBody = await factoryFailRes.json();
    assert.equal(factoryFailBody.id, v1.doc.id);
    assert.equal(factoryFailBody.version.number, 2);
    assert.equal(factoryFailBody.canManage, true);
    assert.equal(factoryFailBody.attachmentsStatus, "unavailable");
    assert.deepEqual(factoryFailBody.attachments, []);
    const factoryOkBody = await (await docDetailResponse(v1.doc.id, uid, undefined, () => blobs)).json();
    assert.equal(factoryOkBody.attachmentsStatus, "available");
    assert.deepEqual(factoryOkBody.attachments, [{ name: "report.pdf", size: pdf.byteLength }]);

    // Transient storage outage on attachment listing degrades to "unavailable" without breaking detail response.
    const rawObjects = blobs.objects();
    const outageObjects = Object.create(rawObjects) as typeof rawObjects;
    outageObjects.list = async function* () { throw new Error("transient storage outage"); };
    const outageBlobs = { ...blobs, objects: () => outageObjects } as typeof blobs;
    const outageRes = await docDetailResponse(v1.doc.id, uid, undefined, outageBlobs);
    assert.equal(outageRes.status, 200);
    const outageBody = await outageRes.json();
    assert.equal(outageBody.version.number, 2);
    assert.equal(outageBody.canManage, true);
    assert.equal(outageBody.attachmentsStatus, "unavailable");
    assert.deepEqual(outageBody.attachments, []);

    // Corrupt attachment prefix under v2 degrades to "unavailable" while v1 metadata & restore remain reachable.
    const corruptKey = `${orgId}/docs/${v1.doc.id}/${v2.version.id}/attachments/.corrupt`;
    await rawObjects.put(corruptKey, Buffer.from("bad"));
    const corruptRes = await docDetailResponse(v1.doc.id, uid, undefined, blobs);
    assert.equal(corruptRes.status, 200);
    const corruptBody = await corruptRes.json();
    assert.equal(corruptBody.version.number, 2);
    assert.equal(corruptBody.attachmentsStatus, "unavailable");
    assert.deepEqual(corruptBody.attachments, []);
    await rawObjects.delete(corruptKey);

    // readDoc authorization is NEVER masked when blobs is null or failing: anonymous & cross-org stay not_found.
    await assert.rejects(docDetailResponse(v1.doc.id, null, undefined, null), /not_found/);
    await assert.rejects(docDetailResponse(v1.doc.id, null, undefined, outageBlobs), /not_found/);
    await assert.rejects(docDetailResponse(v1.doc.id, otherUid, undefined, null), /not_found/);
    await assert.rejects(docDetailResponse(v1.doc.id, otherUid, undefined, outageBlobs), /not_found/);

    // When public, anonymous latest degrades cleanly with public-only fields; anonymous history stays not_found; revocation blocks immediately.
    await docManageResponse(actor, v1.doc.id, { visibility: "public", confirmPublic: true });
    const pubOutage = await (await docDetailResponse(v1.doc.id, null, undefined, outageBlobs)).json();
    assert.equal(pubOutage.organizationId, undefined);
    assert.equal(pubOutage.canManage, false);
    assert.equal(pubOutage.attachmentsStatus, "unavailable");
    assert.deepEqual(pubOutage.attachments, []);
    await assert.rejects(docDetailResponse(v1.doc.id, null, 1, null), /not_found/);
    await assert.rejects(docDetailResponse(v1.doc.id, null, 1, outageBlobs), /not_found/);
    await docManageResponse(actor, v1.doc.id, { visibility: "team" });
    await assert.rejects(docDetailResponse(v1.doc.id, null, undefined, null), /not_found/);
    await assert.rejects(docDetailResponse(v1.doc.id, null, undefined, outageBlobs), /not_found/);
  } finally {
    await db.delete(tables.organization).where(inArray(tables.organization.id, [orgId, otherOrgId]));
    await db.delete(tables.user).where(inArray(tables.user.id, [uid, otherUid]));
  }
});

test("shared doc responses, layout metadata, and Next.js route headers emit X-Robots-Tag noindex directives", async () => {
  assert.equal(docJson({ ok: true }).headers.get("x-robots-tag"), DOC_ROBOTS_HEADER);
  assert.equal(docFileHeaders("Report", 1, "pdf")["x-robots-tag"], DOC_ROBOTS_HEADER);
  assert.equal(docInlineFailure(new DocError("not_found")).headers.get("x-robots-tag"), DOC_ROBOTS_HEADER);
  assert.deepEqual(DOC_ROBOTS_METADATA, {
    index: false,
    follow: false,
    noarchive: true,
    nosnippet: true,
    noimageindex: true,
  });

  const { default: rawConfig } = await import("../../next.config");
  const resolvedConfig = typeof rawConfig === "function"
    ? await (rawConfig as (phase: string, ctx: { defaultConfig: Record<string, unknown> }) => Promise<{ headers?: () => Promise<Array<{ source: string; headers: Array<{ key: string; value: string }> }>> }>)("phase-production-build", { defaultConfig: {} })
    : (rawConfig as { headers?: () => Promise<Array<{ source: string; headers: Array<{ key: string; value: string }> }>> });
  const headerRules = (await resolvedConfig.headers?.()) ?? [];
  const bySource = new Map(headerRules.map((rule) => [rule.source, rule.headers]));
  for (const source of ["/p/:path*", "/api/docs/:path*"]) {
    const ruleHeaders = bySource.get(source);
    assert.ok(ruleHeaders, `expected headers() rule for ${source}`);
    assert.deepEqual(
      ruleHeaders.find((h) => h.key.toLowerCase() === "x-robots-tag"),
      { key: "X-Robots-Tag", value: DOC_ROBOTS_HEADER },
    );
  }
  assert.ok(!headerRules.some((rule) => rule.source.startsWith("/docs/") && rule.headers.some((h) => h.key.toLowerCase() === "x-robots-tag")));
});

test("interactive content uses an opaque offline frame and only managers see grants", async t => {
  const events = captureProductEvents(t);
  const actor = { organizationId, userId }, blobs = new MemoryBlobStore();
  const peer = await makeTestUser();
  t.after(() => dropTestUsers([peer]));
  await makeTestMember(organizationId, peer);
  const member = await db.query.member.findFirst({ where: { organizationId, userId: peer } });
  const source = Buffer.from(`<html data-title="${"x".repeat(300)}"><body><script>document.title = "Ready"</script></body></html>`);
  const { doc } = await publishDoc({ actor, blobs, title: "Interactive", source, bytes: source, assets: [], sourceFormat: "html" });
  const docId = doc.id;
  await docManageResponse(actor, docId, { visibility: "specific", sharedMemberIds: [member!.id] });
  const changed = await events.next();
  assert.equal(changed.properties.to_scope, "specific");
  assert.ok(!JSON.stringify(changed).includes(member!.id));
  const detail = async (id: string) => (await docDetailResponse(docId, id, undefined, blobs)).json();
  assert.equal((await detail(userId)).sharedMembers[0].memberId, member!.id);
  assert.equal((await detail(peer)).sharedMembers, undefined);
  assert.equal((await detail(peer)).version.sourceFormat, "html");
  const url = new URL("https://example.test/docs?visibility=specific");
  assert.equal((await (await docsListResponse({ organizationId, userId: peer }, url)).json()).total, 1);
  const input = { blobs, docId, userId: peer, origin: url.origin };
  for (const mode of ["frame", "app", "attachment"] as const) {
    const file = await docFileResponse({ ...input, mode });
    assert.match(file.headers.get("content-disposition")!, mode === "attachment" ? /^attachment;/ : /^inline;/);
    const csp = file.headers.get("content-security-policy")!;
    assert.equal(csp, docHtmlContentCsp(url.origin, mode === "frame"));
    assert.match(csp, /^sandbox allow-downloads allow-scripts allow-popups allow-popups-to-escape-sandbox;/);
    assert.doesNotMatch(csp, /allow-same-origin|docs-runtime/);
    assert.match(csp, /script-src 'unsafe-inline'/);
    assert.match(csp, /img-src data: blob:;/);
    for (const directive of ["connect-src", "form-action", "frame-src", "object-src", "base-uri"]) assert.ok(csp.includes(directive + " 'none'"));
    assert.equal(csp.includes(url.origin + DOC_FRAME_SCRIPT_PATH), mode === "frame");
    const html = await file.text();
    assert.ok(html.includes('<head><meta charset="utf-8">'));
    assert.equal(html.includes(DOC_FRAME_SCRIPT_PATH), mode === "frame");
    // The frame script goes between the charset and the inline UI kit, which every copy carries.
    const frameScript = mode === "frame" ? `<script defer src="${DOC_FRAME_SCRIPT_PATH}"></script>` : "";
    assert.ok(html.includes(`<head><meta charset="utf-8">${frameScript}<style data-waka-ui-kit="">`));
    assert.ok(html.includes('<script data-waka-ui-kit="">'));
  }
  assert.equal((await docManageResponse(actor, docId, { visibility: "public" })).status, 400);
  await assert.rejects(docManageResponse(actor, docId, { sharedMemberIds: [42] }), /invalid_doc/);
  await docManageResponse(actor, docId, { sharedMemberIds: [] });
  await assert.rejects(detail(peer), /not_found/);
  await assert.rejects(docFileResponse(input), /not_found/);
  await events.none();
});

test("specific-people Docs gate body, attachments, PDF, and listing for regular org members before and after revocation", async t => {
  const org = await makeTestOrg();
  const creator = await makeTestUser(), reader = await makeTestUser(), outsider = await makeTestUser();
  t.after(async () => {
    await dropTestOrgs([org]);
    await dropTestUsers([creator, reader, outsider]);
  });
  for (const id of [creator, reader, outsider]) await makeTestMember(org, id);
  const readerMember = await db.query.member.findFirst({ where: { organizationId: org, userId: reader } });
  assert.ok(readerMember);

  const blobs = new MemoryBlobStore();
  const attachmentBytes = Buffer.from("sku,bottom_price\nSKU-01,199\n");
  const html = "<!doctype html><html><head><meta charset=\"utf-8\"><title>Confidential</title></head><body><p>Bottom price 199</p></body></html>";
  const published = await publishDoc({
    actor: { organizationId: org, userId: creator },
    blobs,
    title: "Confidential Quote",
    source: Buffer.from("# Confidential Quote\n\nBottom price 199\n"),
    assets: [],
    attachments: [{ path: "attachments/bottom-prices.csv", bytes: attachmentBytes }],
    bytes: Buffer.from(html),
    visibility: "specific",
    sharedMemberIds: [readerMember.id],
  });
  const docId = published.doc.id;
  const snapshot = published.version.sourceSha256;
  const listUrl = new URL("https://example.test/docs");

  // Authorized regular member can read detail, framed/raw/download body, attachment, and list entry.
  const readerList = await (await docsListResponse({ organizationId: org, userId: reader }, listUrl)).json();
  assert.deepEqual(readerList.items.map((item: { id: string }) => item.id), [docId]);
  const readerDetailRes = await docDetailResponse(docId, reader, undefined, blobs);
  assert.equal(readerDetailRes.headers.get("cache-control"), "private, no-store");
  const readerDetail = await readerDetailRes.json();
  assert.equal(readerDetail.visibility, "specific");
  assert.equal(readerDetail.canManage, false);
  assert.deepEqual(readerDetail.attachments, [{ name: "bottom-prices.csv", size: attachmentBytes.byteLength }]);
  assert.equal((await docFileResponse({ blobs, docId, userId: reader, mode: "frame", origin: listUrl.origin })).status, 200);
  const readerAttachment = await docAttachmentResponse({ blobs, docId, userId: reader, snapshot, name: "bottom-prices.csv" });
  assert.equal(readerAttachment.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(Buffer.from(await readerAttachment.arrayBuffer()), attachmentBytes);

  // Same-org unauthorized regular member is denied everywhere.
  const outsiderList = await (await docsListResponse({ organizationId: org, userId: outsider }, listUrl)).json();
  assert.deepEqual(outsiderList.items, []);
  await assert.rejects(docDetailResponse(docId, outsider, undefined, blobs), /not_found/);
  await assert.rejects(docFileResponse({ blobs, docId, userId: outsider, mode: "frame", origin: listUrl.origin }), /not_found/);
  await assert.rejects(docFileResponse({ blobs, docId, userId: outsider, mode: "attachment", origin: listUrl.origin }), /not_found/);
  await assert.rejects(docAttachmentResponse({ blobs, docId, userId: outsider, name: "bottom-prices.csv" }), /not_found/);
  await assert.rejects(docAttachmentResponse({ blobs, docId, userId: outsider, snapshot, name: "bottom-prices.csv" }), /not_found/);
  await assert.rejects(exportDocPdf({ blobs, docId, userId: outsider }), /not_found/);

  // Creator revokes reader's access; reader is immediately denied everywhere (including pinned snapshot).
  const revoked = await docManageResponse(
    { organizationId: org, userId: creator, role: "member" },
    docId,
    { visibility: "specific", sharedMemberIds: [] },
  );
  assert.equal(revoked.status, 200);
  const afterList = await (await docsListResponse({ organizationId: org, userId: reader }, listUrl)).json();
  assert.deepEqual(afterList.items, []);
  await assert.rejects(docDetailResponse(docId, reader, undefined, blobs), /not_found/);
  await assert.rejects(docFileResponse({ blobs, docId, userId: reader, mode: "frame", origin: listUrl.origin }), /not_found/);
  await assert.rejects(docFileResponse({ blobs, docId, userId: reader, mode: "attachment", origin: listUrl.origin }), /not_found/);
  await assert.rejects(docAttachmentResponse({ blobs, docId, userId: reader, name: "bottom-prices.csv" }), /not_found/);
  await assert.rejects(docAttachmentResponse({ blobs, docId, userId: reader, snapshot, name: "bottom-prices.csv" }), /not_found/);
  await assert.rejects(exportDocPdf({ blobs, docId, userId: reader }), /not_found/);
});

const FIREFOX = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:157.0) Gecko/20100101 Firefox/157.0";

async function liveDoc(t: TestContext, visibility?: "specific") {
  const blobs = new MemoryBlobStore(), org = await makeTestOrg(), owner = await makeTestUser();
  t.after(async () => { await dropTestOrgs([org]); await dropTestUsers([owner]); });
  await makeTestMember(org, owner);
  const actor = { organizationId: org, userId: owner, role: "member" };
  const memberId = (await db.query.member.findFirst({ where: { organizationId: org } }))!.id;
  const [account] = await db.insert(tables.connection).values({ organizationId: org, provider: "crm", remoteUserId: "r", accountLabel: "Sales" }).returning();
  const data = [{ name: "orders", memberId, connectionId: account!.id, customApiId: null, mcpServerId: null, operation: "crm.list", input: {}, selection: { rows: "", fields: ["id", "owner.name"] }, refreshMinutes: 60 }];
  const page = (text: string) => Buffer.from(`<!doctype html><html><head><title>T</title></head><body>${text}<a href="https://example.org/">Link</a></body></html>`);
  const publish = (text: string, more: Partial<Parameters<typeof publishDoc>[0]> = {}) =>
    publishDoc({ actor, blobs, source: page(text), bytes: page(text), assets: [], sourceFormat: "html", ...more });
  const first = await publish("one", { title: "Board <1>", data, confirmData: await docDataConfirmation(null, data, visibility ?? "team", []), visibility, attachments: [{ path: "attachments/a.csv", bytes: Buffer.from("a") }] });
  const fill = async (rows: unknown[] = [{ id: 1, owner: { name: "Ana" } }]) => {
    const latest = await db.query.docVersion.findFirst({ where: { docId: first.doc.id }, orderBy: { number: "desc" } });
    await db.update(tables.docVersionSource).set({ data: JSON.stringify(rows), fetchedAt: new Date(), nextAttemptAt: new Date(Date.now() + 60_000) }).where(eq(tables.docVersionSource.versionId, latest!.id));
  };
  await fill();
  return { blobs, actor, data, publish, fill, docId: first.doc.id, first };
}

test("only embedded pages advertise live data in the reader, including for earlier versions", async t => {
  const { blobs, actor, docId, publish } = await liveDoc(t);
  await publish("two", { docId, expectedVersion: 1 });
  async function readerStatus(version?: number) {
    const detail = await (await docDetailResponse(docId, actor.userId, version, blobs)).json();
    return { kind: detail.kind, live: detail.live, format: detail.version.sourceFormat };
  }
  for (const version of [undefined, 1]) {
    assert.deepEqual(await readerStatus(version), { kind: "site", live: true, format: "html" });
  }
  // Retain the same connections and rows. A site with sign-in reads them at its own address.
  await db.update(tables.docVersion).set({ sourceFormat: "app" }).where(eq(tables.docVersion.docId, docId));
  for (const version of [undefined, 1]) {
    assert.deepEqual(await readerStatus(version), { kind: "site", live: false, format: "app" });
  }
});

test("a live page shows its rows only inside the reader's frame, and never keeps a way out", async t => {
  const { blobs, actor, docId, publish, fill, first } = await liveDoc(t);
  const input = { blobs, docId, userId: actor.userId, origin: "https://waka.example", userAgent: FIREFOX };
  const frame = (destination?: string, site?: string) => docFileResponse({ ...input, mode: "frame", destination, site });
  const framed = await frame("iframe", "same-origin"), text = await framed.text();
  assert.match(text, /"rows":\[\{"id":1,"owner":\{"name":"Ana"\}\}\]/);
  assert.ok(text.includes(DOC_FRAME_SCRIPT_PATH));
  const csp = framed.headers.get("content-security-policy")!;
  assert.match(csp, /^sandbox allow-scripts; default-src 'none'/);
  for (const rule of ["connect-src 'none'", "img-src data: blob:", "frame-src 'none'", "form-action 'none'", "base-uri 'none'", "worker-src 'none'", "require-trusted-types-for 'script'", "trusted-types default"]) assert.ok(csp.includes(rule), rule);
  assert.doesNotMatch(csp, /popups|downloads|navigation|https:;/);
  assert.equal(framed.headers.get("x-dns-prefetch-control"), "off");
  assert.equal(framed.headers.get("connection-allowlist"), `("https://waka.example${DOC_FRAME_SCRIPT_PATH}")`);
  assert.equal(framed.headers.get("cache-control"), "private, no-store");
  // Another frame, or a framed page replacing itself, gets nothing.
  for (const site of ["cross-site", "same-site", undefined]) await assert.rejects(frame("iframe", site), /not_found/);
  // Opened on its own, the page could send its rows away by navigating or with speculation rules. It must get no content at all.
  for (const site of ["none", "same-origin", "cross-site"]) {
    const alone = await frame("document", site);
    assert.equal(alone.status, 303);
    assert.equal(alone.headers.get("location"), `/p/${docId}`);
    assert.equal(await alone.text(), "");
  }
  // Plain-HTTP hosts send no such headers. The reader passes the rows instead.
  assert.doesNotMatch(await (await frame()).text(), /"Ana"/);
  // Chromium connects to the host of a blocked navigation, and only versions that know the allowlist stop it.
  const chrome = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) ", as = (userAgent?: string) => docFileResponse({ ...input, mode: "frame", destination: "iframe", site: "same-origin", userAgent });
  for (const agent of [chrome + "Chrome/152.0.0.0 Safari/537.36", chrome + "HeadlessChrome/156.0.0.0 Safari/537.36", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15"]) assert.match(await (await as(agent)).text(), /"Ana"/, agent);
  for (const agent of [chrome + "Chrome/151.0.0.0 Safari/537.36 Edg/151.0.0.0", chrome + "Chrome/99.0.0.0 Safari/537.36", "curl/8", undefined]) await assert.rejects(as(agent), /browser_outdated/, agent);
  const notice = docInlineFailure(new DocError("browser_outdated"));
  assert.equal(notice.status, 400);
  assert.match(await notice.text(), /Update your browser to see this site/);
  // A saved page would have no headers to stop its connections, so a download is always the PDF.
  for (const mode of [undefined, "app", "attachment"] as const) {
    const file = await docFileResponse({ ...input, mode, version: 1 });
    assert.equal(file.status, 303);
    assert.equal(file.headers.get("location"), `/api/docs/${docId}/pdf?version=1`);
    assert.equal(await file.text(), "");
  }

  // An old version keeps its page without rows, and the name follows the current version.
  await publish("two", { docId, expectedVersion: 1 });
  await fill();
  assert.equal((await docDataSources(first.version.id))[0]!.data, null);
  const old = await docFileResponse({ ...input, version: 1, mode: "frame", destination: "iframe", site: "same-origin" });
  assert.match(await old.text(), /"orders":\{"rows":\[\],"updatedAt":null,"stale":true\}/);
  const detail = async (version?: number) => (await docDetailResponse(docId, actor.userId, version, blobs)).json() as Promise<{ kind: string; live: boolean }>;
  const kinds = async () => [await detail(), await detail(1)].map(({ kind, live }) => [kind, live]);
  assert.deepEqual(await kinds(), [["site", true], ["site", true]]);
  await publish("three", { docId, expectedVersion: 2, data: [] });
  assert.deepEqual(await kinds(), [["doc", false], ["doc", true]]);
  const listing = await (await docsListResponse(actor, new URL("http://localhost/"))).json() as { items: { kind: string }[] };
  assert.deepEqual(listing.items.map(item => item.kind), ["doc"]);
});

test("a page whose account was deleted still answers, without rows", async t => {
  const { blobs, actor, docId, data } = await liveDoc(t);
  const input = { blobs, docId, userId: actor.userId, userAgent: FIREFOX }, read = async () => (await docDataResponse(input)).json();
  assert.deepEqual((await read()).sources.orders.rows, [{ id: 1, owner: { name: "Ana" } }]);
  await db.delete(tables.connection).where(eq(tables.connection.id, data[0]!.connectionId));
  // The reader sends this to a page that is already open: no name has a source, so every callback gets an empty, stale result.
  assert.deepEqual(await read(), { sources: {}, nextRefreshAt: null, currentVersion: 1 });
  assert.equal((await (await docDetailResponse(docId, actor.userId, undefined, blobs)).json()).live, false);
  const text = await (await docFileResponse({ ...input, mode: "frame", destination: "iframe", site: "same-origin" })).text();
  assert.match(text, /id="waka-doc-data"[^>]*>\{\}<\/script>/);
  assert.doesNotMatch(text, /"Ana"/);
});

test("closing a public Doc stops outsiders at every address at once", async t => {
  for (const target of ["team", "specific"] as const) {
    const { blobs, actor, docId, publish, fill, first } = await liveDoc(t);
    await publish("two", { docId, expectedVersion: 1, attachments: [{ path: "attachments/a.csv", bytes: Buffer.from("a") }] });
    await fill();
    const asked = await docManageResponse(actor, docId, { visibility: "public", confirmPublic: true });
    const { confirm } = await asked.json() as { confirm: string };
    assert.equal((await docManageResponse(actor, docId, { visibility: "public", confirmPublic: true, confirmData: confirm })).status, 200);
    const outsider = { blobs, docId, userId: null, userAgent: FIREFOX }, snapshot = first.version.sourceSha256;
    const latest = { read: () => docDetailResponse(docId, null, undefined, blobs), data: () => docDataResponse(outsider),
      raw: () => docFileResponse({ ...outsider, mode: "frame", destination: "iframe", site: "same-origin" }), file: () => docFileResponse({ ...outsider, mode: "attachment" }),
      attachment: () => docAttachmentResponse({ ...outsider, name: "a.csv" }), pdf: () => exportDocPdf(outsider) };
    const past = { oldRaw: () => docFileResponse({ ...outsider, version: 1, mode: "frame" }), oldSnapshot: () => docFileResponse({ ...outsider, snapshot }),
      oldData: () => docDataResponse({ ...outsider, version: 1 }), oldAttachment: () => docAttachmentResponse({ ...outsider, version: 1, name: "a.csv" }) };
    const { pdf, ...rendered } = latest;
    for (const [name, open] of Object.entries(rendered)) assert.equal((await open()).status, name === "file" ? 303 : 200, name);
    for (const [name, open] of Object.entries(past)) await assert.rejects(open(), /not_found/, name);
    assert.equal((await docManageResponse(actor, docId, { visibility: target })).status, 200);
    for (const [name, open] of Object.entries({ ...rendered, pdf, ...past })) await assert.rejects(open(), /not_found/, `${target}: ${name}`);
  }
});

test("sharing live data further shows the account, fields and a few rows first", async t => {
  const { actor, docId, fill, publish } = await liveDoc(t, "specific");
  const long = "x".repeat(200);
  await fill(Array.from({ length: 9 }, (_, id) => ({ id, owner: { name: `<b>${long}</b>` } })));
  const ask = (body: Record<string, unknown>) => docManageResponse(actor, docId, body);
  const asked = await ask({ visibility: "team" });
  assert.equal(asked.status, 409);
  const { confirm, sources } = await asked.json() as { confirm: string; sources: { account: string; fields: string[]; rows: string[][]; personal: boolean }[] };
  assert.equal(sources[0]!.account, "crm · Sales");
  assert.equal(sources[0]!.personal, false);
  assert.deepEqual(sources[0]!.fields, ["id", "owner.name"]);
  assert.deepEqual(sources[0]!.rows.map(([id]) => id), ["0", "1", "2"]);
  assert.ok(sources[0]!.rows.every(([, name]) => name!.length === 81));
  // Another audience, or a version published in between, asks again.
  assert.equal((await ask({ visibility: "public", confirmPublic: true, confirmData: confirm })).status, 409);
  await publish("two", { docId, expectedVersion: 1 });
  await fill();
  assert.equal((await ask({ visibility: "team", confirmData: confirm })).status, 409);
  const again = await (await ask({ visibility: "team" })).json() as { confirm: string };
  assert.equal((await ask({ visibility: "team", confirmData: again.confirm })).status, 200);
  await assert.rejects(ask({ visibility: "team", confirmData: 1 }), /invalid_doc/);
});

test("restoring other live data in the reader asks first", async t => {
  const { actor, blobs, docId, publish } = await liveDoc(t);
  await publish("two", { docId, expectedVersion: 1, data: [] });
  const restore = (more = {}) => docRestoreResponse(actor, docId, { version: 1, expectedVersion: 2, confirmRestore: true, ...more }, blobs);
  const asked = await restore();
  assert.equal(asked.status, 409);
  const { confirm, sources } = await asked.json() as { confirm: string; sources: { rows: unknown[] }[] };
  assert.deepEqual(sources[0]!.rows, []);
  assert.equal((await restore({ confirmData: confirm })).status, 200);
});
