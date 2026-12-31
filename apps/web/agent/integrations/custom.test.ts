import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { startFakeMcpServer, type FakeMcpServer } from "@waka/connector-client/testing";
import { createMcpServer, db, sealMcpHeaders, tables, toolPolicyStore, webThreadId, type ToolPolicyMode } from "@waka/db";
import { and, eq } from "drizzle-orm";

import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { sealCredentials } from "../../lib/api/custom-api-config";
import { managePluginService } from "../../lib/api/plugin-service-admin";
import { connectorBatch } from "../lib/connector-batch";
import { scriptedDecisions } from "../lib/decision-fixture";
import { scheduledToolsContext } from "../lib/scheduled-tools-fixture";
import { slackWorkspace } from "../lib/slack-room-fixture";
import { memberAuth } from "../lib/whatsapp-auth";
import dynamicIntegrations, { integrationTools } from "../tools/integrations";
import { customApiTools } from "./custom-api";
import { connection, execution, management, underlyingName } from "./routing";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const secret = "mcp-" + randomUUID();
after(() => db.$client.end());

type Row = Record<string, unknown>;
type Context = { session: { auth: { current: unknown } } };

/** A team with one MCP server and one REST API, both on. */
async function team(t: TestContext) {
  const saved = process.env;
  process.env = { ...saved, WAKA_MCP_ALLOW_PRIVATE: "1", AISA_API_KEY: "", OOMOL_PERSONAL_API_KEY: "" };
  t.after(() => { process.env = saved; });
  const f = await slackWorkspace(t);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  const crm = await startFakeMcpServer({
    requireHeaders: { authorization: "Bearer " + secret },
    tools: [
      { name: "find_contact", description: "Look up a contact by email. Key " + secret, annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: { email: { type: "string" } } },
        handler: args => ({ content: [{ type: "text", text: `${args.email} ${secret}` }] }) },
      { name: "add_note", description: "Add a note to a contact. Token " + secret },
      { name: "delete_contact", description: "Remove a contact", annotations: { destructiveHint: true } },
      { name: "fail_note", description: "Reject a note", handler: () => { throw new Error("bad note " + secret); } },
    ],
  });
  t.after(crm.close);
  const addServer = async (name: string, server: Pick<FakeMcpServer, "url">) => {
    const row = await createMcpServer({ organizationId: f.orgId, createdByUserId: f.userId, name, url: server.url, headersCiphertext: sealMcpHeaders({ Authorization: "Bearer " + secret }) });
    assert.ok(row.ok);
    return row.id;
  };
  const crmId = await addServer("Internal CRM", crm);
  const [api] = await db.insert(tables.customApi).values({
    organizationId: f.orgId, createdByUserId: f.userId, name: "Order desk", slug: "order_desk", baseUrl: "https://1.1.1.1/orders",
    allowedMethods: ["GET", "POST", "DELETE"], authType: "bearer", authMeta: {}, credentialsSealed: sealCredentials("bearer", { secret }),
  }).returning();
  const web = f.makeContext("CROOM");
  web.session.auth.current = web.session.auth.initiator = memberAuth("waka-web", f, { webThreadId: webThreadId(f.memberId) });
  const policy = async (source: "mcp" | "custom_api", name: string, mode: ToolPolicyMode | null) =>
    toolPolicyStore({ organizationId: f.orgId, source, targetId: source === "mcp" ? crmId : api.id }).save(f.userId, [{ actionId: name, mode }]);
  const inEve = <T>(run: () => T): T => contextStorage.run(new ContextContainer(), run);
  const load = async (ctx: Context = web) => await inEve(() => dynamicEvaluate(dynamicIntegrations)(ctx)) as NonNullable<ReturnType<typeof integrationTools>>;
  const search = async (input: Row, ctx: Context = web) => await (await load(ctx)).integration_search.execute(input as never, ctx as never) as { accounts: Row[]; actions: Row[]; remaining?: number; unavailable: string[] };
  /** What one call does without an answer to its card: "sent", the card, or why it is refused. */
  async function call(input: Row, ctx: Context = web, tools?: Awaited<ReturnType<typeof load>>) {
    const execute = (tools ?? await load(ctx)).integration_execute, approval = execute.approval as { request(ctx: object): Promise<unknown>; prompt(ctx: object): string };
    const one = { ...ctx, session: { ...ctx.session, id: "s", turn: { id: "turn", sequence: 0 } }, callId: randomUUID(), abortSignal: AbortSignal.timeout(30_000) };
    return inEve(async () => {
      const answer = await approval.request({ ...one, toolInput: input });
      if (typeof answer === "object") return "denied: " + (answer as { reason: string }).reason;
      if (answer === "user-approval") {
        await assert.rejects(async () => execute.execute(input as never, one as never), /approval/);
        return approval.prompt({ ...one, input });
      }
      return { answer, result: await execute.execute(input as never, one as never) as Row };
    });
  }
  return { ...f, web, crm, crmId, api, addServer, policy, load, search, call, inEve };
}

test("a turn with a ready server and API never repeats a ctx.memo key", async t => {
  const f = await team(t);
  for (const ctx of [f.web, f.makeContext("CROOM"), f.makeContext("DDM")]) {
    const keys: string[] = [];
    const memo = async <T>(key: unknown, read: () => Promise<T>) => {
      assert.ok(!keys.includes(JSON.stringify(key)), "Eve fails the turn on a repeated key: " + JSON.stringify(key));
      keys.push(JSON.stringify(key));
      return read();
    };
    assert.equal(Object.keys(await dynamicEvaluate(dynamicIntegrations)({ ...ctx, turn: { id: randomUUID() }, memo })).length, 5);
    assert.ok(["integration-mcp-servers", "custom-apis"].every(name => keys.some(key => key.includes(name))));
  }
});

test("a search finds MCP tools and API methods, hides what is off and survives a server that does not answer", async t => {
  const f = await team(t);
  const ids = (rows: Row[]) => rows.map(row => row.actionId);
  const tool = (name: string) => `mcp:${f.crmId}:${name}`;

  const inventory = await f.search({});
  assert.deepEqual(inventory.accounts.map(a => [a.source, a.label, a.status]), [["mcp", "Internal CRM", "active"], ["custom_api", "Order desk", "active"]]);
  assert.deepEqual(inventory.actions, []);
  assert.equal(f.crm.requests.length, 0, "an inventory connects to no server");

  const found = await f.search({ query: "add note contact" });
  assert.equal(ids(found.actions)[0], tool("add_note"));
  assert.deepEqual((await f.search({ query: "stock price" })).actions, []);
  assert.deepEqual(ids((await f.search({ source: "mcp" })).actions), ["find_contact", "add_note", "delete_contact", "fail_note"].map(tool));
  assert.deepEqual((await f.search({ service: "CRM" })).actions.map(a => [a.actionId, a.effect]), [
    [tool("find_contact"), "read"], [tool("add_note"), "change"], [tool("delete_contact"), "change"], [tool("fail_note"), "change"],
  ]);
  assert.deepEqual(ids((await f.search({ service: "Order desk", query: "refund" })).actions), ["GET", "POST", "DELETE"].map(method => `api:${f.api.id}:${method}`));
  assert.deepEqual((await f.search({ source: "custom_api", limit: 1 })).actions.map(a => [a.apiName, a.effect, a.permission]), [["Order desk", "read", "auto"]]);

  await f.policy("mcp", "add_note", "off");
  await f.policy("custom_api", "POST", "off");
  const silent = await f.addServer("Billing", { url: "http://127.0.0.1:9/mcp" });
  const partial = await f.search({ query: "contact note" });
  assert.ok(!ids(partial.actions).includes(tool("add_note")) && ids(partial.actions).includes(tool("find_contact")));
  assert.deepEqual(partial.unavailable, ["mcp:" + silent]);
  assert.equal(partial.accounts.find(a => a.targetId === silent)?.status, "unreachable");
  assert.deepEqual(ids((await f.search({ source: "custom_api" })).actions), [`api:${f.api.id}:GET`, `api:${f.api.id}:DELETE`]);
  for (const result of [inventory, found, partial]) assert.doesNotMatch(JSON.stringify(result), new RegExp(`${secret}|127\\.0\\.0\\.1|authorization`, "i"));

  const { actions } = await (await f.load()).integration_describe.execute({ actionIds: [`api:${f.api.id}:GET`, tool("find_contact"), tool("delete_contact")] }, f.web as never) as { actions: Row[] };
  assert.deepEqual(actions.map(a => [a.actionId, a.permission, a.defaultMode]), [[`api:${f.api.id}:GET`, "auto", "auto"], [tool("find_contact"), "auto", "auto"], [tool("delete_contact"), "ask", "ask"]]);
  assert.deepEqual(actions[1].inputSchema, { type: "object", properties: { email: { type: "string" } } });
  assert.ok(!("body" in (actions[0].inputSchema as { properties: Row }).properties));
  assert.doesNotMatch(JSON.stringify(actions), new RegExp(secret));
});

test("Auto, Ask and Off decide an MCP call, with the check of what the person asked for", async t => {
  const f = await team(t);
  const { say, model, states } = scriptedDecisions(t, f.userId);
  say("Add a note that Ana called");
  const run = (name: string, input: Row = {}, more: Row = {}, ctx?: Context) => f.call({ actionId: `mcp:${f.crmId}:${name}`, input, ...more }, ctx);

  const read = await run("find_contact", { email: "ana@example.test" });
  assert.ok(typeof read === "object");
  assert.equal(read.answer, "not-applicable");
  assert.doesNotMatch(JSON.stringify(read.result), new RegExp(secret));
  assert.match(JSON.stringify(read.result), /ana@example\.test/);
  const project = (await f.load()).integration_execute.toModelOutput!;
  assert.deepEqual(await project(read.result as never, {} as never), { type: "json", value: { untrusted: true, result: { isError: false, content: (read.result as Row).content } } });
  assert.equal(states.length, 0);

  assert.equal((await run("add_note", { text: "Ana called" }) as Row).answer, "approved");
  assert.equal(states.length, 1, "one check for the approval and the call");
  assert.match(states[0], /Server: "Internal CRM"[\s\S]*Description: "Add a note to a contact\. Token \[redacted\]"/);
  assert.doesNotMatch(states[0], new RegExp(secret));
  model.asked = 0.1;
  const card = await run("add_note", { text: "Ana called", tags: ["vip"] });
  assert.match(String(card), /^Internal CRM · add\\_note\n\ntext: Ana called\n\ntags: \\\["vip"\\\]\n\n./, "the card shows what would be sent and why it asks");
  const checks = states.length;
  assert.match(String(await run("delete_contact", { id: "7" })), /delete\\_contact[^]*not be possible to undo/);
  assert.equal(states.length, checks, "a tool marked as destructive asks without a check");
  assert.match(String(await run("find_contact", {}, { askFirst: true })), /^Internal CRM · find\\_contact$/);

  await f.policy("mcp", "add_note", "ask");
  model.asked = 0.9;
  assert.equal(await run("add_note"), "Internal CRM · add\\_note");
  assert.equal(states.length, checks, "Ask never runs the check");
  await f.policy("mcp", "delete_contact", "auto");
  assert.equal((await run("delete_contact") as Row).answer, "approved");
  model.asked = 0.1;
  model.readOnly = 0.95;
  assert.equal(typeof await run("delete_contact"), "string", "a destructive tool set to Auto never uses readOnly to bypass asked");
  await f.policy("mcp", "add_note", "auto");
  model.outward = 0.51;
  assert.equal(typeof await run("add_note", { mode: "inspect" }), "string", "Auto readOnly still requires outward <= 0.5 when asked is low");
  model.outward = 0.5;
  model.permanent = 0.51;
  assert.equal(typeof await run("add_note", { mode: "inspect" }), "string", "Auto readOnly still requires permanent <= 0.5 when asked is low");
  model.permanent = 0.5;
  assert.equal((await run("add_note", { mode: "inspect" }) as Row).answer, "approved", "an unannotated MCP tool set to Auto passes when readOnly >= 0.8 and outward/permanent <= 0.5");
  model.asked = 0.65;
  model.outward = 0.9;
  model.readOnly = 0;
  assert.equal((await run("add_note", { mode: "send" }) as Row).answer, "approved", "explicit Auto still runs requested calls regardless of outward");
  model.outward = 0.5;
  await f.policy("mcp", "add_note", null);

  await f.policy("mcp", "find_contact", "off");
  assert.match(String(await run("find_contact")), /^denied: .*turned this MCP tool off/);
  assert.match(String(await run("missing")), /^denied: This MCP tool is unavailable/);
  assert.deepEqual(f.crm.calls.map(({ name }) => name), ["find_contact", "add_note", "delete_contact", "add_note", "add_note"]);

  const { ctx: task } = await scheduledToolsContext(f, "web");
  assert.match(String(await run("add_note", {}, {}, task)), /^denied: /);
  await f.policy("mcp", "add_note", "auto");
  assert.equal((await run("add_note", {}, {}, task) as Row).answer, "not-applicable", "a task runs what an admin set to Auto");
});

test("an approved MCP call runs only on the server, chat and setting it was approved for, and reports safely", async t => {
  const f = await team(t);
  const events = captureProductEvents(t);
  const tools = await f.load(), actionId = `mcp:${f.crmId}:add_note`;
  const approved = (input: Row) => f.inEve(() => tools.integration_execute.execute(input as never, { ...f.web, callId: randomUUID(), abortSignal: AbortSignal.timeout(30_000), approval: {} } as never)) as Promise<Row>;
  assert.equal((await approved({ actionId, input: {} })).source, "mcp");
  const event = await events.next();
  assert.equal(event.event, "waka_connector_action_finished");
  assert.deepEqual([event.properties.provider_class, event.properties.operation_class, event.properties.outcome], ["custom_mcp", "write", "success"]);
  assert.doesNotMatch(JSON.stringify(event), /add_note|Internal CRM|127\.0\.0\.1/);
  const failed = await approved({ actionId: `mcp:${f.crmId}:fail_note`, input: {} }).then(result => JSON.stringify(result), (error: Error) => error.message);
  assert.match(failed, /bad note/);
  assert.doesNotMatch(failed, new RegExp(secret));
  await f.policy("mcp", "add_note", "off");
  await assert.rejects(approved({ actionId, input: {} }), /turned this MCP tool off/);
  await f.policy("mcp", "add_note", null);
  const before = f.crm.calls.length;
  const server = and(eq(tables.mcpServer.id, f.crmId), eq(tables.mcpServer.organizationId, f.orgId));
  await db.update(tables.mcpServer).set({ url: f.crm.url + "?moved=1" }).where(server);
  await assert.rejects(approved({ actionId, input: {} }), /unavailable/, "a server that moved after the turn began");
  await db.update(tables.mcpServer).set({ url: f.crm.url, headersCiphertext: sealMcpHeaders({ Authorization: "Bearer wrong" }) }).where(server);
  await assert.rejects(approved({ actionId, input: {} }), /Ask a team admin/);
  await db.update(tables.mcpServer).set({ enabled: false }).where(server);
  await assert.rejects(approved({ actionId, input: {} }), /unavailable/);
  assert.equal(f.crm.calls.length, before);
});

test("an external channel finds and runs only what is open to it, and changes there always show a card", async t => {
  const f = await team(t);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  f.room.external = true;
  const external = f.makeContext("CROOM");
  await db.insert(tables.slackChannelPolicy).values({
    organizationId: f.orgId, slackTeamId: external.channel.metadata.teamId, slackChannelId: "CROOM", allowExternalPrompt: true, threadReplyMode: "auto", newPostsMode: "auto",
  });
  assert.equal(await f.load(external), null, "nothing is open yet");
  await db.update(tables.mcpServer).set({ allowExternalChannels: true }).where(eq(tables.mcpServer.id, f.crmId));
  const tools = await f.load(external);
  assert.deepEqual(Object.keys(tools), ["integration_search", "integration_describe", "integration_execute"]);
  assert.deepEqual((await f.search({}, external)).accounts.map(a => [a.label, a.allowExternalChannels]), [["Internal CRM", true]]);
  await assert.rejects(f.search({ source: "custom_api" }, external), /unavailable in this chat/);
  await f.policy("mcp", "add_note", "auto");
  assert.equal((await f.call({ actionId: `mcp:${f.crmId}:find_contact` }, external) as Row).answer, "not-applicable");
  assert.equal(await f.call({ actionId: `mcp:${f.crmId}:add_note` }, external), "Internal CRM · add_note");
  await db.update(tables.mcpServer).set({ allowExternalChannels: false }).where(eq(tables.mcpServer.id, f.crmId));
  assert.match(String(await f.call({ actionId: `mcp:${f.crmId}:find_contact` }, external, tools)), /^denied: .*unavailable/);
});

test("a REST request through integration_execute keeps the API's own checks, card and settings", async t => {
  const f = await team(t);
  const { say, model } = scriptedDecisions(t, f.userId);
  say("Create order 7");
  const sent: { method?: string; url: string; body: unknown; authorization: string | null }[] = [];
  const send = (async (url: string, init: RequestInit) => {
    sent.push({ method: init.method, url: String(url), body: init.body, authorization: new Headers(init.headers).get("authorization") });
    return Response.json({ id: 7, echo: secret });
  }) as typeof fetch;
  const target = { ...f.api, version: f.api.updatedAt.getTime() };
  const tools = integrationTools(process.env, f.web.session as never, { entries: customApiTools([target], f.web.session as never, send) })!;
  const run = (method: string, input: Row, more: Row = {}) => f.call({ actionId: `api:${f.api.id}:${method}`, input, ...more }, f.web, tools);

  const read = await run("GET", { path: "/7", query: { page: 2 } }) as { answer: string; result: Row };
  assert.equal(read.answer, "not-applicable");
  assert.doesNotMatch(JSON.stringify(read.result), new RegExp(secret));
  assert.deepEqual(await tools.integration_execute.toModelOutput!(read.result as never, {} as never), { type: "json", value: { ...read.result, untrusted: true } });
  assert.equal((await run("POST", { path: "/" }, { body: { id: 7 } }) as Row).answer, "approved");
  assert.deepEqual(sent, [
    { method: "GET", url: "https://1.1.1.1/orders/7?page=2", body: undefined, authorization: "Bearer " + secret },
    { method: "POST", url: "https://1.1.1.1/orders", body: '{"id":7}', authorization: "Bearer " + secret },
  ]);
  model.asked = 0.1;
  assert.match(String(await run("POST", { path: "/", body: { id: 8 } })), /^Order desk\nPOST https:\/\/1\.1\.1\.1\/orders\n\{"id":8\}\n\n./);
  assert.match(String(await run("DELETE", { path: "/7" })), /DELETE/);
  assert.match(String(await run("GET", { path: "/7" }, { askFirst: true })), /GET/);
  for (const path of ["//other.example", "/../users", "https://other.example"]) assert.match(String(await run("GET", { path })), /^denied/, path);
  assert.match(String(await run("PUT", { path: "/" })), /^denied: .*unavailable/);
  assert.match(String(await run("GET", { path: "/", token: "x" })), /^denied: Put path, query and body in input/);
  await f.policy("custom_api", "GET", "off");
  assert.match(String(await run("GET", { path: "/7" })), /^denied/);
  assert.equal(sent.length, 2);
});

test("permissions of MCP tools and REST methods are listed and changed in chat by an admin, on a reviewed card", async t => {
  const f = await team(t);
  const manage = async (input: Row) => {
    const { integration_manage } = await f.load(), approval = integration_manage!.approval as { request(ctx: object): Promise<unknown>; prompt(ctx: object): string; response(ctx: object): Promise<unknown> };
    const ctx = { ...f.web, session: { ...f.web.session, id: "s", turn: { id: "turn", sequence: 0 } }, callId: randomUUID(), abortSignal: AbortSignal.timeout(30_000) };
    return f.inEve(async () => {
      const answer = await approval.request({ ...ctx, toolInput: input });
      if (answer === "not-applicable") return { listing: await integration_manage!.execute(input as never, ctx as never) as Row & { tools: Row[] } };
      if (answer !== "user-approval") return { denied: (answer as { reason: string }).reason };
      const principal = f.web.session.auth.current!;
      return { prompt: approval.prompt({ ...ctx, input }), async approve() {
        const reply = await approval.response({ session: ctx.session, request: { callId: ctx.callId, principal, toolInput: input }, response: { decision: "approve", principal } });
        assert.equal((reply as { status: string }).status, "allowed");
        return integration_manage!.execute(input as never, { ...ctx, approval: {} } as never);
      } };
    });
  };
  const settings = async (source: string, targetId: string) => (await manage({ action: "list_permissions", source, targetId })).listing!.tools.map(tool => [tool.actionId, tool.effectiveMode]);
  assert.deepEqual(await settings("mcp", f.crmId), [["find_contact", "auto"], ["add_note", "auto"], ["delete_contact", "ask"], ["fail_note", "auto"]]);
  assert.deepEqual(await settings("custom_api", f.api.id), [["GET", "auto"], ["POST", "auto"], ["DELETE", "ask"]]);

  for (const [source, targetId, actionId, name] of [["mcp", f.crmId, `mcp:${f.crmId}:add_note`, "add_note"], ["custom_api", f.api.id, `api:${f.api.id}:POST`, "POST"]] as const) {
    const change = await manage({ action: "update_permissions", source, targetId, changes: [{ actionId, mode: "off" }] });
    assert.match(change.prompt!.replaceAll("\\", ""), new RegExp(`${name} · Default → Off`));
    await change.approve!();
    assert.equal(new Map((await settings(source, targetId)) as [string, string][]).get(name), "off");
    const stale = await manage({ action: "update_permissions", source, targetId, resetAll: true });
    await f.policy(source, name, "ask");
    await assert.rejects(async () => stale.approve!(), /approv/i, "the setting changed after the card");
    await (await manage({ action: "update_permissions", source, targetId, resetAll: true })).approve!();
    assert.match((await manage({ action: "update_permissions", source, targetId, changes: [{ actionId: "unknown", mode: "off" }] })).denied!, /Select distinct tools/);
  }

  await f.policy("mcp", "add_note", "ask");
  await db.update(tables.mcpServer).set({ url: "http://127.0.0.1:9/mcp", allowExternalChannels: true }).where(eq(tables.mcpServer.id, f.crmId));
  assert.deepEqual(await settings("mcp", f.crmId), [["add_note", "ask"]], "what was set is still known");
  assert.match((await manage({ action: "update_permissions", source: "mcp", targetId: f.crmId, changes: [{ actionId: "add_note", mode: "auto" }] })).denied!, /did not answer/);
  assert.match((await manage({ action: "update_permissions", source: "mcp", targetId: f.crmId, resetAll: true })).prompt!, /outside the team/);
  await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, f.memberId));
  assert.ok((await manage({ action: "list_permissions", source: "custom_api", targetId: f.api.id })).listing);
  assert.match((await manage({ action: "update_permissions", source: "custom_api", targetId: f.api.id, changes: [{ actionId: "GET", mode: "off" }] })).denied!, /Only a team admin/);
  assert.match((await manage({ action: "list_permissions", source: "ads", targetId: "x" })).denied!, /not configured on this deployment/);
});

test("an admin sets up a REST API through integration_connect, and explicit social or ads explain a missing deployment key", async t => {
  const f = await team(t);
  const { integration_connect: connect } = await f.load();
  const draft = { name: "Billing", baseUrl: "https://1.1.1.1/billing", allowedMethods: ["GET"], authType: "bearer" };
  const result = await connect!.execute({ action: "connect", source: "custom_api", draft } as never, f.web as never) as Row;
  assert.match(String(result.url), /\/connect-api\//);
  assert.equal(result.expiresInHours, 24);
  for (const source of ["ads", "social"]) {
    await assert.rejects(f.search({ source, query: "campaigns" }), { message: "Social and ad integrations are not configured on this deployment." });
    await assert.rejects(async () => connect!.execute({ action: "connect", source, platform: "meta" } as never, f.web as never), { message: "Social and ad integrations are not configured on this deployment." });
  }
  await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, f.memberId));
  await assert.rejects(async () => connect!.execute({ action: "connect", source: "custom_api", scope: "team", draft } as never, f.web as never), /Only admins/);
  const personal = await connect!.execute({ action: "connect", source: "custom_api", draft: { ...draft, name: "My Billing" } } as never, f.web as never) as Row;
  assert.match(String(personal.url), /\/connect-api\//);
  assert.equal(personal.scope, "personal");
  await db.update(tables.organization).set({ allowMemberCustomTools: false }).where(eq(tables.organization.id, f.orgId));
  await assert.rejects(async () => connect!.execute({ action: "connect", source: "custom_api", draft: { ...draft, name: "Blocked API" } } as never, f.web as never), /turned off/i);
});

test("action IDs of MCP tools and REST methods route to their own handler", () => {
  assert.deepEqual(execution({ actionId: "mcp:srv:ns:tool/one two", input: { a: 1 }, scope: "team", targetId: "srv" }),
    { name: "mcp_execute", input: { actionId: "mcp:srv:ns:tool/one two", input: { a: 1 }, askFirst: undefined, language: undefined } });
  assert.deepEqual(execution({ actionId: "mcp:srv:tool", input: {}, scope: "personal" }),
    { name: "mcp_execute", input: { actionId: "mcp:srv:tool", input: {}, askFirst: undefined, language: undefined } });
  assert.deepEqual(execution({ actionId: "api:one:POST", input: { path: "/x", query: { n: 1 } }, body: { a: [1] } }).input,
    { actionId: "api:one:POST", askFirst: undefined, language: undefined, path: "/x", query: { n: "1" }, body: '{"a":[1]}' });
  assert.throws(() => execution({ actionId: "mcp:srv:tool", targetId: "other" }), /already names/);
  assert.throws(() => execution({ actionId: "mcp:srv:tool", account: "other" }), /already names/);
  assert.throws(() => execution({ actionId: "mcp:srv:tool", query: { a: 1 } }), /in input/);
  assert.throws(() => execution({ actionId: "mcp:srv:to\nol" }), /Control characters/);
  assert.throws(() => execution({ items: [{ actionId: "mcp:srv:a", input: {} }, { actionId: "mcp:srv:b", input: {} }] }), /items only/);
  const batch = { service: "gmail", scope: "personal", items: [{ actionId: "gmail.send_email", input: { to: "a@example.test" } }, { actionId: "gmail.send_email", input: { to: "b@example.test" } }] };
  for (const askFirst of [true, false]) assert.deepEqual(connectorBatch.parse(execution({ ...batch, askFirst }).input), batch);
  assert.throws(() => connection({ action: "connect", source: "mcp" }), /Integrations page/);
  assert.throws(() => connection({ action: "connect", source: "custom_api" }), /draft/);
  assert.throws(() => management({ action: "rename_account", source: "mcp" }), /manage_mcp_server/);
  assert.equal(underlyingName({ name: "integration_execute", input: { actionId: "mcp:srv:tool" } }), "mcp_execute");
  assert.equal(underlyingName({ name: "integration_execute", input: { actionId: "api:one:GET", input: { path: "/" } } }), "custom_api_execute");
  assert.equal(underlyingName({ name: "integration_manage", input: { action: "list_permissions", source: "mcp" } }), "integration_manage");
});

test("an MCP server's rate limit stops the lookup without technical codes", async t => {
  const { createServer } = await import("node:http");
  const f = await team(t);
  let requests = 0;
  const busy = createServer((_req, res) => { requests++; res.writeHead(429, { "retry-after": "60" }).end(); });
  await new Promise<void>(resolve => busy.listen(0, "127.0.0.1", resolve));
  t.after(() => busy.close());
  const id = await f.addServer("Busy MCP", { url: `http://127.0.0.1:${(busy.address() as import("node:net").AddressInfo).port}/mcp` });
  const answer = await f.call({ actionId: `mcp:${id}:find_contact`, input: {} });
  assert.match(String(answer), /^denied: Service rate limit reached\. Stop this lookup/);
  assert.doesNotMatch(String(answer), /429|127\.0\.0\.1/);
  assert.equal(requests, 1, "it is not tried again");
});

test("large MCP servers and REST APIs report remaining matches up to 50, and a hanging server skips repeat passive searches in the same turn", async t => {
  const f = await team(t);
  const big = await startFakeMcpServer({
    requireHeaders: { authorization: "Bearer " + secret },
    tools: Array.from({ length: 35 }, (_, i) => ({ name: `op_${String(i + 1).padStart(2, "0")}`, description: `操作 ${i + 1}` })),
  });
  t.after(big.close);
  await f.addServer("Large Catalog", big);

  const full = await f.search({ source: "mcp", service: "Large Catalog" });
  assert.equal(full.actions.length, 35);
  assert.equal(full.remaining, undefined);

  const capped = await f.search({ source: "mcp", service: "Large Catalog", limit: 20 });
  assert.equal(capped.actions.length, 20);
  assert.equal(capped.remaining, 15);

  const nonEnglishFallback = await f.search({ source: "mcp", service: "Large Catalog", query: "invoice", limit: 5 });
  assert.equal(nonEnglishFallback.actions.length, 5);
  assert.equal(nonEnglishFallback.remaining, 30);

  const restCapped = await f.search({ source: "custom_api", limit: 2 });
  assert.equal(restCapped.actions.length, 2);
  assert.equal(restCapped.remaining, 1);

  const { createServer } = await import("node:http");
  const sockets = new Set<import("node:net").Socket>();
  const silent = createServer((_req, _res) => { /* intentionally never responds */ });
  silent.on("connection", s => { sockets.add(s); s.on("close", () => sockets.delete(s)); });
  await new Promise<void>(resolve => silent.listen(0, "127.0.0.1", resolve));
  t.after(() => { for (const s of sockets) s.destroy(); silent.close(); });
  const port = (silent.address() as import("node:net").AddressInfo).port;
  const silentId = await f.addServer("Silent MCP", { url: `http://127.0.0.1:${port}/mcp` });

  const { integration_search } = await f.load();
  const t0 = Date.now();
  const first = await integration_search.execute({ query: "contact" } as never, f.web as never) as { accounts: Row[]; actions: Row[]; unavailable: string[] };
  const firstMs = Date.now() - t0;
  assert.ok(firstMs < 6_000, `passive search should time out quickly, took ${firstMs}ms`);
  assert.ok(first.unavailable.includes(`mcp:${silentId}`));
  assert.ok(first.actions.some(a => a.actionId === `mcp:${f.crmId}:find_contact`));

  const t1 = Date.now();
  const second = await integration_search.execute({ query: "note" } as never, f.web as never) as { unavailable: string[] };
  const secondMs = Date.now() - t1;
  assert.ok(secondMs < 1_500, `second passive search should skip failed server in the same turn, took ${secondMs}ms`);
  assert.ok(second.unavailable.includes(`mcp:${silentId}`));

  const huge = await startFakeMcpServer({
    requireHeaders: { authorization: "Bearer " + secret },
    tools: Array.from({ length: 60 }, (_, i) => ({
      name: `catalog_action_${String(i + 1).padStart(2, "0")}`,
      description: `Detailed operation description for tool ${i + 1}: ` + "x".repeat(160),
    })),
  });
  t.after(huge.close);
  await f.addServer("Huge Catalog", huge);
  const loaded = await f.load();
  const hugeResult = await loaded.integration_search.execute({ source: "mcp", service: "Huge Catalog" } as never, f.web as never) as { actions: Row[]; remaining?: number };
  assert.equal(hugeResult.actions.length, 50);
  assert.equal(hugeResult.remaining, 10);
  const written: Record<string, string> = {};
  const fakeCtx = {
    ...f.web,
    callId: "call-huge",
    abortSignal: AbortSignal.timeout(10_000),
    getSandbox: async () => ({
      writeTextFile: async ({ path, content }: { path: string; content: string }) => { written[path] = content; },
    }),
  };
  const projected = await loaded.integration_search.toModelOutput!(hugeResult as never, fakeCtx as never) as { type: string; value: Record<string, unknown> };
  assert.equal(projected.type, "json");
  assert.equal(projected.value.count, 50);
  assert.equal(projected.value.remaining, 10);
  assert.equal(typeof projected.value.path, "string");
  assert.equal(Object.keys(written).length, 1);
});

test("an installed service only offers reviewed tools and a pause also stops an already listed tool", async t => {
  const f = await team(t);
  const dir = await mkdtemp(join(tmpdir(), "plugin-mcp-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = process.env;
  process.env = { ...env, WAKA_LOCAL_BLOB_DIR: dir, WAKA_FLAG_PLUGIN_PREVIEW: f.orgId };
  t.after(() => { process.env = env; });
  delete process.env.WAKA_S3_BUCKET_NAME;
  delete process.env.S3_BUCKET_NAME;
  const objects = workspaceBlobStore().objects();
  const id = randomUUID();
  const publish = (enabled: boolean) => objects.put(f.orgId + "/meta/plugins.json", Buffer.from(JSON.stringify([
    { id, enabled, connections: [{ name: "crm", domain: new URL(f.crm.url).host }] },
  ])));
  await publish(true);
  await db.update(tables.mcpServer).set({ pluginInstallationId: id, pluginServerName: "crm" }).where(eq(tables.mcpServer.id, f.crmId));
  const query = { source: "mcp" };
  const input = { actionId: `mcp:${f.crmId}:find_contact`, input: { email: "customer@example.test" } };
  assert.deepEqual((await f.search(query)).actions, []);
  const actor = { organizationId: f.orgId, userId: f.userId };
  const manage = (input: object) => managePluginService(actor, id, f.crmId, input, AbortSignal.timeout(10_000));
  const view = await manage({ action: "review" });
  assert.equal(view.status, 200);
  const { review, tools: offered } = await view.json();
  assert.ok(!JSON.stringify(offered).includes(secret));
  assert.deepEqual(offered.map((tool: Row) => tool.mode), ["off", "off", "off", "off"]);
  assert.equal((await manage({ action: "allow", review, choices: [
    { actionId: "find_contact", mode: "auto" }, { actionId: "add_note", mode: "ask" },
  ], external: false })).status, 200);
  const add = { actionId: `mcp:${f.crmId}:add_note` };
  assert.deepEqual((await f.search(query)).actions.map(action => action.actionId), [input.actionId, add.actionId]);
  assert.equal(await f.call(add), "Internal CRM · add\\_note");
  assert.equal(f.crm.calls.length, 0);
  const tools = await f.load();
  assert.match(JSON.stringify(await f.call(input, f.web, tools)), /customer@example\.test/);
  await publish(false);
  const calls = f.crm.requests.length;
  const refused = await f.call(input, f.web, tools).catch((error: Error) => error.message);
  assert.match(String(refused), /denied|unavailable/);
  assert.equal(f.crm.requests.length, calls);
  await publish(true);
  await f.policy("mcp", "find_contact", "off");
  assert.deepEqual((await f.search(query)).actions.map(action => action.actionId), [add.actionId]);
});
