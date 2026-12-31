import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";

import { db, docDataConfirmation, docDataSources, readDoc, setConnectionToolPolicy, setGoalPeople, startGoal, tables, updateDoc, webConversationThreadId } from "@waka/db";
import { dropTestUsers, makeTestUser, MemoryBlobStore } from "@waka/db/testing";
import { and, eq } from "drizzle-orm";
import type { ToolContext } from "eve/tools";

import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { docLiveData } from "../../lib/api/doc-data";
import { docManageResponse } from "../../lib/api/docs-api";
import { sealCredentials } from "../../lib/api/custom-api-config";
import { inferApprovalLocale } from "@waka/protocol/approval-copy";
import { LOCALES } from "../../lib/locale";
import { listDocsTool, manageDocTool, publishDocTool, readDocTool } from "../tools/docs";
import { approvalCard } from "./approval-fixture";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { slackWorkspace } from "./slack-room-fixture";
import { webGoalRoom } from "./web-conversation";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const inTurn = (run: () => Promise<void>) => contextStorage.run(new ContextContainer(), run);
after(() => db.$client.end());

const page = (text: string, name = "orders") => `<!doctype html><html><head><title>Orders</title></head><body><p>${text}</p><script>waka.data("${name}", () => {})</script></body></html>`;
const orders = {
  name: "orders", source: { type: "connector", service: "crm", account: "Main store", actionId: "crm.list_orders", input: { status: "open", limit: 50 } },
  select: { rows: "items", fields: ["id", "owner.name"] },
};
type Input = Record<string, unknown>;

/** A team with one team account and a connector service that records which actions ran. */
async function setup(t: TestContext) {
  const f = await slackWorkspace(t);
  Object.assign(process.env, { OOMOL_PERSONAL_API_KEY: "team-key", OOMOL_PROJECT_API_KEY: "project-key", OOMOL_PROJECT_ID: "project", OOMOL_CONNECTOR_BASE_URL: "http://connector.test" });
  const reads: string[] = [], state = { operationType: "read", items: [{ id: 7, owner: { name: "Ana", email: "ana@example.com" }, note: "internal-note" }] as unknown };
  const upstream = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== "connector.test") return upstream(input, init);
    if (url.pathname.startsWith("/v1/saas/actions/")) {
      reads.push(decodeURIComponent(url.pathname.split("/").at(-1)!));
      return Response.json({ success: true, data: { output: { items: state.items } } });
    }
    const { id, params } = JSON.parse(String(init?.body)) as { id: unknown; params: { arguments: { actionId: string } } };
    const { actionId } = params.arguments;
    return Response.json({ jsonrpc: "2.0", id, result: { structuredContent: { action: { actionId, service: actionId.split(".")[0], operationType: state.operationType } } } });
  });
  const connect = async (accountLabel: string, ownerMemberId: string | null = null, provider = "crm") => (await db.insert(tables.connection).values({
    organizationId: f.orgId, provider, ownerMemberId, accountLabel, status: "active", remoteUserId: "remote", connectedAccountId: randomUUID(), providerConfigId: "config", remoteProjectId: "project",
  }).returning())[0]!;
  const account = await connect("Main store");
  const teammate = async (name: string, role = "member") => {
    const userId = await makeTestUser(), memberId = randomUUID();
    t.after(() => dropTestUsers([userId]));
    await db.update(tables.user).set({ name }).where(eq(tables.user.id, userId));
    await db.insert(tables.member).values({ id: memberId, organizationId: f.orgId, userId, role });
    return { userId, memberId };
  };
  const web = (who: { userId: string; memberId: string } = f) => {
    const ctx = f.makeContext("CROOM");
    ctx.session.auth.current = ctx.session.auth.initiator = memberAuth("waka-web", { orgId: f.orgId, userId: who.userId, memberId: who.memberId });
    return ctx;
  };
  const blobs = new MemoryBlobStore(), tool = publishDocTool(() => blobs, "https://example.test");
  const actor = { organizationId: f.orgId, userId: f.userId };
  const card = (input: Input, context: unknown = web()) => approvalCard(tool, input, context);
  /** Publish the way a person does: through the card when there is one. */
  const publish = async (input: Input, context: unknown = web()) => {
    const call = card(input, context), decision = await call.request();
    if (decision === "not-applicable") return tool.execute(input as never, context as ToolContext) as Promise<Record<string, unknown>>;
    assert.equal(decision, "user-approval", JSON.stringify(decision));
    assert.equal((await call.answer()).status, "allowed");
    return call.execute();
  };
  const sources = async (docId: string) => docDataSources((await readDoc({ ...actor, docId })).currentVersionId);
  return { f, actor, blobs, tool, account, connect, teammate, web, card, publish, sources, reads, state };
}

test("the card shows the exact account, read, fields and viewers, and one answer publishes one Site", async t => {
  const { f, card, sources, reads, account, tool } = await setup(t);
  await inTurn(async () => {
    const input = { title: "Order board", html: page("one"), data: [orders] };
    const review = card(input);
    await assert.rejects(review.unapproved, /fresh approval/);
    assert.equal(await review.approve(), [
      "Publish this Site with live data?", "Order board", "Who can see it · Everyone in the team",
      "• orders · crm · Main store (team account)", `Reads · crm.list\\_orders {"status":"open","limit":50}`, "Fields shown · items: id, owner.name", "Refreshes every · 60 min",
      "Setall keeps reading this without asking again. Viewers get only these fields, never the account.",
    ].join("\n"));
    assert.deepEqual(reads, ["crm.list_orders"], "one read before anyone is asked");
    const published = await review.execute();
    assert.equal(published.kind, "site");
    assert.deepEqual(published.data, [{ name: "orders", rows: 1, loaded: true }]);
    assert.doesNotMatch(JSON.stringify(published), /Ana|internal-note/);
    const [saved] = await sources(published.docId as string);
    assert.deepEqual([saved!.connectionId, saved!.memberId, saved!.data], [account.id, f.memberId, '[{"id":7,"owner":{"name":"Ana"}}]']);
    await assert.rejects(async () => review.execute(), /fresh approval/);
    // The same answer cannot publish something else.
    const other = card(input);
    await other.approve();
    await assert.rejects(other.execute({ ...input, data: [{ ...orders, select: { rows: "items", fields: ["id", "note"] } }] }), /changed in the meantime/);
    const denied = card(input);
    await denied.request();
    await denied.answer("deny");
    await assert.rejects(async () => denied.execute(), /fresh approval/);
    const { items } = await listDocsTool("https://example.test").execute({}, f.makeContext("DDM") as unknown as ToolContext) as { items: { kind: string }[] };
    assert.deepEqual(items.map(item => item.kind), ["site"]);
    assert.equal(tool.availableInSubagents, undefined);
  });
});

test("every change of a source asks again, and the same sources do not", async t => {
  const { card, publish, connect, sources, web, blobs } = await setup(t);
  await connect("Second store");
  await inTurn(async () => {
    const { docId } = await publish({ title: "Board", html: page("one"), data: [orders] }) as { docId: string };
    const update = (data: unknown, text = "two") => card({ docId, expectedVersion: 1, html: page(text), data });
    const { source, select } = orders;
    // Key order is not a change. Neither is leaving data out.
    assert.equal(await update([{ select, refreshMinutes: 60, name: "orders", source: { ...source, input: { limit: 50, status: "open" } } }]).request(), "not-applicable");
    assert.equal(await update(undefined).request(), "not-applicable");
    const changes: [string, unknown][] = [
      ["account", [{ ...orders, source: { ...source, account: "Second store" } }]],
      ["action", [{ ...orders, source: { ...source, actionId: "crm.list_refunds" } }]],
      ["input", [{ ...orders, source: { ...source, input: { status: "all", limit: 50 } } }]],
      ["fields", [{ ...orders, select: { rows: "items", fields: ["id", "owner.name", "owner.email"] } }]],
      ["fewer fields", [{ ...orders, select: { rows: "items", fields: ["id"] } }]],
      ["schedule", [{ ...orders, refreshMinutes: 5 }]],
      ["one more", [orders, { ...orders, name: "more" }]],
    ];
    for (const [change, data] of changes) assert.match(await update(data).approve(), /^Publish this Site/, change);
    const removed = card({ docId, expectedVersion: 1, html: "<!doctype html><html><head></head><body>Plain</body></html>", data: [] });
    assert.equal(await removed.approve(), "Update this Doc?\nBoard\nWho can see it · Everyone in the team\nThe page will have no live data.");

    // read_doc returns the sources in the shape publish_doc takes.
    const files = { writeFiles: async () => {}, run: async () => ({ exitCode: 0, stdout: "", stderr: "" }) };
    const draft = await readDocTool(() => blobs, "https://example.test").execute({ docId }, { ...web(), getSandbox: async () => files } as unknown as ToolContext) as { data: unknown };
    assert.equal(await update(draft.data).request(), "not-applicable");
    const second = await publish({ docId, expectedVersion: 1, html: page("two"), data: draft.data });
    assert.equal(second.version, 2);
    assert.equal((await sources(docId)).length, 1);
    await assert.rejects(publish({ docId, expectedVersion: 2, markdown: "# Report" }), /shows live data/);
    const plain = await publish({ docId, expectedVersion: 2, markdown: "# Report", data: [] });
    assert.deepEqual([plain.kind, (await sources(docId)).length], ["doc", 0]);
  });
});

test("shared goal live data approval names the actual readers and cannot outlive a change of people", async t => {
  const { f, teammate, card, web } = await setup(t);
  const added = await teammate("Invited"), other = await teammate("Outside");
  const threadId = webConversationThreadId(f.memberId, "goal-" + randomUUID());
  const actor = { app: "web" as const, organizationId: f.orgId, userId: f.userId, memberId: f.memberId, threadId };
  const goal = await startGoal(actor, { title: "Orders", instruction: "Count orders", plan: ["Count"], capMicros: BigInt(1000) });
  await setGoalPeople(actor, goal.id, [added.memberId]);
  const room = await webGoalRoom(f, threadId);
  assert.ok(room);
  const ctx = web();
  ctx.session.auth.current = ctx.session.auth.initiator = memberAuth("waka-web", f, { webThreadId: threadId, webAudience: room.audience });
  await inTurn(async () => {
    const create = () => card({ title: "Board", html: page("one"), visibility: "team", sharedWith: ["Outside"], data: [orders] }, ctx);
    const first = create();
    const prompt = await first.approve();
    assert.match(prompt, /Who can see it · The creator, workspace admins, Invited/);
    assert.doesNotMatch(prompt, /Outside|Everyone in the team/);
    const { docId } = await first.execute();
    assert.equal((await readDoc({ docId: String(docId), userId: added.userId })).doc.visibility, "specific");
    await assert.rejects(readDoc({ docId: String(docId), userId: other.userId }), /not_found/);
    const update = card({ docId, expectedVersion: 1, html: page("two"), data: [{ ...orders, refreshMinutes: 5 }] }, ctx);
    assert.match(await update.approve(), /workspace admins, Invited/);
    assert.equal((await update.execute()).version, 2);
    const stale = create();
    await stale.approve();
    await setGoalPeople(actor, goal.id, [other.memberId]);
    await assert.rejects(stale.execute(), /changed in the meantime/);
  });
});

test("an approval covers one audience: more readers or a public link after the card stop the update", async t => {
  const { publish, card, teammate, actor, sources } = await setup(t);
  const bea = await teammate("Bea");
  await inTurn(async () => {
    const { docId } = await publish({ title: "Board", html: page("one"), visibility: "specific", sharedWith: [], data: [orders] }) as { docId: string };
    const change = { docId, expectedVersion: 1, html: page("two"), data: [{ ...orders, select: { rows: "items", fields: ["id"] } }] };
    const { currentVersionId } = await readDoc({ ...actor, docId });
    const share = async (patch: { visibility?: "public" | "specific"; sharedMemberIds?: string[] }) => updateDoc(actor, docId, {
      ...patch, confirmData: await docDataConfirmation(currentVersionId, await sources(docId), patch.visibility ?? "specific", patch.sharedMemberIds ?? []),
    });
    const before = card(change);
    assert.match(await before.approve(), /Who can see it · The creator, workspace admins\n/);
    await share({ sharedMemberIds: [bea.memberId] });
    await assert.rejects(async () => before.execute(), /changed in the meantime/);
    const narrow = card(change);
    assert.match(await narrow.approve(), /The creator, workspace admins, Bea\n/);
    await share({ visibility: "public" });
    await assert.rejects(async () => narrow.execute(), /changed in the meantime/);
    // Even unchanged sources need an answer once everyone with the link sees the update.
    assert.match(await card({ docId, expectedVersion: 1, html: page("two"), data: [orders] }).approve(), /Anyone with the link\n[\s\S]*This Doc is public\. Anyone with the link will see the change\.$/);
    assert.equal((await readDoc({ ...actor, docId })).currentVersion, 1);
  });
});

test("an approval covers one sign-in: an account connected again after the card stops a new Site too", async t => {
  const { card, actor, account } = await setup(t);
  await inTurn(async () => {
    const pending = card({ title: "Board", html: page("one"), data: [orders] });
    await pending.approve();
    await db.update(tables.connection).set({ connectedAccountId: randomUUID() }).where(eq(tables.connection.id, account.id));
    await assert.rejects(async () => pending.execute(), /changed in the meantime/);
    assert.equal(await db.$count(tables.doc, eq(tables.doc.organizationId, actor.organizationId)), 0);
  });
});

test("a scheduled run may change the page and never its sources", async t => {
  const { f, publish, card, tool, sources } = await setup(t);
  await inTurn(async () => {
    const { docId } = await publish({ title: "Board", html: page("one"), data: [orders] }) as { docId: string };
    for (const visibility of ["personal", "org"] as const) {
      const { ctx } = await scheduledToolsContext(f, "web", visibility);
      const expectedVersion = (await readDoc({ organizationId: f.orgId, userId: f.userId, docId })).currentVersion;
      const run = (input: Input) => tool.execute({ docId, expectedVersion, html: page("run " + randomUUID()), ...input } as never, ctx as unknown as ToolContext) as Promise<{ version: number }>;
      const before = (await sources(docId)).map(({ name, memberId, connectionId, selection }) => ({ name, memberId, connectionId, selection }));
      assert.equal((await run({})).version, expectedVersion + 1);
      assert.equal((await run({ expectedVersion: expectedVersion + 1, data: [orders] })).version, expectedVersion + 2);
      assert.deepEqual((await sources(docId)).map(({ name, memberId, connectionId, selection }) => ({ name, memberId, connectionId, selection })), before);
      const latest = expectedVersion + 2;
      for (const data of [[{ ...orders, select: { rows: "items", fields: ["id", "note"] } }], [{ ...orders, refreshMinutes: 5 }], []]) {
        const input = { docId, expectedVersion: latest, html: data.length ? page("x") : "<html>Plain</html>", data };
        assert.match(await card(input, ctx).denial(), /interactive internal team chat/);
        await assert.rejects(run(input), /interactive internal team chat/);
      }
      await assert.rejects(run({ expectedVersion: latest, html: undefined, markdown: "# Report" }), /shows live data/);
      assert.match(await card({ title: "New", html: page("x"), data: [orders] }, ctx).denial(), /interactive internal team chat/);
    }
    f.room.external = true;
    assert.ok(await card({ title: "New", html: page("x"), data: [orders] }, f.makeContext("CPUBLIC")).denial());
  });
});

test("a personal account starts private, in a direct chat, and only for its owner", async t => {
  const { f, publish, card, connect, teammate, web, actor } = await setup(t);
  const boss = await teammate("Boss", "admin");
  await connect("My inbox", f.memberId, "mail");
  const borrowed = await connect("Boss inbox", boss.memberId, "mail");
  await db.insert(tables.connectionMemberAccess).values({ organizationId: f.orgId, connectionId: borrowed.id, memberId: f.memberId, grantedByUserId: boss.userId });
  const mail = { ...orders, source: { type: "connector", service: "mail", account: "My inbox", actionId: "mail.search" } };
  await inTurn(async () => {
    const fresh = { title: "Inbox", html: page("one"), data: [mail] };
    for (const audience of [{}, { visibility: "team" }, { visibility: "specific", sharedWith: [boss.userId] }]) assert.match(await card({ ...fresh, ...audience }).denial(), /starts private/);
    const denied = await card({ ...fresh, visibility: "private", data: [{ ...mail, source: { ...mail.source, account: "Boss inbox" } }] }).denial();
    assert.match(denied, /choose one connected mail account/);
    assert.doesNotMatch(denied, /Boss/);
    await db.update(tables.member).set({ department: "finance", confirmedDepartment: "finance" }).where(eq(tables.member.organizationId, f.orgId));
    await db.update(tables.connection).set({ department: "finance" }).where(eq(tables.connection.id, borrowed.id));
    const ofDepartment = await card({ ...fresh, visibility: "private", data: [{ ...mail, source: { ...mail.source, account: "Boss inbox" } }] }).denial();
    assert.match(ofDepartment, /choose one connected mail account/);
    assert.doesNotMatch(ofDepartment, /Boss/);
    assert.match(await card({ ...fresh, visibility: "private" }, f.makeContext("CROOM")).denial(), /choose one connected mail account[\s\S]*Available: \[\]/);
    const review = card({ ...fresh, visibility: "private" });
    assert.match(await review.approve(), /The creator, workspace admins\n• orders · mail · My inbox \(personal account\)/);
    const { docId } = await review.execute() as { docId: string };
    // An admin may edit the page. The rows still come from the account of the person who approved them.
    const kept = await publish({ docId, expectedVersion: 1, html: page("two") }, web(boss));
    assert.equal(kept.version, 2);
    assert.match(await card({ docId, expectedVersion: 2, html: page("three"), data: [{ ...mail, source: { ...mail.source, account: "Boss inbox" } }] }, web(boss)).denial(), /starts private/);
    // A new personal source cannot join a Doc other people already read.
    const team = await publish({ title: "Team board", html: page("one"), data: [orders] });
    assert.match(await card({ docId: team.docId, expectedVersion: 1, html: page("two"), data: [orders, { ...mail, name: "inbox" }] }).denial(), /starts private/);
    assert.equal((await readDoc({ ...actor, docId })).doc.visibility, "specific");
  });
});

test("reads that cost money, write, need permission or miss fields are refused before the card", async t => {
  const { f, card, connect, account, state, reads } = await setup(t);
  await connect("Data", null, "aisa_data");
  await db.insert(tables.customApi).values([
    { organizationId: f.orgId, name: "Shop", slug: "shop", baseUrl: "https://1.1.1.1/v1", allowedMethods: ["GET", "POST"], authType: "bearer", authMeta: {}, credentialsSealed: sealCredentials("bearer", { secret: "api-secret" }) },
    { organizationId: f.orgId, name: "Paid", slug: "paid", baseUrl: "https://api.aisa.one/v1", allowedMethods: ["GET"], authType: "bearer", authMeta: {}, credentialsSealed: sealCredentials("bearer", { secret: "api-secret" }) },
  ]);
  const denial = (data: unknown, html = page("one")) => card({ title: "Board", html, data }).denial();
  const free = /Only free, read-only calls that run without asking/;
  await inTurn(async () => {
    assert.match(await denial([{ ...orders, source: { type: "connector", service: "aisa_data", actionId: "aisa_data.search" } }]), free);
    assert.match(await denial([{ ...orders, source: { type: "api", api: "Paid", path: "/list" } }]), free);
    assert.deepEqual(reads, []);
    for (const mode of ["ask", "off"] as const) {
      await setConnectionToolPolicy({ connectionId: account.id, actionId: "crm.list_orders", mode, updatedByUserId: f.userId });
      assert.match(await denial([orders]), free, mode);
    }
    await setConnectionToolPolicy({ connectionId: account.id, actionId: "crm.list_orders", mode: "auto", updatedByUserId: f.userId });
    for (const type of ["write", "destructive", "unknown", ""]) {
      state.operationType = type;
      assert.match(await denial([orders]), free, type);
    }
    state.operationType = "read";
    assert.deepEqual(reads, [], "nothing was called");
    assert.match(await denial([{ ...orders, select: { rows: "items", fields: ["id", "owner", "total"] } }]), /"orders" has no plain value at owner, total in any row/);
    assert.match(await denial([{ ...orders, select: { rows: "nope", fields: ["id"] } }]), /no list at select\.rows/);
    state.items = [];
    assert.equal(await card({ title: "Board", html: page("one"), data: [orders] }).request(), "user-approval", "an empty list is a valid answer");
    for (const [data, html, reason] of [
      [[{ ...orders, select: { rows: "", fields: ["items.*"] } }], undefined, /./], [[{ ...orders, select: { rows: "", fields: ["owner", "owner.name"] } }], undefined, /plain field paths/],
      [[orders, orders], undefined, /its own name/], [[{ ...orders, refreshMinutes: 4 }], undefined, /Invalid tool arguments/], [Array(11).fill(orders), undefined, /Invalid tool arguments/],
      [[{ ...orders, source: { ...orders.source, input: { q: "\u0000" } } }], undefined, /control characters/],
      [[{ ...orders, source: { type: "api", api: "shop", path: "//example.org/x" } }], undefined, /Invalid API path/],
      [[{ ...orders, source: { type: "mcp", server: "Nope", tool: "list" } }], undefined, /team MCP server by name/],
      [[orders], page("one", "refunds"), /"refunds", but data has no source/],
    ] as const) assert.match(await denial(data, html), reason, JSON.stringify(data).slice(0, 120));
    assert.match(await card({ title: "Notes", markdown: "# Notes", data: [orders] }).denial(), /needs html/);
  });
});

test("restoring a version in chat names the live data it brings back", async t => {
  const { publish, card, web, blobs, sources, actor } = await setup(t);
  const manage = manageDocTool(() => blobs);
  await inTurn(async () => {
    const { docId } = await publish({ title: "Board", html: page("one"), data: [orders] }) as { docId: string };
    await publish({ docId, expectedVersion: 1, html: page("two") });
    const restore = (version: number) => approvalCard(manage, { action: "restore", docId, version, language: "en" }, web());
    assert.equal(await restore(1).approve(), "Restore an earlier version of this Doc?\nBoard\nRestore version · 1\nCurrent version · 2");
    await publish({ docId, expectedVersion: 2, html: page("three"), data: [{ ...orders, select: { rows: "items", fields: ["id"] } }] });
    const review = restore(1);
    assert.match(await review.approve(), /Fields shown · items: id, owner\.name/);
    assert.equal((await review.execute()).version, 4);
    assert.deepEqual((await sources(docId))[0]!.selection.fields, ["id", "owner.name"]);
    // The account was disconnected, so its source is gone from every version.
    await db.delete(tables.connection).where(and(eq(tables.connection.organizationId, actor.organizationId), eq(tables.connection.provider, "crm")));
    assert.deepEqual(await sources(docId), []);
    assert.match(await card({ docId, expectedVersion: 4, html: page("four"), data: [orders] }).denial(), /choose one connected crm account/);
  });
});

test("adding people in chat names the live data they will see, and only its owner may show a personal account", async t => {
  const { f, publish, connect, account, teammate, web, blobs, actor } = await setup(t);
  const manage = manageDocTool(() => blobs), ann = await teammate("Ann Lee"), boss = await teammate("Boss", "admin");
  await connect("My inbox", f.memberId, "mail");
  const share = (docId: string, input: Input = {}, who: { userId: string; memberId: string } = f) =>
    approvalCard(manage, { action: "add_people", people: [ann.memberId], docId, language: "en", ...input }, web(who));
  const visible = async (docId: string) => (await readDoc({ ...actor, docId })).doc.visibility;
  await inTurn(async () => {
    const { docId } = await publish({ title: "Board", html: page("one"), data: [orders], visibility: "private" }) as { docId: string };
    const review = share(docId);
    const text = await review.approve();
    assert.match(text, /\nNow · The creator, workspace admins\nAfter · The creator, workspace admins, Ann Lee \(.*\)\n• orders · crm · Main store \(team account\)\nReads · /);
    assert.match(text, /Fields shown · items: id, owner\.name\n.*\nSetall keeps reading/);
    // Another sign-in to the account is not what was reviewed.
    await db.update(tables.connection).set({ connectedAccountId: randomUUID() }).where(eq(tables.connection.id, account.id));
    await assert.rejects(async () => review.execute(), /changed in the meantime/);
    const again = share(docId);
    await again.approve();
    assert.equal((await again.execute()).visibility, "specific");
    // Fewer readers need no look at the data.
    assert.doesNotMatch(await share(docId, { action: "remove_people" }).approve(), /Main store|Setall keeps reading/);

    const mail = { ...orders, source: { type: "connector", service: "mail", account: "My inbox", actionId: "mail.search" } };
    const inbox = await publish({ title: "Inbox", html: page("one"), data: [mail], visibility: "private" }) as { docId: string };
    assert.match(await share(inbox.docId, {}, boss).denial(), /Only that teammate can change/);
    const own = share(inbox.docId);
    assert.match(await own.approve(), /My inbox \(personal account\)/);
    await own.execute();
    assert.equal(await visible(inbox.docId), "specific");
    const expose = { action: "make_public", people: undefined };
    assert.match(await share(inbox.docId, expose, boss).denial(), /Only that teammate/);
    // A team Doc backed by a personal live source still confirms making it public in a direct chat so the personal account label never enters a shared room.
    const teamInbox = await publish({ title: "Team inbox", html: page("one"), data: [mail], visibility: "private" }) as { docId: string };
    const widenTeam = share(teamInbox.docId, { action: "share_team", people: undefined });
    await widenTeam.approve();
    assert.equal((await widenTeam.execute()).visibility, "team");
    assert.match(await approvalCard(manage, { action: "make_public", docId: teamInbox.docId, language: "en" }, f.makeContext("CROOM")).denial(), /personal live data source.*direct chat/);
    // A team Doc backed by a team live source can be made public from a verified internal room.
    const teamOrders = await publish({ title: "Team orders", html: page("one"), data: [orders], visibility: "team" }) as { docId: string };
    const roomPublic = approvalCard(manage, { action: "make_public", docId: teamOrders.docId, language: "en" }, f.makeContext("CROOM"));
    assert.match(await roomPublic.approve(), /Anyone with the link[\s\S]*Main store \(team account\)/);
    assert.equal((await roomPublic.execute()).visibility, "public");
    const publicLink = share(inbox.docId, expose);
    assert.match(await publicLink.approve(), /Anyone with the link[\s\S]*My inbox[\s\S]*Fields shown/);
    assert.equal((await publicLink.execute()).visibility, "public");
  });
});

test("cards read as one language in all four, on every surface", async t => {
  const { f, card } = await setup(t);
  await inTurn(async () => {
    const headings = new Set<string>();
    for (const locale of LOCALES) {
      await db.update(tables.user).set({ locale }).where(eq(tables.user.id, f.userId));
      const text = await card({ title: "Board", html: page("one"), data: [orders] }).approve();
      assert.equal(inferApprovalLocale(text), locale);
      headings.add(text.split("\n")[0]!);
      const slack = await card({ title: "Board", html: page("one"), data: [orders] }, f.makeContext("CROOM")).approve();
      assert.match(slack, /crm\.list_orders \{"status":"open","limit":50\}/);
    }
    assert.equal(headings.size, LOCALES.length);
  });
});

test("product events count changes of live data and reads, never what was read", async t => {
  const { f, publish, card, actor, state } = await setup(t);
  const events = captureProductEvents(t);
  const seen: string[] = [];
  const next = async (count: number) => {
    const sent = [];
    for (let index = 0; index < count; index++) sent.push(await events.next());
    await events.none();
    seen.push(JSON.stringify(sent));
    return Object.fromEntries(sent.map(event => [event.event, ownProperties(event)]));
  };
  await inTurn(async () => {
    const refused = card({ title: "Board", html: page("one"), data: [orders] });
    await refused.request();
    await refused.answer("deny");
    await assert.rejects(async () => refused.execute(), /fresh approval/);
    await events.none();
    const { docId } = await publish({ title: "Board", html: page("one"), data: [orders] }) as { docId: string };
    const common = { org_id: f.orgId, product: "waka" };
    const added = await next(3);
    assert.deepEqual(added.waka_doc_data_changed, { ...common, source: "agent", action: "added", source_count: 1, personal: false, surface: "chat" });
    assert.deepEqual(added.waka_doc_data_refreshed, { ...common, source: "web", provider_class: "catalog", outcome: "success" });
    // The same page and sources again change nothing. A new page alone is not a change of live data.
    await publish({ docId, expectedVersion: 1, html: page("one") });
    await events.none();
    state.items = "not a list";
    await publish({ docId, expectedVersion: 1, html: page("two") });
    assert.deepEqual((await next(1)).waka_doc_data_refreshed, { ...common, source: "web", provider_class: "catalog", outcome: "failure", reason: "shape" });
    // Viewers inside the backoff do not read, so they do not count.
    const found = await readDoc({ ...actor, docId });
    await Promise.all([docLiveData(found, true), docLiveData(found, true)]);
    await events.none();
    const { currentVersionId } = found, sources = await docDataSources(currentVersionId);
    await docManageResponse(actor, docId, { visibility: "public", confirmPublic: true });
    await events.none();
    await docManageResponse(actor, docId, { visibility: "public", confirmPublic: true, confirmData: await docDataConfirmation(currentVersionId, sources, "public", []) });
    assert.equal((await next(1)).waka_doc_visibility_changed!.live, true);
    await publish({ docId, expectedVersion: 2, html: "<!doctype html><html><head></head><body>Plain</body></html>", data: [] });
    assert.deepEqual((await next(1)).waka_doc_data_changed, { ...common, source: "agent", action: "removed", source_count: 0, personal: false, surface: "chat" });
  });
  assert.doesNotMatch(seen.join(), /Board|orders|crm|Main store|owner|items|not a list|Ana/);
  assert.equal(seen.length, 4);
});

test("switched-off analytics and a failing collector leave publishing unchanged", async t => {
  const { publish, sources } = await setup(t);
  await inTurn(async () => {
    const quiet = await publish({ title: "Quiet", html: page("one"), data: [orders] });
    captureProductEvents(t, () => { throw new Error("collector is down"); });
    const loud = await publish({ title: "Loud", html: page("one"), data: [orders] });
    for (const { docId, data } of [quiet, loud]) {
      assert.deepEqual(data, [{ name: "orders", rows: 1, loaded: true }]);
      assert.equal((await sources(docId as string)).length, 1);
    }
  });
});
