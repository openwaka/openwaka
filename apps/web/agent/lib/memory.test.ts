import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { db, tables, webThreadId } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser, MemoryBlobStore } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import type { ToolContext } from "eve/tools";
import { MemoryDocumentConflictError } from "eve/memory/file";

import { readPersonalMemory } from "../../lib/api/personal-memory";
import { observedBlobStore, workspaceBlobStore } from "../../lib/api/blob-runtime";
import { captureEvents } from "../../lib/event-log-fixture";
import { memoryGrant, memoryGrants } from "./memory-scope";
import { conversationMemory, conversationNamespace } from "./memory-slot";
import { memoryBackend } from "./memory-store";
import { slackAudience } from "./slack-channel-meta";
import { memberAuth } from "./whatsapp-auth";

test("a rebuild, replica or Eve upgrade retains the same memory namespace without combining slots", () => {
  const context = { appRoot: "/snapshot/build-A", node: "__root__", slot: "personal" };
  const key = conversationNamespace(context);
  assert.equal(conversationNamespace({ ...context, node: "inline:web" }), key);
  assert.equal(conversationNamespace({ ...context, appRoot: "/snapshot/build-B" }), key);
  assert.notEqual(conversationNamespace({ ...context, slot: "organization" }), key);
});

test("memories stored before an Eve upgrade are still found after it", async t => {
  // Addresses Waka used in production with Eve 1.24. Never update them to match new code: stored memories do not move.
  const stored = {
    personal: { scope: ["org_1", "m_1"], file: "bWVtc2NvcGUxX3N6SlFsanJHbkRTZVpRRUlhSzhlMzZFTXYwdjFydk1mR3lmZWlPbzdCR0E" },
    task: { scope: ["org_1", "r_1", "org", "slack", "direct", "c_1"], file: "bWVtc2NvcGUxX05VWjhXd0Z2YmdTSVFmOGNtT1hEOGwtSGgzZG92T1djdlJ6dTFQeF93bXM" },
  };
  t.mock.property(process, "env", { ...process.env, VERCEL_PROJECT_ID: "prj_test", VERCEL_ENV: "production", VERCEL_TARGET_ENV: "", VERCEL_OIDC_TOKEN: "" });
  const objects = new MemoryBlobStore().objects();
  const { createMemoryScope } = createRequire(createRequire(resolve("package.json")).resolve("eve/evals"))("#memory/state.js");
  for (const [slot, { scope, file }] of Object.entries(stored)) {
    await objects.put(`_eve-memory/v1/WyJwcm9kdWN0aW9uIl0/${file}.md`, Buffer.from(`<!-- eve-memory-file-v1 lastAllocatedIndex=0 -->\n0: ${slot} fact\n`));
    const { key } = createMemoryScope({ slot, scope, namespace: conversationNamespace({ appRoot: "/snapshot", node: "inline:web", slot }) });
    const found = await memoryBackend(() => objects).read({ key, signal: new AbortController().signal });
    assert.match(found?.content ?? "", new RegExp(`${slot} fact`));
  }
});

test("memory access follows the audience, including read-only and unattended turns", () => {
  const user = { orgId: "o", memberId: "m", userId: "u" };
  const room: [string, string] = ["T1", "C1"];
  const org = { scope: ["o"], writable: true };
  const personal = { scope: ["o", "m"], writable: true };
  const channel = { scope: ["o", "slack", ...room], writable: true };
  assert.deepEqual(memoryGrants(user, "direct", false), { organization: org, personal });
  assert.deepEqual(memoryGrants(user, "public", false, room), { organization: org, channel });
  for (const kind of ["group", "private"] as const) {
    assert.deepEqual(memoryGrants(user, kind, false, room), { organization: { ...org, writable: false }, channel });
  }
  for (const kind of ["unknown", "external"] as const) {
    assert.deepEqual(memoryGrants(user, kind, false, room), { channel });
  }
  const service = { orgId: "o", userId: null, memberId: null };
  assert.deepEqual(memoryGrants(service, "external", true, room), {});
  assert.deepEqual(memoryGrants(service, "external", false, room, false, true), { channel });
  assert.deepEqual(memoryGrants(service, "external", true, room, false, true), { channel: { ...channel, writable: false } });
  assert.deepEqual(memoryGrants(service, "external", true, room, true, true), {});
  assert.deepEqual(memoryGrants(user, "external", true, room, true, true), { organization: { ...org, writable: false } });
  assert.deepEqual(memoryGrants(service, "private", true, room), { organization: { ...org, writable: false } });
  assert.deepEqual(memoryGrants(user, "direct", true), {
    organization: { ...org, writable: false }, personal: { ...personal, writable: false },
  });
  assert.notDeepEqual(memoryGrants(user, "group", false, ["T2", "C1"]).channel, channel);
  // A task-mode (isolated) run reads team and private 1:1 memory, never a room's channel memory, and writes none of them.
  assert.deepEqual(memoryGrants(user, "public", true, room, true), { organization: { ...org, writable: false } });
  assert.deepEqual(memoryGrants(user, "direct", true, undefined, true), {
    organization: { ...org, writable: false }, personal: { ...personal, writable: false },
  });
  assert.deepEqual(memoryGrants(user, "external", true, room, true), {});
});

test("Slack shared flags override channel types; incomplete metadata never grants team access", () => {
  const info = { id: "C1", is_channel: true, is_private: false, is_shared: false };
  assert.equal(slackAudience(info, "C1"), "public");
  assert.equal(slackAudience({ ...info, is_private: true }, "C1"), "private");
  for (const flag of ["is_ext_shared", "is_shared", "is_pending_ext_shared"]) {
    assert.equal(slackAudience({ ...info, [flag]: true }, "C1"), "external");
  }
  assert.equal(slackAudience({ id: "D1", is_im: true }, "D1"), "direct");
  assert.equal(slackAudience({ id: "G1", is_mpim: true, is_ext_shared: false }, "G1"), "group");
  assert.equal(slackAudience(info, "C2"), "unknown");
  assert.equal(slackAudience({ id: "C1", is_channel: true, is_private: false }, "C1"), "unknown");
});

test("conditional writes select one winner, reject stale writes and isolate keys from workspace paths", async () => {
  const objects = new MemoryBlobStore().objects();
  const backend = memoryBackend(() => objects);
  const input = { key: "../../team", signal: new AbortController().signal };
  assert.equal(await backend.read(input), null);
  const first = await backend.write({ ...input, content: "first", expectedVersion: null });
  await assert.rejects(backend.write({ ...input, content: "second", expectedVersion: null }), MemoryDocumentConflictError);
  const results = await Promise.allSettled(["a", "b", "c", "d"].map(content =>
    backend.write({ ...input, content, expectedVersion: first.version })));
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(results.filter(r => r.status === "rejected" && MemoryDocumentConflictError.is(r.reason)).length, 3);
  const keys = [];
  for await (const item of objects.list("")) keys.push(item.key);
  assert.deepEqual(keys, ["_eve-memory/v1/" + Buffer.from(JSON.stringify(["local"])).toString("base64url") + "/" + Buffer.from(input.key).toString("base64url") + ".md"]);
  await assert.rejects(backend.read({ ...input, signal: AbortSignal.abort() }), { name: "AbortError" });
});

test("a full memory keeps every entry and reports failed saves, including a competing replacement", async t => {
  const dir = await mkdtemp(join(tmpdir(), "waka-memory-"));
  const userId = await makeTestUser();
  const orgId = await makeTestOrg();
  t.after(async () => {
    await dropTestOrgs([orgId]);
    await dropTestUsers([userId]);
    await rm(dir, { recursive: true, force: true });
  });
  await makeTestMember(orgId, userId);
  t.mock.property(process, "env", { ...process.env, WAKA_LOCAL_BLOB_DIR: dir, S3_BUCKET_NAME: "", WAKA_S3_BUCKET_NAME: "" });
  const memberId = "m-" + orgId + "-" + userId;
  const principal = memberAuth("waka-web", { orgId, memberId, userId }, { webThreadId: webThreadId(memberId) });
  const slot = "personal";
  const namespace = conversationNamespace({ appRoot: "/snapshot", node: "inline:web", slot });
  const { createMemoryScope } = createRequire(createRequire(resolve("package.json")).resolve("eve/evals"))("#memory/state.js");
  const scope = createMemoryScope({ slot, namespace, scope: [orgId, memberId] });
  const signal = new AbortController().signal;
  const turn = { id: randomUUID(), sequence: 1 };
  const ctx = {
    session: { id: randomUUID(), turn, auth: { current: principal, initiator: principal } },
    channel: { kind: "channel:web" as const, metadata: {} }, abortSignal: signal,
    memory: { slot, scope },
  };
  const provider = conversationMemory(slot, "Personal preferences").provider;
  const tools = await provider.tools(ctx);
  assert.ok(tools);
  const save = async (text: string) => tools.save_memory.execute({ text }, { abortSignal: signal } as ToolContext);
  const read = () => memoryBackend().read({ key: scope.key, signal });
  const preferences = () => readPersonalMemory(workspaceBlobStore().objects(), orgId, memberId, signal);
  const recall = async () => (await provider.recall["turn.started"]({
    ...ctx, getSandbox: async () => assert.fail("memory does not need a sandbox"),
    messages: [], operationId: randomUUID(), turn: { ...turn, input: [] },
  }))?.messages?.[0]?.content ?? "";
  const original = ["Original", "a".repeat(2_048), "b".repeat(2_000), "c".repeat(2_000)];
  for (const entry of original) await save(entry);
  assert.deepEqual(await preferences(), original);
  const results = await Promise.allSettled([save("x".repeat(1_500)), save("y".repeat(1_500))]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  const rejected = results.find(r => r.status === "rejected");
  assert.match(rejected?.reason.message, /not saved.*8,000.*unchanged/i);

  // Each single-digit index adds "n: " and a newline to the formatted recall.
  const remaining = 8_000 - (await recall()).length - 4;
  await save("z".repeat(remaining));
  assert.equal((await recall()).length, 8_000);
  const full = await read();
  await assert.rejects(save("Replacement"), /not saved.*8,000.*unchanged/i);
  await assert.rejects(save("界".repeat(683)), /not saved.*2,048.*unchanged/i);
  await save("Original"); // A duplicate still succeeds without rewriting a full memory.
  assert.deepEqual(await read(), full);
  assert.deepEqual((await preferences()).slice(0, 4), original);
  await tools.remove_memory.execute({ index: 5 }, { abortSignal: signal } as ToolContext);
  await save("Replacement");
  assert.equal((await preferences()).at(-1), "Replacement");
});

test("a saved mutation tool cannot write after the member leaves, or when workspace storage is unavailable", async t => {
  const dir = await mkdtemp(join(tmpdir(), "waka-memory-"));
  const userId = await makeTestUser();
  const orgId = await makeTestOrg();
  const memberId = "m-" + orgId + "-" + userId;
  try {
    await makeTestMember(orgId, userId);
    t.mock.property(process, "env", { ...process.env, WAKA_LOCAL_BLOB_DIR: dir, S3_BUCKET_NAME: "", WAKA_S3_BUCKET_NAME: "" });
    const principal = memberAuth("waka-web", { orgId, memberId, userId }, { webThreadId: webThreadId(memberId) });
    const auth = { current: principal };
    const signal = new AbortController().signal;
    const grant = await memoryGrant("personal", auth, signal, true);
    assert.deepEqual(grant, { scope: [orgId, memberId], writable: true });
    const guard = async () => {
      if (!(await memoryGrant("personal", auth, signal, true))?.writable) throw new Error("revoked");
    };
    const backend = memoryBackend(undefined, guard);
    const input = { key: randomUUID(), signal, expectedVersion: null, content: "fixture" };
    const ctx = {
      session: { id: "test-session", auth: { current: principal, initiator: principal } },
      channel: { kind: "channel:web" as const, metadata: {} }, abortSignal: signal,
      memory: { slot: "personal", scope: { key: randomUUID(), namespace: "test", value: [orgId, memberId] } },
    };
    const tools = await conversationMemory("personal", "Personal preferences").provider.tools(ctx);
    assert.ok(tools);
    const options = { abortSignal: signal } as ToolContext;
    const save = async (text: string) => tools.save_memory.execute({ text }, options);
    const remove = async (index: number) => tools.remove_memory.execute({ index }, options);
    await save("Fixture preference");
    await db.delete(tables.member).where(eq(tables.member.id, memberId));
    await assert.rejects(save("Fixture preference"), /permission.*expired/);
    await assert.rejects(remove(9), /permission.*expired/);
    await assert.rejects(save("New preference"), /permission.*expired/);
    await assert.rejects(remove(0), /permission.*expired/);
    await assert.rejects(backend.write(input), /revoked/);
    assert.equal(await memoryBackend().read(input), null);
    const newId = randomUUID();
    await db.insert(tables.member).values({ id: newId, organizationId: orgId, userId, role: "member" });
    const rejoined = memberAuth("waka-web", { orgId, memberId: newId, userId }, { webThreadId: webThreadId(newId) });
    assert.deepEqual((await memoryGrant("personal", { current: rejoined }, signal, true))?.scope, [orgId, newId]);
    await assert.rejects(backend.write(input), /revoked/);
    await db.delete(tables.member).where(eq(tables.member.id, newId));
    await makeTestMember(orgId, userId);
    delete process.env.WAKA_LOCAL_BLOB_DIR;
    assert.equal(await memoryGrant("personal", auth, signal, true), undefined);
    await assert.rejects(backend.write(input), /Set WAKA_LOCAL_BLOB_DIR or configure an S3 bucket/);
  } finally {
    await dropTestOrgs([orgId]);
    await dropTestUsers([userId]);
    await rm(dir, { recursive: true, force: true });
  }
});

test("preview branches, production and local storage cannot read another environment's object", async t => {
  const objects = new MemoryBlobStore().objects();
  const backend = memoryBackend(() => objects);
  const input = { key: "same-eve-key", signal: new AbortController().signal };
  t.mock.property(process, "env", { ...process.env, VERCEL_TARGET_ENV: "preview", VERCEL_GIT_COMMIT_REF: "topic/one" });
  await backend.write({ ...input, content: "preview only", expectedVersion: null });
  process.env.VERCEL_GIT_COMMIT_REF = "topic/two";
  assert.equal(await backend.read(input), null);
  process.env.VERCEL_TARGET_ENV = "production";
  assert.equal(await backend.read(input), null);
  process.env.VERCEL_TARGET_ENV = "preview";
  process.env.VERCEL_GIT_COMMIT_REF = "topic/one";
  assert.equal((await backend.read(input))?.content, "preview only");
});

test("workspace and memory storage failures expose only the operation and trusted org", async t => {
  const events = captureEvents(t);
  const store = new MemoryBlobStore();
  const objects = store.objects();
  t.mock.method(store, "objects", () => objects);
  const observed = observedBlobStore(store, "org1");
  const backend = memoryBackend(() => observed.objects());
  const input = { key: "/private/person@example.test", signal: new AbortController().signal };
  const content = "private memory and credentials";
  assert.equal(await backend.read(input), null);
  await backend.write({ ...input, content, expectedVersion: null });
  await assert.rejects(backend.write({ ...input, content, expectedVersion: null }), MemoryDocumentConflictError);
  const error = new Error(content);
  t.mock.method(objects, "get", async () => { throw error; });
  t.mock.method(objects, "put", async () => { throw error; });
  t.mock.method(store, "get", async () => { throw error; });
  await assert.rejects(backend.read(input), caught => caught === error);
  await assert.rejects(backend.write({ ...input, content, expectedVersion: null }), caught => caught === error);
  await assert.rejects(observed.get(input.key), caught => caught === error);
  assert.deepEqual(events.map(e => e.attributes), ["read_failed", "write_failed", "read_failed"].map(reason =>
    ({ event: "storage.failed", org_id: "org1", reason })));
});
