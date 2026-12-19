import { db, fileScopePrefix, requireRow, sandboxSpacePolicy, tables } from "@waka/db";
import { eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { webUploadContent, webUploadRefs } from "../../agent/lib/web-uploads";
import { DELETE, POST } from "../../app/api/orgs/[orgId]/uploads/route";
import { GET } from "../../app/api/orgs/[orgId]/uploads/[hash]/[filename]/route";
import { setSessionResolverForTests } from "../auth/session-user";
import { CHAT_UPLOAD_MAX_FILES, CHAT_UPLOAD_PART_BYTES, uploadChatFile, type ChatUpload } from "../chat-upload-limits";
import { workspaceBlobStore } from "./blob-runtime";
import { cleanUploadName, memberUploadPartsPrefix, parseChatUploadUrl, receiveChatUploadPart, setChatUploadLockBackoffForTests, uploadMediaType } from "./chat-upload";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

async function team(t: TestContext) {
  const orgId = randomUUID(), userId = randomUUID(), colleagueId = randomUUID();
  const dir = await mkdtemp(join(tmpdir(), "waka-chat-upload-"));
  t.mock.property(process, "env", { ...process.env, S3_BUCKET_NAME: "", WAKA_S3_BUCKET_NAME: "", WAKA_LOCAL_BLOB_DIR: dir, WAKA_DEV_HEADER_AUTH: "" });
  await db.insert(tables.organization).values({ id: orgId, name: "Uploads", slug: orgId });
  await db.insert(tables.user).values([
    { id: userId, name: "Merchant", email: userId + "@test.invalid" },
    { id: colleagueId, name: "Colleague", email: colleagueId + "@test.invalid" },
  ]);
  await db.insert(tables.member).values([
    { id: randomUUID(), userId, organizationId: orgId, role: "member" },
    { id: randomUUID(), userId: colleagueId, organizationId: orgId, role: "admin" },
  ]);
  t.after(async () => {
    setSessionResolverForTests();
    await rm(dir, { recursive: true, force: true });
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId)).returning().then(([row]) => requireRow(row));
    await db.delete(tables.user).where(inArray(tables.user.id, [userId, colleagueId]));
  });
  setSessionResolverForTests(async () => userId);
  // The page's fetch, answered by the route handler itself.
  const fetch = (async (input: string, init: RequestInit) =>
    POST(new Request(new URL(input, "https://waka.test"), { ...init, body: await new Response(init.body as Blob).arrayBuffer() }),
      { params: Promise.resolve({ orgId }) })) as unknown as typeof globalThis.fetch;
  const read = (url: string, headers?: HeadersInit) => {
    const parsed = parseChatUploadUrl(url)!;
    return GET(new Request(new URL(url, "https://waka.test"), { headers }), { params: Promise.resolve({ orgId, hash: parsed.hash, filename: parsed.filename }) });
  };
  const part = (query: Record<string, string>, body: Uint8Array) =>
    POST(new Request(`https://waka.test/api/orgs/${orgId}/uploads?${new URLSearchParams(query)}`, { method: "POST", body: Buffer.from(body) }),
      { params: Promise.resolve({ orgId }) });
  return { orgId, userId, colleagueId, fetch, read, part };
}

test("a file attached in web chat is stored in the member's inbox and only they can open it", async (t) => {
  const { orgId, userId, colleagueId, fetch, read } = await team(t);
  const upload = await uploadChatFile(orgId, new File([PNG], "Vendas (São Paulo).png", { type: "image/png" }), { fetch });
  assert.equal(upload.filename, "Vendas (São Paulo).png");
  assert.equal(upload.mediaType, "image/png");
  assert.equal(upload.size, PNG.byteLength);
  assert.match(upload.url, new RegExp(`^/api/orgs/${orgId}/uploads/[a-f0-9]{24}/Vendas%20\\(S%C3%A3o%20Paulo\\)\\.png$`));

  const image = await read(upload.url);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("content-type"), "image/png");
  assert.match(image.headers.get("content-disposition")!, /^inline;/);
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), PNG);

  setSessionResolverForTests(async () => colleagueId);
  assert.equal((await read(upload.url)).status, 404);
  setSessionResolverForTests(async () => null);
  assert.equal((await read(upload.url)).status, 401);
  setSessionResolverForTests(async () => userId);

  // Waka receives the file itself, read from this member's inbox, with a note of where it is kept.
  const refs = webUploadRefs({ parts: [{ type: "text", text: "what is this?" }, { type: "file", url: upload.url, mediaType: "image/png" }] }, orgId);
  const { parts, shown } = await webUploadContent("what is this?", refs, { orgId, userId });
  assert.deepEqual(parts.map(part => part.type), ["text", "text", "file"]);
  assert.match((parts[1] as { text: string }).text, /saved in the member's workspace at inbox\/[a-f0-9]{24}\/Vendas \(São Paulo\)\.png/);
  assert.deepEqual(Buffer.from((parts[2] as { data: Uint8Array }).data), PNG);
  assert.deepEqual(shown, [{ url: upload.url, filename: upload.filename, mediaType: "image/png" }]);

  // A colleague's message pointing at the same link finds nothing in their own inbox.
  const theirs = await webUploadContent("", refs, { orgId, userId: colleagueId });
  assert.deepEqual(theirs.parts.map(part => part.type), ["text"]);
  assert.match((theirs.parts[0] as { text: string }).text, /could not be read/);
  assert.deepEqual(theirs.shown, []);
});

test("large files arrive in parts and are assembled once, with byte ranges for video", async (t) => {
  const { orgId, fetch, read, part } = await team(t);
  const video = Buffer.alloc(CHAT_UPLOAD_PART_BYTES * 2 + 10, 7);
  const upload: ChatUpload = await uploadChatFile(orgId, new File([video], "demo.mp4", { type: "video/mp4" }), { fetch });
  assert.equal(upload.size, video.byteLength);
  assert.equal(upload.mediaType, "video/mp4");
  const range = await read(upload.url, { range: "bytes=0-3" });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get("content-range"), `bytes 0-3/${video.byteLength}`);

  // Between the workspace's default 20 MB file limit and the 25 MB attachment limit.
  const large = await uploadChatFile(orgId, new File([Buffer.alloc(21 * 1024 * 1024, 1)], "large.bin"), { fetch });
  assert.equal(large.size, 21 * 1024 * 1024);
  assert.equal((await read(large.url)).headers.get("content-disposition")?.startsWith("attachment;"), true);

  // Parts other than the last are exactly one part long, and the last finds every earlier one.
  const id = randomUUID();
  const short = await part({ upload: id, part: "0", parts: "2", name: "a.bin" }, Buffer.alloc(10));
  assert.equal(short.status, 400);
  const missing = await part({ upload: randomUUID(), part: "1", parts: "2", name: "a.bin" }, Buffer.alloc(10));
  assert.equal(missing.status, 400);
  assert.equal((await missing.json()).error, "missing_parts");
  const bad = await part({ upload: "not-a-uuid", part: "0", parts: "1", name: "a.bin" }, Buffer.alloc(1));
  assert.equal(bad.status, 400);

  // More than 25 MB is refused when assembled.
  const big = randomUUID();
  for (let index = 0; index < 7; index++) {
    assert.equal((await part({ upload: big, part: String(index), parts: "8", name: "big.bin" }, Buffer.alloc(CHAT_UPLOAD_PART_BYTES))).status, 200);
  }
  const over = await part({ upload: big, part: "7", parts: "8", name: "big.bin" }, Buffer.alloc(CHAT_UPLOAD_PART_BYTES));
  assert.equal(over.status, 413);
  await assert.rejects(uploadChatFile(orgId, new File([Buffer.alloc(25 * 1024 * 1024 + 1)], "huge.zip"), { fetch }), { reason: "too_large" });
});

test("long upload names keep whole characters and extensions and round trip through download links", async (t) => {
  const { orgId, userId, fetch, read } = await team(t);
  for (const [name, expected] of [
    ...[119, 120, 121].map(length => ["a".repeat(length - 4) + ".csv", "a".repeat(Math.min(length, 120) - 4) + ".csv"]),
    ["a".repeat(119) + "😀.csv", "a".repeat(116) + ".csv"],
    ["a".repeat(121) + ".xlsx", "a".repeat(115) + ".xlsx"],
    ["文".repeat(90) + ".txt", "文".repeat(90) + ".txt"],
    ["a".repeat(115) + "👩‍💻.txt", "a".repeat(115) + ".txt"],
    ["a".repeat(115) + "q\u0301.txt", "a".repeat(115) + ".txt"],
    ["q" + "\u0301".repeat(125) + ".csv", "file.csv"],
    ["base." + "x".repeat(121), "b." + "x".repeat(118)],
  ] as [string, string][]) {
    const data = Buffer.from(name);
    const upload = await uploadChatFile(orgId, new File([data], name), { fetch });
    assert.equal(upload.filename, expected);
    const result = await read(upload.url);
    assert.equal(result.status, 200);
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), data);
  }
  // A scope whose encoded prefix leaves no space for a filename is rejected before even creating a directory.
  const overlongUserId = userId.repeat(29);
  await assert.rejects(receiveChatUploadPart({ orgId, userId: overlongUserId, uploadId: randomUUID(), part: 0, parts: 1,
    name: "file.csv", bytes: Buffer.from("abc") }), { code: "invalid_input" });
  const keys = [];
  for await (const item of workspaceBlobStore().objects().list(fileScopePrefix({ kind: "user", organizationId: orgId, userId: overlongUserId }))) keys.push(item.key);
  assert.deepEqual(keys, []);
  assert.equal(cleanUploadName("文件数据.csv", 10), "文件.csv");
});

test("upload links, names and types", () => {
  const hash = "a".repeat(24);
  assert.deepEqual(parseChatUploadUrl(`/api/orgs/org-1/uploads/${hash}/a%20b.pdf`), { orgId: "org-1", hash, filename: "a b.pdf" });
  for (const url of [
    `/api/orgs/org-1/uploads/${hash}/a.pdf?x=1`,
    `/api/orgs/org-1/uploads/${"a".repeat(64)}/a.pdf`,
    `/api/orgs/org-1/files/${hash}/a.pdf`,
    `/api/orgs/org-1/uploads/${hash}/..`,
    `/api/orgs/org-1/uploads/${hash}/%E0%A4%A.pdf`,
    `https://evil.example/api/orgs/org-1/uploads/${hash}/a.pdf`,
    `//evil.example/api/orgs/org-1/uploads/${hash}/a.pdf`,
  ]) assert.equal(parseChatUploadUrl(url), null, url);
  assert.equal(cleanUploadName("C:\\Users\\me\\report.pdf"), "report.pdf");
  assert.equal(cleanUploadName("a\u0007b.txt"), "a_b.txt");
  assert.equal(cleanUploadName(""), "file");

  assert.equal(uploadMediaType(PNG, "application/pdf"), "image/png");
  assert.equal(uploadMediaType(Buffer.from("PK\u0003\u0004"), "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  assert.equal(uploadMediaType(Buffer.from("hello"), "image/png"), "text/plain");
  assert.equal(uploadMediaType(Buffer.from("hello"), "bad type"), "text/plain");

  const orgId = "org-1";
  const url = `/api/orgs/${orgId}/uploads/${hash}/a.pdf`;
  const many = Array.from({ length: 12 }, (_, index) => ({ type: "file", url: `/api/orgs/${orgId}/uploads/${hash}/f${index}.txt` }));
  assert.equal(webUploadRefs({ parts: many }, orgId).length, 10);
  assert.deepEqual(webUploadRefs({ parts: [
    { type: "file", url }, { type: "file", url }, { type: "file", url: `/api/orgs/other/uploads/${hash}/a.pdf` },
    { type: "file", url: "https://evil.example/x.pdf" }, { type: "file", url: `https://evil.example${url}` }, { type: "text", text: url },
  ] }, orgId).map(ref => ref.url), [url]);
  assert.deepEqual(webUploadRefs(null, orgId), []);
});

test("non-final upload parts enforce open-upload caps, scope/team quotas, and sweep expired parts", async (t) => {
  const { orgId, userId, colleagueId, part } = await team(t);
  const fullPart = Buffer.alloc(CHAT_UPLOAD_PART_BYTES, 9);

  // 1. Cap open multi-part uploads per member at CHAT_UPLOAD_MAX_FILES (10), while still allowing
  // additional parts for an already-open uploadId.
  const openIds: string[] = [];
  for (let i = 0; i < CHAT_UPLOAD_MAX_FILES; i++) {
    const id = randomUUID();
    openIds.push(id);
    const res = await part({ upload: id, part: "0", parts: "3", name: `open-${i}.bin` }, fullPart);
    assert.equal(res.status, 200);
  }

  const eleventh = await part({ upload: randomUUID(), part: "0", parts: "2", name: "extra.bin" }, fullPart);
  assert.equal(eleventh.status, 429);
  assert.equal((await eleventh.json()).error, "too_many_uploads");

  // Continuing an already-open uploadId succeeds.
  const continueExisting = await part({ upload: openIds[0]!, part: "1", parts: "3", name: "open-0.bin" }, fullPart);
  assert.equal(continueExisting.status, 200);

  // 2. Expired parts (>30 min old) are swept automatically, freeing both open-upload slots and quota.
  const futureMs = Date.now() + 31 * 60 * 1000;
  const afterSweepId = randomUUID();
  const afterSweep = await receiveChatUploadPart({
    orgId,
    userId,
    uploadId: afterSweepId,
    part: 0,
    parts: 2,
    name: "after-sweep.bin",
    bytes: fullPart,
    nowMs: futureMs,
  });
  assert.equal(afterSweep, null);

  // Swept parts from earlier open uploads are gone, so attempting to finalize one reports missing_parts.
  const staleFinalize = await part({ upload: openIds[1]!, part: "2", parts: "3", name: "open-1.bin" }, Buffer.alloc(10));
  assert.equal(staleFinalize.status, 400);
  assert.equal((await staleFinalize.json()).error, "missing_parts");

  // 3. Scope and team storage quotas refuse non-final parts before writing to blob storage.
  const prevScopeQuota = process.env.FILE_QUOTA_SCOPE;
  const prevOrgQuota = process.env.FILE_QUOTA_ORG;
  t.after(() => {
    if (prevScopeQuota === undefined) delete process.env.FILE_QUOTA_SCOPE;
    else process.env.FILE_QUOTA_SCOPE = prevScopeQuota;
    if (prevOrgQuota === undefined) delete process.env.FILE_QUOTA_ORG;
    else process.env.FILE_QUOTA_ORG = prevOrgQuota;
  });

  // Currently one 3.5 MB part is stored (afterSweepId). Cap scope quota below 7 MB so a second part fails.
  process.env.FILE_QUOTA_SCOPE = String(CHAT_UPLOAD_PART_BYTES + 1024);
  const scopeBlocked = await part({ upload: randomUUID(), part: "0", parts: "2", name: "over-scope.bin" }, fullPart);
  assert.equal(scopeBlocked.status, 507);
  assert.equal((await scopeBlocked.json()).error, "quota_exceeded");

  // Raise scope quota, but cap org quota so a colleague's upload part is blocked by team-wide usage.
  process.env.FILE_QUOTA_SCOPE = String(CHAT_UPLOAD_PART_BYTES * 10);
  process.env.FILE_QUOTA_ORG = String(CHAT_UPLOAD_PART_BYTES + 1024);
  setSessionResolverForTests(async () => colleagueId);
  const orgBlocked = await part({ upload: randomUUID(), part: "0", parts: "2", name: "over-org.bin" }, fullPart);
  assert.equal(orgBlocked.status, 507);
  assert.equal((await orgBlocked.json()).error, "quota_exceeded");
});

test("concurrent non-final upload part bursts cannot bypass open-upload caps", async (t) => {
  const { part } = await team(t);
  const fullPart = Buffer.alloc(CHAT_UPLOAD_PART_BYTES, 5);

  const burst = await Promise.all(
    Array.from({ length: 15 }, (_, idx) =>
      part({ upload: randomUUID(), part: "0", parts: "2", name: `burst-${idx}.bin` }, fullPart),
    ),
  );
  const burstStatuses = burst.map((res) => res.status).sort((a, b) => a - b);
  assert.deepEqual(
    burstStatuses,
    [...Array(CHAT_UPLOAD_MAX_FILES).fill(200), ...Array(5).fill(429)],
  );
});

test("concurrent non-final upload part bursts cannot bypass storage quotas", async (t) => {
  const { part } = await team(t);
  const fullPart = Buffer.alloc(CHAT_UPLOAD_PART_BYTES, 5);
  const prevScopeQuota = process.env.FILE_QUOTA_SCOPE;
  t.after(() => {
    if (prevScopeQuota === undefined) delete process.env.FILE_QUOTA_SCOPE;
    else process.env.FILE_QUOTA_SCOPE = prevScopeQuota;
  });
  process.env.FILE_QUOTA_SCOPE = String(CHAT_UPLOAD_PART_BYTES * 2 + 1024);
  const quotaBurst = await Promise.all(
    Array.from({ length: 5 }, (_, idx) =>
      part({ upload: randomUUID(), part: "0", parts: "2", name: `quota-${idx}.bin` }, fullPart),
    ),
  );
  const quotaStatuses = quotaBurst.map((res) => res.status).sort((a, b) => a - b);
  assert.deepEqual(quotaStatuses, [200, 200, 507, 507, 507]);
});

test("staging parts live outside sandbox /member mount, sweep legacy parts, enforce single-part/final-part org quota without double-counting, and guard tampered parts", async (t) => {
  const { orgId, userId, colleagueId, fetch, read, part } = await team(t);
  const objects = workspaceBlobStore().objects();
  const fullPart = Buffer.alloc(CHAT_UPLOAD_PART_BYTES, 3);

  // 1. Non-final part is stored under {orgId}/uploads/{userId}/, outside {orgId}/member/{userId}/ and excluded from sandbox STS policy.
  const uploadId = randomUUID();
  assert.equal((await part({ upload: uploadId, part: "0", parts: "2", name: "doc.bin" }, fullPart)).status, 200);
  const stagingKey = `${memberUploadPartsPrefix(orgId, userId)}${uploadId}/0`;
  assert.ok(await objects.head(stagingKey));
  assert.equal(stagingKey.startsWith(fileScopePrefix({ kind: "user", organizationId: orgId, userId })), false);
  const policyText = sandboxSpacePolicy({ bucket: "test-bucket", space: { kind: "user", organizationId: orgId, userId } });
  assert.doesNotMatch(policyText, new RegExp(`${orgId}/uploads/`));

  // 2. Finalizing when quota is tight (just enough for the assembled file, NOT 2x) succeeds without double-counting the staging part.
  const prevScopeQuota = process.env.FILE_QUOTA_SCOPE;
  const prevOrgQuota = process.env.FILE_QUOTA_ORG;
  t.after(() => {
    if (prevScopeQuota === undefined) delete process.env.FILE_QUOTA_SCOPE;
    else process.env.FILE_QUOTA_SCOPE = prevScopeQuota;
    if (prevOrgQuota === undefined) delete process.env.FILE_QUOTA_ORG;
    else process.env.FILE_QUOTA_ORG = prevOrgQuota;
  });
  const tail = Buffer.alloc(1024, 4);
  const assembledSize = CHAT_UPLOAD_PART_BYTES + tail.byteLength;
  process.env.FILE_QUOTA_SCOPE = String(assembledSize + 1024);
  process.env.FILE_QUOTA_ORG = String(assembledSize + 1024);
  const finalized = await part({ upload: uploadId, part: "1", parts: "2", name: "doc.bin" }, tail);
  assert.equal(finalized.status, 200);
  const uploaded = await finalized.json() as ChatUpload;
  assert.equal(uploaded.size, assembledSize);
  assert.equal(await objects.head(stagingKey), null);
  assert.equal((await read(uploaded.url)).status, 200);

  // 3. Single-part upload from a colleague is blocked by org-wide quotaOrg.
  setSessionResolverForTests(async () => colleagueId);
  const singleBlocked = await part({ upload: randomUUID(), part: "0", parts: "1", name: "colleague.txt" }, Buffer.alloc(4096, 8));
  assert.equal(singleBlocked.status, 507);
  assert.equal((await singleBlocked.json()).error, "quota_exceeded");

  // 4. Legacy pre-deploy expired parts under /member/.../chat-upload-parts/ are swept automatically.
  setSessionResolverForTests(async () => userId);
  process.env.FILE_QUOTA_SCOPE = String(CHAT_UPLOAD_PART_BYTES * 20);
  process.env.FILE_QUOTA_ORG = String(CHAT_UPLOAD_PART_BYTES * 20);
  const legacyKey = `${fileScopePrefix({ kind: "user", organizationId: orgId, userId })}chat-upload-parts/${randomUUID()}/0`;
  await objects.put(legacyKey, Buffer.alloc(128, 1));
  await receiveChatUploadPart({
    orgId, userId, uploadId: randomUUID(), part: 0, parts: 1, name: "trigger-sweep.txt",
    bytes: Buffer.from("hello"), nowMs: Date.now() + 31 * 60 * 1000,
  });
  assert.equal(await objects.head(legacyKey), null);

  // 5. A tampered oversized staging part (> CHAT_UPLOAD_PART_BYTES) is rejected with 413 during assembly and cleaned up.
  const tamperedId = randomUUID();
  const tamperedKey = `${memberUploadPartsPrefix(orgId, userId)}${tamperedId}/0`;
  await objects.put(tamperedKey, Buffer.alloc(CHAT_UPLOAD_PART_BYTES + 16, 2));
  const tamperedRes = await part({ upload: tamperedId, part: "1", parts: "2", name: "tampered.bin" }, Buffer.from("tail"));
  assert.equal(tamperedRes.status, 413);
  assert.equal((await tamperedRes.json()).error, "too_large");
  assert.equal(await objects.head(tamperedKey), null);

  // 6. Content-digest verification on /uploads/[hash]/[filename] still rejects tampered inbox files.
  const normal = await uploadChatFile(orgId, new File([PNG], "ok.png", { type: "image/png" }), { fetch });
  const parsed = parseChatUploadUrl(normal.url)!;
  const inboxKey = `${fileScopePrefix({ kind: "user", organizationId: orgId, userId })}workspace/inbox/${parsed.hash}/${parsed.filename}`;
  await objects.put(inboxKey, Buffer.from("tampered-bytes"));
  assert.equal((await read(normal.url)).status, 404);
  const retry = await part({ upload: randomUUID(), part: "0", parts: "1", name: "ok.png" }, PNG);
  assert.equal(retry.status, 409);
  assert.equal((await retry.json()).error, "conflict");
  assert.equal(Buffer.from((await objects.get(inboxKey))!.bytes).toString(), "tampered-bytes");
});

test("multipart cleanup is scoped to the authenticated member and exact upload", async t => {
  const { orgId, userId, colleagueId } = await team(t);
  const objects = workspaceBlobStore().objects();
  const id = randomUUID();
  const remove = (upload: string) => DELETE(new Request("https://waka.test/uploads?upload=" + upload, { method: "DELETE" }),
    { params: Promise.resolve({ orgId }) });
  const own = memberUploadPartsPrefix(orgId, userId);
  const keys = [own + id + "/0", own + randomUUID() + "/0", memberUploadPartsPrefix(orgId, colleagueId) + id + "/0"];
  for (const key of keys) await objects.put(key, PNG);
  assert.equal((await remove("../" + id)).status, 400);
  assert.equal((await remove(id)).status, 204);
  assert.equal((await remove(id)).status, 204);
  assert.deepEqual(await Promise.all(keys.map(async key => !!await objects.head(key))), [false, true, true]);
});

test("a full path budget is rejected before creating any inbox markers", async t => {
  const { orgId, userId, part } = await team(t);
  process.env.FILE_MAX_PATHS = "3";
  const result = await part({ upload: randomUUID(), part: "0", parts: "1", name: "new.png" }, PNG);
  assert.equal(result.status, 507);
  const prefix = fileScopePrefix({ kind: "user", organizationId: orgId, userId });
  for await (const item of workspaceBlobStore().objects().list(prefix)) assert.fail(item.key);
});

test("non-blocking advisory lock returns 503 upload_busy under contention and uploadChatFile retries only on explicit upload_busy", async (t) => {
  const { orgId, fetch, part } = await team(t);
  setChatUploadLockBackoffForTests([5, 5]);
  t.after(() => setChatUploadLockBackoffForTests());

  // Hold the org's advisory lock from a separate DB connection.
  const holder = await db.$client.connect();
  const lockKey = `waka:chat-upload-parts:${orgId}`;
  await holder.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [lockKey]);
  t.after(async () => {
    await holder.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [lockKey]).catch(() => {});
    holder.release();
  });

  const busy = await part({ upload: randomUUID(), part: "0", parts: "1", name: "blocked.txt" }, Buffer.from("hi"));
  assert.equal(busy.status, 503);
  assert.equal(busy.headers.get("retry-after"), "1");
  assert.deepEqual(await busy.json(), {
    error: "upload_busy",
    reason: "Another upload is in progress. Please try again.",
    retryable: true,
  });

  // Release the lock after one busy response and verify uploadChatFile retries safely and succeeds.
  let attempts = 0;
  const retryFetch = (async (input: string, init: RequestInit) => {
    attempts += 1;
    if (attempts === 1) {
      return new Response(JSON.stringify({ error: "upload_busy", retryable: true }), {
        status: 503,
        headers: { "content-type": "application/json" },
      });
    }
    return fetch(input, init);
  }) as unknown as typeof globalThis.fetch;

  await holder.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [lockKey]);
  const retried = await uploadChatFile(orgId, new File([PNG], "retried.png", { type: "image/png" }), {
    fetch: retryFetch,
    retryDelaysMs: [1, 1],
  });
  assert.equal(attempts, 2);
  assert.equal(retried.size, PNG.byteLength);

  // Generic 503 without error="upload_busy" must NOT be retried (write state unknown).
  let nonBusyAttempts = 0;
  const generic503Fetch = (async () => {
    nonBusyAttempts += 1;
    return new Response(JSON.stringify({ error: "upstream_unavailable" }), { status: 503 });
  }) as unknown as typeof globalThis.fetch;
  await assert.rejects(
    () => uploadChatFile(orgId, new File([PNG], "no-retry.png", { type: "image/png" }), {
      fetch: generic503Fetch,
      retryDelaysMs: [1, 1],
    }),
    { reason: "failed" },
  );
  assert.equal(nonBusyAttempts, 1);
});
