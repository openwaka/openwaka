import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";
import { db, pruneDocArtifacts, siteDatabase, withAdvisoryLocks } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { MAX_FILE_BYTES, PART_BYTES } from "../../../../site-starter/lib/file-limits";
import { deleteFile, uploadFile } from "../../../../site-starter/lib/files";
import { fileSignature } from "../../../../site-starter/lib/file-wire";
import { parseSiteFile } from "../../../../site-starter/lib/site-file";
import { captureProductEvents } from "../analytics/capture-fixture";
import { siteDataSecret } from "./site-data-api";
import { siteFileResponse, siteFileSecret } from "./site-file-api";
import { testSite } from "./site-fixture";
import { deleteDocSafely } from "./sites";

after(() => db.$client.end());

const client = { role: "client", account: "客户 B", email: "b@example.invalid" };
const other = { ...client, account: "A", email: "a@example.invalid" };
const team = { role: "team", account: null, email: "team@example.invalid" };
const descriptor = (size: number) => ({ id: randomUUID(), part: 0, size, name: "../报价.pdf", type: "application/pdf" });

async function fixture(t: TestContext) {
  const org = await makeTestOrg(), user = await makeTestUser();
  await makeTestMember(org, user);
  t.after(async () => { await dropTestOrgs([org]); await dropTestUsers([user]); });
  const site = await testSite(t, org, user);
  const docId = (await site.publish()).doc.id;
  const secret = siteFileSecret(docId)!;
  assert.notEqual(secret, siteDataSecret(docId));
  const objects = site.blobs.objects();
  async function call(payload: object, bytes: Uint8Array = new Uint8Array(), opts: {
    secret?: string; timestamp?: number; signed?: Uint8Array; docId?: string;
  } = {}) {
    const timestamp = String(opts.timestamp ?? Date.now());
    const metadata = Buffer.from(JSON.stringify({ ...client, ...payload })).toString("base64url");
    const signature = fileSignature(opts.secret ?? secret, timestamp, metadata, opts.signed ?? bytes);
    return siteFileResponse(new Request("http://localhost/", { method: "POST", body: Buffer.from(bytes),
      headers: { "x-waka-file": metadata, "x-waka-signature": signature, "x-waka-timestamp": timestamp },
    }), opts.docId ?? docId, objects);
  }
  async function send(data: Buffer, who: object = client) {
    const file = descriptor(data.length);
    for (let start = 0, part = 0; start < data.length; start += PART_BYTES, part++) {
      const response = await call({ ...who, upload: { ...file, part } }, data.subarray(start, start + PART_BYTES));
      assert.equal(response.status, 200);
      const result = await response.json();
      if (start + PART_BYTES >= data.length) return result;
      assert.deepEqual(result, { pending: true });
    }
  }
  return { ...site, call, send, docId, org, objects };
}

test("Site downloads check the current account, team and membership, and disappear on Site deletion", async t => {
  const { call, send, docId, org, actor, blobs, uri, member, objects } = await fixture(t);
  const site = siteDatabase(uri);
  await site.sync(null, [client, other]);
  const pdf = Buffer.alloc(10 * 1024 ** 2, 42);
  pdf.write("%PDF-1.7");
  const events = captureProductEvents(t);
  const file = await send(pdf);
  assert.equal(file.name, "报价.pdf");
  assert.equal(file.size, pdf.length);
  const event = await events.next();
  assert.equal(event.event, "waka_site_upload_finished");
  assert.equal(event.properties.outcome, "stored");
  assert.equal(event.properties.org_id, org);
  assert.equal(event.distinct_id, "org:" + org);
  for (const privateValue of [file.name, file.id, client.email, client.account, docId]) assert.ok(!JSON.stringify(event).includes(privateValue));
  const read = async (email: string) => {
    const current = await member(email);
    return current ? call({ ...current, email, download: file.id }) : null;
  };
  const ok = (await read(client.email))!;
  assert.equal(ok.headers.get("cache-control"), "private, no-store");
  assert.equal(ok.headers.get("x-content-type-options"), "nosniff");
  assert.match(ok.headers.get("content-disposition")!, /^attachment;/);
  assert.deepEqual(Buffer.from(await ok.arrayBuffer()), pdf);
  const denied = (await read(other.email))!;
  assert.equal(denied.status, 404);
  assert.equal(await denied.text(), await (await call({ download: "0".repeat(64) })).text());
  assert.equal((await call({ ...team, download: file.id })).status, 200);
  await site.sync(null, [], [client.email]);
  assert.equal(await read(client.email), null);
  await events.none();
  const active = { ...descriptor(6), name: "diagram.svg", type: "image/svg+xml" };
  const svg = await (await call({ upload: active }, Buffer.from("<svg/>"))).json();
  const attachment = await call({ download: svg.id });
  assert.equal(attachment.headers.get("content-type"), "application/octet-stream");
  assert.match(attachment.headers.get("content-disposition")!, /^attachment;/);
  const privateFile = await send(Buffer.from("internal"), team);
  assert.equal((await call({ download: privateFile.id })).status, 404);
  assert.equal((await call({ ...team, download: privateFile.id })).status, 200);
  assert.equal((await pruneDocArtifacts(blobs, { now: new Date(Date.now() + 25 * 3600000) })).removed, 0);
  await deleteDocSafely(actor, docId, blobs);
  assert.deepEqual(await Array.fromAsync(objects.list(org + "/docs/" + docId + "/")), []);
  assert.equal((await call({ ...team, download: file.id })).status, 404);
});

test("Site uploads enforce actual bytes, signed scope and expiry, order, quota and abandoned part cleanup", async t => {
  const { send, call, blobs, objects, org } = await fixture(t);
  const full = Buffer.alloc(MAX_FILE_BYTES, 1);
  const file = await send(full);
  assert.deepEqual(Buffer.from(await (await call({ download: file.id })).arrayBuffer()), full);
  const chunk = full.subarray(0, PART_BYTES);
  const upload = descriptor(PART_BYTES + 1);
  const last = { upload: { ...upload, part: 1 } };
  const one = Buffer.of(1);
  assert.equal((await call({ upload }, chunk, { secret: "forged" })).status, 401);
  assert.equal((await call({ upload }, chunk, { docId: randomUUID() })).status, 401);
  assert.equal((await call({ upload }, chunk, { timestamp: Date.now() - 301_000 })).status, 401);
  assert.equal((await call({ upload }, chunk, { signed: one })).status, 401);
  assert.equal((await call({ upload: descriptor(MAX_FILE_BYTES + 1) }, chunk)).status, 413);
  assert.equal((await call({ upload }, full.subarray(0, PART_BYTES + 1))).status, 413);
  assert.equal((await call({ upload }, one)).status, 400);
  assert.equal((await call(last, one)).status, 409);
  assert.equal((await call({ upload }, chunk)).status, 200);
  assert.equal((await call({ upload }, chunk)).status, 200, "a part whose answer was lost can be sent again");
  assert.equal((await call({ ...other, ...last }, one)).status, 409);
  assert.equal((await call(last, Buffer.of(1, 2))).status, 400);
  const stored = await (await call(last, one)).json();
  assert.deepEqual(await (await call(last, one)).json(), stored, "so can the last part");
  const events = captureProductEvents(t);
  assert.equal((await call({ upload: { ...descriptor(1), name: "run.exe" } }, one)).status, 415);
  assert.equal((await events.next()).properties.outcome, "unsupported");
  const interrupted = descriptor(PART_BYTES + 100);
  assert.equal((await call({ upload: interrupted }, chunk)).status, 200);
  process.env.FILE_QUOTA_ORG = String(MAX_FILE_BYTES + 2 * PART_BYTES + 1);
  assert.equal((await call({ upload: { ...interrupted, part: 1 } }, Buffer.alloc(100))).status, 413);
  assert.equal((await events.next()).properties.outcome, "quota");
  await events.none();
  delete process.env.POSTHOG_KEY;
  assert.equal((await call({ upload: descriptor(1) }, one)).status, 413);
  await events.none();
  assert.equal((await pruneDocArtifacts(blobs)).removed, 0);
  assert.equal((await pruneDocArtifacts(blobs, { now: new Date(Date.now() + 25 * 3600000) })).removed, 1);
  const keys = (await Array.fromAsync(objects.list(org + "/"))).map(o => o.key);
  assert.ok(!keys.some(k => k.includes("/site-parts/")));
  assert.equal(keys.filter(k => k.includes("/site-files/")).length, 2);
});

test("interrupted Site uploads stop counting against a person after half an hour", async t => {
  const { call } = await fixture(t);
  const chunk = Buffer.alloc(PART_BYTES);
  const start = async (who = client) => (await call({ ...who, upload: descriptor(PART_BYTES + 1) }, chunk)).status;
  for (let i = 0; i < 10; i++) assert.equal(await start(), 200);
  assert.equal(await start(), 429);
  assert.equal(await start(other), 200);
  const later = Date.now() + 31 * 60_000;
  t.mock.method(Date, "now", () => later);
  assert.equal(await start(), 200);
});

test("Site uploads continue during publication, retry, stay below the team quota and can be deleted by the team", async t => {
  const { call, send, docId, objects, org } = await fixture(t);
  const publishing = await withAdvisoryLocks([`waka:site:${docId}`], () => send(Buffer.from("while publishing")), { timeout: 60_000 });
  assert.ok(publishing.acquired);

  const hosted = globalThis.fetch;
  let who: typeof client | typeof team = client, requests = 0;
  globalThis.fetch = async (_url, init) => {
    const header = new Headers(init?.headers).get("x-file-part");
    if (!header) return call({ ...who, remove: String(_url).split("id=")[1] });
    const bytes = Buffer.from(await (init!.body as Blob).arrayBuffer());
    const response = await call({ ...who, upload: JSON.parse(decodeURIComponent(header)) }, bytes);
    // The first answer is an error, and the answer to the last part is lost after it was stored.
    if (++requests === 1) return new Response(null, { status: 503 });
    if (requests === 3) throw new TypeError("network");
    return response;
  };
  t.after(() => { globalThis.fetch = hosted; });
  const data = Buffer.alloc(PART_BYTES + 5, 7);
  const file = await uploadFile(new File([data], "report.pdf"));
  assert.deepEqual(parseSiteFile(file), file, "the check given to Sites accepts what an upload returns");
  for (const bad of [null, { ...file, id: randomUUID() }, { ...file, size: MAX_FILE_BYTES + 1 }]) assert.throws(() => parseSiteFile(bad));
  assert.equal(requests, 4);
  assert.deepEqual(Buffer.from(await (await call({ download: file.id })).arrayBuffer()), data);
  const count = async () => (await Array.fromAsync(objects.list(org + "/"))).filter(o => o.key.includes("/site-files/")).length;
  assert.equal(await count(), 2);

  process.env.FILE_QUOTA_ORG = String(5 * (PART_BYTES + 100));
  assert.equal((await call({ upload: descriptor(200) }, Buffer.alloc(200))).status, 413, "one Site may use a fifth of the team quota");
  await assert.rejects(deleteFile(file.id));
  assert.equal(await count(), 2);
  who = team;
  await deleteFile(file.id);
  await deleteFile(file.id);
  assert.equal((await call({ download: file.id })).status, 404);
  assert.equal((await call({ upload: descriptor(200) }, Buffer.alloc(200))).status, 200);
});
