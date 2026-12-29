import { db, fileScopePrefix, LocalDirObjectStore, requireRow, sandboxSpacePolicy, tables } from "@waka/db";
import { behindTransactionPooler } from "@waka/db/testing";
import { eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire, registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { attachedRecording, hasRecording } from "../../agent/lib/recording-media";
import { fetchWebUpload, webUploadContent, webUploadRefs } from "../../agent/lib/web-uploads";
import { DELETE, POST } from "../../app/api/orgs/[orgId]/uploads/route";
import { GET } from "../../app/api/orgs/[orgId]/uploads/[hash]/[filename]/route";
import { setSessionResolverForTests } from "../auth/session-user";
import { CHAT_UPLOAD_MAX_BYTES, CHAT_UPLOAD_MAX_FILES, CHAT_UPLOAD_PART_BYTES, uploadChatFile, type ChatUpload } from "@waka/protocol/chat-upload-limits";
import { workspaceBlobStore } from "./blob-runtime";
import { cleanUploadName, memberUploadPartsPrefix, parseChatUploadUrl, receiveChatUploadPart, setChatUploadLockBackoffForTests, uploadMediaType } from "./chat-upload";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

const signedIn = (userId: string, orgId: string) => ({ session: { auth: { current: {
  authenticator: "waka-web", principalType: "user", principalId: userId, attributes: { orgId, userId },
} } } });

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
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), video.subarray(0, 4));

  // Parts other than the last are exactly one part long, and the last finds every earlier one.
  const id = randomUUID();
  const short = await part({ upload: id, part: "0", parts: "2", name: "a.bin" }, Buffer.alloc(10));
  assert.equal(short.status, 400);
  const missing = await part({ upload: randomUUID(), part: "1", parts: "2", name: "a.bin" }, Buffer.alloc(10));
  assert.equal(missing.status, 400);
  assert.equal((await missing.json()).error, "missing_parts");
  const bad = await part({ upload: "not-a-uuid", part: "0", parts: "1", name: "a.bin" }, Buffer.alloc(1));
  assert.equal(bad.status, 400);

  // 28 full parts leave room for 2 MB. One more byte is refused, before any part is read.
  const big = { upload: randomUUID(), part: "28", parts: "29", name: "big.bin" };
  const over = await part(big, Buffer.alloc(2 * 1024 * 1024 + 1));
  assert.equal(over.status, 413);
  assert.deepEqual(await over.json(), { error: "too_large", reason: "The file is larger than 100 MB." });
  assert.equal((await part(big, Buffer.alloc(2 * 1024 * 1024))).status, 400);
  assert.equal((await part({ ...big, part: "0", parts: "30" }, Buffer.alloc(CHAT_UPLOAD_PART_BYTES))).status, 400);
  // The page refuses it before sending anything.
  const huge = Object.defineProperty(new File([], "huge.zip"), "size", { value: CHAT_UPLOAD_MAX_BYTES + 1 });
  await assert.rejects(uploadChatFile(orgId, huge, { fetch: async () => assert.fail("sent") }), { reason: "too_large" });
});

test("a 100 MB video keeps its bytes, is read only by range, and reaches Waka by its path", async (t) => {
  const { orgId, userId, colleagueId, fetch, read } = await team(t);
  // Every part differs, so a part in the wrong place changes the digest.
  const video = Buffer.alloc(100 * 1024 * 1024);
  for (let offset = 0, index = 1; offset < video.length; offset += CHAT_UPLOAD_PART_BYTES, index++) {
    video.fill(index, offset, Math.min(offset + CHAT_UPLOAD_PART_BYTES, video.length));
  }
  const upload = await uploadChatFile(orgId, new File([video], "demo.mp4", { type: "video/mp4" }), { fetch });
  assert.equal(upload.size, video.length);
  assert.equal(parseChatUploadUrl(upload.url)!.hash, createHash("sha256").update(video).digest("hex").slice(0, 24));

  const whole = ["get", "getUnlessMatch"].map(name => t.mock.method(LocalDirObjectStore.prototype, name as "get"));
  const opened = t.mock.method(LocalDirObjectStore.prototype, "openStream");
  const start = 50 * 1024 * 1024;
  for (const [range, from, to] of [
    [`bytes=${start}-${start + 99}`, start, start + 99],
    [`bytes=${video.length - 10}-`, video.length - 10, video.length - 1],
    ["bytes=-10", video.length - 10, video.length - 1],
  ] as const) {
    const answer = await read(upload.url, { range });
    assert.equal(answer.status, 206);
    assert.equal(answer.headers.get("content-range"), `bytes ${from}-${to}/${video.length}`);
    assert.equal(answer.headers.get("content-length"), String(to - from + 1));
    assert.ok(Buffer.from(await answer.arrayBuffer()).equals(video.subarray(from, to + 1)));
    assert.deepEqual(opened.mock.calls.at(-1)!.arguments[2]!.range, { start: from, end: to });
  }
  const past = await read(upload.url, { range: `bytes=${video.length}-` });
  assert.equal(past.status, 416);
  assert.equal(past.headers.get("content-range"), `bytes */${video.length}`);
  const full = await read(upload.url);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get("content-type"), "video/mp4");
  assert.equal(full.headers.get("content-length"), String(video.length));
  await full.body!.cancel();
  setSessionResolverForTests(async () => colleagueId);
  assert.equal((await read(upload.url, { range: "bytes=0-3" })).status, 404);
  setSessionResolverForTests(async () => userId);

  // Where the sandbox mounts the workspace, the path is enough. A small file beside it is still sent.
  const small = await uploadChatFile(orgId, new File([PNG], "small.png"), { fetch });
  const refs = webUploadRefs({ parts: [upload, small].map(({ url }) => ({ type: "file", url })) }, orgId);
  opened.mock.resetCalls();
  const mounted = await webUploadContent("learn this", refs, { orgId, userId }, undefined, true);
  const mountedPath = "/workspace/inbox/" + parseChatUploadUrl(upload.url)!.hash + "/demo.mp4";
  assert.deepEqual(mounted.recordings, [mountedPath]);
  assert.ok(hasRecording([], mounted.recordings));
  assert.ok(attachedRecording([], mountedPath, mounted.recordings));
  assert.ok(!attachedRecording([], mountedPath.replace("demo", "other"), mounted.recordings));
  assert.ok(!attachedRecording([], mountedPath, []));
  const other = await webUploadContent("learn this", refs, { orgId, userId: colleagueId }, undefined, true);
  assert.deepEqual(other.recordings, []);
  assert.deepEqual(mounted.parts.map(({ type }) => type), ["text", "text", "file"]);
  assert.match((mounted.parts[1] as { text: string }).text,
    /demo\.mp4 is saved in the member's workspace at inbox\/[a-f0-9]{24}\/demo\.mp4\. It is too large to show here \(100 MB\), so open it from the workspace\. small\.png is saved/);
  assert.deepEqual(Buffer.from((mounted.parts[2] as { data: Uint8Array }).data), PNG);
  assert.deepEqual(mounted.shown.map(file => [file.filename, file.mediaType]), [["demo.mp4", "video/mp4"], ["small.png", "image/png"]]);

  // The Docker sandbox mounts nothing: Eve gets a reference and asks the channel for the bytes.
  const docker = await webUploadContent("learn this", refs, { orgId, userId }, undefined, false);
  assert.deepEqual(docker.recordings, []);
  assert.deepEqual(docker.parts.map(({ type }) => type), ["text", "text", "file", "file"]);
  const link = (docker.parts[2] as { data: URL }).data;
  assert.ok(link instanceof URL);
  // Nothing so far read the video itself.
  const reads = () => whole.flatMap(spy => spy.mock.calls).filter(({ arguments: [key] }) => key.endsWith("/demo.mp4")).length + opened.mock.callCount();
  assert.equal(reads(), 0);
  assert.equal(await fetchWebUpload("https://waka.test/demo.mp4", signedIn(userId, orgId)), null);
  assert.equal(await fetchWebUpload(link.href, signedIn(colleagueId, orgId)), null);

  // Eve itself puts the file in the sandbox through the channel's fetcher and size limit.
  // tsx loads the channel as CommonJS. Chat SDK exposes only its import condition.
  const hook = registerHooks({
    resolve(specifier, context, next) {
      try {
        return next(specifier, context);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error;
        return next(specifier, { ...context, conditions: [...context.conditions, "import"] });
      }
    },
  });
  t.after(() => hook.deregister());
  const { default: web } = await import("../../agent/channels/web");
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
  const { ContextContainer } = requireEve("#context/container.js");
  const { AuthKey, SandboxKey, SessionIdKey } = requireEve("#context/keys.js");
  const { ChannelKey } = requireEve("#runtime/sessions/runtime-context-keys.js");
  const { stageAttachmentsToSandbox } = requireEve("#execution/attachments/staging.js");
  const { serializeFilePartsInMessage } = requireEve("#channel/send-input.js");
  const turn = new ContextContainer();
  turn.set(ChannelKey, Reflect.get(web, "adapter"));
  turn.set(SessionIdKey, randomUUID());
  turn.set(AuthKey, signedIn(userId, orgId).session.auth.current);
  const written = new Map<string, Uint8Array>();
  turn.set(SandboxKey, { open: async () => ({
    resolvePath: (path: string) => "/workspace/" + path,
    writeBinaryFile: async ({ path, content }: { path: string; content: Uint8Array }) => { written.set(path.split("/").at(-1)!, content); },
  }) });
  await stageAttachmentsToSandbox(serializeFilePartsInMessage(docker.parts), turn);
  assert.deepEqual([...written.keys()].sort(), ["demo.mp4", "small.png"]);
  assert.ok(video.equals(written.get("demo.mp4")!));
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
  assert.equal((await (await read(uploaded.url)).arrayBuffer()).byteLength, assembledSize);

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

  // 6. After an edit in the workspace the link opens the edited copy. Waka is not handed it as the attached file,
  // and attaching the original again neither overwrites it nor passes it off as the original.
  const normal = await uploadChatFile(orgId, new File([PNG], "ok.png", { type: "image/png" }), { fetch });
  const parsed = parseChatUploadUrl(normal.url)!;
  const inboxKey = `${fileScopePrefix({ kind: "user", organizationId: orgId, userId })}workspace/inbox/${parsed.hash}/${parsed.filename}`;
  await objects.put(inboxKey, Buffer.from("tampered-bytes"));
  assert.equal(await (await read(normal.url)).text(), "tampered-bytes");
  const edited = await webUploadContent("", webUploadRefs({ parts: [{ type: "file", url: normal.url }] }, orgId), { orgId, userId });
  assert.deepEqual(edited.parts.map(({ type }) => type), ["text"]);
  await objects.delete(inboxKey);
  assert.equal((await read(normal.url)).status, 404);
  await objects.put(inboxKey, Buffer.from("tampered-bytes"));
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

test("uploads behind a transaction pooler release their lock, and a busy last part can be sent again", async (t) => {
  const { orgId, fetch } = await team(t);
  const heldLocks = await behindTransactionPooler(t);
  setChatUploadLockBackoffForTests([]);
  t.after(() => setChatUploadLockBackoffForTests());
  const holder = await db.$client.connect();
  t.after(() => holder.release());
  const sent: string[] = [];
  const contended = (async (input: string, init: RequestInit) => {
    const part = new URL(input, "https://waka.test").searchParams.get("part")!;
    sent.push(part);
    if (part !== "2" || sent.filter(value => value === "2").length > 1) return fetch(input, init);
    // Another upload of the team holds the lock while the last part arrives.
    await holder.query("BEGIN; SET LOCAL lock_timeout = '5s'");
    await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`waka:chat-upload-parts:${orgId}`]);
    try { return await fetch(input, init); } finally { await holder.query("ROLLBACK"); }
  }) as unknown as typeof globalThis.fetch;
  const file = new File([Buffer.alloc(CHAT_UPLOAD_PART_BYTES * 2 + 5, 7)], "demo.mp4", { type: "video/mp4" });
  const upload = await uploadChatFile(orgId, file, { fetch: contended, retryDelaysMs: [1, 1] });
  assert.equal(upload.size, file.size);
  assert.equal(sent.join(""), "0122");
  assert.equal(await heldLocks(), 0);
});

test("non-blocking advisory lock returns 503 upload_busy under contention and uploadChatFile retries it", async (t) => {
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
});

test("a long upload survives a dropped request, also when the answer to the last part is lost", async (t) => {
  const { orgId, userId, fetch, read } = await team(t);
  const file = new File([Buffer.concat([1, 2, 3].map(value => Buffer.alloc(CHAT_UPLOAD_PART_BYTES, value))).subarray(0, -5)], "demo.mp4", { type: "video/mp4" });
  const digest = createHash("sha256").update(new Uint8Array(await file.arrayBuffer())).digest("hex").slice(0, 24);
  const dropped = () => { throw new TypeError("Failed to fetch"); };
  /** Uploads the file with one fault per request, in order, and returns the parts the page sent. */
  async function attempt(...faults: (null | "never sent" | "answer lost" | number)[]) {
    const sent: string[] = [];
    const flaky = (async (input: string, init: RequestInit) => {
      sent.push(new URL(input, "https://waka.test").searchParams.get("part")!);
      const fault = faults.shift();
      if (fault === "never sent") return dropped();
      if (typeof fault === "number") return Response.json({ error: "fixture" }, { status: fault });
      const response = await fetch(input, init);
      return fault === "answer lost" ? dropped() : response;
    }) as unknown as typeof globalThis.fetch;
    const upload = await uploadChatFile(orgId, file, { fetch: flaky, retryDelaysMs: [1, 1] }).catch((error: unknown) => error);
    return { sent: sent.join(""), upload };
  }
  const stored = async () => {
    const keys = [];
    for await (const item of workspaceBlobStore().objects().list(orgId + "/")) if (!item.key.endsWith("/")) keys.push(item.key);
    return keys;
  };
  const inbox = `${fileScopePrefix({ kind: "user", organizationId: orgId, userId })}workspace/inbox/${digest}/demo.mp4`;

  for (const [name, faults, sent] of [
    ["an earlier part is lost on the way", [null, "never sent"], "0112"],
    ["an earlier part arrives but its answer is lost", [null, "answer lost"], "0112"],
    ["the server fails twice", [502, 500], "00012"],
    ["the last part is lost on the way", [null, null, "never sent"], "0122"],
    ["the last part is stored but its answer is lost", [null, null, "answer lost"], "0122012"],
  ] as [string, Parameters<typeof attempt>, string][]) {
    const result = await attempt(...faults);
    assert.equal(result.sent, sent, name);
    const upload = result.upload as ChatUpload;
    assert.equal(parseChatUploadUrl(upload.url)?.hash, digest, name);
    assert.equal(createHash("sha256").update(new Uint8Array(await (await read(upload.url)).arrayBuffer())).digest("hex").slice(0, 24), digest, name);
    assert.deepEqual(await stored(), [inbox], name);
  }

  // Bounded: a connection that stays down fails with its own error, and the parts are sent over only once.
  const offline = await attempt(null, "never sent", "never sent", "never sent");
  assert.equal(offline.sent, "0111");
  assert.ok(offline.upload instanceof TypeError);
  const lostTwice = await attempt(null, null, "answer lost", null, null, null, "answer lost");
  assert.equal(lostTwice.sent, "01220122");
  assert.equal((lostTwice.upload as { reason?: string }).reason, "failed");
  // An answer that says what is wrong is not repeated.
  for (const [status, reason] of [[400, "failed"], [409, "conflict"], [413, "too_large"], [429, "failed"], [507, "quota"]] as const) {
    const refused = await attempt(status);
    assert.equal(refused.sent, "0");
    assert.equal((refused.upload as { reason?: string }).reason, reason);
  }
  // Removing the file stops it, also between two attempts.
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(uploadChatFile(orgId, file, { signal: controller.signal, retryDelaysMs: [10_000], fetch: async () => {
    calls++;
    setTimeout(() => controller.abort(), 5);
    return dropped();
  } }), { name: "AbortError" });
  assert.equal(calls, 1);
});
