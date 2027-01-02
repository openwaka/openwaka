import { integrationTools } from "../tools/integrations";
import { batchRows } from "@waka/protocol/batch-selection";
import batchApproval from "../hooks/connector-batch";
import { approvedBatchCount, rememberConnectorTarget, consumeConnectorTarget } from "../../lib/connector-approval-target";
import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { createMcpServer, db, ensureChat, requireRow, tables, webThreadId } from "@waka/db";
import { eq, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { OomolProjectClient, OomolTeamClient, organizationOAuthConfigSlug } from "@waka/connector-client";

import { isConnectionAuthorizationRequiredError } from "eve/connections";
import { calls, emptySessionView, foldEvents, type CallObservation } from "eve/events";
import type { ToolContext, ToolModelOutputContext } from "eve/tools";

import { logOomolFailure } from "../../lib/upstream-events";
import { captureEvents } from "../../lib/event-log-fixture";
import { conversationKey, suggestedBudgetMicros } from "./aisa-budget";
import { imessageAuth } from "./imessage-auth";
import { memberAuth, whatsappAuth } from "./whatsapp-auth";
import { slackRoomFixture } from "./slack-room-fixture";
import { sessionIdentity } from "./identity";
import { ACTION_TIPS, fitHints } from "./connector-search";
import { SEARCH_INLINE_RESULT_CHARS } from "./external-output";
import { CALL_FAILED, record } from "./tool-support";
import { aisaApiRequest } from "./aisa-api";
import dynamicAisa, { aisaTools } from "../tools/aisa";
import { connectorTools } from "../integrations/connectors";
import { mcpTools } from "../integrations/mcp";
import { bashTool } from "../tools/bash";
import { mcpForTurn, turnConnectors } from "../integrations/turn-fixture";
import { webFetchTool } from "../tools/web_fetch";
import { approvalCard } from "./approval-fixture";

function context(member: { organizationId: string; userId: string; memberId: string }): ToolContext {
  return {
    session: { id: randomUUID(), auth: { current: memberAuth("waka-web", { ...member, orgId: member.organizationId }) } },
    abortSignal: new AbortController().signal,
    callId: "call_test",
    // No sign-in finished in this call: eve asks the provider, as it does outside a resumed turn.
    getToken: (provider: { getToken: (input: unknown) => Promise<unknown> }) =>
      provider.getToken({ principal: { type: "user", id: member.userId }, connection: { url: "" } }),
  } as unknown as ToolContext;
}

async function member(organizationId: string) {
  const userId = randomUUID();
  const memberId = randomUUID();
  await db.insert(tables.user).values({ id: userId, name: "Eve Test", email: `${userId}@example.test` });
  await db.insert(tables.member).values({ id: memberId, organizationId, userId, role: "member" });
  return { organizationId, userId, memberId };
}

function resultWorkspace() {
  const files = new Map<string, string>();
  const ctx = { getSandbox: async () => ({
    async writeTextFile({ path, content }: { path: string; content: string }) { files.set(path, content); },
  }) } as unknown as ToolModelOutputContext;
  return { ctx, files };
}

function assertSavedRows(summary: unknown, files: Map<string, string>, folder: string, raw: unknown, rows: unknown[], dataPath: string) {
  const view = record(summary)!;
  assert.equal(view.untrusted, true);
  assert.ok(String(view.path).startsWith(`/workspace/drafts/${folder}/`));
  assert.equal(files.get(String(view.path)), JSON.stringify(raw));
  assert.equal(view.dataPath, dataPath);
  assert.equal(view.count, rows.length);
  assert.deepEqual(view.fields, ["id", "name"]);
  assert.deepEqual(view.samples, rows.slice(0, 3));
  assert.match(String(view.hint), /Python or jq.*openpyxl/);
  assert.ok(JSON.stringify(view).length < 1_000);
}

test("action search adds arguments and tips without risking the hits", async t => {
  const organizationId = randomUUID();
  await db.insert(tables.organization).values({ id: organizationId, name: "Search", slug: organizationId });
  const me = await member(organizationId);
  const schema = {
    type: "object", required: ["pageId", "properties", "rows", "size", "title", "loose"], properties: {
      pageId: { type: "string" }, icon: { type: "object" }, properties: { type: "object" }, rows: { type: "array", items: { type: ["string", "number"] } },
      size: { anyOf: [{ type: "integer" }, { type: "null" }] }, title: { type: ["string", "null"] }, loose: {}, cover: { type: "object" },
    },
  };
  const required = "pageId: string, properties: object, rows: (string|number)[], size: integer, title: string, loose: any", other = "icon, cover";
  const tipped = "posthog.run_query", tip = ACTION_TIPS[tipped];
  let hits: Record<string, unknown>[] = [];
  const listed: string[] = [];
  const lists: Record<string, () => Response | Promise<Response>> = {};
  t.mock.method(globalThis, "fetch", async (input: string, options: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === "/v1/mcp") {
      const { params } = JSON.parse(String(options.body));
      return Response.json({ jsonrpc: "2.0", id: 1, result: { structuredContent: params.name === "connector_get_action" ? { action: hits[0] } : { actions: hits } } });
    }
    assert.equal(url.pathname, "/v1/actions");
    assert.equal(new Headers(options.headers).get("authorization"), "Bearer team-key");
    const service = url.searchParams.get("service")!;
    listed.push(service);
    return lists[service]();
  });
  const list = (...ids: string[]) => () => Response.json({ success: true, data: ids.map(id => ({ id, inputSchema: schema })) });
  const hit = (actionId: string, extra = {}) => ({ actionId, service: actionId.split(".")[0], description: "Does it.", ...extra });
  const env = { NODE_ENV: "test" as const, OOMOL_PERSONAL_API_KEY: "team-key", OOMOL_CONNECTOR_BASE_URL: "https://connector.example.test" };
  const tools = integrationTools(env, context(me).session, { entries: connectorTools(env, context(me).session)! })!;
  const search = async (...actions: Record<string, unknown>[]) => {
    hits = actions;
    const result = await tools.integration_search.execute({ query: "page" }, context(me));
    assert.ok("actions" in result);
    assert.deepEqual(result.actions.map(action => action.actionId), actions.map(action => action.actionId));
    return { result, hints: result.actions.map(action => Object.fromEntries(["required", "other", "tip"].flatMap(key => action[key] ? [[key, action[key]]] : []))) };
  };

  await t.test("arguments come from the service's action list, read once, and a tip only from its own action", async () => {
    lists.posthog = list(tipped, "posthog.list_insights");
    lists.wiki = list("wiki.edit");
    for (let i = 0; i < 2; i++) {
      const { hints } = await search(hit(tipped), hit("posthog.list_insights"), hit("posthog.new_action"), hit("wiki.edit"));
      assert.deepEqual(hints, [{ required, other, tip }, { required, other }, {}, { required, other }]);
    }
    assert.deepEqual(listed.splice(0).sort(), ["posthog", "wiki"]);
  });

  await t.test("a schema in the search result is used and never shown", async () => {
    const { result, hints } = await search(
      hit("inline.edit", { inputSchema: schema, outputSchema: schema }), hit("inline.list", { inputSchema: { type: "object" } }),
      hit("inline.find", { inputSchema: { type: "object", properties: { query: { type: "string" } } } }),
    );
    assert.deepEqual(hints, [{ required, other }, {}, { other: "query" }]);
    assert.doesNotMatch(JSON.stringify(result), /Schema/);
    assert.deepEqual(listed, []);
  });

  await t.test("of alternative input forms, only what all of them require is required", async () => {
    const form = (type: string) => ({ type: "object", required: ["pageId", "type", type], properties: { pageId: { type: "string" }, type: { type: "string", const: type }, [type]: { type: "object" } } });
    const { hints } = await search(
      hit("forms.edit", { inputSchema: { oneOf: [form("insert_content"), form("replace_content")] } }),
      hit("forms.move", { inputSchema: { ...schema, required: ["pageId"], anyOf: [{ required: ["title", "rows"] }, { required: ["title", "size"] }] } }),
      hit("forms.find", { inputSchema: { ...schema, required: undefined, anyOf: [{ required: ["pageId"] }, { required: ["title"] }] } }),
      hit("forms.join", { inputSchema: { properties: { pageId: { type: "string" }, icon: { type: "object" } }, allOf: [{ required: ["pageId"] }, { required: ["size"], properties: { size: { type: "integer" } } }] } }),
    );
    assert.deepEqual(hints, [
      { required: "pageId: string, type: string", other: "insert_content, replace_content" },
      { required: "pageId: string, title: string", other: "icon, properties, rows, size, loose, cover" },
      { other: "pageId, icon, properties, rows, size, title, loose, cover" },
      { required: "pageId: string, size: integer", other: "icon" },
    ]);
  });

  await t.test("a failed or slow list leaves out only its own arguments", async () => {
    lists.failing = () => Response.json({ success: false, errorCode: "provider_error" }, { status: 502 });
    lists.malformed = () => Response.json({ success: true });
    let answer: (response: Response) => void = () => {};
    lists.slow = () => new Promise(resolve => { answer = resolve; });
    lists.quick = list("quick.edit");
    const actions = [hit("failing.edit"), hit("malformed.edit"), hit("slow.edit"), hit("quick.edit")];
    const started = Date.now();
    assert.deepEqual((await search(...actions)).hints, [{}, {}, {}, { required, other }]);
    assert.ok(Date.now() - started < 5_000);
    answer(list("slow.edit")());
    assert.deepEqual((await search(...actions)).hints, [{}, {}, { required, other }, { required, other }]);
    assert.deepEqual(listed.splice(0).sort(), ["failing", "malformed", "quick", "slow"]);
  });

  await t.test("near the inline limit other names go first, then the tip, then the required arguments, never a hit", async () => {
    const size = (hint: object) => JSON.stringify(hint).length - 1;
    const sized = async (left: number) => {
      const plain = { accounts: [], actions: [{ ...hit(tipped, { description: "" }), connected: false, accounts: [], source: "oomol" }], unavailable: [] };
      const { result, hints } = await search(hit(tipped, { description: "x".repeat(SEARCH_INLINE_RESULT_CHARS - JSON.stringify(plain).length - left) }));
      if (left >= 0) assert.match(JSON.stringify(await tools.integration_search.toModelOutput!(result as never)), /"actions":\[/, "the model sees every hit");
      return Object.keys(hints[0]);
    };
    const all = size({ required }) + size({ other }) + size({ tip });
    assert.deepEqual(await sized(all), ["required", "other", "tip"]);
    assert.deepEqual(await sized(all - 1), ["required", "tip"]);
    assert.deepEqual(await sized(all - size({ other }) - 1), ["required"]);
    assert.deepEqual(await sized(size({ required }) - 1), []);
    assert.deepEqual(await sized(-1), []);
  });

  await t.test("only hints of connected apps are dropped", () => {
    const own = { source: "mcp", actionId: "mcp:a:b", required: "x".repeat(SEARCH_INLINE_RESULT_CHARS), other: "kept", tip: "kept" };
    const app = { source: "oomol", actionId: tipped };
    assert.deepEqual(fitHints({ accounts: [], actions: [own, { ...app, required, other, tip }] }), { accounts: [], actions: [own, app] });
  });

  await t.test("reading an action shows its tip, also when the schema is saved to a file", async () => {
    const read = async (action: Record<string, unknown>) => {
      hits = [action];
      const result = await tools.integration_describe.execute({ actionIds: [String(action.actionId)] }, context(me));
      return JSON.stringify(await tools.integration_describe.toModelOutput!(result as never));
    };
    const shown = JSON.stringify(tip);
    assert.ok((await read(hit(tipped, { inputSchema: schema }))).includes(shown));
    const large = await read(hit(tipped, { inputSchema: { ...schema, description: "x".repeat(9_000) } }));
    assert.ok(large.includes(shown) && large.includes('"truncated":true'));
    assert.doesNotMatch(await read(hit("wiki.edit", { inputSchema: schema })), /"tips?"/);
  });
});

test("withdrawal clears the right native approval pin on either tool surface", async t => {
  const queries = t.mock.method(db, "execute");
  const organizationId = randomUUID(), userId = randomUUID();
  const ctx = context({ organizationId, userId, memberId: randomUUID() });
  for (const [prefix, native, name, input] of [
    ["ads-execute-target", "ads_execute", "integration_execute", { actionId: "ads:createCampaign", targetId: "adc_A" }],
    ["ads-disconnect-target", "ads_disconnect", "integration_connect", { action: "disconnect", source: "ads", targetId: "adc_A" }],
    ["social-execute-target", "social_execute", "integration_execute", { actionId: "social:createPost" }],
    ["social-disconnect-target", "social_disconnect", "integration_connect", { action: "disconnect", source: "social", targetId: "acc_A" }],
    ["connector-batch-target", "connector_execute_batch", "integration_execute", {
      service: "gmail", scope: "team", items: [1, 2].map(() => ({ actionId: "gmail.send_email", input: {} })),
    }],
    ["connector-permissions-target", "connector_update_tool_permissions", "integration_manage", { action: "update_permissions", service: "gmail" }],
    ["service-permissions-target", null, "integration_manage", { action: "update_permissions", source: "ads", targetId: "adc_A" }],
  ] as const) for (const tool of [native, name]) {
    if (!tool) continue;
    const callId = randomUUID(), key = JSON.stringify([ctx.session.id, callId]);
    await rememberConnectorTarget(prefix, organizationId, userId, key, "plan");
    const view = foldEvents(emptySessionView(), [
      { type: "turn.started", data: { turnId: "turn", follows: null, cause: { deliveryId: "d" } } },
      { type: "call.requested", data: { callId, owner: { turnId: "turn" }, capability: { kind: "tool", name: tool }, input } },
    ].map((event, line) => ({ ...event, meta: { position: { line, index: 0 }, at: new Date(line * 1000).toISOString(), endOfLine: true } })) as never);
    const settle = batchApproval.events!["call.settled"] as unknown as (event: unknown, ctx: unknown) => Promise<void>;
    const peer = randomUUID();
    await rememberConnectorTarget(prefix, organizationId, peer, key, "other");
    queries.mock.resetCalls();
    await settle({ type: "call.settled", data: { callId, outcome: "completed" } }, { ...ctx, view });
    assert.equal(queries.mock.callCount(), 0);
    await settle({ type: "call.settled", data: { callId, outcome: "cancelled" } }, { ...ctx, view });
    assert.equal(queries.mock.callCount(), 1);
    assert.equal(await consumeConnectorTarget(prefix, organizationId, peer, key), "other");
    assert.equal(await consumeConnectorTarget(prefix, organizationId, userId, key), null, tool);
  }
});

test("connector_manage_account binds one rename confirmation to the requester and the whole plan", async t => {
  const organizationId = randomUUID();
  await db.insert(tables.organization).values({ id: organizationId, name: "Rename", slug: organizationId });
  const owner = await member(organizationId), admin = await member(organizationId);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, admin.memberId));
  t.mock.method(OomolTeamClient.prototype, "getService", async () => ({ displayName: "Gmail" }));
  const tool = connectorTools({ NODE_ENV: "test", OOMOL_PERSONAL_API_KEY: "fixture" })!.connector_manage_account!;
  assert.equal(tool.availableInSubagents, false);
  const policy = tool.approval!;
  assert.ok("request" in policy && typeof policy.request === "function" && policy.prompt && policy.response);
  const { request, prompt, response } = policy;
  const personal = (account: string, newName: string) => ({ account, newName, scope: "personal" as const });
  const team = (account: string, newName: string) => ({ account, newName, scope: "team" as const });
  type Rename = ReturnType<typeof personal | typeof team>;
  function card(renames: Rename[], ctx = context(owner), service = "gmail") {
    const toolInput = { action: "rename" as const, service, renames, language: "en" as const };
    const callId = randomUUID(), principal = ctx.session.auth.current!;
    const approved = { ...ctx, callId, approval: { responder: principal } } as ToolContext;
    return {
      request: () => request({ ...ctx, callId, toolInput } as never),
      prompt: () => prompt({ callId, input: toolInput } as never),
      answer: (responder = principal, decision = "approve") => response({
        session: ctx.session, request: { principal, callId, toolInput }, response: { principal: responder, decision },
      } as never),
      execute: async (changes = renames) => tool.execute({ ...toolInput, renames: changes }, approved),
      unapproved: async () => tool.execute(toolInput, { ...ctx, callId }),
    };
  }
  async function approve(review: ReturnType<typeof card>) {
    assert.equal(await review.request(), "user-approval");
    assert.equal((await review.answer()).status, "allowed");
  }
  async function add(accountLabel: string, who: typeof owner, isTeam = false, status = "active") {
    const id = randomUUID();
    await db.insert(tables.connection).values({
      id, organizationId, provider: "gmail", accountLabel, status, connectedByUserId: who.userId,
      ownerMemberId: isTeam ? null : who.memberId, remoteUserId: isTeam ? organizationId : who.memberId,
      connectedAccountId: randomUUID(), providerConfigId: "config", remoteProjectId: "project",
    });
    return id;
  }
  const label = async (id: string) => (await db.query.connection.findFirst({ where: { id } }))?.accountLabel;
  const mine = await add("My inbox", owner);
  const other = await add("Private", admin);
  const borrowed = await add("Borrowed", admin);
  await db.insert(tables.connectionMemberAccess).values({ connectionId: borrowed, organizationId, memberId: owner.memberId });
  const first = await add("First", owner, true);
  const second = await add("Second", admin, true, "expired");
  const third = await add("Third", admin, true);

  await t.test("only the requester can approve, and the normalized personal name is committed once", async () => {
    const review = card([personal("My inbox", "  Order   Desk ")]);
    await assert.rejects(review.unapproved, /fresh approval/);
    assert.equal(await review.request(), "user-approval");
    assert.equal(review.prompt(), "Rename Gmail account?\n• My inbox (personal) → Order Desk");
    assert.equal((await review.answer(context(admin).session.auth.current!)).status, "rejected");
    assert.equal(await label(mine), "My inbox");
    assert.equal((await review.answer()).status, "allowed");
    assert.deepEqual(await review.execute(), {
      ok: true, service: "gmail", serviceName: "Gmail", renamed: [{ from: "My inbox", to: "Order Desk", scope: "personal" }],
    });
    assert.equal(await label(mine), "Order Desk");
    await assert.rejects(review.execute, /fresh approval/);
  });

  await t.test("rejects missing or denied consent and changes to the approved name or grant", async () => {
    const input = [personal("Order Desk", "Orders")];
    const missing = card(input);
    assert.equal(await missing.request(), "user-approval");
    await assert.rejects(missing.execute, /approval/);
    const denied = card(input);
    assert.equal(await denied.request(), "user-approval");
    await denied.answer(undefined, "deny");
    await assert.rejects(denied.execute, /approval/);
    const changed = card(input);
    await approve(changed);
    await assert.rejects(changed.execute([personal("Order Desk", "Other")]), /changed/);
    const stale = card(input);
    await approve(stale);
    await db.update(tables.connection).set({ connectedAccountId: randomUUID() }).where(eq(tables.connection.id, mine));
    assert.equal(await stale.request(), "user-approval");
    await assert.rejects(stale.execute, /changed/);
    assert.equal(await label(mine), "Order Desk");
  });

  await t.test("checks names, duplicates, service-wide conflicts and ownership before review", async () => {
    for (const [entries, reason] of [
      [[], /Invalid/], [Array(21).fill(team("First", "Next")), /Invalid/],
      [[team("First", " ")], /1–40/], [[team("First", "x".repeat(41))], /40/],
      [[team("First", " First ")], /unchanged/], [[team("First", "Private")], /taken/],
      [[team("First", "One"), team("First", "Two")], /only once/],
      [[team("First", "New  name"), personal("Order Desk", "New name")], /distinct/],
      [[team("Second", "Other")], /Only a team admin/],
      [[personal("Private", "Other")], /personal.*Private/], [[personal("Borrowed", "Other")], /personal.*Borrowed/],
      [[personal("First", "One")], /personal.*First/],
    ] as const) {
      const result = record(await card([...entries]).request());
      assert.equal(result?.type, "denied");
      assert.match(String(result.reason), reason);
    }
    assert.equal(record(await card([team("First", "Valid")], context(owner), "bad/service").request())?.type, "denied");
    assert.equal(record(await card([personal("Order Desk", "Valid")], context(admin)).request())?.type, "denied");
    assert.equal(await label(other), "Private");
    const ownTeam = card([team("First", "Support")]);
    await approve(ownTeam);
    await ownTeam.execute();
    assert.equal(await label(first), "Support");
  });

  await t.test("rechecks the whole batch after a label change and loss of admin rights", async () => {
    const entries = [team("Support", "One"), team("Second", "Two")];
    const stale = card(entries, context(admin));
    await approve(stale);
    await db.update(tables.connection).set({ accountLabel: "Changed" }).where(eq(tables.connection.id, second));
    await assert.rejects(stale.execute, /Second/);
    assert.equal(await label(first), "Support");
    await db.update(tables.connection).set({ accountLabel: "Second" }).where(eq(tables.connection.id, second));
    const demoted = card(entries, context(admin));
    await approve(demoted);
    await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, admin.memberId));
    await assert.rejects(demoted.execute, /access changed/);
    await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, admin.memberId));
    assert.equal(await label(second), "Second");
  });

  await t.test("one admin card handles a swap, an expired account and a third rename", async t => {
    const events = captureProductEvents(t);
    const review = card([team("Support", "Second"), team("Second", "Support"), team("Third", "Orders")], context(admin));
    await approve(review);
    assert.equal(review.prompt(), "Rename 3 Gmail accounts?\n• Support (team) → Second\n• Second (team) → Support\n• Third (team) → Orders");
    const result = await review.execute();
    assert.ok("renamed" in result && result.renamed?.length === 3);
    assert.deepEqual(await Promise.all([first, second, third].map(label)), ["Second", "Support", "Orders"]);
    assert.equal((await db.query.connection.findFirst({ where: { id: second } }))?.status, "expired");
    const sent = await events.next();
    assert.deepEqual([sent.event, sent.distinct_id, sent.properties.org_id, sent.properties.batch_size],
      ["waka_connector_accounts_renamed", admin.userId, organizationId, 3]);
    assert.doesNotMatch(JSON.stringify(sent), /Support|Orders|Second|gmail/);
    await assert.rejects(review.execute, /approval/);
    await events.none();
  });

  await t.test("competing approved chains cannot overwrite each other or leave partial names", async () => {
    const ids = await Promise.all(["East", "West", "North", "South"].map(name => add(name, owner, true)));
    const a = card([team("East", "West"), team("West", "Sales")]);
    const b = card([team("North", "South"), team("South", "Sales")]);
    await Promise.all([approve(a), approve(b)]);
    const results = await Promise.allSettled([a.execute(), b.execute()]);
    assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
    assert.deepEqual(await Promise.all(ids.map(label)), results[0].status === "fulfilled"
      ? ["West", "Sales", "North", "South"] : ["East", "West", "South", "Sales"]);
  });

  await t.test("Slack rechecks room access and excludes shared personal accounts", async t => {
    await db.update(tables.user).set({ emailVerified: true }).where(eq(tables.user.id, owner.userId));
    const { attrs, room } = await slackRoomFixture(t, organizationId, { USENDER: owner.userId + "@example.test" });
    const current = memberAuth("waka-slack", { ...owner, orgId: organizationId }, attrs("CROOM:123.456"));
    const base = context(owner);
    const ctx = { ...base, session: { ...base.session, auth: { current, initiator: current } } };
    const own = [personal("Order Desk", "New")];
    assert.equal(record(await card(own, ctx).request())?.type, "denied");
    const review = card([team("Second", "New")], ctx);
    await approve(review);
    await db.update(tables.slackConnection).set({ allowTeamAccountsInChannels: false })
      .where(eq(tables.slackConnection.organizationId, organizationId));
    assert.equal(record(await card(own, ctx).request())?.type, "denied");
    await db.insert(tables.connectionMemberAccess).values({ organizationId, connectionId: mine, memberId: admin.memberId });
    assert.equal(record(await card(own, ctx).request())?.type, "denied");
    for (const state of ["external", "unavailable"] as const) {
      room[state] = true;
      assert.equal(record(await card(own, ctx).request())?.type, "denied");
      room[state] = false;
    }
    assert.equal(await label(first), "Second");
  });
});

test("the catalog and invitation arguments gate outgoing calls before any provider request", async (t) => {
  let entry: Record<string, unknown> = {};
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    requests.push(String(url));
    assert.ok(String(url).endsWith("/mcp"));
    const rpc = JSON.parse(String(options.body));
    assert.equal(rpc.params.name, "connector_get_action");
    return Response.json({ jsonrpc: "2.0", id: rpc.id, result: { structuredContent: { action: entry } } });
  });
  const tool = connectorTools({ NODE_ENV: "test", OOMOL_PERSONAL_API_KEY: "fixture" })!.connector_execute_action;
  const policy = tool.approval;
  assert.ok(policy && "request" in policy && typeof policy.request === "function");
  const request = policy.request;
  const organizationId = randomUUID();
  await db.insert(tables.organization).values({ id: organizationId, name: "Catalog", slug: organizationId });
  const owner = await member(organizationId);
  const ctx = context(owner);
  t.after(async () => {
    await db.delete(tables.organization).where(eq(tables.organization.id, organizationId));
    await db.delete(tables.user).where(eq(tables.user.id, owner.userId));
  });
  const scheduled = { ...ctx, session: { auth: { current: whatsappAuth({ orgId: "org", userId: null, memberId: null },
    { scheduledOccurrenceId: "occ" }) } } } as unknown as ToolContext;
  const decide = (toolInput: object, session = ctx.session) => {
    return request({ ...ctx, session, callId: randomUUID(), toolInput } as never);
  };
  const cases: [string, boolean, Record<string, unknown>?, Record<string, unknown>?][] = [
    ["gmail.send_email", true], ["outlook.sendMail", true], ["gmail.users.drafts.send", true],
    ["mailchimp.send_campaign", true], ["calendar.create_meeting", true, {}, { data: { participants: ["guest"] } }],
    ["gmail.replyToEmail", true], ["outlook.forward_message", true], ["slack.chat.postMessage", true],
    ["GMAIL_SEND_EMAIL", true], ["teams.send_channel_message", true], ["slack.chat.postEphemeral", true],
    ["linkedin.create_post", true], ["github.create_issue_comment", true], ["x.create_tweet", true],
    ["workspace.invite_user", true], ["drive.share_file", true], ["drive.permissions.create", true],
    ["payments.request_payment", true], ["portal.action_1", true, { name: "Publish article" }],
    ["portal.action_2", true, { description: "Sends an email to the selected customer." }],
    ["calendar.create_event", true, {}, { body: { attendees: [{ email: "a@example.test" }] } }],
    ["calendar.events.patch", true, {}, { sendUpdates: "all" }],
    ["calendar.create_event", false, {}, { attendees: [], sendUpdates: "none" }],
    ["gmail.create_draft", false, { description: "Create a draft to send later." }],
    ["crm.update_field", false, {}, { to: "a@example.test" }], ["docs.create_document", false],
    ["gmail.get_message", false, { operationType: "read" }], ["mail.list_posts", false],
    ["shop.delete_store", true, { operationType: "destructive" }],
  ];
  for (const provider of new Set(cases.map(([id]) => id.split(/[._]/)[0].toLowerCase()))) {
    await db.insert(tables.connection).values({
      organizationId, ownerMemberId: owner.memberId, remoteUserId: owner.memberId, provider,
      providerConfigId: randomUUID(), remoteProjectId: "project", connectedAccountId: randomUUID(),
      accountLabel: "Source", status: "active",
    });
  }
  for (const [actionId, required, metadata, input] of cases) {
    entry = { actionId, service: actionId.split(/[._]/)[0].toLowerCase(), operationType: "write", ...metadata };
    assert.equal(await decide({ actionId, input }), required ? "user-approval" : "not-applicable", actionId);
  }
  entry = { service: "gmail", operationType: "write", actionId: "gmail.send_email" };
  const send = { actionId: "gmail.send_email" };
  await assert.rejects(async () => tool.execute(send, ctx), /requires approval/);
  // Account policy lookup requires a verified task recipient even for a default Ask action.
  const reason = "This scheduled run has no verified recipient.";
  assert.deepEqual(await decide(send, scheduled.session), { type: "denied", reason });
  await assert.rejects(async () => tool.execute(send, scheduled), { message: reason });
  assert.equal(requests.length, cases.length + 3);

  entry = { service: "gmail", operationType: "write", actionId: "gmail.users.messages.send" };
  for (const input of [{ raw: "encoded-message" }, { message: { headers: { Bcc: "copy@example.test" } } }]) {
    const call = { actionId: "gmail.users.messages.send", input, language: "en" as const };
    const denial = record(await decide(call));
    assert.equal(denial?.type, "denied");
    assert.match(String(denial.reason), /explicit destinations and content/);
    await assert.rejects(async () => tool.execute(call, ctx), /requires approval/);
  }
});

test("connector calls see team and own accounts and only send server-selected selectors to OOMOL", async (t) => {
  const orgs = await Promise.all(["left", "right"].map(async (name) => {
    const id = randomUUID();
    return db.insert(tables.organization).values({ id, name, slug: id }).returning().then(([row]) => requireRow(row));
  }));
  const me = await member(orgs[0].id);
  const colleague = await member(orgs[0].id);
  const outsider = await member(orgs[1].id);
  for (const [label, owner, personal] of [
    ["Team", me, false], ["Mine", me, true], ["Colleague", colleague, true], ["Other workspace", outsider, false],
  ] as const) {
    await db.insert(tables.connection).values({
        organizationId: owner.organizationId,
        ownerMemberId: personal ? owner.memberId : null,
        remoteUserId: personal ? owner.memberId : owner.organizationId,
        provider: "github",
        providerConfigId: "pc_github",
        remoteProjectId: "project",
        connectedAccountId: `ca_${label}`,
        accountLabel: label,
        status: "active",
      });
  }
  const action = { service: "github", actionId: "github.get_current_user", operationType: "read", description: "" };
  const selectors: unknown[] = [];
  function mockPermissions(t: TestContext) {
    const config = { id: "pc_github", service: "github", authType: "oauth2", slug: "default", oauthSource: "system" };
    t.mock.method(OomolProjectClient.prototype, "listProviderConfigs", async () => [config]);
    const options = [
      { id: "repo", defaultSelected: true, requires: ["read:user"] }, { id: "read:user" },
      { id: "user:email", required: true }, { id: "workflow", label: "GitHub Actions workflows" },
    ];
    const detail = t.mock.method(OomolTeamClient.prototype, "getService", async (service: string) => ({
      service, oauthClientConfig: { authorizationOptions: options },
    }));
    return { config, options, detail };
  }
  let badCatalog = false;
  let failureResponse: { status: number; body: Record<string, unknown> } | undefined;
  let rejectTarget: string | undefined;
  let rejection = "invalid_input";
  let unknownAction: { id: string; code: string } | undefined;
  let providerOutput: unknown = "provider result";
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    const payload = JSON.parse(String(options.body));
    if (String(url).endsWith("/mcp")) {
      const { name, arguments: args } = payload.params;
      if (unknownAction && args.actionId === unknownAction.id) {
        return Response.json({ jsonrpc: "2.0", id: payload.id, result: { isError: true, structuredContent: { errorCode: unknownAction.code, message: "unknown action" } } });
      }
      const structuredContent = name === "connector_get_action" ? { action } : badCatalog ? {} : { actions: [action] };
      return Response.json({ jsonrpc: "2.0", id: payload.id, result: { structuredContent } });
    }
    selectors.push(payload);
    if (!rejectTarget || (payload.input.to ?? payload.input.path) === rejectTarget) {
      if (failureResponse) return Response.json({ success: false, ...failureResponse.body }, { status: failureResponse.status });
      if (rejectTarget) return Response.json({ errorCode: rejection, message: "Rejected" }, { status: 422 });
    }
    return Response.json({ data: { output: providerOutput } });
  });
  const tools = connectorTools({
    NODE_ENV: "test",
    OOMOL_PERSONAL_API_KEY: "team-key",
    OOMOL_PROJECT_API_KEY: "project-key",
    OOMOL_PROJECT_ID: "project",
    OOMOL_CONNECTOR_BASE_URL: "https://connector.example.test",
  }, context(me).session)!;
  const search = await tools.connector_search_actions.execute({ q: "search" }, context(me));
  assert.ok("actions" in search);
  assert.deepEqual(search.actions[0].accounts.map(({ name }) => name).sort(), ["Mine", "Team"]);
  for (const account of ["Colleague", "Other workspace"]) {
    await assert.rejects(async () => tools.connector_execute_action.execute({ actionId: action.actionId, account }, context(me)), /Select a connected account/);
  }
  const input = { actionId: action.actionId, scope: "personal" as const };
  const execute = tools.connector_execute_action;
  const small = await execute.execute(input, context(me));
  assert.ok("result" in small);
  assert.deepEqual(selectors, [{ providerConfigId: "pc_github", userId: me.memberId, connectedAccountId: "ca_Mine", input: {} }]);
  await t.test("a draft executes directly and a send executes only with approval", async () => {
    const read = { ...action };
    try {
      Object.assign(action, { actionId: "github.create_draft", operationType: "write" });
      assert.ok("result" in await execute.execute({ ...input, actionId: action.actionId }, context(me)));
      action.actionId = "github.create_issue_comment";
      await assert.rejects(async () => execute.execute({ ...input, actionId: action.actionId }, context(me)), /requires approval/);
      const ctx = context(me);
      const approved = { ...ctx, approval: { responder: { ...ctx.session.auth.current!, getToken: ctx.getToken } } };
      const policy = execute.approval!;
      assert.ok("request" in policy && typeof policy.request === "function" && policy.prompt && policy.response);
      const request = policy.request, respond = policy.response;
      const toolInput = { ...input, actionId: action.actionId };
      const principal = ctx.session.auth.current!;
      const ask = (callId: string) => request({ ...ctx, toolInput, callId } as never);
      const confirm = (callId: string) => respond({ session: ctx.session, request: { principal, callId, toolInput },
        response: { principal, decision: "approve" } } as never);
      assert.equal(record(await request({ ...ctx, toolInput: { actionId: action.actionId } } as never))?.type, "denied");
      const unconnected = context(await member(orgs[0].id));
      assert.equal(await request({ ...unconnected, toolInput } as never), "not-applicable");
      await assert.rejects(async () => execute.execute(toolInput, unconnected), error => isConnectionAuthorizationRequiredError(error));
      const stale = randomUUID();
      assert.equal(await ask(stale), "user-approval");
      assert.match(policy.prompt({ input: toolInput, callId: stale, toolName: "connector_execute_action" }), /Mine .*personal/);
      const mine = await db.query.connection.findFirst({ where: { organizationId: me.organizationId, accountLabel: "Mine" } }).then(requireRow);
      await db.update(tables.connection).set({ connectedAccountId: randomUUID() }).where(eq(tables.connection.id, mine.id));
      try {
        await confirm(stale);
        await ask(stale);
        await assert.rejects(async () => execute.execute(toolInput, { ...approved, callId: stale }), /fresh approval/);
      } finally {
        await db.update(tables.connection).set({ connectedAccountId: mine.connectedAccountId }).where(eq(tables.connection.id, mine.id));
      }
      assert.equal(await ask(ctx.callId), "user-approval");
      await confirm(ctx.callId);
      assert.ok("result" in await execute.execute(toolInput, approved));
      await assert.rejects(async () => execute.execute(toolInput, approved), /fresh approval/);
      assert.equal(selectors.length, 3);
    } finally {
      Object.assign(action, read);
    }
  });
  const unified = integrationTools(process.env, context(me).session, { entries: tools })!;
  await t.test("unified discovery, personal scope and askFirst use the same account resolver", async () => {
    const ctx = context(me);
    const found = await unified.integration_search.execute({ query: "search" }, ctx);
    assert.ok("accounts" in found);
    assert.deepEqual(found.accounts.map(a => a.label).sort(), ["Mine", "Team"]);
    const partial = integrationTools(process.env, ctx.session, { entries: { ...tools, ads_search_operations: {} } })!;
    const available = await partial.integration_search.execute({ query: "search" }, ctx);
    assert.ok("unavailable" in available);
    assert.deepEqual(available.unavailable, ["ads"]);
    assert.deepEqual(available.accounts, found.accounts);
    await assert.rejects(async () => partial.integration_search.execute({ source: "ads", query: "search" }, ctx), /not configured/);
    const info = await unified.integration_describe.execute({ actionIds: [action.actionId], scope: "personal" }, ctx);
    assert.ok("actions" in info);
    assert.equal((info.actions[0].permissions as unknown[]).length, 1);
    const request = unified.integration_execute.approval!;
    assert.ok("request" in request);
    assert.equal(await request.request({ ...ctx, toolInput: { ...input, askFirst: true } } as never), "user-approval");
    assert.ok("result" in await unified.integration_execute.execute(input, context(me)));
    await assert.rejects(async () => unified.integration_execute.execute({ ...input, account: "Colleague" }, context(me)), /Select a connected account/);
  });
  await t.test("an action ID the catalog does not have is named, and an outage still fails the call", async () => {
    const ctx = context(me);
    const describe = (...actionIds: string[]) => unified.integration_describe.execute({ actionIds, scope: "personal" }, ctx);
    unknownAction = { id: "github.get_me", code: "invalid_input" };
    try {
      const some = await describe(unknownAction.id, action.actionId);
      assert.ok("actions" in some);
      assert.deepEqual(some.actions.map(({ actionId }) => actionId), [action.actionId]);
      assert.deepEqual(some.unknownActionIds, [unknownAction.id]);
      const shown = JSON.stringify(await unified.integration_describe.toModelOutput!(some as never));
      assert.match(shown, /unknownActionIds[^]*integration_search/);
      assert.doesNotMatch(shown, /could not be checked/);
      const none = await describe(unknownAction.id);
      assert.ok("actions" in none);
      assert.deepEqual([none.actions, none.unknownActionIds], [[], [unknownAction.id]]);
      await assert.rejects(async () => execute.execute({ actionId: unknownAction!.id, scope: "personal" }, ctx), /No connector action has this ID[^]*github\.get_me/);
      unknownAction.code = "provider_error";
      await assert.rejects(async () => describe("github.get_me", action.actionId), /Connector call failed[^]*could not be checked/);
    } finally {
      unknownAction = undefined;
    }
    const found = await describe(action.actionId);
    assert.ok("actions" in found && !("unknownActionIds" in found));
  });
  await t.test("direct batches resolve only accounts in the requested scope", async t => {
    const saved = { ...action };
    Object.assign(action, { actionId: "github.send_email", operationType: "write" });
    t.after(() => Object.assign(action, saved));
    const items = [1, 2].map(i => ({ actionId: action.actionId, input: { to: `buyer${i}@example.test`, text: "Quote" } }));
    const review = (scope?: string, account?: string) =>
      approvalCard(unified.integration_execute, { service: "github", items, scope, account }, context(me));
    const before = selectors.length;
    for (const [scope, label] of [["personal", "Mine"], ["team", "Team"]] as const) {
      await t.test(`one ${scope} account still needs approval and appears on the card`, async () => {
        const card = review(scope);
        assert.equal(await card.request(), "user-approval");
        assert.ok(card.prompt().includes(`from the ${label} mailbox`));
        await assert.rejects(card.unapproved, /requires approval/);
      });
    }
    await review().denial();
    assert.match(await review("personal", "Team").denial(), /Select an active account/);
    const mine = await db.query.connection.findFirst({ where: { organizationId: me.organizationId, accountLabel: "Mine" } }).then(requireRow);
    await db.update(tables.connection).set({ status: "expired" }).where(eq(tables.connection.id, mine.id));
    try {
      assert.match(await review("personal").denial(), /Select an active account/);
    } finally {
      await db.update(tables.connection).set({ status: "active" }).where(eq(tables.connection.id, mine.id));
    }
    const id = randomUUID();
    await db.insert(tables.connection).values({ ...mine, id, accountLabel: "Second", connectedAccountId: "ca_second" });
    try {
      const reason = await review("personal").denial();
      assert.match(reason, /^Choose an account: /);
      assert.deepEqual(JSON.parse(reason.slice("Choose an account: ".length)).map((a: { name: string }) => a.name).sort(), ["Mine", "Second"]);
    } finally {
      await db.delete(tables.connection).where(eq(tables.connection.id, id));
    }
    assert.equal(selectors.length, before);
  });
  for (const surface of ["legacy", "unified"]) await t.test(surface + " batch approval pins all six entries and the actual account", async (t) => {
    const saved = { ...action };
    Object.assign(action, { actionId: "github.send_email", operationType: "write" });
    t.after(() => Object.assign(action, saved));
    const batch = surface === "legacy" ? tools.connector_execute_batch
      : unified.integration_execute as unknown as typeof tools.connector_execute_batch;
    const policy = batch.approval!;
    assert.ok("request" in policy && typeof policy.request === "function" && policy.response && policy.prompt);
    const request = policy.request;
    const respond = policy.response;
    const ctx = context(me);
    const principal = ctx.session.auth.current!;
    const approved = { ...ctx, approval: { responder: { ...principal, getToken: ctx.getToken } } };
    const items = Array.from({ length: 6 }, (_, i) => ({
      actionId: action.actionId, input: { to: `quotes${i}@example.test`, text: `Quote ${i}: ` + "a".repeat(180) },
    }));
    const input = { service: "github", scope: "personal" as const, account: "Mine", items };
    const ask = (id: string, toolInput = input) => request({ ...ctx, callId: id, toolInput } as never);
    const answer = (id: string, decision: "approve" | "deny", toolInput = input) =>
      respond({ session: ctx.session, request: { interactionId: id, callId: id, principal, toolInput }, response: { principal: { ...principal, attributes: { ...principal.attributes, batchInteraction: id, batchSelection: "ALL" } }, decision } } as never);
    const run = (id: string, data = input) => batch.execute(data, { ...approved, callId: id });
    const start = selectors.length;
    assert.equal(await ask("six"), "user-approval");
    const card = policy.prompt({ input, callId: "six", toolName: "connector_execute_batch" });
    assert.match(card, /Send 6 emails from the Mine mailbox/);
    if (surface === "unified") assert.equal(await ask("review-first", { ...input, askFirst: true } as typeof input), "user-approval");
    for (const [index, item] of items.entries()) {
      assert.ok(card.includes(item.input.to));
      assert.ok(card.includes("Quote " + index));
    }
    assert.ok(items.every(item => card.includes(item.input.text)), "Web keeps each complete message");
    assert.equal(selectors.length, start);
    await assert.rejects(async () => batch.execute(input, ctx), /requires approval/);
    assert.deepEqual(await answer("six", "approve"), { status: "allowed" });
    assert.equal(await ask("six"), "user-approval"); // Eve rechecks policy on resume.
    const concurrent = await Promise.allSettled([run("six"), run("six")]);
    assert.equal(concurrent.filter(r => r.status === "fulfilled").length, 1);
    assert.deepEqual(selectors.slice(start).map(row => record(row)?.input), items.map(item => item.input));
    await ask("six");
    await assert.rejects(async () => run("six"), /new approval/);
    assert.equal(selectors.length, start + 6);

    await t.test("one review writes selected repository files in order, even across a failure", async t => {
      const before = selectors.length;
      const actionId = "github.create_or_update_file";
      const files = { ...input, items: Array.from({ length: 8 }, (_, i) => ({ actionId, input: {
        owner: "acme", repo: "website", branch: "main", path: i + ".html", message: "Add pages", content: "Page " + i,
      } })) };
      const original = { ...action };
      Object.assign(action, { actionId, operationType: "destructive" });
      mockPermissions(t);
      files.items[2].input.path = "./.github/workflows/ci.yml";
      t.after(() => { Object.assign(action, original); rejectTarget = undefined; failureResponse = undefined; });
      const callId = "files";
      const review = () => request({ ...ctx, callId, toolInput: files } as never);
      assert.equal(await review(), "user-approval");
      assert.match(policy.prompt!({ input: files, callId, toolName: "connector_execute_batch" }), /^Write 8 files to acme\/website/);
      assert.equal(selectors.length, before);
      const approve = () => respond({ session: ctx.session, request: { interactionId: callId, callId, principal, toolInput: files },
        response: { decision: "approve", principal: { ...principal,
          attributes: { ...principal.attributes, batchInteraction: callId, batchSelection: "1,3,8" } } } } as never);
      assert.equal((await approve()).status, "allowed");
      rejectTarget = files.items[2].input.path;
      failureResponse = { status: 404, body: { errorCode: "not_found", message: "Not Found" } };
      const execute = () => batch.execute(files, { ...approved, callId });
      const result = await execute();
      assert.ok("results" in result);
      assert.deepEqual(result.results.map(r => r.status ?? (r.ok ? "written" : "failed")),
        ["written", "declined", "failed", "declined", "declined", "declined", "declined", "written"]);
      assert.equal(record(result.results[2])?.error, "not_found");
      assert.match(String(record(result.results[2])?.guidance), /workflow.*GitHub Actions workflows/);
      await assert.rejects(async () => execute(), /new approval/);
      assert.deepEqual(selectors.slice(before).map(row => record(row)?.input), [0, 2, 7].map(i => files.items[i].input));
      assert.equal(await review(), "user-approval");
      assert.equal((await approve()).status, "allowed");
      files.items[0].input.content = "Changed after review";
      await assert.rejects(async () => execute(), /new approval/);
      assert.equal(selectors.length, before + 3);
    });

    await t.test("only the member's exact selected positions are dispatched once", async () => {
      const before = selectors.length;
      await ask("subset");
      const selection = (indices: string, interaction = "sub") => respond({ session: ctx.session,
        request: { interactionId: "sub", callId: "subset", principal, toolInput: input },
        response: { decision: "approve", principal: { ...principal,
          attributes: { ...principal.attributes, batchInteraction: interaction, batchSelection: indices } } } } as never);
      assert.equal((await selection("ALL", "old")).status, "rejected");
      assert.equal((await selection("1,7")).status, "rejected");
      assert.equal((await selection("1,3,5")).status, "allowed");
      assert.equal((await selection("ALL")).status, "rejected");
      const count = (id: string, size: number) => approvedBatchCount(String(principal.attributes.orgId), principal.principalId, ctx.session.id, id, size);
      assert.equal(await count("subset", 6), 3);
      assert.equal(await count("subset", 4), undefined);
      assert.equal(await count("other", 6), undefined);
      const result = await run("subset");
      assert.equal(await count("subset", 6), undefined);
      assert.ok("results" in result);
      assert.deepEqual(result.results.map(item => item.status ?? "sent"), ["sent","declined","sent","declined","sent","declined"]);
      assert.deepEqual(selectors.slice(before).map(row => record(row)?.input), [items[0].input, items[2].input, items[4].input]);
      await assert.rejects(async () => run("subset"), /new approval/);
    });
    await t.test("denial, a changed text beyond the excerpt, and a new call cannot dispatch", async () => {
      const before = selectors.length;
      await ask("no");
      assert.deepEqual(await answer("no", "deny"), { status: "allowed" });
      await assert.rejects(async () => run("no"), /new approval/);
      await ask("edit");
      await answer("edit", "approve");
      const edited = structuredClone(input);
      edited.items[4].input.text += " changed after approval";
      await assert.rejects(async () => run("edit", edited), /new approval/);
      await assert.rejects(async () => run("fresh", edited), /new approval/);
      assert.equal(selectors.length, before);
      assert.equal(await ask("fresh", edited), "user-approval");
      await answer("fresh", "approve", edited);
      await run("fresh", edited);
      assert.deepEqual(selectors.slice(before).map(row => record(row)?.input), edited.items.map(item => item.input));
    });

    await t.test("messages with paragraphs dispatch exactly as written, and a moved paragraph break needs a new approval", async () => {
      const before = selectors.length;
      const letters = { ...input, items: [1, 2, 3].map(n => ({ actionId: action.actionId, input: { to: `letter${n}@example.test`,
        text: `Hi ${n},\r\n\r\n- Send 2 emails?\n1. <br>\n\n\n  Best,\nSam` } })) };
      assert.equal(await ask("letters", letters), "user-approval");
      const rows = batchRows(policy.prompt!({ input: letters, callId: "letters", toolName: "connector_execute_batch" }))?.rows;
      assert.deepEqual(rows?.map(row => row.split("<br>")[0]), letters.items.map(item => item.input.to));
      assert.ok(rows?.every(row => row.endsWith("<br>Best,<br>Sam")));
      await answer("letters", "approve", letters);
      const moved = structuredClone(letters);
      moved.items[1].input.text = moved.items[1].input.text.replace("Best,\nSam", "Best, Sam");
      await assert.rejects(async () => run("letters", moved), /new approval/);
      assert.equal(selectors.length, before);
      await ask("letters", letters);
      await answer("letters", "approve", letters);
      await run("letters", letters);
      assert.deepEqual(selectors.slice(before).map(row => record(row)?.input), letters.items.map(item => item.input));
    });

    await t.test("an invalid batch item identifies its position before approval", async () => {
      Object.assign(action, { inputSchema: { type: "object", required: ["to"] } });
      const before = selectors.length;
      try {
        const invalid = { ...input, items: [items[0], { ...items[1], input: { text: "example-private" } }] };
        const rejection = await request({ ...ctx, toolInput: invalid } as never);
        assert.equal(record(rejection)?.type, "denied");
        assert.match(String(record(rejection)?.reason), /Item 2.*required.*to/);
        assert.doesNotMatch(JSON.stringify(rejection), /example-private/);
        assert.equal(selectors.length, before);
      } finally {
        Reflect.deleteProperty(action, "inputSchema");
      }
    });

    await t.test("scheduled runs, invalid lists and a swapped account send nothing", async () => {
      const before = selectors.length;
      const scheduled = { ...ctx, session: { auth: { current: whatsappAuth({ orgId: me.organizationId, userId: null, memberId: null },
        { scheduledOccurrenceId: "occ" }) } } } as unknown as ToolContext;
      assert.match(JSON.stringify(await request({ ...scheduled, toolInput: input } as never)), /request it in their WhatsApp chat/);
      await assert.rejects(async () => batch.execute(input, scheduled), /request it in their WhatsApp chat/);
      for (const invalid of [{ ...input, items: [items[0]] }, { ...input, items: Array(21).fill(items[0]) },
        { ...input, service: "other" }, { ...input, items: items.map(item => ({ ...item, account: "Team" })) }]) {
        assert.equal(record(await request({ ...ctx, toolInput: invalid } as never))?.type, "denied");
      }
      Object.assign(action, { actionId: "github.delete_repository", operationType: "destructive" });
      const destructive = { ...input, items: items.map(item => ({ ...item, actionId: action.actionId })) };
      assert.equal(record(await ask("mixed", destructive))?.type, "denied");
      Object.assign(action, { actionId: "github.send_email", operationType: "write" });
      await ask("swap");
      await answer("swap", "approve");
      const mine = await db.query.connection.findFirst({ where: { organizationId: me.organizationId, accountLabel: "Mine" } }).then(requireRow);
      await db.update(tables.connection).set({ connectedAccountId: "replacement" }).where(eq(tables.connection.id, mine.id));
      try { await assert.rejects(async () => run("swap"), /new approval/); }
      finally { await db.update(tables.connection).set({ connectedAccountId: mine.connectedAccountId }).where(eq(tables.connection.id, mine.id)); }
      assert.equal(selectors.length, before);
    });

    await t.test("terminal account failures stop selected items and retain declines", async (t) => {
      const events = captureProductEvents(t);
      const mine = await db.query.connection.findFirst({ where: { organizationId: me.organizationId, accountLabel: "Mine" } }).then(requireRow);
      rejectTarget = items[2].input.to;
      for (const code of ["credential_expired", "connected_account_not_found"]) {
        const before: number = selectors.length;
        rejection = code;
        try {
          await ask(code);
          await respond({ session: ctx.session, request: { interactionId: code, callId: code, principal, toolInput: input },
            response: { decision: "approve", principal: { ...principal,
              attributes: { ...principal.attributes, batchInteraction: code, batchSelection: "1,3,4,6" } } } } as never);
          const result = await run(code);
          assert.ok("results" in result);
          assert.deepEqual(result.results.map(r => r.status ?? (r.ok ? "sent" : "failed")),
            ["sent", "declined", "failed", "not_started", "declined", "not_started"]);
          assert.equal(selectors.length, before + 2);
          // The SDK can deliver separate analytics batches out of order.
          const captured = [await events.next(), await events.next(), await events.next()];
          const sent = captured.find(e => e.event === "waka_connector_action_finished" && e.properties.outcome === "success");
          const failed = captured.find(e => e.event === "waka_connector_action_finished" && e.properties.outcome === "failed");
          const expired = captured.find(e => e.event === "waka_connection_reauth_required");
          assert.ok(sent && failed && expired);
          assert.deepEqual([sent.event, sent.properties.scope, sent.properties.outcome], ["waka_connector_action_finished", "personal", "success"]);
          assert.deepEqual([failed.event, failed.properties.operation_class, failed.properties.outcome], ["waka_connector_action_finished", "write", "failed"]);
          assert.deepEqual([expired.event, expired.properties.reason], ["waka_connection_reauth_required", code === "credential_expired" ? "expired" : "revoked"]);
          await events.none();
          assert.equal((await db.query.connection.findFirst({ where: { id: mine.id } }))?.status, "expired");
        } finally {
          await db.update(tables.connection).set({ status: "active" }).where(eq(tables.connection.id, mine.id));
        }
      }
      rejectTarget = undefined;
      rejection = "invalid_input";
    });

    await t.test("reports each item and continues after a provider rejection", async () => {
      const before = selectors.length;
      rejectTarget = items[2].input.to;
      try {
        await ask("partial");
        await answer("partial", "approve");
        const result = await run("partial");
        assert.ok("results" in result && !result.ok);
        assert.deepEqual(result.results.map(item => item.ok), [true, true, false, true, true, true]);
        assert.equal(record(result.results[2])?.error, "invalid_input");
        assert.deepEqual(result.results.map(item => item.index), [1, 2, 3, 4, 5, 6]);
        assert.equal(selectors.length, before + 6);
      } finally { rejectTarget = undefined; }
    });
  });
  await t.test("Slack actions recheck account access and apply standard approvals", async t => {
    const saved = { ...action };
    t.after(() => Object.assign(action, saved));
    const { organizationId: orgId, userId } = me;
    await db.update(tables.user).set({ emailVerified: true }).where(eq(tables.user.id, userId));
    const { attrs } = await slackRoomFixture(t, orgId, { USENDER: userId + "@example.test" });
    const slack = (thread: string) => ({
      ...context(me), session: { auth: { current: memberAuth("waka-slack", { ...me, orgId }, attrs(thread)) } },
    } as unknown as ToolContext);
    const channel = slack("CTEST:123.456");
    const dm = slack("DTEST:124.456");
    const list = async (ctx: ToolContext) => {
      const result = await tools.connector_search_actions.execute({ q: "search" }, ctx);
      assert.ok("actions" in result);
      return result.actions[0].accounts.map(account => account.name).sort();
    };
    assert.deepEqual(await list(channel), ["Team", undefined]);
    assert.deepEqual(await list(dm), ["Mine", "Team"]);
    const policy = execute.approval!;
    assert.ok("request" in policy && typeof policy.request === "function");
    const request = policy.request;
    await t.test("Slack creates a Linear issue when the catalog mentions a person in charge", async t => {
      await db.insert(tables.connection).values({
        organizationId: orgId, remoteUserId: orgId, provider: "linear", providerConfigId: "pc_linear",
        remoteProjectId: "project", connectedAccountId: "ca_linear", accountLabel: "Team", status: "active",
      });
      Object.assign(action, {
        service: "linear", actionId: "linear.create_linear_issue", operationType: "write",
        description: "Create a new Linear issue in the specified team and support fields such as project, person in charge, status, label, etc.",
      });
      t.after(() => Object.assign(action, saved));
      const toolInput = { actionId: action.actionId, input: { title: "Update the checklist" } };
      assert.equal(await request({ ...channel, toolInput } as never), "not-applicable");
      assert.deepEqual(await execute.execute(toolInput, channel), {
        ok: true, service: "linear", account: "Team", operationType: "write", result: { output: providerOutput },
      });
    });
    // Legacy allowTeamAccountsInChannels=false in DB is ignored: team accounts remain available in Slack channels.
    await db.update(tables.slackConnection).set({ allowTeamAccountsInChannels: false })
      .where(eq(tables.slackConnection.organizationId, orgId));
    assert.deepEqual(await list(channel), ["Team", undefined]);
    assert.deepEqual(await list(dm), ["Mine", "Team"]);
    assert.deepEqual(await list(context(me)), ["Mine", "Team"]);
    const { ContextContainer, contextStorage } = createRequire(createRequire(import.meta.url).resolve("eve/tools"))("#context/container.js");
    const state = new ContextContainer();
    const before = selectors.length;
    Object.assign(action, { actionId: "github.send_payment", operationType: "write" });
    const payment = { ...input, actionId: action.actionId };
    assert.equal(await contextStorage.run(state, () => request({ ...channel, toolInput: payment } as never)), "user-approval");
    await assert.rejects(async () => execute.execute(payment, dm), /requires approval/);
    const batch = tools.connector_execute_batch.approval!;
    assert.ok("request" in batch && typeof batch.request === "function");
    const toolInput = { service: "github", scope: "personal", account: "Mine", language: "en",
      items: [1, 2].map(amount => ({ actionId: payment.actionId, input: { amount } })) };
    assert.equal(await batch.request({ ...channel, toolInput } as never), "user-approval");
    assert.equal(selectors.length, before);
    for (const authenticator of ["waka-web", "waka-telegram", "waka-whatsapp", "waka-imessage"] as const) {
      const current = memberAuth(authenticator, { ...me, orgId });
      const decision = await request({ ...context(me), session: { auth: { current } }, toolInput: payment } as never);
      if (authenticator === "waka-web") assert.equal(decision, "user-approval");
      else assert.equal(record(decision)?.type, "denied", "unlinked chat cannot approve a write");
    }
  });
  await t.test("the connector projects small results inline and offloads the complete large action result", async (t) => {
    t.mock.property(process, "env", { ...process.env, VERCEL: "" });
    const { ctx, files } = resultWorkspace();
    assert.deepEqual(await execute.toModelOutput!(small, ctx), { type: "json", value: { ...small, untrusted: true } });
    assert.equal(files.size, 0);
    const rows = Array.from({ length: 500 }, (_, id) => ({ id, name: "entry-" + id }));
    providerOutput = { items: rows, nextPage: null };
    const raw = await execute.execute(input, context(me));
    assert.ok("result" in raw);
    assert.deepEqual(raw.result.output, providerOutput);
    assertSavedRows((await execute.toModelOutput!(raw, ctx)).value, files, "connectors", raw, rows, ".result.output.items");
  });
  await t.test("connector_connect resumed after its own sign-in reports the account it just connected", async () => {
    const mine = await db.query.connection.findFirst({ where: { organizationId: me.organizationId, accountLabel: "Mine" } }).then(requireRow);
    const web = (finished: string) => ({
      ...context(me),
      session: { auth: { current: memberAuth("waka-web", { ...me, orgId: me.organizationId }) } },
      callId: "call_connect",
      // eve hands back the sign-in this call finished.
      getToken: async () => ({ token: finished }),
    }) as unknown as ToolContext;
    const resumed = await tools.connector_connect.execute({ service: "github" }, web(mine.id));
    assert.deepEqual(resumed, { ok: true, status: "connected", service: "github", account: "Mine", scope: "personal" });
    const asked = await tools.connector_connect.execute({ service: "github" }, context(me));
    assert.equal(record(asked)?.status, "already_connected");
  });
  await t.test("Teams sign-in requires a private chat and a current installation", async t => {
    const orgId = orgs[0].id;
    const newcomer = await member(orgId);
    const teamsConnectionId = randomUUID(), teamsTenantId = randomUUID();
    t.mock.property(process, "env", { ...process.env, WAKA_FLAG_TEAMS_CHANNEL: orgId, OOMOL_PERSONAL_API_KEY: "fixture" });
    const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
    const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
    await db.insert(tables.teamsConnection).values({ id: teamsConnectionId, organizationId: orgId, teamsTenantId });
    function teamsContext(teamsConversationType: string) {
      const current = memberAuth("waka-teams", { ...newcomer, orgId }, { teamsConnectionId, teamsTenantId, teamsConversationType });
      return { ...context(newcomer), session: { auth: { current } } } as unknown as ToolContext;
    }
    const connect = async (scope: string) => tools.connector_connect.execute({ service: "github" }, teamsContext(scope));
    const discover = turnConnectors;
    for (const scope of ["channel", "groupChat", ""]) {
      assert.equal(await discover(teamsContext(scope)), null);
      await assert.rejects(connect(scope), /unavailable/);
    }
    assert.ok((await discover(teamsContext("personal"))).connector_connect);
    await assert.rejects(connect("personal"), error => isConnectionAuthorizationRequiredError(error));
    await db.delete(tables.teamsConnection).where(eq(tables.teamsConnection.id, teamsConnectionId));
    assert.equal(await discover(teamsContext("personal")), null);
    await assert.rejects(connect("personal"), /no longer connected|unavailable/);
  });
  await t.test("a private WhatsApp chat sends a sign-in link for a missing account", async () => {
    // Telegram goes through the same channel check; its session needs a linked Telegram account to exist at all.
    const newcomer = await member(orgs[0].id);
    t.mock.property(process, "env", { ...process.env, WHATSAPP_PHONE_NUMBER_ID: "100", WHATSAPP_DISPLAY_NUMBER: "100",
      WHATSAPP_ACCESS_TOKEN: "test", WHATSAPP_APP_SECRET: "test", WHATSAPP_VERIFY_TOKEN: "test" });
    const waUserId = "DE." + randomUUID().replaceAll("-", "");
    await db.insert(tables.whatsappBinding).values({ memberId: newcomer.memberId, waUserId, boundAt: new Date(), teamNumber: "100" });
    const current = whatsappAuth({ ...newcomer, orgId: newcomer.organizationId }, { waUserId });
    const ctx = { ...context(newcomer), session: { auth: { current } } } as unknown as ToolContext;
    await assert.rejects(async () => tools.connector_connect.execute({ service: "github" }, ctx), (error) => isConnectionAuthorizationRequiredError(error));
  });
  await t.test("iMessage sends a sign-in link for a missing account", async () => {
    const newcomer = await member(orgs[0].id);
    const handle = `+1415${String(Date.now()).slice(-7)}`;
    const threadId = `linq:${randomUUID()}`;
    await db.insert(tables.imessageBinding).values({ memberId: newcomer.memberId, handle, threadId, line: "+14155550100", boundAt: new Date() });
    const ctx = { ...context(newcomer), session: { auth: { current: imessageAuth(newcomer, { handle, threadId }) } } } as unknown as ToolContext;
    await assert.rejects(async () => tools.connector_connect.execute({ service: "github" }, ctx), (error) => isConnectionAuthorizationRequiredError(error));
  });
  await t.test("a sign-in link reads in the chat's language, not the account setting", async () => {
    const newcomer = await member(orgs[0].id);
    let provider: { startAuthorization: (input: unknown) => Promise<{ challenge: { instructions?: string } }> } | undefined;
    const ctx = {
      ...context(newcomer),
      getToken: (asked: { getToken: (input: unknown) => Promise<unknown> }) => {
        provider = asked as unknown as typeof provider;
        return asked.getToken({ principal: { type: "user", id: newcomer.userId }, connection: { url: "" } });
      },
    } as unknown as ToolContext;
    await assert.rejects(async () => tools.connector_connect.execute({ service: "github", language: "pt-BR" }, ctx), (error) => isConnectionAuthorizationRequiredError(error));
    process.env.CHANNEL_SECRET_KEY ||= "test-channel-secret-key-32chars!!";
    const started = await provider!.startAuthorization({ principal: { type: "user", id: newcomer.userId }, connection: { url: "" }, callbackUrl: "https://waka.test/cb" });
    assert.match(started.challenge.instructions ?? "", /^Abra o link para conectar github e escolha/);
  });
  await t.test("catalog fields are checked before a provider action", async (t) => {
    const events = captureProductEvents(t);
    const before = selectors.length;
    const schema = { type: "object", required: ["project_id"], properties: { project_id: {} }, additionalProperties: false };
    Object.assign(action, { inputSchema: schema });
    t.after(() => Reflect.deleteProperty(action, "inputSchema"));
    const run = (fields: Record<string, unknown>) => execute.execute({ ...input, input: fields }, context(me));
    const missing = await run({ project: "example-secret-value" });
    assert.equal(record(missing)?.error, "invalid_input");
    assert.match(String(record(missing)?.detail), /project_id/);
    const extra = await run({ project_id: 1, extra: "example-secret-value" });
    assert.match(String(record(extra)?.detail), /project_id/);
    assert.doesNotMatch(JSON.stringify([missing, extra]), /example-secret-value/);
    assert.equal(selectors.length, before);
    await events.none();
    schema.additionalProperties = true;
    assert.equal(record(await run({ project_id: 1, extra: false }))?.ok, true);
    assert.equal((await events.next()).properties.outcome, "success");
    await events.none();
  });

  await t.test("Google Drive reads drop or rename parameters of Google's own API", async (t) => {
    const before = { ...action };
    t.after(() => { Reflect.deleteProperty(action, "inputSchema"); Object.assign(action, before); });
    await db.insert(tables.connection).values({
      organizationId: me.organizationId, ownerMemberId: me.memberId, provider: "googledrive", remoteUserId: me.memberId,
      remoteProjectId: "project", providerConfigId: "pc_drive", connectedAccountId: "ca_Drive", accountLabel: "Drive", status: "active",
    });
    const run = async (name: string, accepted: string[], fields: Record<string, unknown>) => {
      Object.assign(action, { service: "googledrive", actionId: "googledrive." + name, operationType: "read",
        inputSchema: { type: "object", properties: Object.fromEntries(accepted.map(field => [field, {}])), additionalProperties: false } });
      const result = await execute.execute({ actionId: action.actionId, scope: "personal", input: fields }, context(me));
      return record(result)?.ok ? record(selectors.at(-1))?.input : record(result)?.detail;
    };
    const list = ["q", "pageSize", "supportsAllDrives"];
    assert.deepEqual(await run("files.list", list, { q: "a", supportsAllDrives: true, fields: "files(id,name)" }), { q: "a", supportsAllDrives: true });
    const get = ["fileId", "includeSharedDrives"];
    assert.deepEqual(await run("files.get", get, { fileId: "f", supportsAllDrives: false }), { fileId: "f", includeSharedDrives: false });
    assert.deepEqual(await run("files.get", get, { fileId: "f", supportsAllDrives: true, includeSharedDrives: false }), { fileId: "f", includeSharedDrives: false });
    // Anything else could change what is read, so the model still has to correct it.
    assert.match(String(await run("files.list", list, { q: "a", folder: "x" })), /Unexpected input field/);
    assert.match(String(await run("files.export", ["fileId"], { fileId: "f", supportsAllDrives: true })), /Unexpected input field/);
  });

  await t.test("read retries reach the provider and missing scopes identify who can reconnect", async (t) => {
    const events = captureProductEvents(t);
    const ctx = context(me);
    const query = { actionId: "github.run_query", scope: "personal" as const };
    const originalId = action.actionId;
    Object.assign(action, { actionId: query.actionId, requiredScopes: ["reports.read"] });
    t.after(() => {
      failureResponse = undefined;
      action.actionId = originalId;
      Reflect.deleteProperty(action, "requiredScopes");
    });
    const run = (fields: Record<string, unknown>) => execute.execute({ ...query, input: fields }, ctx);
    const event = async (outcome: string) => {
      const sent = await events.next();
      assert.deepEqual([sent.event, sent.properties.operation_class, sent.properties.outcome], ["waka_connector_action_finished", "read", outcome]);
      assert.doesNotMatch(JSON.stringify(sent), /SELECT|reports.read|example-private/);
    };
    failureResponse = { status: 400, body: { errorCode: "invalid_input", message: "Unknown column" } };
    assert.equal(record(await run({ project_id: 1, query: "SELECT example-private" }))?.error, "invalid_input");
    await event("failed");
    failureResponse = undefined;
    assert.equal(record(await run({ project_id: 1, query: "SELECT example-private" }))?.ok, true);
    await event("success");
    failureResponse = { status: 403, body: { errorCode: "scope_missing" } };
    const denied = await run({ project_id: 1, query: "SELECT 2" });
    assert.equal(record(denied)?.error, "scope_missing");
    assert.match(String(record(denied)?.guidance), /reports.read.*integration_connect.*scope "personal", account "Mine" and missingPermission true/);
    // Another sign-in is worth one try. After that the app itself is what lacks the permission.
    assert.match(String(record(denied)?.guidance), /approve every permission there/);
    const useless = /still fails with scope_missing after a new sign-in, do not ask for another one.*team's own OAuth app with it at \S*\/connector\/github, or whoever runs this deployment/;
    assert.match(String(record(denied)?.guidance), useless);
    await event("failed");
    const deniedTeam = await execute.execute({ ...query, scope: "team", input: { query: "SELECT 2" } }, ctx);
    assert.match(String(record(deniedTeam)?.guidance), /Only a team admin or the member who connected it can reconnect.*approve that permission at \S*\/connector\/github/);
    assert.match(String(record(deniedTeam)?.guidance), useless);
    assert.doesNotMatch(String(record(deniedTeam)?.guidance), /connector_connect/);
    await event("failed");
    failureResponse = { status: 408, body: { errorCode: "timeout" } };
    await assert.rejects(async () => run({ query: "SELECT 3" }), /timeout/);
    await event("failed");
    failureResponse = undefined;
    assert.equal(record(await run({ query: "SELECT 3" }))?.ok, true);
    await event("success");
    await events.none();
  });

  await t.test("refused writes keep the service error and give the model the app’s permission defaults", async t => {
    const { config, options, detail } = mockPermissions(t);
    const saved = { ...action }, original = { ...config };
    t.after(() => { Object.assign(action, saved); failureResponse = undefined; });
    const run = async (fields: Record<string, unknown>, actionId = "github.create_or_update_file", operationType = "destructive") => {
      Object.assign(action, { actionId, operationType });
      const toolInput = { ...input, actionId, input: fields };
      const ctx = context(me);
      const card = approvalCard(execute, toolInput, ctx);
      const asks = await card.request() === "user-approval";
      if (asks) assert.equal((await card.answer()).status, "allowed");
      const output = await execute.execute(toolInput, asks ? {
        ...ctx, callId: card.callId, approval: { responder: { ...ctx.session.auth.current!, getToken: ctx.getToken } },
      } : ctx);
      assert.ok("ok" in output && !output.ok);
      return record((await execute.toModelOutput!(output, resultWorkspace().ctx)).value)!;
    };
    const file = { owner: "acme", repo: "site", path: ".github/workflows/ci.yml", message: "Update CI", content: "name: CI" };
    failureResponse = { status: 404, body: { errorCode: "not_found", message: "Not Found" } };
    const read = await run({ path: file.path }, "github.get_file_contents", "read");
    assert.equal(read.error, "not_found");
    assert.equal(read.guidance, undefined);
    assert.equal(detail.mock.callCount(), 0);

    const denied = await run(file);
    const missing = await run({ ...file, repo: "missing", path: "README.md" });
    assert.equal(denied.error, "not_found");
    assert.equal(denied.httpStatus, 404);
    assert.equal(denied.detail, "Not Found");
    assert.equal(missing.guidance, denied.guidance);
    assert.match(String(denied.guidance), /target.*not requested by default.*workflow.*GitHub Actions workflows/i);
    assert.doesNotMatch(String(denied.guidance), /repo|read:user|user:email|integration_connect|scope_missing|likely missing/);
    assert.match(String(denied.guidance), /signing in again cannot add.*commit.*team.*OAuth app.*new account/i);

    Object.assign(config, { slug: organizationOAuthConfigSlug(me.organizationId, "github"), oauthSource: "custom" });
    const custom = String((await run(file)).guidance);
    assert.match(custom, /unknown.*team's own OAuth app/i);
    assert.doesNotMatch(custom, /workflow|integration_connect/);
    config.authType = "api_key";
    const key = String((await run(file)).guidance);
    assert.match(key, /unknown.*key/i);
    assert.doesNotMatch(key, /workflow|OAuth app|signing in/i);
    Object.assign(config, original);
    options.length = 0;
    assert.match(String((await run(file)).guidance), /unknown/i);
    for (let i = 0; i < 50; i++) options.push({ id: "option" + i, label: "x".repeat(500) });
    const bounded = String((await run(file)).guidance);
    assert.match(bounded, /untrusted.*option0/i);
    assert.doesNotMatch(bounded, /option12|x{101}/);
    detail.mock.mockImplementationOnce(async () => { throw new Error("catalog unavailable"); });
    assert.deepEqual(await run(file), read);

    await db.insert(tables.connection).values({
      organizationId: me.organizationId, ownerMemberId: me.memberId, remoteUserId: me.memberId,
      provider: "sharepoint", providerConfigId: "pc_sp", remoteProjectId: "project",
      connectedAccountId: "ca_sp", accountLabel: "Mine", status: "active",
    });
    action.service = "sharepoint";
    Object.assign(config, { service: action.service, id: "pc_sp" });
    options.splice(0, options.length, { id: "Sites.Manage.All", label: "Create lists" });
    failureResponse = { status: 403, body: { errorCode: "provider_error", message: "Access denied" } };
    const refused = await run({ name: "Orders" }, "sharepoint.create_list", "write");
    assert.equal(refused.error, "provider_error");
    assert.equal(refused.httpStatus, 403);
    assert.equal(detail.mock.calls.at(-1)?.arguments[0], "sharepoint");
    assert.match(String(refused.guidance), /Sites.Manage.All.*Create lists/);
    assert.doesNotMatch(String(refused.guidance), /workflow/);
  });

  badCatalog = true;
  await assert.rejects(async () => tools.connector_search_actions.execute({ q: "search" }, context(me)), /response was invalid/);
  const events = captureEvents(t);
  await t.test("a rejected action returns only bounded and sanitized provider diagnostics to the model", async () => {
    const run = async (status: number, body: Record<string, unknown>, ctx = context(me)) => {
      failureResponse = { status, body: { errorCode: "invalid_input", ...body } };
      const output = await execute.execute(input, ctx);
      assert.ok("ok" in output && !output.ok);
      return record((await execute.toModelOutput!(output, resultWorkspace().ctx)).value)!;
    };
    const unknown = "Unknown column 'emial'";
    const clean = await run(400, { errorMessage: unknown, request: { headers: { "X-Internal": "header-only" } } });
    assert.deepEqual(clean, { ok: false, service: "github", account: "Mine", untrusted: true,
      status: "action_failed", error: "invalid_input", httpStatus: 400, detail: unknown });
    for (const sensitive of ["Bearer eye123", "Basic cGFzczph", "api_key=private", "invalid token 'private'", "client_secret: 'private'",
      "project-key", "https://usr:private@local.test/?sig=signed", "xoxb-private", "headers: X-Foo: private",
      "\nX-Internal: private", ' {"headers":{"internal":"private"}}']) {
      const output = await run(422, { details: { message: unknown + ". " + sensitive } });
      assert.ok(String(output.detail).startsWith(unknown));
      assert.doesNotMatch(JSON.stringify(output), /eye123|cGFzczph|private|project-key|usr:|signed|header-only/i);
    }
    const long = await run(422, { message: unknown + " field".repeat(200) });
    assert.equal(String(long.detail).length, 500);
    const mine = await db.query.connection.findFirst({ where: { organizationId: me.organizationId, accountLabel: "Mine" } }).then(requireRow);
    const resumed = await run(400, { errorMessage: unknown }, {
      ...context(me), getToken: async () => ({ token: mine.id }) } as unknown as ToolContext);
    assert.deepEqual(resumed, clean);
  });
  failureResponse = { status: 502, body: { errorCode: "provider_error", errorMessage: "private upstream failure" } };
  await assert.rejects(async () => execute.execute(input, context(me)), (err: Error) =>
    /provider_error.*only a successful empty response/.test(err.message) && !err.message.includes("private"));
  failureResponse = { status: 408, body: { errorCode: "timeout", errorMessage: "private timeout" } };
  await assert.rejects(async () => execute.execute(input, context(me)), (err: Error) =>
    /timeout, HTTP 408/.test(err.message) && !err.message.includes("private"));
  Object.assign(action, { actionId: "github.create_draft", operationType: "write" });
  await assert.rejects(async () => execute.execute({ ...input, actionId: action.actionId }, context(me)), /outcome is unknown/);
  assert.deepEqual(events.map(e => e.attributes), ["server_error", "timeout", "timeout"].map(reason => ({
    event: "upstream.failed", provider: "oomol", org_id: me.organizationId, reason,
  })));
});

test("the Eve service principal for a team task has a workspace identity and null member fields", () => {
  const auth = whatsappAuth({ orgId: "team", userId: null, memberId: null }, { scheduledOccurrenceId: "occurrence" });
  assert.equal(auth.principalType, "service");
  assert.deepEqual(sessionIdentity({ current: auth }), { orgId: "team", userId: null, memberId: null });
});

test("a turn finds only enabled MCP servers of the session's team and saves large results", async () => {
  const orgs = await Promise.all(["current", "other"].map(async (name) => {
    const id = randomUUID();
    return db.insert(tables.organization).values({ id, name, slug: id }).returning().then(([row]) => requireRow(row));
  }));
  const me = await member(orgs[0].id);
  const other = await member(orgs[1].id);
  const ids: Record<string, string> = {};
  for (const [owner, name, enabled] of [[me, "Allowed", true], [me, "Disabled", false], [other, "Allowed", true]] as const) {
    const result = await createMcpServer({
      organizationId: owner.organizationId, createdByUserId: owner.userId, name,
      url: "https://mcp.example.test", headersCiphertext: null,
    });
    assert.ok(result.ok);
    ids[owner.organizationId + name] = result.id;
    if (!enabled) await db.update(tables.mcpServer).set({ enabled }).where(eq(tables.mcpServer.id, result.id));
  }
  const resolve = (active: typeof me, initiator = active) => mcpForTurn({
    session: { auth: { current: context(active).session.auth.current, initiator: context(initiator).session.auth.current } },
  });
  const ours = await resolve(me);
  const oursId = ids[me.organizationId + "Allowed"];
  assert.deepEqual(ours.ids, [oursId]);
  assert.deepEqual((await resolve(other)).ids, [ids[other.organizationId + "Allowed"]]);
  assert.deepEqual((await resolve(other, me)).ids, []);

  const { ctx, files } = resultWorkspace();
  const project = mcpTools([], context(me).session).mcp_execute.toModelOutput! as unknown as (output: object, ctx: ToolModelOutputContext) => Promise<{ value: unknown }>;
  const image = { content: [{ type: "image", data: "AA==", mimeType: "image/png" }] };
  assert.deepEqual(await project({ source: "mcp", ...image }, ctx), { type: "json", value: { untrusted: true, result: image } });
  assert.equal(files.size, 0);
  const rows = Array.from({ length: 400 }, (_, id) => ({ id, name: "MCP item " + id }));
  const raw = { source: "mcp", data: { rows } };
  assertSavedRows((await project(raw, ctx)).value, files, "mcp", raw, rows, ".data.rows");

  assert.deepEqual(await ours.reachable(context(me)), [oursId]);
  assert.deepEqual(await ours.reachable(context(other)), []);
  await db.update(tables.mcpServer).set({ enabled: false }).where(eq(tables.mcpServer.id, oursId));
  assert.deepEqual(await ours.reachable(context(me)), []);
});

test("AIsa tools require a key, enforce exact quotes and report unknown paid execution separately", async (t) => {
  assert.equal(aisaTools({ NODE_ENV: "test" }), null);
  assert.equal(aisaTools({ NODE_ENV: "test", AISA_API_KEY: "  " }), null);
  const orgId = randomUUID();
  await db.insert(tables.organization).values({ id: orgId, name: "AIsa", slug: orgId });
  const ctx = context(await member(orgId));
  const env = { NODE_ENV: "test", AISA_API_KEY: "development-fake" } as const;
  const input = { calls: [{ tool: "get_weather", arguments: { city: "Shanghai" } }] };
  const called: string[] = [];
  let failRun = false;
  t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    const request = JSON.parse(String(options.body));
    const { name } = request.params;
    called.push(name);
    if (name === "batch_use" && failRun) throw new Error("connection dropped");
    const data = name === "batch_quote"
      ? { currency: "USD", estimated_cost_micros_usd: 10_000, may_exceed_estimate: false }
      : { source: "fake", temperature: 20 };
    const reply = { jsonrpc: "2.0", id: request.id, result: { structuredContent: { results: [{ call_id: "c1", successful: true, data }] } } };
    return new Response(`data: ${JSON.stringify(reply)}\n\n`, { headers: { "content-type": "text/event-stream" } });
  });
  const available = aisaTools(env)!;
  assert.deepEqual(Object.keys(available), ["aisa_search", "aisa_get_schema", "aisa_quote", "aisa_run", "aisa_set_budget"]);
  await assert.rejects(async () => available.aisa_run.execute(input, ctx), /exact tools and arguments/);
  const output = await available.aisa_quote.execute(input, ctx);
  assert.equal(record(output)?.totalUsd, 0.01);
  const quote: CallObservation = {
    callId: "quote", name: "aisa_quote", kind: "tool", label: "Quote", state: "completed", input,
    output: JSON.parse(JSON.stringify(output)),
  };
  const running = aisaTools(env, [quote])!.aisa_run;
  await assert.rejects(async () => running.execute({ calls: [{ tool: "get_weather", arguments: { city: "Paris" } }] }, ctx), /exact tools and arguments/);
  assert.equal(record(await running.execute(input, ctx))?.ok, true);
  failRun = true;
  const message = "The outcome is unknown and may already have taken effect. Check the result before retrying.";
  assert.deepEqual(await running.execute(input, ctx), {
    ok: false, error: "unknown", spentMicros: 10_000, billedMicros: 0, message,
    calls: [{ tool: "get_weather", itemIndex: 1, ok: false, error: "unknown", message }],
    report: { outcome: "unknown", counts: { succeeded: 0, no_results: 0, failed: 0, unknown: 1 },
      items: [{ itemIndex: 1, tool: "get_weather", outcome: "unknown", retry: "do_not_retry" }] },
  });
  assert.deepEqual(called, ["batch_quote", "batch_use", "batch_use"]);
});

test("AIsa approvals summarize quoted lookups without provider names or raw arguments", async (t) => {
  const env = { NODE_ENV: "test", AISA_API_KEY: "fixture-secret" } as const;
  const ctx = context({ organizationId: "org", userId: "user", memberId: "member" });
  let prices: number[];
  t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    const rpc = JSON.parse(String(options.body));
    assert.equal(rpc.params.name, "batch_quote");
    const results = prices.map((price, i) => ({
      call_id: `c${i + 1}`, successful: true, data: { currency: "USD", estimated_cost_micros_usd: price },
    }));
    return Response.json({ jsonrpc: "2.0", id: rpc.id, result: { structuredContent: { results } } });
  });
  async function prompt(calls: { tool: string; arguments: Record<string, unknown> }[], micros: number[]) {
    prices = micros;
    const input = { calls };
    const output = await aisaTools(env)!.aisa_quote.execute(input, ctx);
    const quote: CallObservation = {
      callId: "quote", name: "aisa_quote", kind: "tool", label: "Quote", state: "completed",
      input: JSON.parse(JSON.stringify(input)), output: JSON.parse(JSON.stringify(output)),
    };
    const policy = aisaTools(env, [quote])!.aisa_run.approval!;
    assert.ok("prompt" in policy && policy.prompt);
    const text = policy.prompt({ input, callId: "run", toolName: "aisa_run" });
    assert.doesNotMatch(text, /[{}_]|":|dataforseo|semrush|aisa|apify|fixture-secret/i);
    return text;
  }

  const keywords = ["tenda", "tenda atacado", ...Array.from({ length: 48 }, (_, i) => "term " + i)];
  const overview = {
    tool: "post_dataforseo_labs_google_keyword_overview_live",
    arguments: { body: [{ keywords, location_name: "Brazil", language_code: "pt" }] },
  };
  assert.equal(await prompt([overview], [216_500]), [
    "Run this paid request for an estimated US$0.2165?",
    "The actual cost may be higher.",
    "• Keyword overview — 50 keywords (tenda, tenda atacado, …) · Brazil · pt",
  ].join("\n"));

  const batch = await prompt([
    { tool: "get_semrush_domain_overview", arguments: { domain: "example.com", database: "us" } },
    { tool: "post_dataforseo_backlinks_summary_live", arguments: { body: [{ target: "example.org" }] } },
    { tool: "get_semrush_domain_organic_keywords", arguments: { domain: "example.net" } },
    { tool: "put_apify_v3_product_trends_legacy", arguments: { search_query: "desk\nlamps", country: "Brazil" } },
  ], [60_000, 70_000, 80_000, 6_500]);
  assert.equal(batch, [
    "Run 4 paid requests for an estimated US$0.2165?",
    "The actual cost may be higher.",
    "• Domain overview — example.com · us · US$0.06",
    "• Backlinks summary — example.org · US$0.07",
    "• Organic keywords — example.net · US$0.08",
    "• Product trends — desk lamps · Brazil · US$0.0065",
  ].join("\n"));

  const nested = await prompt([
    { tool: "task_seo.get_history", arguments: { body: { input: { domain: "example.com", country: "US", months: 2 } }, "X-AISA-Max-Price-USD": "0.15" } },
    { tool: "task_seo.get_history", arguments: { body: { input: { domain: "example.org", country: "US", months: 2 } }, "X-AISA-Max-Price-USD": "0.15" } },
    { tool: "task_seo.get_ai_answer", arguments: { body: { input: { assistant: "chatgpt", prompt: "Best desk lamp?", country: "US" } } } },
    { tool: "task_company.search", arguments: { body: { input: { keywords: ["outdoor gear", "tents"], countries: ["DE"] } } } },
  ], [104_100, 104_100, 20_000, 10_000]);
  assert.equal(nested, [
    "Run 4 paid requests for an estimated US$0.2382?",
    "The actual cost may be higher.",
    "• SEO history — example.com · US · US$0.1041",
    "• SEO history — example.org · US · US$0.1041",
    "• SEO AI answer — chatgpt · Best desk lamp? · US · US$0.02",
    "• Company search — 2 keywords (outdoor gear, tents) · US$0.01",
  ].join("\n"));

  const fallback = await prompt([{
    tool: "get_aisa_v2_live",
    arguments: { url: "https://example.org/prices?token=fixture-secret", query: '{"key":"fixture-secret"}', body: [{}] },
  }], [75_000]);
  assert.ok(fallback.endsWith("\n• Data lookup — example.org/prices"));

  const ranks = await prompt([{
    tool: "post_dataforseo_backlinks_bulk_ranks_live",
    arguments: { body: [{ targets: ["example.org", "example.net", "example.com"] }] },
  }], [75_000]);
  assert.ok(ranks.endsWith("\n• Backlinks bulk ranks — 3 targets (example.org, example.net, …)"));

  const large = await prompt(Array.from({ length: 20 }, (_, i) => ({
    tool: "web.search",
    arguments: { query: "🔎".repeat(300), topic: '{"key":"fixture-secret"}', secret: "fixture-secret", page: i },
  })), Array(20).fill(20_000));
  assert.ok(large.length <= 1024 && large.isWellFormed());
  assert.match(large, /^Run 20 paid requests for an estimated US\$0\.40\?/);
  assert.equal(large.match(/• Web search .*… · US\$0\.02/g)?.length, 5);
  assert.ok(large.endsWith("\n+15 more"));
});

test("AIsa counts a previous large batch toward the same turn's approval limit", async (t) => {
  t.mock.property(process, "env", { ...process.env, AISA_API_KEY: "test", WAKA_BILLING: "", VERCEL: "" });
  const orgId = randomUUID();
  await db.insert(tables.organization).values({ id: orgId, name: "AIsa", slug: orgId });
  const ctx = context(await member(orgId));
  const first = { calls: [1, 2].map(page => ({ tool: "search", arguments: { page } })) };
  const second = { calls: Array.from({ length: 10 }, (_, page) => ({ tool: "lookup", arguments: { page } })) };
  let paidRequests = 0;
  t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    const { name, arguments: { calls } } = JSON.parse(String(options.body)).params;
    if (name === "batch_use") paidRequests++;
    const results = calls.map(({ call_id, tool }: { call_id: string; tool: string }) => {
      const amount = tool === "search" ? 30_000 : 25_000;
      return { call_id, successful: true, ...(name === "batch_quote"
        ? { data: { currency: "USD", max_cost_micros_usd: amount } }
        : { customer_cost_micros_usd: amount, data: "x".repeat(10_000) }) };
    });
    return Response.json({ jsonrpc: "2.0", id: 1, result: { structuredContent: { results } } });
  });

  // The public fold retains complete history. Dynamic tools get Eve's operational fold.
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
  const { emptySessionView, foldLine } = requireEve("#protocol/session-projection/fold.js");
  const { snapshotOf } = requireEve("#protocol/session-projection/session-view.js");
  const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
  const { ContextContainer, contextStorage } = requireEve("#context/container.js");
  const { serializeCoreEntries, deserializeValidatedCoreEntries } = requireEve("#context/serialize.js");
  const view = emptySessionView();
  const event = (type: string, data: object) => foldLine(view, { facts: [{ type, data }] }, view.position, { retention: "operational" });
  let turnId = "turn_0";
  const step = (runId: string): NonNullable<ReturnType<typeof aisaTools>> => {
    event("model.requested", { owner: { turnId }, runId });
    return dynamicEvaluate(dynamicAisa)({ session: ctx.session, turn: { id: turnId }, view: snapshotOf(view) });
  };
  function settle(runId: string, name: string, input: object, output: unknown) {
    event("call.requested", { callId: runId + "-call", owner: { runId }, capability: { kind: "tool", name }, input });
    event("call.settled", { callId: runId + "-call", outcome: "completed", output });
    event("model.settled", { runId, outcome: "completed" });
  }
  function request(tool: NonNullable<ReturnType<typeof aisaTools>>["aisa_run"], input: typeof first) {
    const approval = tool.approval;
    assert.ok(approval && "request" in approval && typeof approval.request === "function");
    return approval.request({ toolInput: input, session: ctx.session } as never);
  }

  const firstStepContext = new ContextContainer();
  await contextStorage.run(firstStepContext, async () => {
    event("turn.started", { turnId });
    const firstQuote = await step("q1").aisa_quote.execute(first, ctx);
    assert.deepEqual([record(firstQuote)?.totalUsd, record(firstQuote)?.needsConfirmation], [0.06, false]);
    settle("q1", "aisa_quote", first, firstQuote);
    const firstRun = step("r1").aisa_run;
    assert.equal(await request(firstRun, first), "not-applicable");
    const output = await firstRun.execute(first, ctx);
    assert.ok("spentMicros" in output);
    assert.equal(output.spentMicros, 60_000);
    const workspace = resultWorkspace();
    const modelOutput = await firstRun.toModelOutput!(output, workspace.ctx);
    assert.equal(workspace.files.get(String(record(modelOutput.value)?.path)), JSON.stringify(output));
    settle("r1", "aisa_run", first, output);
  });

  const resumed = await deserializeValidatedCoreEntries(JSON.parse(JSON.stringify(serializeCoreEntries(firstStepContext))));
  await contextStorage.run(resumed, async () => {
    const quote = step("q2").aisa_quote;
    const [prior] = calls(snapshotOf(view), { turnId, name: "aisa_run" });
    assert.equal(prior.state, "completed");
    assert.equal(prior.output, undefined);
    assert.equal(prior.outputRef?.mediaType, "application/json");
    assert.ok((prior.outputRef?.size ?? 0) > 16_384);
    const smaller = await quote.execute({ calls: second.calls.slice(0, 8) }, ctx);
    assert.equal(record(smaller)?.needsConfirmation, false); // $0.060 + $0.20 is still automatic.
    const secondQuote = await quote.execute(second, ctx);
    settle("q2", "aisa_quote", second, secondQuote);
    const run = step("r2").aisa_run;
    assert.deepEqual({
      amount: record(secondQuote)?.totalUsd, needsConfirmation: record(secondQuote)?.needsConfirmation, approval: await request(run, second),
    }, { amount: 0.25, needsConfirmation: true, approval: "user-approval" });
    await assert.rejects(async () => run.execute(second, ctx), /remaining automatic spending limit/);
    assert.equal(paidRequests, 1);

    event("turn.settled", { turnId, outcome: "completed" });
    turnId = "turn_1";
    event("turn.started", { turnId });
    assert.equal(record(await step("q3").aisa_quote.execute(second, ctx))?.needsConfirmation, false);
  });
});

test("only the requesting member can answer a paid AIsa approval", async () => {
  const approval = aisaTools({ NODE_ENV: "test", AISA_API_KEY: "fake" })!.aisa_run.approval;
  assert.ok(approval && "response" in approval && approval.response);
  const principal = whatsappAuth({ orgId: "org", userId: "user", memberId: "member" });
  const answer = (responder: typeof principal, decision: "approve" | "deny") =>
    approval.response!({ request: { principal }, response: { principal: responder, decision } } as never);
  assert.equal((await answer(principal, "deny")).status, "allowed");
  assert.equal((await answer({ ...principal, principalId: "teammate" }, "approve")).status, "rejected");
  assert.equal((await answer({ ...principal, attributes: { ...principal.attributes, memberId: "other-membership" } }, "approve")).status, "rejected");
});

test("AIsa locates rejected inputs without reflecting messages, credentials or argument values", async t => {
  const orgId = randomUUID();
  await db.insert(tables.organization).values({ id: orgId, name: "Lookup", slug: orgId });
  const ctx = context(await member(orgId));
  const env = { NODE_ENV: "test", AISA_API_KEY: "secret_key" } as const;
  const input = { calls: ["private_value", "other_value"].map(city => ({ tool: "forecast", arguments: { city } })) };
  let valid = false;
  t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    const rpc = JSON.parse(String(options.body));
    const results = valid && rpc.params.name === "batch_quote" ? ["c1", "c2"].map(call_id => ({
      call_id, successful: true, data: { currency: "USD", estimated_cost_micros_usd: 100 },
    })) : [
      { call_id: "c2", successful: false, error: { type: "rate_limit", field: "secret_key", message: "other_value" } },
      { call_id: "c1", successful: false, error: { code: "invalid_arguments", details: { field: "city" }, message: "private_value" } },
    ];
    return Response.json({ jsonrpc: "2.0", id: rpc.id, result: { structuredContent: { results } } });
  });
  const tools = aisaTools(env)!;
  await assert.rejects(async () => tools.aisa_quote.execute(input, ctx), (err: Error) => {
    assert.match(err.message, /#1.*forecast.*city.*invalid_arguments/);
    assert.match(err.message, /aisa_get_schema/);
    assert.doesNotMatch(err.message, /secret_key|private_value|other_value/);
    return true;
  });
  valid = true;
  const output = await tools.aisa_quote.execute(input, ctx);
  const quote = { callId: "q", name: "aisa_quote", kind: "tool", label: "Quote", state: "completed", input, output } as CallObservation;
  const result = await aisaTools(env, [quote])!.aisa_run.execute(input, ctx);
  assert.ok("calls" in result);
  assert.doesNotMatch(JSON.stringify(result), /secret_key|private_value|other_value/);
  assert.deepEqual(result.calls?.map(c => [c.tool, record(c)?.itemIndex, record(c)?.field, record(c)?.error]), [
    ["forecast", 1, "city", "invalid_arguments"], ["forecast", 2, undefined, "rate_limited"],
  ]);
  assert.match(String(record(result.calls?.[1])?.message), /do not retry automatically/);
});

test("AIsa reports each lookup in fully rejected and mixed batches", async t => {
  const orgId = randomUUID();
  await db.insert(tables.organization).values({ id: orgId, name: "Lookup", slug: orgId });
  const owner = await member(orgId);
  const env = { NODE_ENV: "test", AISA_API_KEY: "fixture" } as const;
  const rejects = [
    [{ code: "invalid_arguments" }, "after_correction"], [{ status: 429 }, "later"],
    [{ status: 401 }, "after_access_restored"], [{ status: 402 }, "after_funding"],
    [{ code: "not_found" }, "do_not_retry"], [{ type: "permission" }, "after_access_restored"],
    [{ type: "payment" }, "after_funding"], [{ message: "Provider rejected the request" }, "do_not_retry"],
  ] as const;
  const mixed = [
    [[], "no_results"], [{ results: [] }, "no_results"], [{ search_metadata: { id: "mock" }, local_map: {}, local_results: [] }, "no_results"],
    [[{ title: "match" }], "succeeded"], [{ title: "match", tags: [] }, "succeeded"],
    [[{ body: "x".repeat(12_000) }], "succeeded"],
  ] as const;
  let entries: object[] = [];
  let dispatched = 0;
  t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    const { params } = JSON.parse(String(options.body));
    if (params.name === "batch_use") dispatched++;
    const results = params.name === "batch_quote" ? params.arguments.calls.map(({ call_id }: { call_id: string }) => ({
      call_id, successful: true, data: { currency: "USD", estimated_cost_micros_usd: 10 },
    })) : entries;
    return Response.json({ id: 1, result: { structuredContent: { results } } });
  });
  async function run(count: number, blockedRetries: number[] = []) {
    const ctx = context(owner);
    const input = { calls: Array.from({ length: count }, (_, i) => ({ tool: "lookup", arguments: { query: String(i) } })) };
    const output = await aisaTools(env)!.aisa_quote.execute(input, ctx);
    const quote = { callId: "q", name: "aisa_quote", kind: "tool", label: "Quote", state: "completed", input, output } as CallObservation;
    const tool = aisaTools(env, [quote], ctx.session)!.aisa_run;
    const raw = await tool.execute(input, ctx);
    assert.ok("ok" in raw);
    const workspace = resultWorkspace();
    for (const target of [workspace.ctx, {} as ToolModelOutputContext]) {
      const projection = await tool.toModelOutput!(raw, target);
      assert.equal(projection.type, raw.ok || raw.report?.outcome === "partial" ? "json" : "error-text");
      const view = projection.type === "error-text" ? JSON.parse(projection.value) : projection.value;
      assert.deepEqual(record(view)?.report, raw.report);
    }
    const before = dispatched;
    for (const itemIndex of blockedRetries) {
      const retry = { calls: [input.calls[itemIndex - 1]] };
      await assert.rejects(async () => tool.execute(retry, ctx), /Do not repeat a lookup with an unknown outcome/);
    }
    assert.equal(dispatched, before);
    return raw;
  }
  for (const [data, outcome] of mixed) {
    entries = [
      { call_id: "c3", successful: false, error: { code: "invalid_arguments" } },
      { call_id: "c1", successful: true, customer_cost_micros_usd: 6, data },
    ];
    const raw = await run(3);
    assert.equal(raw.ok, false);
    assert.equal(raw.billedMicros, 6);
    assert.deepEqual(raw.report, {
      outcome: "partial", counts: { succeeded: Number(outcome === "succeeded"), no_results: Number(outcome === "no_results"), failed: 1, unknown: 1 },
      items: [
        { itemIndex: 1, tool: "lookup", outcome, retry: "do_not_retry" },
        { itemIndex: 2, tool: "lookup", outcome: "unknown", retry: "do_not_retry" },
        { itemIndex: 3, tool: "lookup", outcome: "failed", retry: "after_correction" },
      ],
    });
  }
  for (const [error, retry] of rejects) {
    entries = [{ call_id: "c2", successful: false, error: { code: "not_found" } }, { call_id: "c1", successful: false, error }];
    const raw = await run(2);
    assert.equal(raw.ok, false);
    assert.deepEqual(raw.report, {
      outcome: "failed", counts: { succeeded: 0, no_results: 0, failed: 2, unknown: 0 },
      items: [
        { itemIndex: 1, tool: "lookup", outcome: "failed", retry },
        { itemIndex: 2, tool: "lookup", outcome: "failed", retry: "do_not_retry" },
      ],
    });
  }
  entries = [{ call_id: "c1", successful: true, data: { count: 5 } }];
  const complete = await run(1);
  assert.equal(complete.ok, true);
  assert.equal(complete.report?.items[0].outcome, "succeeded");
  entries = [
    { call_id: "c1", successful: true, data: null, customer_cost_micros_usd: 7 },
    { call_id: "c2", data: [], customer_cost_micros_usd: 20 },
    { call_id: "c3", successful: false, customer_cost_micros_usd: 30 },
    { call_id: "c3", successful: true, data: [], customer_cost_micros_usd: 40 },
  ];
  const ambiguous = await run(3, [2, 3]);
  assert.equal(ambiguous.spentMicros, 27);
  assert.equal(ambiguous.billedMicros, 7);
  assert.equal(ambiguous.report?.outcome, "unknown");
  assert.deepEqual(ambiguous.report?.items.map(item => [item.outcome, item.retry]), Array(3).fill(["unknown", "do_not_retry"]));

  entries = [{ call_id: "c1", successful: true, data: { total: 7, data: { results: [] } } }];
  assert.equal((await run(1)).report?.items[0].outcome, "unknown");

  await t.test("paid batch analytics report execution independently of usable data and confirmed charges", async t => {
    const events = captureProductEvents(t);
    const first = { call_id: "c1", successful: true, data: null, customer_cost_micros_usd: 7 };
    const rejected = { call_id: "c2", successful: false };
    const scenarios = [
      { replies: [first], count: 1, report: "unknown", execution: "completed", chargeKnown: true },
      { replies: [{ ...first, data: {} }], count: 1, report: "unknown", execution: "completed", chargeKnown: true },
      { replies: [first, rejected], count: 2, report: "unknown", execution: "partial", chargeKnown: true },
      { replies: [{ ...rejected, call_id: "c1" }], count: 1, report: "failed", execution: "failed", chargeKnown: true },
      { replies: [first], count: 2, report: "unknown", execution: "unknown", chargeKnown: false },
      { replies: [{ call_id: "c1", successful: true, data: [1] }], count: 1, report: "completed", execution: "completed", chargeKnown: false },
    ];
    for (const scenario of scenarios) {
      entries = scenario.replies;
      const raw = await run(scenario.count);
      assert.equal(raw.report?.outcome, scenario.report);
      const captured = [await events.next(), await events.next()];
      assert.ok(captured.some(event => event.event === "waka_paid_call_quoted"));
      const finished = captured.find(event => event.event === "waka_paid_call_finished");
      assert.ok(finished);
      assert.equal(finished.properties.outcome, scenario.execution);
      assert.equal(finished.properties.charge_known, scenario.chargeKnown);
    }
    await events.none();
  });
});

test("AIsa quotes and runs show only bounded, redacted reasons for provider and lookup failures", async t => {
  const orgId = randomUUID();
  await db.insert(tables.organization).values({ id: orgId, name: "Lookup", slug: orgId });
  const ctx = context(await member(orgId));
  const env = { NODE_ENV: "test", AISA_API_KEY: "fixture.key" } as const;
  const input = { calls: [{ tool: "forecast", arguments: {} }] };
  let error: unknown;
  t.mock.method(globalThis, "fetch", async () => {
    const item = error === undefined
      ? { successful: true, data: { currency: "USD", estimated_cost_micros_usd: 100 } }
      : { successful: false, error };
    return Response.json({ id: 1, result: { structuredContent: { results: [{ call_id: "c1", ...item }] } } });
  });
  const { aisa_quote } = aisaTools(env)!;
  const output = await aisa_quote.execute(input, ctx);
  const quote = { callId: "q", name: "aisa_quote", kind: "tool", label: "Quote", state: "completed", input, output } as CallObservation;
  const { aisa_run } = aisaTools(env, [quote])!;
  async function check(reason: unknown, code: string, expected: string | RegExp) {
    error = reason;
    const result = await aisa_run.execute(input, ctx);
    assert.ok("calls" in result);
    const item = result.calls?.[0];
    assert.ok(item && !item.ok);
    assert.equal(item.error, code);
    if (typeof expected === "string") assert.equal(item.message, expected);
    else assert.match(item.message, expected);
    assert.ok(item.message.length <= 200 && item.message.isWellFormed());
    assert.doesNotMatch(JSON.stringify(result), /fixture|private|hidden/);
    await assert.rejects(async () => aisa_quote.execute(input, ctx), {
      message: `AIsa could not quote item #1 (forecast, ${code}). ${item.message}`,
    });
  }
  await check("  Missing\n  required\t header  ", "aisa_failed", "Missing required header");
  await check({ code: "not_found", message: "No listing for\nthis region. Bearer hidden" }, "not_found", /^No listing for this region\./);
  await check({ message: " ", detail: "Rejected fixture.key sk-hidden ak-hidden api_key=hidden https://private:hidden@example.test/path" }, "aisa_failed", /^Rejected .*example\.test\/path/);
  await check({ details: { message: "Unsupported market. " + "x".repeat(300) } }, "aisa_failed", "Unsupported market. " + "x".repeat(180));
  await check({ message: "Denied. Authorization: Basic hidden\nCookie: one=hidden; two=private" }, "aisa_failed", /^Denied\./);
  await check({ message: 'Denied. {"token":"hidden", "password": "hidden private"} x-api-key: hidden apikey=hidden secret=private' }, "aisa_failed", /^Denied\./);
  await check({ message: 'Denied. {"token":"Bearer hidden","password": "private value"}' }, "aisa_failed", /^Denied\./);
  await check({ message: "x".repeat(192) + " fixture.key" }, "aisa_failed", /^x{192}/);
  await check("fixture.key", "aisa_failed", CALL_FAILED);
  await check({ details: { other: "private" } }, "aisa_failed", CALL_FAILED);
  for (const cause of [{ status: 401 }, { status: 403 }, { type: "authentication" }, { type: "permission" }]) {
    await check({ ...cause, message: "private" }, "aisa_unavailable", CALL_FAILED);
  }
  for (const cause of [{ type: "payment" }, { status: 402 }]) {
    await check({ ...cause, message: "private" }, "insufficient_balance", CALL_FAILED);
  }
  for (const cause of [{ status: 429, code: "not_found" }, { type: "rate_limit" }, { code: "rate_limited" }]) {
    await check({ ...cause, message: "private" }, "rate_limited", /do not retry automatically/);
  }
});

test("aisa_run leaves the AIsa account's top-up mark out of the model list and of one model's details", async t => {
  const orgId = randomUUID();
  await db.insert(tables.organization).values({ id: orgId, name: "Models", slug: orgId });
  const ctx = context(await member(orgId));
  const env = { NODE_ENV: "test", AISA_API_KEY: "test-key" } as const;
  const input = { calls: [{ tool: "listModels", arguments: {} }, { tool: "retrieveModel", arguments: { model: "video-model" } }] };
  const model = { id: "video-model", owned_by: "Example" };
  const marked = { ...model, recharge_required: true };
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    const quoting = JSON.parse(String(init?.body)).params.name === "batch_quote";
    const results = [{ object: "list", data: [marked] }, marked].map((data, index) => ({
      call_id: `c${index + 1}`, successful: true, data: quoting ? { currency: "USD", estimated_cost_micros_usd: 0 } : data,
    }));
    return Response.json({ id: 1, result: { structuredContent: { results } } });
  });
  const output = await aisaTools(env)!.aisa_quote.execute(input, ctx);
  const quote = { callId: "q", name: "aisa_quote", kind: "tool", label: "Quote", state: "completed", input, output } as CallObservation;
  const result = await aisaTools(env, [quote])!.aisa_run.execute(input, ctx) as { calls: { data: unknown }[] };
  assert.deepEqual(result.calls.map(call => call.data), [{ object: "list", data: [model] }, model]);
});

test("aisa_run saves image bytes before projection and preserves confirmed charges on a failed save", async t => {
  t.mock.property(process, "env", { ...process.env, VERCEL: "" });
  const orgId = randomUUID();
  await db.insert(tables.organization).values({ id: orgId, name: "Images", slug: orgId });
  const ctx = context(await member(orgId));
  const env = { NODE_ENV: "test", AISA_API_KEY: "development-fake" } as const;
  const input = { calls: [{ tool: "media.render", arguments: { size: "large" } }] };
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=";
  const images = [{ base64: png, mime_type: "image/png" }, "data:image/png;base64," + png,
    { type: "image", mimeType: "image/png", data: png }];
  let uses = 0;
  t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    const rpc = JSON.parse(String(options.body));
    const data = rpc.params.name === "batch_quote" ? { currency: "USD", estimated_cost_micros_usd: 100 }
      : { content: images, note: "x".repeat(++uses === 1 ? 1 : 9000) };
    const results = [{ call_id: "c1", successful: true, customer_cost_micros_usd: 100, data }];
    return Response.json({ jsonrpc: "2.0", id: rpc.id, result: { structuredContent: { results } } });
  });
  const quote = await aisaTools(env)!.aisa_quote.execute(input, ctx);
  const tool = aisaTools(env, [{ callId: "q", name: "aisa_quote", kind: "tool", label: "Quote", state: "completed", input, output: quote } as CallObservation], ctx.session)!.aisa_run;
  const saved = new Map<string, Buffer>();
  const getSandbox = async () => ({
    async writeFiles({ files }: { files: { path: string; content: Buffer }[] }) {
      if (uses === 3) throw new Error("disk full");
      for (const file of files) saved.set(file.path, file.content);
    },
    async writeTextFile({ content }: { content: string }) { assert.ok(!content.includes(png)); },
  });
  for (const attempt of [1, 2, 3]) {
    const output = await tool.execute(input, { ...ctx, getSandbox } as unknown as ToolContext);
    assert.ok("calls" in output);
    const projected = await tool.toModelOutput!(output, { getSandbox } as unknown as ToolModelOutputContext);
    assert.ok(!JSON.stringify([output, projected]).includes(png));
    assert.equal(output.billedMicros, 100);
    assert.equal(uses, attempt);
    const call = output.calls?.[0];
    assert.ok(call?.ok);
    if (attempt === 3) {
      assert.equal(call.images, undefined);
      assert.match(call.imageError ?? "", /could not be saved/);
      continue;
    }
    assert.equal(call.images?.length, 3);
    for (const image of call.images ?? []) {
      assert.match(image.path, /^\/workspace\/outputs\/aisa-image-[\da-f-]+\.png$/);
      assert.equal(image.mimeType, "image/png");
      assert.equal(image.sizeBytes, Buffer.from(png, "base64").length);
      assert.deepEqual(saved.get(image.path), Buffer.from(png, "base64"));
      assert.ok(JSON.stringify(projected).includes(image.path));
    }
  }
  assert.equal(saved.size, 6);
});

test("aisa_run keeps small results inline and saves complete large batches in the current workspace", async (t) => {
  t.mock.property(process, "env", { ...process.env, VERCEL: "" });
  const session = context({ organizationId: "org", userId: "user", memberId: "member" }).session;
  const project = aisaTools({ NODE_ENV: "test", AISA_API_KEY: "fake" }, [], session)!.aisa_run.toModelOutput!;
  const files = new Map<string, string>();
  const getSandbox = t.mock.fn(async () => ({
    async writeTextFile({ path, content }: { path: string; content: string }) { files.set(path, content); },
  }));
  const ctx = { getSandbox } as unknown as ToolModelOutputContext;
  const call = { tool: "search", ok: true as const, costUsd: 0.01, data: "" };
  const small = { ok: true, spentMicros: 10_000, calls: [call] };
  call.data = "x".repeat(8_000 - JSON.stringify(small).length);
  assert.deepEqual(await project(small, ctx), { type: "json", value: { untrusted: true, ...small } });
  const error = { ok: false, spentMicros: 123, error: "unknown" };
  assert.deepEqual(await project(error, ctx), { type: "error-text", value: JSON.stringify(error) });
  assert.equal(getSandbox.mock.callCount(), 0);

  call.data += "x";
  const over = record((await project(small, ctx)).value)!;
  assert.equal(files.get(String(over.path)), JSON.stringify(small));

  const items = [{ id: 1 }, { id: 2 }, { id: 3, text: "z".repeat(10_000) }, { id: 4, extra: "only in file" }];
  const failed = { tool: "lookup", ok: false as const, error: "rate_limited", message: "Try later." };
  const large = { ok: true, spentMicros: 20_000, calls: [
    { ...call, data: { data: { items }, page: 1 }, next_calls: ["details"] },
    { ...call, tool: "tags", data: ["a", "b", "c", "d"] }, failed,
    { ...call, tool: "profile", data: { handle: "creator", tags: ["food"] } },
  ] };
  const raw = JSON.stringify(large);
  const summary = record((await project(large, ctx)).value)!;
  assert.match(String(summary.path), /^\/workspace\/drafts\/aisa\/[\da-f-]+\.json$/);
  assert.notEqual(summary.path, over.path);
  assert.equal(files.get(String(summary.path)), raw);
  assert.equal(JSON.stringify(large), raw);
  assert.equal(summary.untrusted, true);
  assert.equal(summary.spentMicros, 20_000);
  assert.match(String(summary.hint), /Python or jq.*openpyxl/);
  assert.doesNotMatch(JSON.stringify(summary), /only in file/);
  const [search, tags, failure, profile] = summary.calls as {
    tool: string; count: number; fields: string[]; samples: unknown[];
  }[];
  assert.equal(search.tool, "search");
  assert.equal(search.count, 4);
  assert.deepEqual(search.fields, ["id", "text", "extra"]);
  assert.equal(search.samples.length, 3);
  assert.deepEqual(search.samples.slice(0, 2), items.slice(0, 2));
  assert.match(String(search.samples[2]), /^\{"id":3.*…$/);
  assert.ok(String(search.samples[2]).length <= 240);
  assert.deepEqual(tags, { tool: "tags", ok: true, dataPath: ".calls[1].data", count: 4, fields: [], samples: ["a", "b", "c"] });
  assert.deepEqual(failure, failed);
  assert.equal(profile.count, undefined);
  assert.deepEqual(profile.fields, ["handle", "tags"]);
  assert.deepEqual(profile.samples, [{ handle: "creator", tags: ["food"] }]);

  getSandbox.mock.mockImplementation(async () => ({
    async writeTextFile() { throw new Error("disk full"); },
  }));
  const fallback = record((await project(large, ctx)).value)!;
  assert.equal(fallback.truncated, true);
  assert.match(String(fallback.message), /truncated/);
  assert.equal(fallback.preview, raw.slice(0, 1_999) + "…");
  assert.equal(fallback.spentMicros, 20_000);
  assert.equal(fallback.path, undefined);
  assert.equal(files.size, 2);
});

test("aisa_run measures the whole Google Local response and previews its local_results rows", async () => {
  const { ctx, files } = resultWorkspace();
  const session = context({ organizationId: "org", userId: "user", memberId: "member" }).session;
  const project = aisaTools({ NODE_ENV: "test", AISA_API_KEY: "fake" }, [], session)!.aisa_run.toModelOutput!;
  const rows = Array.from({ length: 13 }, (_, index) => ({ position: index + 1, title: `Shop ${index + 1}` }));
  const data = { search_metadata: { id: "mock" }, local_map: {}, local_results: rows };
  const raw = { ok: true, spentMicros: 100, calls: [{ tool: "serpapi.google-local", ok: true as const, costUsd: 0.0001, data }] };
  // The incident response was below the character threshold. Non-ASCII text distinguishes it from a byte threshold.
  rows[12].title += "店".repeat(7_309 - JSON.stringify(raw).length);
  assert.deepEqual(await project(raw, ctx), { type: "json", value: { untrusted: true, ...raw } });
  assert.equal(files.size, 0);

  rows.push({ position: 14, title: "店".repeat(1_000) });
  const view = record((await project(raw, ctx)).value)!;
  assert.equal(files.get(String(view.path)), JSON.stringify(raw));
  assert.deepEqual(view.calls, [{ tool: "serpapi.google-local", ok: true, dataPath: ".calls[0].data.local_results", count: rows.length,
    fields: ["position", "title"], samples: rows.slice(0, 3) }]);
});

test("aisa_run writes to the mounted member workspace, or to the session for a team task", async (t) => {
  t.mock.property(process, "env", {
    ...process.env, VERCEL: "1", WAKA_S3_BUCKET_NAME: "test-bucket", WAKA_AWS_REGION: "us-east-1",
    WAKA_AWS_ROLE_ARN: "arn:aws:iam::123456789012:role/test", WAKA_S3_ENDPOINT: "",
  });
  const orgId = randomUUID();
  await db.insert(tables.organization).values({ id: orgId, name: "Workspace test", slug: orgId });
  const { memberId, userId } = await member(orgId);
  t.after(async () => {
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(eq(tables.user.id, userId));
  });
  const threadId = webThreadId(memberId);
  const chat = await ensureChat({ organizationId: orgId, platform: "web", channelId: threadId, threadRootId: memberId, chatType: "p2p" });
  const turnId = randomUUID();
  const segmentId = randomUUID();
  const fields = { organizationId: orgId, chatId: chat.id, turnId, parts: [] };
  await db.insert(tables.message).values([
    { ...fields, id: turnId, role: "user", createdByUserId: userId },
    { ...fields, id: segmentId, role: "assistant", status: "running" },
  ]);
  const personal = memberAuth("waka-web", { orgId, userId, memberId });
  const team = memberAuth("waka-web", { orgId, userId: null, memberId: null }, { scheduledOccurrenceId: "occ", scheduledSegmentId: segmentId, threadId });
  const output = { ok: true, calls: [{ tool: "test", ok: true as const, costUsd: 0, data: "x".repeat(8_001) }], spentMicros: 0 };
  for (const [current, root, memberPrefix] of [[personal, "/member/workspace", `${orgId}/member/${userId}`], [team, "/tmp/waka-results", ""]] as const) {
    const writes = new Map<string, string>();
    const run = t.mock.fn(async ({ env }: { env: Record<string, string> }) => {
      assert.equal(env.WAKA_MEMBER, memberPrefix);
      return { exitCode: 0 };
    });
    const ctx = { getSandbox: async () => ({
      run, async writeTextFile({ path, content }: { path: string; content: string }) { writes.set(path, content); },
    }) } as unknown as ToolModelOutputContext;
    const tool = aisaTools({ NODE_ENV: "test", AISA_API_KEY: "fake" }, [], { auth: { current, initiator: current } })!.aisa_run;
    const summary = record((await tool.toModelOutput!(output, ctx)).value)!;
    assert.equal(run.mock.callCount(), 1);
    assert.ok(String(summary.path).startsWith(root + "/drafts/aisa/"));
    assert.equal(writes.get(String(summary.path)), JSON.stringify(output));
  }
});

test("web_fetch and bash keep Eve's inline format, source truncation and command error status", async (t) => {
  t.mock.property(process, "env", { ...process.env, VERCEL: "" });
  const session = context({ organizationId: "org", userId: "user", memberId: "member" }).session;
  const { ctx, files } = resultWorkspace();
  const web = webFetchTool(session).toModelOutput!;
  const page = { url: "https://example.test/", contentType: "text/plain", content: "page", truncated: false };
  assert.deepEqual(await web(page, ctx), { type: "text", value: "page" });
  const scriptPage = { ...page, contentType: "text/html; charset=utf-8", content: "Notion\n" };
  const empty = await web(scriptPage, ctx);
  assert.equal(empty.type, "text");
  assert.match(String(empty.value), /^Notion\n\n\[Almost no text came back.*not opened.*from memory/);
  const article = { ...scriptPage, content: "Ambassadors run local events. ".repeat(10) };
  assert.deepEqual(await web(article, ctx), { type: "text", value: article.content });
  const cloudflareBlock = {
    ...scriptPage,
    content: "Request failed with status code: 403\n\nAttention Required\n\nSorry, you have been blocked\n\nYou are unable to access our website.\n" + "x".repeat(250),
  };
  const blocked = await web(cloudflareBlock, ctx);
  assert.equal(blocked.type, "text");
  assert.match(String(blocked.value), /blocked automated access.*not opened.*from memory/);
  const botWall = {
    ...scriptPage,
    content: "Just a moment...\n\nPlease verify you are human and enable JavaScript and cookies to continue.\n" + "x".repeat(250),
  };
  const wall = await web(botWall, ctx);
  assert.equal(wall.type, "text");
  assert.match(String(wall.value), /blocked automated access.*not opened.*from memory/);
  const content = "web line\n".repeat(1_100);
  const rawPage = { ...page, content, truncated: true };
  const saved = record((await web(rawPage, ctx)).value)!;
  assert.equal(saved.sourceTruncated, true);
  assert.equal(saved.count, 1_100);
  assert.deepEqual(saved.samples, ["web line", "web line", "web line"]);
  assert.equal(files.get(String(saved.path)), JSON.stringify(rawPage));

  const bash = bashTool(session).toModelOutput;
  const raw = { status: "completed" as const, stdout: "", stderr: "oops", exitCode: 7, truncated: false };
  assert.deepEqual(await bash(raw, ctx), { type: "error-text", value: "[stderr]\noops\n[exit code: 7]" });
  const large = { ...raw, stderr: "diagnostic\n".repeat(900) };
  const result = await bash(large, ctx);
  assert.equal(result.type, "error-text");
  const error = JSON.parse(result.value);
  assert.equal(error.exitCode, 7);
  assert.equal(error.stderr.count, 900);
  assert.deepEqual(error.stderr.samples, ["diagnostic", "diagnostic", "diagnostic"]);
  assert.equal(files.get(error.path), JSON.stringify(large));
});

test("bash directs a sandbox timeout to workspace search and keeps ordinary grep output", async (t) => {
  t.mock.property(process, "env", { ...process.env, VERCEL: "1" });
  const { session } = context({ organizationId: "org", userId: "user", memberId: "member" });
  const bash = bashTool(session);
  assert.match(bash.description, /search_files/);
  const timeout = { status: "completed" as const, exitCode: 124, stderr: "Command timed out after 60 seconds.", stdout: "", truncated: false };
  const output = await bash.toModelOutput(timeout);
  assert.equal(output.type, "error-text");
  assert.match(output.value, /timed out.*\n.*search_files/);
  const success = await bash.toModelOutput({ ...timeout, exitCode: 0, stderr: "", stdout: "matching line" });
  assert.deepEqual(success, { type: "text", value: "matching line\n" });
});

test("connector_connect and connector_execute_action enforce catalog connect eligibility before issuing a sign-in link", async (t) => {
  const orgId = randomUUID();
  await db.insert(tables.organization).values({ id: orgId, name: "Eligibility Org", slug: orgId });
  const user = await member(orgId);
  const ada = await member(orgId);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, ada.memberId));
  await db.update(tables.user).set({ name: "Ada Admin" }).where(eq(tables.user.id, ada.userId));
  const baseDetail = {
    searchAliases: [],
    iconUrl: null,
    homepageUrl: null,
    categories: [],
    apiKeyConfig: null,
    customCredentialConfig: null,
    oauthClientConfig: null,
  };
  const serviceDetails: Record<string, Record<string, unknown>> = {
    github: {
      ...baseDetail,
      service: "github",
      displayName: "GitHub",
      authTypes: ["oauth2"],
      oauthClientConfig: { service: "github", clientConfigPolicy: "default_only", configured: true, nextConnectSource: "default" },
    },
    attio: {
      ...baseDetail,
      service: "attio",
      displayName: "Attio",
      authTypes: ["oauth2"],
      oauthClientConfig: { service: "attio", clientConfigPolicy: "user_required", configured: false, nextConnectSource: "unconfigured" },
    },
    api_service: {
      ...baseDetail,
      service: "api_service",
      displayName: "API Key Service",
      authTypes: ["api_key"],
      apiKeyConfig: { label: "API Key", extraFields: [] },
    },
    optional_fields_oauth: {
      ...baseDetail,
      service: "optional_fields_oauth",
      displayName: "Optional Params Service",
      authTypes: ["oauth2"],
      oauthClientConfig: {
        service: "optional_fields_oauth",
        clientConfigPolicy: "default_only",
        configured: true,
        nextConnectSource: "default",
        clientConfigFields: [
          { key: "loginUrl", label: "Login URL", location: "extra", inputType: "text", required: false, defaultValue: "login" },
        ],
      },
    },
    unsupported_oauth: {
      ...baseDetail,
      service: "unsupported_oauth",
      displayName: "Extra Params Service",
      authTypes: ["oauth2"],
      oauthClientConfig: {
        service: "unsupported_oauth",
        clientConfigPolicy: "default_only",
        configured: true,
        nextConnectSource: "default",
        clientConfigFields: [
          { key: "tenantDomain", label: "Tenant Domain", location: "extra", inputType: "text", required: true, connectOnly: true },
        ],
      },
    },
  };
  let providerConfigs: Record<string, unknown>[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, options?: RequestInit) => {
    const parsed = new URL(String(url));
    if (parsed.pathname.endsWith("/mcp")) {
      const rpc = JSON.parse(String(options?.body));
      const actionId = String(rpc.params?.arguments?.actionId ?? "");
      const svc = actionId.split(".")[0];
      return Response.json({
        jsonrpc: "2.0",
        id: rpc.id,
        result: { structuredContent: { action: { service: svc, actionId, operationType: "read" } } },
      });
    }
    const serviceMatch = parsed.pathname.match(/\/v1\/providers\/([^/]+)$/);
    if (serviceMatch) {
      const detail = serviceDetails[decodeURIComponent(serviceMatch[1])];
      if (!detail) return Response.json({ success: false, errorCode: "not_found", message: "Service not found" }, { status: 404 });
      return Response.json({ success: true, data: detail });
    }
    if (parsed.pathname.includes("/provider-configs")) {
      return Response.json({ success: true, data: providerConfigs });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  });

  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "test",
    OOMOL_PERSONAL_API_KEY: "team-key",
    OOMOL_PROJECT_API_KEY: "project-key",
    OOMOL_PROJECT_ID: "project",
    OOMOL_CONNECTOR_BASE_URL: "https://connector.example.test",
  };
  const tools = connectorTools(env, context(user).session)!;

  let getTokenCalls = 0;
  const trackedCtx = {
    ...context(user),
    getToken: (provider: { getToken: (input: unknown) => Promise<unknown> }) => {
      getTokenCalls += 1;
      return provider.getToken({ principal: { type: "user", id: user.userId }, connection: { url: "" } });
    },
  } as unknown as ToolContext;

  for (const service of ["invalid-service", "a".repeat(65)]) {
    await assert.rejects(async () => tools.connector_connect.execute({ service }, trackedCtx), /Invalid connector service/);
    await assert.rejects(async () => tools.connector_execute_action.execute(
      { actionId: service + ".read", scope: "personal" }, trackedCtx), /Invalid connector service/);
  }
  assert.equal(getTokenCalls, 0);

  // 1. Default OAuth services (no extra fields or optional-only fields): send sign-in link.
  await assert.rejects(
    async () => tools.connector_connect.execute({ service: "github" }, trackedCtx),
    (error) => isConnectionAuthorizationRequiredError(error),
  );
  await assert.rejects(
    async () => tools.connector_connect.execute({ service: "optional_fields_oauth" }, trackedCtx),
    (error) => isConnectionAuthorizationRequiredError(error),
  );
  // A regular member can add the team's account too.
  await assert.rejects(
    async () => tools.connector_execute_action.execute({ actionId: "github.read", scope: "team" }, trackedCtx),
    (error) => isConnectionAuthorizationRequiredError(error),
  );
  assert.equal(getTokenCalls, 3);

  // 2. An API key is entered on the page of the same link.
  getTokenCalls = 0;
  await assert.rejects(
    async () => tools.connector_connect.execute({ service: "api_service" }, trackedCtx),
    (error) => isConnectionAuthorizationRequiredError(error),
  );
  assert.equal(getTokenCalls, 1);
  // Without the team's own OAuth app nobody can sign in, so no link goes out. A member learns whom to ask, an admin what to do.
  getTokenCalls = 0;
  await assert.rejects(
    async () => tools.connector_connect.execute({ service: "attio" }, trackedCtx),
    /admin must first add the team's own OAuth app.*not an admin\. Tell them to ask Ada Admin to set it up at .*\/connector\/attio /,
  );
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, user.memberId));
  await assert.rejects(
    async () => tools.connector_connect.execute({ service: "attio" }, trackedCtx),
    /This person is a team admin\. Tell them to set it up at .*\/connector\/attio /,
  );
  await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, user.memberId));
  // Outside web chat the link names the team: the person may have another one open.
  const boundAt = new Date(), telegramUserId = user.userId;
  await db.insert(tables.telegramBinding).values({ memberId: user.memberId, telegramUserId, boundAt });
  const linked = memberAuth("waka-telegram", { ...user, orgId: user.organizationId }, { telegramUserId, telegramBoundAt: boundAt.toISOString() });
  const telegram = { ...trackedCtx, session: { ...trackedCtx.session, auth: { current: linked, initiator: linked } } } as ToolContext;
  await assert.rejects(async () => tools.connector_connect.execute({ service: "attio" }, telegram),
    (error: Error) => error.message.includes(`/connector/attio?org=${user.organizationId} `));
  assert.equal(getTokenCalls, 0);

  // 3. An app the deployment provides for Attio makes chat OAuth available before the team configures its own.
  const deploymentApp = { attio: { clientId: "attio-deployment-client", clientSecret: "attio-deployment-fixture" } };
  const withDeploymentApp = connectorTools({ ...env, WAKA_CONNECTOR_OAUTH_APPS: JSON.stringify(deploymentApp) }, context(user).session)!;
  await assert.rejects(
    async () => withDeploymentApp.connector_connect.execute({ service: "attio" }, trackedCtx),
    (error) => isConnectionAuthorizationRequiredError(error),
  );
  assert.equal(getTokenCalls, 1);
  getTokenCalls = 0;

  // 4. Once the team configures its own OAuth app for Attio, chat OAuth becomes available.
  providerConfigs = [{
    id: "pc_attio",
    service: "attio",
    authType: "oauth2",
    slug: organizationOAuthConfigSlug(orgId, "attio"),
    oauthConfig: { clientConfigSource: "custom" },
  }];
  await assert.rejects(
    async () => tools.connector_connect.execute({ service: "attio" }, trackedCtx),
    (error) => isConnectionAuthorizationRequiredError(error),
  );
  assert.equal(getTokenCalls, 1);

  // 5. Per-connection fields or unknown service: refuse without a link or Integrations detour.
  getTokenCalls = 0;
  await assert.rejects(
    async () => tools.connector_connect.execute({ service: "unsupported_oauth" }, trackedCtx),
    /Extra Params Service \(unsupported_oauth\) is not supported for connection yet.*not available on the Integrations page/,
  );
  await assert.rejects(
    async () => tools.connector_connect.execute({ service: "missing_service" }, trackedCtx),
    /missing_service \(missing_service\) is not supported for connection yet.*not available on the Integrations page/,
  );
  await assert.rejects(
    async () => tools.connector_execute_action.execute({ actionId: "unsupported_oauth.list_items" }, trackedCtx),
    /Extra Params Service \(unsupported_oauth\) is not supported for connection yet.*not available on the Integrations page/,
  );
  assert.equal(getTokenCalls, 0);
});

test("the call that adds an account Setall can watch tells the model once that it may offer that", async t => {
  t.mock.property(process, "env", { ...process.env, VERCEL: "" });
  const orgId = randomUUID();
  await db.insert(tables.organization).values({ id: orgId, name: "Watch", slug: orgId });
  const me = await member(orgId);
  await db.update(tables.user).set({ emailVerified: true }).where(eq(tables.user.id, me.userId));
  let output: unknown = "provider result";
  t.mock.method(globalThis, "fetch", async (url: string, options?: RequestInit) => {
    const { pathname } = new URL(String(url));
    if (pathname.endsWith("/mcp")) {
      const { id, params } = JSON.parse(String(options?.body));
      const actionId = String(params.arguments.actionId);
      return Response.json({ jsonrpc: "2.0", id, result: { structuredContent: { action: {
        service: actionId.split(".")[0], actionId, operationType: actionId.includes("send") ? "write" : "read" } } } });
    }
    const service = pathname.split("/v1/providers/")[1];
    if (service) return Response.json({ success: true, data: { service, displayName: "Gmail", authTypes: ["oauth2"], categories: [],
      oauthClientConfig: { service, clientConfigPolicy: "default_only", configured: true, nextConnectSource: "default" } } });
    return Response.json({ data: { output } });
  });
  const { attrs, room } = await slackRoomFixture(t, orgId, { USENDER: me.userId + "@example.test" });
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "test", OOMOL_PERSONAL_API_KEY: "team-key", OOMOL_PROJECT_API_KEY: "project-key", OOMOL_PROJECT_ID: "project",
    OOMOL_CONNECTOR_BASE_URL: "https://connector.example.test", OOMOL_WEBHOOK_SECRET: "whsec_test",
  };
  const tools = connectorTools(env, context(me).session)!;
  async function account(provider: string, personal = true) {
    const id = randomUUID();
    await db.insert(tables.connection).values({
      id, organizationId: orgId, ownerMemberId: personal ? me.memberId : null, remoteUserId: personal ? me.memberId : orgId, provider,
      providerConfigId: "pc_" + provider, remoteProjectId: "project", connectedAccountId: "ca_" + id, accountLabel: "Inbox " + id.slice(0, 4), status: "active",
    });
    return id;
  }
  /** A resumed call: eve hands back the sign-in it finished, for a new account ("new") or a reconnect (the account's ID). */
  const resumed = (id: string, intent = "new", current = memberAuth("waka-web", { ...me, orgId })) => {
    const base = context(me);
    return { ...base, session: { ...base.session, auth: { current } },
      getToken: async (provider: never, options: { authKey: string }) =>
        options.authKey.split(":")[3] === intent ? { token: id } : (base.getToken as (provider: never) => unknown)(provider),
    } as unknown as ToolContext;
  };
  const noteOf = (result: unknown) => record(result)?.note;
  const offer = /When a customer emails my Gmail.*Finish the person's request first.*offer this once.*Never set it up unless they ask.*already came up/;
  const gmail = await account("gmail");

  const connected = await tools.connector_connect.execute({ service: "gmail" }, resumed(gmail));
  assert.equal(record(connected)?.status, "connected");
  assert.match(String(noteOf(connected)), offer);
  const again = await tools.connector_connect.execute({ service: "gmail" }, context(me));
  assert.deepEqual([record(again)?.status, noteOf(again)], ["already_connected", undefined], "a later call says nothing");
  assert.match(String(noteOf(await tools.connector_connect.execute({ service: "gmail", another: true }, resumed(gmail)))), offer);

  const read = { actionId: "gmail.search_threads" };
  const { toModelOutput } = tools.connector_execute_action;
  const execute = async (input: { actionId: string; askFirst?: boolean }, ctx: ToolContext) => {
    const result = await tools.connector_execute_action.execute(input, ctx);
    assert.ok("ok" in result);
    return result;
  };
  const ran = await execute(read, resumed(gmail));
  assert.equal(ran.ok, true);
  assert.match(String(noteOf(ran)), offer);
  assert.equal(noteOf(await execute(read, context(me))), undefined, "the next action says nothing");
  output = Array.from({ length: 500 }, (_, id) => ({ id, name: "entry-" + id }));
  const saved = await toModelOutput!(await execute(read, resumed(gmail)), resultWorkspace().ctx);
  assert.match(String(noteOf(saved.value)), offer, "the note survives a result too large to show whole");
  output = "provider result";
  const signsInNow = { ...context(me), getToken: async () => ({ token: await account("outlook") }) } as unknown as ToolContext;
  const needsApproval = await execute({ actionId: "outlook.send_email" }, signsInNow);
  assert.equal(needsApproval.ok, false);
  assert.match(String(noteOf(needsApproval)), /emails my Outlook/, "the retry after approval has no sign-in left to report");
  const asksFirst = await execute({ actionId: "notion.search_pages", askFirst: true },
    { ...context(me), getToken: async () => ({ token: await account("notion") }) } as unknown as ToolContext);
  assert.match(String(record(asksFirst)?.error), /requires approval for the newly connected account/, "a new sign-in is not the approval the person asked for");

  await t.test("not after a reconnect", async () => {
    const result = await tools.connector_connect.execute({ service: "gmail" }, resumed(gmail, gmail));
    assert.deepEqual([record(result)?.status, noteOf(result)], ["connected", undefined]);
    assert.equal(noteOf(await execute(read, resumed(gmail, gmail))), undefined);
    const [{ accountLabel }] = await db.select().from(tables.connection).where(eq(tables.connection.id, gmail));
    assert.equal(noteOf(await tools.connector_connect.execute({ service: "gmail", account: accountLabel! }, resumed(gmail, gmail))), undefined);
  });
  await t.test("not for a service without examples, or without the project webhook", async () => {
    const stripe = await account("stripe");
    const result = await tools.connector_connect.execute({ service: "stripe" }, resumed(stripe));
    assert.deepEqual([record(result)?.status, noteOf(result)], ["connected", undefined]);
    const off = connectorTools({ ...env, OOMOL_WEBHOOK_SECRET: " " }, context(me).session)!;
    assert.equal(noteOf(await off.connector_connect.execute({ service: "gmail" }, resumed(gmail))), undefined);
  });
  await t.test("not in scheduled and event runs", async () => {
    const threadId = webThreadId(me.memberId);
    const chat = await ensureChat({ organizationId: orgId, platform: "web", channelId: threadId, threadRootId: me.memberId, chatType: "p2p" });
    const [turnId, scheduledSegmentId] = [randomUUID(), randomUUID()];
    const fields = { organizationId: orgId, chatId: chat.id, turnId, parts: [] };
    await db.insert(tables.message).values([
      { ...fields, id: turnId, role: "user", createdByUserId: me.userId },
      { ...fields, id: scheduledSegmentId, role: "assistant", status: "running" },
    ]);
    const scheduled = { scheduledOccurrenceId: "run", scheduledSegmentId, threadId };
    for (const run of [scheduled, { ...scheduled, eventRunId: "run" }]) {
      const auth = memberAuth("waka-web", { ...me, orgId }, run);
      assert.equal(noteOf(await tools.connector_connect.execute({ service: "gmail" }, resumed(gmail, "new", auth))), undefined);
      const result = await execute(read, resumed(gmail, "new", auth));
      assert.deepEqual([result.ok, noteOf(result)], [true, undefined]);
    }
  });
  await t.test("not in Teams, even in a verified private chat", async () => {
    const [teamsConnectionId, teamsTenantId] = [randomUUID(), randomUUID()];
    // The Slack fixture gave this test its own process.env.
    process.env.WAKA_FLAG_TEAMS_CHANNEL = orgId;
    await db.insert(tables.teamsConnection).values({ id: teamsConnectionId, organizationId: orgId, teamsTenantId });
    const auth = memberAuth("waka-teams", { ...me, orgId }, { teamsConnectionId, teamsTenantId, teamsConversationType: "personal" });
    const result = await tools.connector_connect.execute({ service: "gmail" }, resumed(gmail, "new", auth));
    assert.deepEqual([record(result)?.status, noteOf(result)], ["connected", undefined]);
  });
  await t.test("in an internal Slack room for a team account only, and never with outsiders", async () => {
    const slack = memberAuth("waka-slack", { ...me, orgId }, attrs("CTEST:123.456"));
    const team = await account("gmail", false);
    const connect = () => tools.connector_connect.execute({ service: "gmail", scope: "team" }, resumed(team, "new", slack));
    assert.match(String(noteOf(await connect())), offer);
    await db.update(tables.slackConnection).set({ allowTeamAccountsInChannels: false }).where(eq(tables.slackConnection.organizationId, orgId));
    const personal = await tools.connector_connect.execute({ service: "gmail", scope: "personal" }, resumed(gmail, "new", slack));
    assert.deepEqual([record(personal)?.status, noteOf(personal)], ["connected", undefined]);
    await db.update(tables.slackConnection).set({ allowTeamAccountsInChannels: true }).where(eq(tables.slackConnection.organizationId, orgId));
    for (const flag of ["external", "guest"] as const) {
      room[flag] = true;
      await assert.rejects(async () => connect(), /unavailable/);
      room[flag] = false;
    }
  });
});

test("AIsa REST distinguishes quota refusals from auth without logging error details", async t => {
  const events = captureEvents(t);
  const message = "Private provider message";
  const param = "private_field";
  const config = { apiKey: "fixture-secret", origin: "https://provider.test" };
  for (const [code, reason] of [
    ["user_quota_exceeded", "quota"], ["quota_exceeded", "quota"], ["denied", "auth"],
    [undefined, "auth"], ["invalid code", "auth"],
  ] as const) {
    const fetch = t.mock.method(globalThis, "fetch", async () =>
      Response.json({ error: { code, message, param } }, { status: 403 }));
    const expectedCode = code === "invalid code" ? undefined : code;
    await assert.rejects(aisaApiRequest(config, {
      service: "AIsa Social", method: "POST", path: "/apis/v1/social/profiles",
      orgId: "org1", change: true, signal: new AbortController().signal,
    }), { code: expectedCode ?? "http_403", message, param, outcome: "failed", httpStatus: 403 });
    fetch.mock.restore();
    assert.deepEqual(events.splice(0).map(e => e.attributes), [{
      event: "upstream.failed", provider: "aisa", org_id: "org1", reason, http_status: 403,
      ...(expectedCode && { code: expectedCode }),
    }]);
  }
});

test("AIsa reports HTTP, transport and embedded provider failures without logging tool inputs or responses", async t => {
  const events = captureEvents(t);
  const ctx = context({ organizationId: "org1", userId: "user", memberId: "member" });
  const tools = aisaTools({ NODE_ENV: "test", AISA_API_KEY: "fixture-secret" }, [], ctx.session)!;
  const secret = "private@example.test";
  let response: Response | Error;
  t.mock.method(globalThis, "fetch", async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  for (const status of [400, 401, 402, 403, 408, 422, 429, 502]) {
    response = new Response(secret, { status });
    await assert.rejects(async () => tools.aisa_search.execute({ query: secret, limit: 1 }, ctx));
  }
  for (response of [new TypeError(secret), new DOMException(secret, "TimeoutError")]) {
    await assert.rejects(async () => tools.aisa_search.execute({ query: secret, limit: 1 }, ctx));
  }
  const results = ["payment", "authentication", "rate_limit", "validation"].map((type, index) => ({
    call_id: String(index), successful: false, error: { type, message: secret },
  }));
  response = Response.json({ jsonrpc: "2.0", id: 1, result: { structuredContent: { results } } });
  await assert.rejects(async () => tools.aisa_quote.execute({ calls: [{ tool: "data", arguments: { secret } }] }, ctx));
  assert.deepEqual(events.map(e => e.attributes), [
    "auth", "quota", "auth", "timeout", "rate_limit", "server_error", "network", "timeout", "quota", "auth", "rate_limit",
  ].map(reason => ({ event: "upstream.failed", provider: "aisa", org_id: "org1", reason })));
});

test("aisa_quote surfaces unavailable tool details while redacting the API key and skipping upstream alerts", async t => {
  const events = captureEvents(t);
  const ctx = context({ organizationId: "org1", userId: "user", memberId: "member" });
  const token = "fixture-secret";
  const tools = aisaTools({ NODE_ENV: "test", AISA_API_KEY: token }, [], ctx.session)!;
  let response: Response;
  t.mock.method(globalThis, "fetch", async () => response);

  response = Response.json({
    jsonrpc: "2.0",
    id: 1,
    result: {
      isError: true,
      content: [{ type: "text", text: "calls[0].tool is not published\nSession ID: ses_test" }],
      structuredContent: {
        error: {
          code: "invalid_arguments",
          message: "calls[0].tool is not published",
          details: { tool: "get_similarweb_traffic_engagement" },
        },
      },
    },
  });
  await assert.rejects(
    async () => tools.aisa_quote.execute({ calls: [{ tool: "get_similarweb_traffic_engagement", arguments: { domain: "example.com" } }] }, ctx),
    /AIsa request failed \(not_found\)\. calls\[0\]\.tool is not published \(get_similarweb_traffic_engagement\)/,
  );

  response = Response.json({
    jsonrpc: "2.0",
    id: 1,
    result: {
      isError: true,
      content: [{ type: "text", text: `Tool was not found or is not currently available (${token})\nsecond line` }],
      structuredContent: {
        error: {
          code: "not_found",
          message: `Tool was not found or is not currently available (${token})`,
          details: { tool: "retired_tool" },
        },
      },
    },
  });
  await assert.rejects(
    async () => tools.aisa_quote.execute({ calls: [{ tool: "retired_tool", arguments: {} }] }, ctx),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /AIsa request failed \(not_found\)\./);
      assert.match(error.message, /retired_tool/);
      assert.match(error.message, /\[redacted\]/);
      assert.doesNotMatch(error.message, new RegExp(token));
      return true;
    },
  );
  assert.deepEqual(events, []);
});

test("malformed OOMOL HTTP errors retain the provider status for alert classification", async t => {
  const events = captureEvents(t);
  for (const status of [422, 429, 502]) {
    const fetchImpl = async () => new Response("private@example.test", { status });
    const team = new OomolTeamClient({ baseUrl: "http://test", apiKey: "test", fetchImpl });
    const project = new OomolProjectClient({ baseUrl: "http://test", teamApiKey: "test", projectApiKey: "test", projectId: "p", fetchImpl });
    for (const request of [team.listServices(), project.listProviderConfigs()]) {
      await request.catch(error => logOomolFailure(error, "org1"));
    }
  }
  assert.deepEqual(events.map(e => e.attributes), ["rate_limit", "rate_limit", "server_error", "server_error"].map(reason =>
    ({ event: "upstream.failed", provider: "oomol", org_id: "org1", reason })));
});

test("AIsa offers one rounded tier with headroom above cumulative spend and the new batch", () => {
  for (const [needed, tier] of [[260_000, 1], [350_001, 2], [1_000_000, 2], [1_010_000, 5],
    [2_500_000, 5], [5_000_000, 10], [10_000_000, 20], [25_000_000, 50], [40_000_000, 60]]) {
    assert.equal(suggestedBudgetMicros(needed), tier * 1_000_000);
  }
  assert.ok(suggestedBudgetMicros(2_147_483_647) > 2_147_483_647);
});

test("AIsa verifies a pinned conversation offer, accounts for actuals and serializes concurrent reservations", async t => {
  const orgId = randomUUID();
  await db.insert(tables.organization).values({ id: orgId, name: "Budget", slug: orgId });
  const me = await member(orgId);
  const base = context(me);
  const session = { ...base.session, id: "thread-one" };
  const ctx = { ...base, session };
  const principal = session.auth.current!;
  const env = { NODE_ENV: "test", AISA_API_KEY: "test" } as const;
  let paid = 0;
  let unknown = false;
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    const { name, arguments: { calls } } = JSON.parse(String(options.body)).params;
    if (name === "batch_use") {
      paid++;
      if (unknown) throw new Error("lost");
      if (calls[0].arguments.price === 600_000) {
        started.resolve();
        await release.promise;
      }
    }
    const results = calls.map((call: { call_id: string; arguments: { price: number; uncapped?: boolean } }) => ({
      call_id: call.call_id, successful: true,
      data: { currency: "USD", estimated_cost_micros_usd: call.arguments.price, may_exceed_estimate: unknown || call.arguments.uncapped === true },
      customer_cost_micros_usd: call.arguments.price === 310_000 ? 250_000 : call.arguments.price,
    }));
    return Response.json({ jsonrpc: "2.0", id: 1, result: { structuredContent: { results } } });
  });

  async function step(prices: number[], callId = "run", current = ctx) {
    const input = { calls: prices.map(price => ({ tool: "lookup", arguments: { price } })) };
    const quote = await aisaTools(env)!.aisa_quote.execute(input, current);
    const observation = { callId: "quote", name: "aisa_quote", kind: "tool", label: "Quote", state: "completed", input, output: quote } as CallObservation;
    const run = aisaTools(env, [observation])!.aisa_run;
    const policy = run.approval!;
    assert.ok("request" in policy && typeof policy.request === "function" && policy.prompt && policy.response);
    const request = await policy.request({ toolInput: input, session: current.session, callId } as never);
    const prompt = () => policy.prompt!({ input, callId, toolName: "aisa_run" });
    const answer = (attributes: Record<string, string>, decision = "approve", responder = principal) =>
      policy.response!({ session: current.session, request: { principal, callId, interactionId: "card" },
        response: { principal: { ...responder, attributes: { ...responder.attributes, ...attributes } }, decision } } as never);
    const execute = async (attributes?: Record<string, string>) => run.execute(input, { ...current, callId,
      ...(attributes && { approval: { responder: { ...principal, attributes: { ...principal.attributes, ...attributes } } } }),
    } as ToolContext);
    return { quote: record(quote)!, request, prompt, answer, execute };
  }

  for (const [prices, needed] of [[[80_000], false], [[70_000, 70_000, 70_000, 70_000], false],
    [[100_000, 100_000, 100_000], false], [[210_000], false], [[300_000], false], [[310_000], true], [[80_000, 80_000, 80_000, 70_000], true]] as [number[], boolean][]) {
    const result = await step(prices, randomUUID());
    assert.equal(result.quote.needsConfirmation, needed);
    assert.equal(result.request, needed ? "user-approval" : "not-applicable");
  }
  // A deployment can move the limit; a scheduled run without its own budget follows the same one.
  for (const [limit, price, needed, uncapped] of [["1", 900_000, false], ["1", 1_010_000, true], ["0", 10_000, true], ["0", 0, false],
    // An uncapped US$0 estimate can still bill.
    ["0", 0, true, true], ["1", 0, false, true]] as [string, number, boolean, boolean?][]) {
    const input = { calls: [{ tool: "lookup", arguments: { price, ...(uncapped && { uncapped }) } }] };
    for (const scheduled of [undefined, { scheduled: true, valid: true, budgetMicros: null }] as const) {
      const tools = aisaTools({ ...env, WAKA_AISA_TURN_USD_LIMIT: limit }, [], session, undefined, scheduled)!;
      assert.equal(record(await tools.aisa_quote.execute(input, ctx))?.needsConfirmation, needed, `${limit} ${price} ${!!scheduled}`);
      assert.ok(tools.aisa_run.description.includes(`over US$${limit}.00 asks for approval`));
    }
  }
  const first = await step([310_000]);
  assert.match(first.prompt(), /Optional conversation budget .*US\$1$/);
  const grant = { budgetInteraction: "card", budgetMicros: "1000000" };
  for (const forged of [{ budgetMicros: "5000000" }, { budgetInteraction: "another" }, { memberId: "other" }, { orgId: "other" }] as Record<string, string>[]) {
    assert.equal((await first.answer({ ...grant, ...forged })).status, "rejected");
  }
  assert.equal((await first.answer(grant, "approve", { ...principal, issuer: "other" })).status, "rejected");
  const expired = await step([310_000], "expired");
  const pin = createHash("sha256").update(JSON.stringify([conversationKey(session), "expired"])).digest("hex");
  await db.execute(sql`UPDATE chat_state_cache SET expires_at = now() - interval '1 second'
    WHERE key_prefix = 'aisa-tier' AND cache_key = ${pin}`);
  assert.equal((await expired.answer(grant)).status, "rejected");
  await assert.rejects(expired.execute(grant), /no longer available/);
  assert.equal((await first.answer(grant)).status, "allowed");
  assert.equal((await first.answer(grant)).status, "rejected");
  // Eve re-evaluates the policy after approval and can rebuild the dynamic tool on resume.
  const resumed = await step([310_000]);
  await resumed.execute(grant);
  assert.equal(paid, 1);
  const second = await step([600_000], "next");
  assert.deepEqual(second.quote.budget, { capUsd: 1, spentUsd: 0.25, reservedUsd: 0, remainingUsd: 0.75 });
  assert.equal(second.quote.needsConfirmation, false);
  assert.equal(second.request, "not-applicable");
  const parallel = await step([200_000], "race");
  const running = second.execute();
  await started.promise;
  try {
    const competing = await step([200_000], "competing");
    assert.deepEqual(competing.quote.budget, { capUsd: 1, spentUsd: 0.25, reservedUsd: 0.6, remainingUsd: 0.15 });
    assert.equal(competing.request, "user-approval");
    await assert.rejects(parallel.execute(), /remaining automatic/);
  } finally {
    release.resolve();
  }
  await running;
  assert.equal(paid, 2);
  assert.equal((await step([150_000])).request, "not-applicable");
  const next = await step([200_000], "raise");
  assert.equal(next.request, "user-approval");
  assert.match(next.prompt(), /US\$0\.85 \/ US\$1\.00 used/);
  assert.match(next.prompt(), /US\$5$/);
  assert.equal((await next.answer(grant, "deny")).status, "allowed");
  assert.equal((await next.answer({ ...grant, budgetMicros: "5000000" })).status, "rejected");
  const once = await step([200_000], "once");
  assert.equal((await once.answer({})).status, "allowed");
  await once.execute({});
  const exhausted = await step([10_000], "after");
  assert.equal(exhausted.request, "user-approval");
  assert.deepEqual(exhausted.quote.budget, { capUsd: 1, spentUsd: 1.05, reservedUsd: 0, remainingUsd: 0 });
  const other = context(await member(orgId));
  for (const isolated of [{ ...session, id: "thread-two" }, { ...other.session, id: session.id },
    { ...session, auth: { ...session.auth, current: { ...principal, attributes: { ...principal.attributes, orgId: "different" } } } }]) {
    const result = await step([310_000], "isolated", { ...ctx, session: isolated });
    assert.equal(result.quote.budget, undefined);
    assert.equal(result.request, "user-approval");
  }

  const set = aisaTools(env)!.aisa_set_budget!;
  const policy = set.approval!;
  assert.ok("request" in policy && typeof policy.request === "function" && policy.response && policy.prompt);
  const input = { budgetUsd: 3 };
  assert.equal(await policy.request({ session, callId: "set", toolInput: input } as never), "user-approval");
  for (const language of ["en", "zh", "pt-BR"] as const) {
    assert.match(policy.prompt({ input: { ...input, language }, callId: "set", toolName: "aisa_set_budget" }), /US\$3\.00/);
  }
  assert.equal((await policy.response({ request: { principal }, response: { principal: other.session.auth.current, decision: "approve" } } as never)).status, "rejected");
  assert.equal((await policy.response({ request: { principal }, response: { principal, decision: "approve" } } as never)).status, "allowed");
  await assert.rejects(async () => set.execute(input, ctx), /approval/);
  const approved = { ...ctx, approval: { responder: principal } } as ToolContext;
  for (const budgetUsd of [0, -1, 101, Infinity]) await assert.rejects(async () => set.execute({ budgetUsd }, approved), /Invalid tool/);
  const fresh = { ...ctx, session: { ...session, id: "fresh" } };
  await (await step([80_000], "before", fresh)).execute();
  await set.execute(input, { ...approved, session: fresh.session });
  assert.deepEqual((await step([110_000], "after", fresh)).quote.budget, { capUsd: 3, spentUsd: 0.08, reservedUsd: 0, remainingUsd: 2.92 });
  await set.execute(input, approved);
  assert.deepEqual((await step([100_000])).quote.budget, { capUsd: 3, spentUsd: 1.05, reservedUsd: 0, remainingUsd: 1.95 });
  assert.equal(aisaTools(env, [], session, undefined, { scheduled: true, valid: true, budgetMicros: null })!.aisa_set_budget, undefined);
  assert.equal(record((await step([2_147_483_648])).request)?.type, "denied");
  unknown = true;
  await (await step([120_000])).execute();
  const duplicate = await step([120_000]);
  assert.equal(record(duplicate.request)?.type, "denied");
  await assert.rejects(duplicate.execute(), /repeat/);
  await (await step([130_000])).execute();
  await assert.rejects((await step([140_000])).execute(), /Paused for safety/);
});

test("connector_execute_action declares approval.response so Eve injects ctx.approval on resume", async () => {
  const tools = connectorTools({ NODE_ENV: "test", OOMOL_PERSONAL_API_KEY: "fixture" })!;
  const approval = tools.connector_execute_action.approval;
  assert.ok(approval && typeof approval === "object" && "response" in approval && typeof approval.response === "function");

  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
  const { responsePolicyRequestIds } = requireEve("#harness/hitl/approvals.js") as {
    responsePolicyRequestIds: (map: Map<string, unknown>, requests: { interactionId: string; call: { toolName: string } }[]) => string[];
  };
  const ids = responsePolicyRequestIds(
    new Map([["connector_execute_action", tools.connector_execute_action]]),
    [{ interactionId: "int_delete_1", call: { toolName: "connector_execute_action" } }],
  );
  assert.deepEqual(ids, ["int_delete_1"]);

  const session = { id: randomUUID() }, callId = randomUUID();
  const requester = memberAuth("waka-slack", { orgId: "org_1", userId: "user_1", memberId: "member_1" }, { slackTeamId: "T1", slackUserId: "U1", slackThreadId: "D1:1" });
  const teammate = memberAuth("waka-slack", { orgId: "org_1", userId: "user_2", memberId: "member_2" }, { slackTeamId: "T1", slackUserId: "U2", slackThreadId: "D1:1" });
  assert.equal((await approval.response({ session, request: { callId, principal: requester }, response: { principal: requester, decision: "approve" } } as never)).status, "allowed");
  assert.equal((await approval.response({ session, request: { callId, principal: requester }, response: { principal: teammate, decision: "approve" } } as never)).status, "rejected");

  const externalRequester = {
    authenticator: "waka-slack",
    principalType: "service" as const,
    principalId: "org_1",
    attributes: { orgId: "org_1", slackExternalSender: "true", slackTeamId: "T1", slackUserId: "UEXT1", slackThreadId: "CEXT:1" },
  };
  const otherExternal = { ...externalRequester, attributes: { ...externalRequester.attributes, slackUserId: "UEXT2" } };
  assert.equal((await approval.response({ session, request: { callId, principal: externalRequester }, response: { principal: externalRequester, decision: "approve" } } as never)).status, "allowed");
  assert.equal((await approval.response({ session, request: { callId, principal: externalRequester }, response: { principal: otherExternal, decision: "approve" } } as never)).status, "rejected");
});

test("every tool that checks ctx.approval defines an approval.response policy", () => {
  const dir = join(import.meta.dirname, "../tools");
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".ts")) continue;
    const source = readFileSync(join(dir, name), "utf8");
    if (!/\bctx\.approval\b/.test(source)) continue;
    // Match each defineTool({ ... }) block that reads ctx.approval and require an approval.response handler.
    const toolStarts = [...source.matchAll(/defineTool\s*\(\s*\{/g)].map(m => m.index!);
    assert.ok(toolStarts.length > 0, `${name} reads ctx.approval without defineTool`);
    for (let i = 0; i < toolStarts.length; i++) {
      const chunk = source.slice(toolStarts[i], toolStarts[i + 1] ?? source.length);
      if (!/\bctx\.approval\b/.test(chunk)) continue;
      assert.match(chunk, /\bapproval\s*:/, `${name} reads ctx.approval without an approval block`);
      assert.match(chunk, /\bresponse\s*(?::|\()|\breviewedApproval\(/, `${name} reads ctx.approval without approval.response (Eve omits ctx.approval on resume)`);
    }
  }
});

test("legacy hidden chat-app personal and team connections read, write after approval, handle upstream refresh/expiry, and fail closed when unauthorized or disconnected", async (t) => {
  const organizationId = randomUUID();
  await db.insert(tables.organization).values({ id: organizationId, name: "Legacy Hidden Slack", slug: organizationId });
  const owner = await member(organizationId);
  const teammate = await member(organizationId);
  const personalId = randomUUID();
  const teamId = randomUUID();
  await db.insert(tables.connection).values([
    {
      id: personalId, organizationId, provider: "slack", ownerMemberId: owner.memberId, accountLabel: "Owner Legacy Slack", status: "active",
      connectedByUserId: owner.userId, remoteUserId: owner.memberId, connectedAccountId: "ca_legacy_personal",
      providerConfigId: "pc_slack", remoteProjectId: "project",
    },
    {
      id: teamId, organizationId, provider: "slack", ownerMemberId: null, accountLabel: "Team Legacy Slack", status: "active",
      connectedByUserId: owner.userId, remoteUserId: organizationId, connectedAccountId: "ca_legacy_team",
      providerConfigId: "pc_slack", remoteProjectId: "project",
    },
  ]);

  const readAction = { actionId: "slack.list_channels", service: "slack", operationType: "read", inputSchema: { type: "object", properties: {} } };
  const writeAction = {
    actionId: "slack.chat.postMessage", service: "slack", operationType: "write",
    inputSchema: { type: "object", required: ["channel", "text"], properties: { channel: { type: "string" }, text: { type: "string" } } },
  };
  let currentAction: Record<string, unknown> = readAction;
  let expireAccountId: string | null = null;
  let refreshSeq = 0;
  const executed: Array<Record<string, unknown>> = [];

  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    const payload = JSON.parse(String(options.body));
    if (String(url).endsWith("/mcp")) {
      const { name } = payload.params;
      const structuredContent = name === "connector_get_action" ? { action: currentAction } : { actions: [readAction, writeAction] };
      return Response.json({ jsonrpc: "2.0", id: payload.id, result: { structuredContent } });
    }
    executed.push(payload);
    if (expireAccountId && payload.connectedAccountId === expireAccountId) {
      return Response.json({ success: false, errorCode: "credential_expired", errorMessage: "OAuth token expired" }, { status: 401 });
    }
    refreshSeq += 1;
    return Response.json({ data: { output: { ok: true, seq: refreshSeq, account: payload.connectedAccountId } } });
  });

  const env = {
    NODE_ENV: "test" as const,
    OOMOL_PERSONAL_API_KEY: "team-key",
    OOMOL_PROJECT_API_KEY: "project-key",
    OOMOL_PROJECT_ID: "project",
    OOMOL_CONNECTOR_BASE_URL: "https://connector.example.test",
  };
  const ownerCtx = context(owner);
  const teammateCtx = context(teammate);
  const tools = connectorTools(env, ownerCtx.session)!;
  const execute = tools.connector_execute_action;
  const policy = execute.approval!;
  assert.ok("request" in policy && typeof policy.request === "function" && policy.response);

  // 1) Existing personal and team legacy connections can execute read actions.
  const personalRead = await execute.execute({ actionId: readAction.actionId, scope: "personal" }, ownerCtx);
  assert.ok("result" in personalRead && personalRead.ok);
  assert.deepEqual(executed.at(-1), { providerConfigId: "pc_slack", userId: owner.memberId, connectedAccountId: "ca_legacy_personal", input: {} });

  const teamRead = await execute.execute({ actionId: readAction.actionId, scope: "team" }, teammateCtx);
  assert.ok("result" in teamRead && teamRead.ok);
  assert.deepEqual(executed.at(-1), { providerConfigId: "pc_slack", userId: organizationId, connectedAccountId: "ca_legacy_team", input: {} });

  // 2) Write actions require approval and succeed after explicit approval for both personal and team accounts.
  currentAction = writeAction;
  const writeArgs = { channel: "C123", text: "local stub write" };
  for (const [scope, ctx, expectedUser, expectedAccount] of [
    ["personal", ownerCtx, owner.memberId, "ca_legacy_personal"],
    ["team", teammateCtx, organizationId, "ca_legacy_team"],
  ] as const) {
    const toolInput = { actionId: writeAction.actionId, scope, input: writeArgs };
    await assert.rejects(async () => execute.execute(toolInput, ctx), /requires approval/);
    const callId = randomUUID();
    const principal = ctx.session.auth.current!;
    assert.equal(await policy.request({ ...ctx, callId, toolInput } as never), "user-approval");
    assert.equal((await policy.response({ session: ctx.session, request: { principal, callId, toolInput }, response: { principal, decision: "approve" } } as never)).status, "allowed");
    const approvedCtx = { ...ctx, callId, approval: { responder: { ...principal, getToken: ctx.getToken } } };
    const written = await execute.execute(toolInput, approvedCtx);
    assert.ok("result" in written && written.ok);
    assert.deepEqual(executed.at(-1), { providerConfigId: "pc_slack", userId: expectedUser, connectedAccountId: expectedAccount, input: writeArgs });
  }

  // 3) Unauthorized teammate cannot access owner's ACTIVE personal legacy account (neither by scope nor by explicit account name).
  currentAction = readAction;
  const callsBeforeUnauth = executed.length;
  await assert.rejects(
    async () => execute.execute({ actionId: readAction.actionId, scope: "personal" }, teammateCtx),
    /Chat apps \(\/channels\), not Integrations/,
  );
  await assert.rejects(
    async () => execute.execute({ actionId: readAction.actionId, account: "Owner Legacy Slack" }, teammateCtx),
    /Select a connected account/,
  );
  assert.equal(executed.length, callsBeforeUnauth);

  // 4) Upstream automatic token refresh stays transparent across repeated executions; unrecoverable upstream expiry marks the row expired and reports it cannot be signed in to again (without claiming Chat apps can restore it).
  const continued = await execute.execute({ actionId: readAction.actionId, scope: "personal" }, ownerCtx);
  assert.ok("result" in continued && continued.ok);
  expireAccountId = "ca_legacy_personal";
  await assert.rejects(
    async () => execute.execute({ actionId: readAction.actionId, scope: "personal" }, ownerCtx),
    /expired and cannot be signed in to again.*Chat apps \(\/channels\) cannot restore/,
  );
  const expiredRow = await db.query.connection.findFirst({ where: { id: personalId } }).then(requireRow);
  assert.equal(expiredRow.status, "expired");
  const callsBeforeExpiredRetry = executed.length;
  await assert.rejects(
    async () => execute.execute({ actionId: readAction.actionId, scope: "personal" }, ownerCtx),
    /expired and cannot be signed in to again.*Chat apps \(\/channels\) cannot restore/,
  );
  assert.equal(executed.length, callsBeforeExpiredRetry);
  expireAccountId = null;

  // 5) Once disconnected, team legacy account can no longer execute and cannot start a new sign-in.
  await db.delete(tables.connection).where(eq(tables.connection.id, teamId));
  const callsBeforeDisconnected = executed.length;
  await assert.rejects(
    async () => execute.execute({ actionId: readAction.actionId, scope: "team" }, ownerCtx),
    /Chat apps \(\/channels\), not Integrations/,
  );
  assert.equal(executed.length, callsBeforeDisconnected);
});
