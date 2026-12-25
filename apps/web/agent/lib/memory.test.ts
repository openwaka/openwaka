import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { db, tables, webThreadId } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser, MemoryBlobStore } from "@waka/db/testing";
import { eq, sql } from "drizzle-orm";
import type { ToolContext } from "eve/tools";
import { MemoryDocumentConflictError } from "eve/memory/file";

import { observedBlobStore } from "../../lib/api/blob-runtime";
import { captureEvents } from "../../lib/event-log-fixture";
import organizationMemory from "../memory/organization";
import { principalCacheKey } from "./chat-audience";
import { memoryGrant, memoryGrants } from "./memory-scope";
import { conversationMemory, conversationNamespace } from "./memory-slot";
import { memoryBackend } from "./memory-store";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { slackAudience } from "./slack-channel-meta";
import { slackWorkspace } from "./slack-room-fixture";
import type { MemberAuth } from "./tool-support";
import { memberAuth } from "./whatsapp-auth";

test("a rebuild or replica retains the same memory namespace without combining slots", () => {
  const context = { appRoot: "/snapshot/build-A", node: "waka", slot: "personal" };
  const key = conversationNamespace(context);
  assert.equal(conversationNamespace({ ...context, appRoot: "/snapshot/build-B" }), key);
  assert.notEqual(conversationNamespace({ ...context, slot: "organization" }), key);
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

test("team memory keeps its pinned list and adds topics that recall lists by name and tools read, search and edit", async t => {
  const dir = await mkdtemp(join(tmpdir(), "waka-team-memory-"));
  const userId = await makeTestUser();
  const orgId = await makeTestOrg();
  const memberId = "m-" + orgId + "-" + userId;
  try {
    await makeTestMember(orgId, userId);
    t.mock.property(process, "env", { ...process.env, WAKA_LOCAL_BLOB_DIR: dir, S3_BUCKET_NAME: "", WAKA_S3_BUCKET_NAME: "" });
    const principal = memberAuth("waka-web", { orgId, memberId, userId }, { webThreadId: webThreadId(memberId) });
    const signal = new AbortController().signal;
    const ctx = {
      session: { id: "team-session", auth: { current: principal, initiator: principal } },
      channel: { kind: "channel:web" as const, metadata: {} }, abortSignal: signal,
      memory: { slot: "organization", scope: { key: randomUUID(), namespace: "test", value: [orgId] } },
    };
    const tools = await organizationMemory.provider.tools(ctx);
    assert.ok(tools);
    assert.deepEqual(Object.keys(tools).sort(), ["read_memory", "remove_memory", "save_memory", "search_memory"]);
    const options = { abortSignal: signal } as ToolContext;
    const save = async (text: string, topic?: string) => tools.save_memory.execute({ text, ...topic !== undefined && { topic } }, options);
    const recall = async () => (await organizationMemory.provider.recall["turn.started"](
      { ...ctx, messages: [], operationId: "recall", turn: { id: "turn", input: [], sequence: 0 } } as never))?.messages ?? [];

    // Without a topic, saves keep going to the single document every turn recalls, as before.
    await save("Our shared release name is Tern.");
    assert.deepEqual((await recall()).map(message => message.id), ["file-memory-document"]);
    await save("Office directory A: " + "front desk on floor two. ".repeat(78));
    const directory = "Office directory B: " + "meeting room on level six. ".repeat(74);
    await assert.rejects(save(directory), /pinned list is full\. Save this under a topic/);
    await save(directory, "offices");
    await save("The website code is in the storefront repository.", "GitHub");
    await save("下次发布在周四，周三下午冻结代码。", "release calendar");
    await save("The spring release is on 12 March.", "release-calendar");
    // Topics are separate documents with their own versions; saves to one topic still all land.
    await Promise.all([
      save("The box supplier ships from Rotterdam.", "suppliers"),
      save("The label supplier closes in August.", "suppliers"),
      save("Customer Acme renews in March.", "customer-acme"),
    ]);

    const [pinned, topics, ...rest] = await recall();
    assert.equal(rest.length, 0);
    assert.match(pinned!.content, /Our shared release name is Tern\./);
    assert.equal(topics!.id, "team-memory-topics");
    // Working rules belong in team skills, which also win over topic entries.
    assert.match(topics!.content, /a team skill wins over an entry that says otherwise/);
    assert.match(tools.save_memory.description, /How the team does a kind of work is a team skill/);
    assert.deepEqual(topics!.content.split("\n").filter(line => line.startsWith("- ")), [
      "- customer-acme (1 entry)", "- github (1 entry)", "- offices (1 entry)", "- release-calendar (2 entries)", "- suppliers (2 entries)",
    ]);
    for (const text of ["storefront", "周四", "renews", "meeting room"]) assert.doesNotMatch(topics!.content, new RegExp(text));

    assert.deepEqual(await tools.read_memory.execute({ topic: "GitHub" }, options),
      { topic: "github", entries: [{ index: 0, text: "The website code is in the storefront repository." }], untrusted: true });
    assert.deepEqual(await tools.search_memory.execute({ query: "发布日期" }, options),
      { matches: [{ topic: "release-calendar", index: 0, text: "下次发布在周四，周三下午冻结代码。" }], untrusted: true });
    assert.deepEqual((await tools.search_memory.execute({ query: "release name" }, options)).matches[0],
      { pinned: true, index: 0, text: "Our shared release name is Tern." });

    await tools.remove_memory.execute({ index: 0, topic: "github" }, options);
    assert.deepEqual(await tools.read_memory.execute({ topic: "github" }, options),
      { topic: "github", entries: [], topics: ["customer-acme", "offices", "release-calendar", "suppliers"] });
    assert.doesNotMatch((await recall())[1]!.content, /github/);

    // A new topic past the limit is refused; existing topics still take entries.
    for (let i = 4; i < 50; i++) await save(`Fixture fact ${i}.`, `fixture-${i}`);
    await assert.rejects(save("One topic too many.", "overflow"), /already has 50 topics/);
    await save("The tape supplier ships on Mondays.", "suppliers");

    // Emptied topics keep their documents, which count toward a cap below the listing limit but can be reused.
    await tools.remove_memory.execute({ index: 0, topic: "fixture-49" }, options);
    for (let i = 0; i < 149; i++) {
      await memoryBackend(undefined, undefined, "organization", `emptied-${i}`).write({
        key: ctx.memory.scope.key, expectedVersion: null, content: "<!-- eve-memory-file-v1 lastAllocatedIndex=0 -->\n", signal,
      });
    }
    await assert.rejects(save("A brand-new topic.", "brand-new"), /cannot create another topic/);
    await save("Reused topic fact.", "emptied-148");
    assert.match((await recall())[1]!.content, /- emptied-148 \(1 entry\)/);

    await db.delete(tables.member).where(eq(tables.member.id, memberId));
    await assert.rejects(save("Saved after leaving.", "suppliers"), /permission.*expired/);
    await assert.rejects(tools.remove_memory.execute({ index: 0, topic: "suppliers" }, options), /permission.*expired/);
  } finally {
    await dropTestOrgs([orgId]);
    await dropTestUsers([userId]);
    await rm(dir, { recursive: true, force: true });
  }
});

/** What one turn gets from the organization slot: `scope()` first, then recall and tools, as Eve runs them. */
async function teamMemoryTurn(ctx: { session: { id: string; auth: MemberAuth }; channel: object }, key: string, abortSignal = new AbortController().signal) {
  const turn = { session: ctx.session, channel: ctx.channel, abortSignal } as never;
  const { scope: read } = organizationMemory;
  assert.ok(typeof read === "function");
  const value = await read(turn);
  if (value === null) return { tools: null, recalled: [] };
  const memory = { slot: "organization", scope: { key, namespace: "test", value } };
  const recall = await organizationMemory.provider.recall["turn.started"](
    { ...ctx, abortSignal, memory, messages: [], operationId: "recall", turn: { id: randomUUID(), input: [], sequence: 0 } } as never);
  return { tools: await organizationMemory.provider.tools!({ ...ctx, abortSignal, memory } as never), recalled: recall?.messages ?? [] };
}
const readTools = ["read_memory", "search_memory"];
const allTools = ["read_memory", "remove_memory", "save_memory", "search_memory"];
const toolNames = (tools: object | null | undefined) => Object.keys(tools ?? {}).sort();

test("topics reach every internal chat and run that reads team memory, and stay out of rooms shared outside the team", async t => {
  const f = await slackWorkspace(t);
  const { orgId, makeContext, room } = f;
  t.after(() => db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = 'memory-org-writable'`));
  const key = randomUUID();
  const options = { abortSignal: new AbortController().signal } as ToolContext;
  const secret = "Acme renews in March.";
  const listed = (messages: readonly { content: string }[]) => messages.some(message => message.content.includes("- customer-acme (1 entry)"));

  const open = await teamMemoryTurn(makeContext("CPUBLIC"), key);
  assert.deepEqual(toolNames(open.tools), allTools);
  await open.tools!.save_memory!.execute({ text: secret, topic: "customer-acme" }, options);
  await open.tools!.save_memory!.execute({ text: "Our release name is Tern." }, options);

  const web = makeContext("DWEB");
  const signIn = (attributes: object) => {
    const principal = memberAuth("waka-web", f, { webThreadId: webThreadId(f.memberId), ...attributes });
    return { ...web, session: { ...web.session, id: randomUUID(), auth: { current: principal, initiator: principal } } };
  };
  // A document comment run is a personal run started by an event, for the member who wrote the comment.
  const { ctx: comment } = await scheduledToolsContext(f, "web", "personal");
  Object.assign(comment.session.auth.current.attributes, { eventRunId: "event", googleCommentFileId: "file" });
  const readOnly = {
    "private channel": makeContext("CPRIVATE"),
    "group DM": makeContext("GROOM"),
    "shared web goal": signIn({ webAudience: "private" }),
    "document comment run": comment,
    "team task in a channel": (await scheduledToolsContext(f, "CPUBLIC:123.456")).ctx,
    "team task in web chat": (await scheduledToolsContext(f, "web")).ctx,
  };
  for (const [name, ctx] of Object.entries(readOnly)) {
    const turn = await teamMemoryTurn(ctx as never, key);
    assert.deepEqual(toolNames(turn.tools), readTools, name);
    assert.ok(listed(turn.recalled), name);
    assert.doesNotMatch(JSON.stringify(turn.recalled), /renews/, name);
    assert.match(JSON.stringify(await turn.tools!.read_memory!.execute({ topic: "customer-acme" }, options)), /renews in March/, name);
  }
  assert.deepEqual(toolNames((await teamMemoryTurn(signIn({}) as never, key)).tools), allTools);

  // Someone outside the team joins the public channel while a turn still holds tools from before.
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = orgId;
  const slackTeamId = makeContext("CPUBLIC").channel.metadata.teamId;
  room.external = true;
  for (const policy of [false, true]) {
    if (policy) await db.insert(tables.slackChannelPolicy).values({
      organizationId: orgId, slackTeamId, slackChannelId: "CPUBLIC", allowExternalPrompt: true, threadReplyMode: "auto", newPostsMode: "auto",
    });
    await assert.rejects(async () => open.tools!.read_memory!.execute({ topic: "customer-acme" }, options), /not available in this chat/);
    await assert.rejects(async () => open.tools!.search_memory!.execute({ query: "Acme" }, options), /not available in this chat/);
    await assert.rejects(async () => open.tools!.save_memory!.execute({ text: "Acme pays yearly.", topic: "customer-acme" }, options), /not available in this chat|permission.*expired/);
    await assert.rejects(async () => open.tools!.remove_memory!.execute({ index: 0, topic: "customer-acme" }, options), /not available in this chat|permission.*expired/);
  }

  // With the channel enabled, members and visitors keep the pinned list as before, without topics.
  const visitor = makeContext("CPUBLIC");
  visitor.session.auth.current = visitor.session.auth.initiator = memberAuth("waka-slack", { orgId, userId: null, memberId: null }, {
    slackTeamId, slackThreadId: "CPUBLIC:123.456", slackUserId: "UVISITOR", slackExternalSender: "true",
  });
  for (const ctx of [makeContext("CPUBLIC"), visitor]) {
    const turn = await teamMemoryTurn(ctx as never, key);
    assert.deepEqual(toolNames(turn.tools), ["remove_memory", "save_memory"]);
    assert.doesNotMatch(JSON.stringify(turn.tools!.save_memory!.inputSchema) + turn.tools!.save_memory!.description, /topic/);
    assert.match(JSON.stringify(turn.recalled), /release name is Tern/);
    assert.doesNotMatch(JSON.stringify(turn.recalled), /customer-acme|renews/);
  }
  const task = await teamMemoryTurn((await scheduledToolsContext(f, "CPUBLIC:123.456")).ctx as never, key);
  assert.equal(task.tools, null);
  assert.match(JSON.stringify(task.recalled), /release name is Tern/);
  assert.doesNotMatch(JSON.stringify(task.recalled), /customer-acme/);
});

test("later model steps offer the same team memory tools without asking Slack, and a record without topics offers none", async t => {
  const { makeContext, room } = await slackWorkspace(t);
  t.after(() => db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = 'memory-org-writable'`));
  const ctx = makeContext("CPRIVATE");
  const key = randomUUID();
  const first = await teamMemoryTurn(ctx, key);
  room.unavailable = true;
  const memory = { slot: "organization", scope: { key, namespace: "test", value: [ctx.session.auth.current.attributes.orgId] } };
  const step = () => organizationMemory.provider.tools!({ ...ctx, abortSignal: new AbortController().signal, memory } as never);
  assert.deepEqual(toolNames(await step()), toolNames(first.tools));
  // Reading still asks, so an audience that Slack cannot confirm gets nothing.
  await assert.rejects(async () => first.tools!.search_memory!.execute({ query: "release" }, { abortSignal: new AbortController().signal } as ToolContext), /not available/);
  // The previous release records writability alone. Another session reads it from the database.
  const session = { ...ctx.session, id: randomUUID() };
  const id = createHash("sha256").update(JSON.stringify([session.id, principalCacheKey(session.auth.current)])).digest("hex");
  await db.execute(sql`INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at) VALUES ('memory-org-writable', ${id}, '0', now() + interval '1 hour')`);
  assert.equal(await organizationMemory.provider.tools!({ ...ctx, session, abortSignal: new AbortController().signal, memory } as never), null);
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
