import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { eq } from "drizzle-orm";
import type { ToolContext } from "eve/tools";
import { createReminder, db, ensureChat, tables, readConnectionToolPolicy, setConnectionToolPolicy, type ToolPolicyMode } from "@waka/db";
import { approvedAlways } from "../../lib/connector-approval-target";
import { offeredAlwaysApprove } from "../../lib/connector-always-approve";
import dynamicConnectors, { connectorTools } from "../tools/connectors";
import { dispatchDueReminders } from "./scheduled-run";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { slackWorkspace } from "./slack-room-fixture";
import { teamsChannelHost } from "./teams-history";
import { teamsMembership } from "./teams-member";
import { teamsDestination } from "./teams-scheduled";
import { memberAuth } from "./whatsapp-auth";

const send = "shop.send_email", read = "shop.list_orders", alias = "shop.send";
const account = { service: "shop", account: "Store", scope: "team" as const };
const actions = [
  { actionId: send, service: "shop", operationType: "write", displayName: "Send email" },
  { actionId: read, service: "shop", operationType: "read", description: "Find recent orders" },
];
const message = { actionId: send, input: { to: "buyer@example.test", text: "Order received" } };
const env: NodeJS.ProcessEnv = { NODE_ENV: "test", OOMOL_PERSONAL_API_KEY: "fixture", OOMOL_PROJECT_API_KEY: "fixture",
  OOMOL_PROJECT_ID: "fixture", OOMOL_CONNECTOR_BASE_URL: "https://connector.example.test" };
after(() => db.$client.end());

async function setup(t: TestContext, personal = false) {
  const f = await slackWorkspace(t);
  const { orgId, userId, memberId } = f;
  const connectionId = randomUUID();
  const role = (role: string) => db.update(tables.member).set({ role }).where(eq(tables.member.id, memberId));
  await db.insert(tables.connection).values({
    id: connectionId, organizationId: orgId, provider: account.service, accountLabel: account.account, status: "active",
    connectedAccountId: "account", remoteProjectId: "fixture", providerConfigId: "config",
    remoteUserId: personal ? memberId : orgId, ownerMemberId: personal ? memberId : null,
  });
  const calls: string[] = [];
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    if (String(url).includes("slack.com")) return fetch(url, options);
    if (String(url).endsWith("/mcp")) {
      const rpc = JSON.parse(String(options.body));
      const id = rpc.params.arguments.actionId;
      const result = id ? { action: actions.find(a => a.actionId === (id === alias ? send : id)) } : { actions };
      return Response.json({ jsonrpc: "2.0", id: rpc.id, result: { structuredContent: result } });
    }
    calls.push(String(url));
    return Response.json({ data: { output: { ok: true } } });
  });
  const current = memberAuth("waka-web", { orgId, memberId, userId });
  const session = { id: randomUUID(), auth: { current, initiator: current } };
  const ctx = { session, callId: randomUUID(), abortSignal: AbortSignal.timeout(30_000), getToken: async () => ({}) } as unknown as ToolContext;
  const tools = connectorTools(env)!;
  function review(tool: { approval?: unknown }, toolInput: unknown, context = ctx) {
    const policy = tool.approval as {
      request(ctx: unknown): Promise<unknown>; prompt(ctx: unknown): string;
      response(ctx: unknown): Promise<{ status: string }>;
    };
    const callId = randomUUID(), interactionId = randomUUID();
    const principal = context.session.auth.current!;
    return {
      callId, interactionId,
      request: () => policy.request({ ...context, callId, toolInput }),
      prompt: () => policy.prompt({ callId, input: toolInput }),
      respond: (attributes: Record<string, unknown> = {}) => policy.response({
        session: context.session, request: { callId, toolInput, principal, interactionId },
        response: { decision: "approve", principal: { ...principal, attributes: { ...principal.attributes, ...attributes } } },
      }),
      approved: { ...context, callId, approval: { responder: principal } } as ToolContext,
    };
  }
  return { f, ctx, tools, review, role, calls, connectionId, action: tools.connector_execute_action,
    mode: (actionId: string) => readConnectionToolPolicy(connectionId, actionId),
    set: (actionId: string, mode: ToolPolicyMode | null) => setConnectionToolPolicy({ connectionId, actionId, mode, updatedByUserId: userId }) };
}

test("live overrides gate reads, writes, aliases and verified scheduled executions", async t => {
  const { action, ctx, calls, f, review, set, connectionId } = await setup(t);
  const scheduled = (await scheduledToolsContext(f, "web")).ctx as unknown as ToolContext;
  const query = { actionId: read };
  assert.equal(await review(action, query).request(), "not-applicable");
  await set(read, "ask");
  const card = review(action, query);
  assert.equal(await card.request(), "user-approval");
  assert.equal(offeredAlwaysApprove(card.prompt()), null);
  assert.equal((await card.respond({ alwaysApprove: card.interactionId })).status, "rejected");
  assert.equal((await card.respond()).status, "allowed");
  assert.match(JSON.stringify(await review(action, query, scheduled).request()), /needs approval/);
  await assert.rejects(async () => action.execute(query, scheduled), /needs approval/);
  await set(read, "off");
  await assert.rejects(async () => action.execute(query, card.approved), /turned off/);
  await set(send, "off");
  for (const context of [ctx, scheduled]) {
    const raw = { ...message, actionId: alias };
    assert.match(JSON.stringify(await review(action, raw, context).request()), /turned off/);
    await assert.rejects(async () => action.execute(raw, context), /turned off/);
  }
  assert.equal(calls.length, 0);
  await set(send, "auto");
  for (const context of [ctx, scheduled]) {
    assert.equal(await review(action, message, context).request(), "not-applicable");
    assert.ok("result" in await action.execute(message, context));
  }
  assert.equal(calls.length, 2);
  const prevFlag = process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS;
  t.after(() => {
    if (prevFlag === undefined) delete process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS;
    else process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = prevFlag;
  });
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  await db.update(tables.connection).set({ allowExternalChannels: true }).where(eq(tables.connection.id, connectionId));
  f.room.external = true;
  const externalSlack = f.makeContext("CEXT") as unknown as ToolContext;
  const externalCard = review(action, message, externalSlack);
  assert.equal(await externalCard.request(), "user-approval");
  assert.equal(offeredAlwaysApprove(externalCard.prompt()), null);
  await assert.rejects(async () => action.execute(message, externalSlack), /requires approval/);
  f.room.external = false;
  await set(send, null);
  await assert.rejects(async () => action.execute(message, scheduled), /needs approval/);
});

for (const personal of [true, false]) test("Always approve binds a single grant and canonical action for " + (personal ? "owner" : "admin"), async t => {
  const { ctx, action, role, calls, f, review, mode, set, connectionId } = await setup(t, personal);
  if (!personal) await role("admin");
  const input = { ...message, actionId: alias };
  const card = review(action, input);
  assert.equal(await card.request(), "user-approval");
  assert.equal(offeredAlwaysApprove(card.prompt())?.label, "Always approve this tool");
  const approve = () => card.respond({ alwaysApprove: card.interactionId, actionId: read, connectionId: "forged" });
  assert.equal((await card.respond({ alwaysApprove: "other" })).status, "rejected");
  if (!personal) {
    await role("member");
    assert.equal((await approve()).status, "rejected");
    assert.equal(await mode(send), null);
    await role("admin");
  }
  assert.equal((await approve()).status, "allowed");
  assert.ok(await approvedAlways(f.orgId, f.userId, ctx.session.id, card.callId));
  assert.equal((await approve()).status, "rejected");
  assert.equal(await mode(send), "auto");
  assert.equal(await mode(read), null);
  assert.equal(await mode(alias), null);
  assert.ok("result" in await action.execute(input, card.approved));
  await assert.rejects(async () => action.execute(input, card.approved), /fresh approval/);
  assert.equal(calls.length, 1);
  await set(send, null);
  const stale = review(action, input);
  await stale.request();
  await db.update(tables.connection).set({ connectedAccountId: "replacement" }).where(eq(tables.connection.id, connectionId));
  assert.equal((await stale.respond({ alwaysApprove: stale.interactionId })).status, "rejected");
  assert.equal(await mode(send), null);
});

test("Slack room consent applies to the selected batch, then reads follow policy", async t => {
  const { tools, action, review, f, calls, set } = await setup(t, true);
  const { ContextContainer, contextStorage } = createRequire(createRequire(import.meta.url).resolve("eve/tools"))("#context/container.js");
  const room = { ...f.makeContext("CPUBLIC"), getToken: async () => ({}) } as unknown as ToolContext;
  const scheduled = (await scheduledToolsContext(f, "CPUBLIC:123.456")).ctx as unknown as ToolContext;
  await assert.rejects(async () => action.execute({ actionId: read, scope: "personal" }, scheduled), /direct chat/);
  const query = { actionId: read };
  const batch = tools.connector_execute_batch;
  const input = { service: "shop", scope: "personal" as const, items: [message, message] };
  await contextStorage.run(new ContextContainer(), async () => {
    assert.equal(await review(action, query, room).request(), "user-approval");
    const card = review(batch, input, room);
    assert.equal(await card.request(), "user-approval");
    assert.match(card.prompt(), /your own shop account.*Everyone in this channel/);
    assert.doesNotMatch(card.prompt(), /Store/);
    await card.respond({ batchInteraction: card.interactionId, batchSelection: "1" });
    await batch.execute(input, card.approved);
    assert.equal(calls.length, 1);
    assert.equal(await review(action, query, room).request(), "not-applicable");
    const write = review(action, message, room);
    assert.equal(await write.request(), "user-approval");
    assert.match(write.prompt(), /Everyone in this channel/);
    assert.doesNotMatch(write.prompt(), /Store/);
    await set(read, "ask");
    assert.equal(await review(action, query, room).request(), "user-approval");
    await set(read, "off");
    const denied = JSON.stringify(await review(action, query, room).request());
    assert.match(denied, /turned off/);
    assert.doesNotMatch(denied, /Store/);
    await assert.rejects(async () => tools.connector_list_tool_permissions!.execute({ ...account, scope: "personal" }, room), /direct chat/);
  });
});

test("batch checks all items before asking and before dispatch", async t => {
  const { tools, review, set, calls, role } = await setup(t);
  await role("admin");
  const batch = tools.connector_execute_batch;
  const input = { ...account, items: [message, { ...message, actionId: alias }] };
  const card = review(batch, input);
  assert.equal(await card.request(), "user-approval");
  assert.equal(offeredAlwaysApprove(card.prompt()), null);
  await card.respond({ batchInteraction: card.interactionId, batchSelection: "ALL" });
  await set(send, "off");
  assert.match(JSON.stringify(await review(batch, input).request()), /shop.send_email.*turned off/);
  await assert.rejects(async () => batch.execute(input, card.approved), /turned off/);
  assert.equal(calls.length, 0);
});

test("permission tools reject invalid accounts, unverified rooms, silent edits, changed reviews and lost admin rights", async t => {
  const { ctx, tools, review, f, role, mode, set } = await setup(t);
  const list = tools.connector_list_tool_permissions!;
  const update = tools.connector_update_tool_permissions!;
  const input = { ...account, changes: [{ actionId: send, mode: "auto" as const }, { actionId: read, mode: "off" as const }] };
  const result = await list.execute({ ...account, query: "recent" }, ctx);
  assert.ok("tools" in result && result.tools.length === 1 && !result.canManage);
  assert.match(JSON.stringify(await review(update, input).request()), /admin/);
  await role("admin");
  for (const invalid of [{ ...input, scope: undefined }, { ...input, account: "" }, { ...input, resetAll: true },
    { ...input, changes: [{ actionId: "unknown", mode: "ask" }] }, { ...account, resetAll: true }]) {
    assert.match(JSON.stringify(await review(update, invalid).request()), /denied/);
  }
  const scheduled = (await scheduledToolsContext(f, "web")).ctx as unknown as ToolContext;
  const slack = f.makeContext("CROOM") as unknown as ToolContext;
  for (const state of ["guest", "external", "unavailable"] as const) {
    f.room[state] = true;
    await assert.rejects(async () => list.execute(account, slack));
    assert.match(JSON.stringify(await review(update, input, slack).request()), /denied/);
    f.room[state] = false;
  }
  await assert.rejects(async () => list.execute(account, scheduled), /internal chat/);
  await assert.rejects(async () => update.execute(input, ctx), /approval/);
  const ask = async () => {
    const card = review(update, input);
    assert.equal(await card.request(), "user-approval");
    assert.match(card.prompt(), /Store.*team[\s\S]*shop.send.*Default → Auto[\s\S]*shop.list.*Default → Off/);
    assert.equal((await card.respond()).status, "allowed");
    return card.approved;
  };
  const stale = await ask();
  await role("member");
  await assert.rejects(async () => update.execute(input, stale), /admin/);
  await role("admin");
  await assert.rejects(async () => update.execute({ ...input, changes: [input.changes[0]] }, await ask()), /match/);
  assert.equal(await mode(send), null);
  await update.execute(input, await ask());
  assert.equal(await mode(send), "auto");
  assert.equal(await mode(read), "off");
  assert.match(JSON.stringify(await review(update, input).request()), /No change/);
  await set("retired", "off");
  const reset = { ...account, resetAll: true };
  const card = review(update, reset);
  assert.equal(await card.request(), "user-approval");
  assert.match(card.prompt(), /retired.*Off → Default/);
  await card.respond();
  await update.execute(reset, card.approved);
  assert.equal(await mode("retired"), null);
  assert.equal(await mode(send), null);
});

for (const personal of [true, false]) test("Teams private cards let only the " + (personal ? "owner" : "admin") + " always approve a tool", async t => {
  const { f, ctx, action, calls, review, mode, role, set } = await setup(t, personal);
  const { orgId, userId, memberId } = f;
  const teamsConnectionId = randomUUID(), teamsTenantId = randomUUID();
  process.env.WAKA_FLAG_TEAMS_CHANNEL = orgId; // setup isolates process.env for this test.
  await db.insert(tables.teamsConnection).values({ id: teamsConnectionId, organizationId: orgId, teamsTenantId });
  const current = memberAuth("waka-teams", { orgId, userId, memberId }, {
    teamsConnectionId, teamsTenantId, teamsConversationType: "personal",
  });
  const teams = { ...ctx, session: { ...ctx.session, auth: { current, initiator: current } } } as unknown as ToolContext;
  if (!personal) {
    const member = review(action, message, teams);
    assert.equal(await member.request(), "user-approval");
    assert.equal(offeredAlwaysApprove(member.prompt()), null);
    assert.equal((await member.respond({ alwaysApprove: member.interactionId })).status, "rejected");
    await role("admin");
  }
  const once = review(action, message, teams);
  assert.equal(await once.request(), "user-approval");
  assert.ok(offeredAlwaysApprove(once.prompt()));
  assert.equal((await once.respond()).status, "allowed");
  assert.equal(await mode(send), null);
  const card = review(action, message, teams);
  await card.request();
  assert.equal((await card.respond({ alwaysApprove: "another-card" })).status, "rejected");
  assert.equal((await card.respond({ alwaysApprove: card.interactionId })).status, "allowed");
  assert.equal(await mode(send), "auto");
  assert.ok("result" in await action.execute(message, card.approved));
  assert.equal(await review(action, message, teams).request(), "not-applicable");
  assert.ok("result" in await action.execute(message, teams));
  assert.equal(calls.length, 2);
  await set(send, null);
  const external = { ...current, attributes: { ...current.attributes, teamsExternalFingerprint: "present" } };
  const outside = { ...ctx, session: { ...ctx.session, auth: { current: external, initiator: external } } } as unknown as ToolContext;
  await assert.rejects(async () => review(action, message, outside).request(), /unavailable/);
});

/** A verified internal Teams room with a team account, the sender's own account and one other person. */
async function internalTeamsRoom(t: TestContext, scope: "groupChat" | "channel") {
  const fixture = await setup(t);
  const { f, ctx, calls } = fixture;
  const { orgId, memberId, userId } = f;
  const tenantId = randomUUID(), installation = randomUUID(), room = "internal";
  Object.assign(process.env, env, { TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID(),
    BETTER_AUTH_URL: "https://example.test", WAKA_FLAG_TEAMS_CHANNEL: orgId });
  await db.insert(tables.teamsConnection).values({ id: installation, organizationId: orgId, teamsTenantId: tenantId,
    botId: "bot", serviceUrl: "https://smba.trafficmanager.net/emea/" });
  await db.insert(tables.connection).values({ id: randomUUID(), organizationId: orgId, ownerMemberId: memberId,
    provider: account.service, accountLabel: "Mine", status: "active", connectedAccountId: "mine",
    providerConfigId: "config", remoteProjectId: "fixture", remoteUserId: memberId });
  const email = userId + "@example.test";
  const sender = { id: "sender", tenantId, aadObjectId: randomUUID(), userRole: "member", email, userPrincipalName: email };
  const peer = { id: "peer", tenantId, aadObjectId: randomUUID(), userRole: "member" };
  if (scope === "channel") await teamsChannelHost({ orgId, connectionId: installation, room }, { channelData: { team: { aadGroupId: randomUUID() } } });
  t.mock.method(teamsMembership, "channelMembers", async () => [sender, peer].map(p => ({
    tenantId, aadObjectId: p.aadObjectId, roles: p.userRole === "guest" ? ["guest"] : [],
  })));
  const send = globalThis.fetch;
  const state = { guestAfterDispatch: false };
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    const { hostname, pathname } = new URL(url);
    if (hostname === "login.microsoftonline.com") return Response.json({ access_token: "fixture", expires_in: 3600 });
    if (hostname === "smba.trafficmanager.net") {
      if (state.guestAfterDispatch && calls.length === 3) peer.userRole = "guest";
      if (pathname.endsWith("/members/sender")) return Response.json(sender);
      if (pathname.endsWith("/pagedmembers")) return Response.json({ members: [sender, peer] });
      assert.ok(pathname.endsWith("/members"));
      return Response.json([sender, peer]);
    }
    return send(url, options);
  });
  const current = memberAuth("waka-teams", f, { teamsConnectionId: installation, teamsTenantId: tenantId, teamsConversationType: scope,
    teamsUserId: sender.id, teamsAadObjectId: sender.aadObjectId, teamsConversationId: room });
  const teams = { ...ctx, session: { ...ctx.session, auth: { current, initiator: current } },
    getToken: () => assert.fail("shared chat attempted sign-in") } as unknown as ToolContext;
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
  const discover = requireEve("#dynamic/definition.js").dynamicEvaluate(dynamicConnectors);
  return { ...fixture, current, teams, peer, state, discover };
}

for (const scope of ["groupChat", "channel"] as const) test("Internal Teams " + scope + " uses existing team grants only and rechecks the audience", async t => {
  const { tools, action, calls, review, connectionId, current, teams, peer, state, discover } = await internalTeamsRoom(t, scope);
  assert.deepEqual(Object.keys(await discover(teams)).sort(), ["connector_execute_action", "connector_execute_batch", "connector_get_action",
    "connector_list_actions", "connector_search_actions"]);
  const catalog = await tools.connector_search_actions.execute({ q: "orders" }, teams);
  assert.ok("actions" in catalog);
  assert.deepEqual(catalog.actions[0].accounts, [{ name: "Store", scope: "team", status: "active" }]);
  await assert.rejects(async () => action.execute({ actionId: read, scope: "personal" }, teams), /direct chat/);
  await assert.rejects(async () => action.execute({ actionId: read, account: "Mine" }, teams), /Select a connected/);
  await assert.rejects(async () => tools.connector_connect.execute({ service: "shop" }, teams), /management is unavailable/);
  assert.ok("result" in await action.execute({ actionId: read }, teams));
  const card = review(action, message, teams);
  assert.equal(await card.request(), "user-approval");
  assert.equal(offeredAlwaysApprove(card.prompt()), null);
  await assert.rejects(async () => action.execute(message, teams), /requires approval/);
  assert.equal((await card.respond()).status, "allowed");
  peer.userRole = "guest";
  assert.equal(await discover(teams), null);
  await assert.rejects(async () => action.execute(message, card.approved), /unavailable/);
  assert.equal(calls.length, 1);
  peer.userRole = "member";
  for (const key of ["teamsExternalFingerprint", "scheduledSegmentId", "scheduledOccurrenceId"]) {
    Object.assign(current.attributes, { [key]: "present" });
    assert.equal(await discover(teams), null);
    await assert.rejects(async () => action.execute({ actionId: read }, teams), /unavailable/);
    Reflect.deleteProperty(current.attributes, key);
  }
  assert.ok("result" in await action.execute(message, card.approved));
  const batch = tools.connector_execute_batch;
  const input = { ...account, items: [message, message] };
  const batchCard = review(batch, input, teams);
  assert.equal(await batchCard.request(), "user-approval");
  assert.equal((await batchCard.respond({ batchInteraction: batchCard.interactionId, batchSelection: "ALL" })).status, "allowed");
  state.guestAfterDispatch = true;
  const result = await batch.execute(input, batchCard.approved);
  assert.ok("results" in result);
  assert.deepEqual(result.results.map(row => row.ok), [true, false]);
  assert.equal(calls.length, 3);
  peer.userRole = "member";
  state.guestAfterDispatch = false;
  await db.delete(tables.connection).where(eq(tables.connection.id, connectionId));
  await assert.rejects(async () => action.execute({ actionId: read }, teams), /management is unavailable/);
  assert.equal(calls.length, 3);
});

for (const scope of ["groupChat", "channel"] as const) test("A scheduled Teams " + scope + " task uses team accounts without approvals and stops when a guest joins", async t => {
  const { f, tools, action, calls, review, set, connectionId, current, teams: interactive, peer, discover } = await internalTeamsRoom(t, scope);
  const destination = teamsDestination({ ...current.attributes, teamsReplyToId: "root" })!;
  const chat = await ensureChat({ organizationId: f.orgId, platform: "teams", channelId: destination.channelId,
    threadRootId: f.memberId, chatType: destination.chatType });
  const at = new Date(Date.now() - 60_000);
  const task = await createReminder({ organizationId: f.orgId, createdByUserId: f.userId, chatId: chat.id, visibility: "org",
    title: "Orders", instruction: "Post yesterday's orders", timeZone: "UTC",
    schedule: { kind: "once", at: at.toISOString().slice(0, 16) }, now: new Date(at.getTime() - 60_000) });
  let run: typeof current | undefined;
  await dispatchDueReminders(async ({ auth }) => { run = auth as typeof current; }, undefined, { reminderIds: [task.id] });
  assert.ok(run);
  assert.equal(run.principalType, "service");
  const teams = { ...interactive, session: { ...interactive.session, auth: { current: run, initiator: run } } };

  assert.deepEqual(Object.keys(await discover(teams)).sort(), ["connector_execute_action", "connector_execute_batch", "connector_get_action",
    "connector_list_actions", "connector_search_actions"]);
  const catalog = await tools.connector_search_actions.execute({ q: "orders" }, teams);
  assert.ok("actions" in catalog);
  assert.deepEqual(catalog.actions[0].accounts, [{ name: "Store", scope: "team", status: "active" }]);
  await assert.rejects(async () => action.execute({ actionId: read, scope: "personal" }, teams), /direct chat/);
  await assert.rejects(async () => action.execute({ actionId: read, account: "Mine" }, teams), /Select a connected/);
  assert.ok("result" in await action.execute({ actionId: read }, teams));
  // Nobody can approve during a run, so an action that asks is refused. One an admin set to Auto runs.
  assert.match(JSON.stringify(await review(action, message, teams).request()), /denied.*needs approval/);
  await assert.rejects(async () => action.execute(message, teams), /needs approval/);
  await assert.rejects(async () => tools.connector_execute_batch.execute({ ...account, items: [message, message] }, teams), /needs approval/);
  assert.equal(calls.length, 1);
  await set(send, "auto");
  assert.ok("result" in await action.execute(message, teams));
  assert.equal(calls.length, 2);

  peer.userRole = "guest";
  assert.equal(await discover(teams), null);
  await assert.rejects(async () => action.execute({ actionId: read }, teams), /unavailable/);
  peer.userRole = "member";
  await db.delete(tables.connection).where(eq(tables.connection.id, connectionId));
  await assert.rejects(async () => action.execute({ actionId: read }, teams), /No account is available for this scheduled task/);
  await db.delete(tables.member).where(eq(tables.member.id, f.memberId));
  await assert.rejects(async () => action.execute({ actionId: read }, teams), /unavailable/);
  assert.equal(calls.length, 2);
});
