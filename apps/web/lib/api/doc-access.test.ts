import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { db, DOC_OPENED_PREFIX, publishDoc, tables, updateDoc } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import { GET as detail } from "@/app/api/docs/[docId]/route";
import { GET as file } from "@/app/api/docs/[docId]/file/route";
import { GET as pdf } from "@/app/api/docs/[docId]/pdf/route";
import { GET as attachment } from "@/app/api/docs/[docId]/attachments/[name]/route";
import { GET as raw } from "@/app/(docs)/p/[docId]/raw/route";
import { setSessionResolverForTests } from "../auth/session-user";
import { workspaceBlobStore } from "./blob-runtime";
import { shouldRedirectPublicDoc } from "./doc-access";

after(() => db.$client.end());

async function report(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "waka-public-doc-"));
  t.after(async () => {
    setSessionResolverForTests();
    await rm(directory, { recursive: true, force: true });
  });
  const primary = "https://openwaka.com";
  const share = "https://openwaka.ai";
  t.mock.property(process, "env", {
    ...process.env, BETTER_AUTH_URL: primary, WAKA_DOCS_PUBLIC_ORIGIN: share, WAKA_LOCAL_BLOB_DIR: directory,
    VERCEL: "", WAKA_S3_BUCKET_NAME: "", S3_BUCKET_NAME: "", WAKA_DEV_HEADER_AUTH: "",
  });
  const organizationId = await makeTestOrg();
  const userId = await makeTestUser();
  t.after(async () => { await dropTestOrgs([organizationId]); await dropTestUsers([userId]); });
  await makeTestMember(organizationId, userId);
  const actor = { organizationId, userId };
  const { doc } = await publishDoc({
    actor, blobs: workspaceBlobStore(), title: "Report", source: Buffer.from("Report"), assets: [],
    bytes: Buffer.from('<!doctype html><html><head><meta charset="utf-8"></head><body>Report</body></html>'),
    attachments: [{ path: "attachments/data.csv", bytes: Buffer.from("item,price\nA,1\n") }],
  });
  const params = Promise.resolve({ docId: doc.id, name: "data.csv" });
  return { primary, share, userId, actor, doc, params };
}

test("the signed-in app can read a pinned report in place while the browser downloads it", async t => {
  const { primary, share, userId, actor, doc, params } = await report(t);
  const app = "Bearer test-app";
  const browser = "session=member";
  setSessionResolverForTests(async ({ headers }) =>
    headers.get("authorization") === app || headers.get("cookie") === browser ? userId : null);
  const read = async (origin: string, headers: Record<string, string>, query = "inline=1") => {
    const url = new URL(`/api/docs/${doc.id}/file?${query}`, origin);
    const response = await file(new Request(url, { headers: { host: url.host, ...headers } }), { params });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /<body>Report<\/body>/);
    return response.headers.get("content-disposition")?.split(";")[0];
  };
  assert.equal(await read(primary, { authorization: app }, "inline=1&version=1"), "inline");
  assert.equal(await read(primary, { authorization: app }, ""), "attachment");
  assert.equal(await read(primary, { cookie: browser }), "attachment");
  assert.equal(await read(primary, { cookie: browser, authorization: "Bearer expired" }), "attachment");
  await updateDoc(actor, doc.id, { visibility: "public" });
  assert.equal(await read(primary, {}), "attachment");
  assert.equal(await read(share, { authorization: app }), "attachment");
});

test("a valid app session grants no access to a private Doc or member data on the share host", async (t) => {
  const { primary, share, userId, actor, doc, params } = await report(t);
  const cookie = "session=member";
  let lookups = 0;
  setSessionResolverForTests(async request => {
    lookups++;
    return request.headers.get("cookie") === cookie ? userId : null;
  });
  const member = new Request(primary, { headers: { host: "openwaka.com", cookie } });
  const visitor = new Headers({ host: "openwaka.com" });
  const shared = new Request(share, { headers: { host: "openwaka.ai", cookie } });
  assert.equal((await detail(member, { params })).status, 200);
  const frame = await raw(member, { params });
  const policy = frame.headers.get("content-security-policy")!;
  assert.ok(policy.includes(share + "/docs-runtime/v1/ui.js"));
  assert.ok(policy.includes(primary + "/doc-reader/frame.js"));
  assert.ok(!policy.includes(share + "/doc-reader/frame.js"));
  await frame.arrayBuffer();
  const opened = () => db.query.chatStateCache.findFirst({ where: { keyPrefix: DOC_OPENED_PREFIX, cacheKey: doc.id }, columns: { value: true } });
  assert.equal(await opened(), undefined, "reading a Doc no longer records automation engagement");
  await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.cacheKey, doc.id));
  assert.equal(await shouldRedirectPublicDoc(visitor, doc.id), false);
  await updateDoc(actor, doc.id, { visibility: "specific" });
  assert.equal(await shouldRedirectPublicDoc(visitor, doc.id), false);
  for (const get of [detail, raw, file, pdf, attachment]) {
    assert.equal((await get(new Request(primary, { headers: visitor }), { params })).status, 404);
  }
  assert.equal(await opened(), undefined, "a refused request is no reader");
  const before = lookups;
  for (const get of [detail, raw, file, pdf, attachment]) {
    assert.equal((await get(shared, { params })).status, 404);
  }
  await updateDoc(actor, doc.id, { visibility: "public" });
  const response = await detail(shared, { params });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.member, false);
  assert.equal(body.organizationId, undefined);
  for (const get of [raw, file, attachment]) assert.equal((await get(shared, { params })).status, 200);
  assert.equal(await shouldRedirectPublicDoc(shared.headers, doc.id), false);
  assert.equal(lookups, before);
  assert.equal(await shouldRedirectPublicDoc(visitor, doc.id), true);
  assert.equal(await shouldRedirectPublicDoc(member.headers, doc.id), false);
  assert.equal(await shouldRedirectPublicDoc(visitor, crypto.randomUUID()), false);
  delete process.env.WAKA_DOCS_PUBLIC_ORIGIN;
  delete process.env.NEXT_PUBLIC_WAKA_DOCS_PUBLIC_ORIGIN;
  assert.equal((await (await detail(shared, { params })).json()).member, true);
});
