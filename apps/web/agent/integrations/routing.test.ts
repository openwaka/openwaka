import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { db, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { z } from "zod";
import dynamic, { integrationTools } from "../tools/integrations";
import { turnChatAudience } from "../lib/chat-audience";
import { memberAuth } from "../lib/whatsapp-auth";
import { connection, searchInput, underlyingName } from "./routing";

const eve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = eve("#dynamic/definition.js");

after(() => db.$client.end());

test("new sign-ins prefer native services while existing app connections remain addressable", () => {
  for (const [service, platform] of Object.entries({
    x: "twitter", twitter: "twitter", facebook: "facebook", instagram: "instagram", tiktok: "tiktok", google_business_profile: "googlebusiness",
    linkedin: "linkedin", linkedin_community: "linkedin", youtube: "youtube", pinterest: "pinterest", threads: "threads",
  })) {
    assert.deepEqual(connection({ action: "connect", service }), { name: "social_connect", input: { platform } });
    assert.equal(connection({ action: "reconnect", service, source: "oomol", account: "Mine" }).name, "connector_connect");
  }
  for (const service of ["google_ads", "googleads", "meta", "tiktok_business", "tiktok_business_mcp", "meta_ads", "facebook_ads", "tiktok_ads", "microsoft_ads", "reddit_ads"]) {
    assert.equal(connection({ action: "connect", service }).name, "ads_connect");
  }
  for (const service of ["reddit", "tiktok_shop"]) assert.equal(connection({ action: "connect", service }).name, "connector_connect");
  assert.throws(() => connection({ action: "connect", service: "aisa" }));
  assert.throws(() => connection({ action: "reconnect", source: "oomol", service: "x" }), /label/);
  assert.throws(() => connection({ action: "reconnect", source: "ads", platform: "meta", targetId: "adc_A" }), /adAccountIds/);
  assert.deepEqual(connection({ action: "reconnect", source: "ads", platform: "meta", adAccountIds: ["act_1"] }),
    { name: "ads_connect", input: { platform: "meta", adAccountIds: ["act_1"], force: true } });
  assert.deepEqual(connection({ action: "reconnect", source: "social", platform: "x", targetId: "acc_A" }),
    { name: "social_connect", input: { platform: "twitter", reconnectAccountId: "acc_A" } });
  // App-account follow-ups from missingAccessAdvice (missingPermission / another) keep the app route even on overlapping platforms.
  assert.deepEqual(
    connection({ action: "connect", service: "youtube", source: "oomol", scope: "personal", missingPermission: true }),
    { name: "connector_connect", input: { service: "youtube", scope: "personal", missingPermission: true } },
  );
  assert.deepEqual(
    connection({ action: "connect", service: "youtube", source: "oomol", another: true }),
    { name: "connector_connect", input: { service: "youtube", another: true } },
  );
  assert.deepEqual(
    connection({ action: "connect", service: "google_ads", source: "oomol", scope: "personal", missingPermission: true }),
    { name: "connector_connect", input: { service: "google_ads", scope: "personal", missingPermission: true } },
  );
  assert.equal(underlyingName({ name: "integration_execute", input: { actionId: "ads:report" } }), "ads_execute");
  assert.equal(underlyingName({ name: "integration_connect", input: { action: "disconnect", source: "social", targetId: "acc_X" } }), "social_disconnect");
  assert.equal(underlyingName({ name: "integration_manage", input: { action: "update_permissions" } }), "connector_update_tool_permissions");
  assert.equal(underlyingName({ name: "integration_manage", input: { action: "update_permissions", source: "ads" } }), "integration_manage");
  // Without AISA_API_KEY, overlapping platforms stay with the app catalog.
  const noAisa = { aisaConfigured: false, social: false, ads: false, oomol: true };
  for (const service of ["linkedin", "youtube", "googleads"]) {
    assert.deepEqual(connection({ action: "connect", service }, noAisa), { name: "connector_connect", input: { service } });
  }
  for (const source of ["ads", "social"]) {
    assert.throws(() => connection({ action: "connect", source, platform: "meta" }, noAisa), { message: "Social and ad integrations are not configured on this deployment." });
  }
  // With AISA_API_KEY in a chat without social/ads tools (e.g. Teams), explain where to connect.
  const teamsChat = { aisaConfigured: true, social: false, ads: false, oomol: true };
  assert.throws(() => connection({ action: "connect", service: "linkedin" }, teamsChat), /Integrations page in the web console/);
  assert.equal(connection({ action: "reconnect", service: "linkedin", source: "oomol", account: "Mine" }, teamsChat).name, "connector_connect");
});

test("single and batch Gmail actions share the sender warning before approval", () => {
  const name = "integration_execute";
  const tool = integrationTools(process.env, undefined, { entries: { connector_execute_action: {}, connector_execute_batch: {} } })![name];
  const item = { actionId: "gmail.send_email", input: {} };
  assert.equal(underlyingName({ name, input: item }), "connector_execute_action");
  assert.equal(underlyingName({ name, input: { service: "gmail", scope: "personal", items: [item, item] } }), "connector_execute_batch");
  assert.match(tool.description, /Gmail silently falls back.*fromEmail.*gmail\.get_profile.*verified alias.*let the person choose before calling/);
});

test("a turn registers the five integration tools and omits management for scheduled runs", async t => {
  const previous = process.env;
  process.env = { ...previous, AISA_API_KEY: "fixture", OOMOL_PERSONAL_API_KEY: "fixture" };
  t.after(() => { process.env = previous; });
  const ctx = { session: { auth: { current: memberAuth("waka-web", { orgId: "org", userId: "a", memberId: "b" }) } } };
  const load = (tool: unknown) => dynamicEvaluate(tool)(ctx);
  assert.deepEqual(Object.keys(await load(dynamic)), ["integration_search", "integration_describe", "integration_execute", "integration_connect", "integration_manage"]);
  Object.assign(ctx.session.auth.current.attributes, { scheduledOccurrenceId: "task" });
  const scheduled = await load(dynamic);
  assert.deepEqual(Object.keys(scheduled), ["integration_search", "integration_describe", "integration_execute"]);
  const restricted = integrationTools(process.env, undefined, { entries: { connector_get_action: {} } })!;
  assert.ok(!restricted.integration_connect && !restricted.integration_manage);
  await assert.rejects(async () => restricted.integration_execute.execute({ actionId: "social:createPost" }, {} as never), /unavailable/);
});

test("integration tools evaluation never calls ctx.memo twice with the same key on Slack or Teams", async t => {
  const previous = process.env;
  process.env = { ...previous, AISA_API_KEY: "fixture", OOMOL_PERSONAL_API_KEY: "fixture" };
  t.after(() => { process.env = previous; });

  // Matches Eve's openMemos invariant: duplicate key in one defineDynamic evaluation throws REACTION_FAILED.
  const strictMemo = () => {
    const seen = new Set<string>();
    const calls: string[] = [];
    const memo = async <T>(key: unknown, read: () => Promise<T>): Promise<T> => {
      const id = JSON.stringify(key);
      if (seen.has(id)) throw new Error(`called ctx.memo twice with the same key (${id}) in one evaluation`);
      seen.add(id);
      calls.push(id);
      return read();
    };
    return { memo, calls };
  };

  // A ready MCP server and REST API add reads of their own to the same evaluation.
  const org = await makeTestOrg();
  t.after(() => dropTestOrgs([org]));
  await db.insert(tables.mcpServer).values({ organizationId: org, name: "CRM", url: "https://crm.example/mcp" });
  await db.insert(tables.customApi).values({ organizationId: org, name: "Orders", slug: "orders", baseUrl: "https://orders.example", allowedMethods: ["GET"], authType: "bearer", authMeta: {}, credentialsSealed: "sealed" });

  for (const [label, auth, expectedAudienceMemos] of [
    ["web", memberAuth("waka-web", { orgId: org, userId: "u1", memberId: "m1" }), 0],
    ["slack interactive", memberAuth("waka-slack", { orgId: org, userId: "u1", memberId: "m1" }, { slackTeamId: "T1", slackThreadId: "C1:1.0", slackUserId: "U1" }), 1],
    ["slack scheduled", memberAuth("waka-slack", { orgId: org, userId: "u1", memberId: "m1" }, { slackTeamId: "T1", threadId: "C1:1.0", scheduledOccurrenceId: "occ1" }), 1],
    ["teams shared", memberAuth("waka-teams", { orgId: org, userId: "u1", memberId: "m1" }, { teamsConversationType: "channel", teamsConnectionId: "tc1", teamsTenantId: "tt1" }), 1],
    ["teams personal", memberAuth("waka-teams", { orgId: org, userId: "u1", memberId: "m1" }, { teamsConversationType: "personal", teamsConnectionId: "tc1", teamsTenantId: "tt1" }), 1],
  ] as const) {
    const { memo, calls } = strictMemo();
    const ctx = { session: { auth: { current: auth } }, turn: { id: "turn-1" }, memo };
    await assert.doesNotReject(() => dynamicEvaluate(dynamic)(ctx), `${label} should not duplicate ctx.memo keys`);
    assert.equal(calls.filter(k => k.includes('"chat-audience"')).length, expectedAudienceMemos, `${label} chat-audience memo count`);
    if (label === "web") for (const key of ["integration-mcp-servers", "custom-apis"]) assert.equal(calls.filter(k => k.includes(`"${key}"`)).length, 1, key);
  }

  // Concurrent calls within one evaluation share a single ctx.memo invocation; a fresh evaluation invokes ctx.memo again.
  const slackAuth = memberAuth("waka-slack", { orgId: "org", userId: "u1", memberId: "m1" }, { slackTeamId: "T1", slackThreadId: "C1:1.0", slackUserId: "U1" });
  const eval1 = strictMemo();
  const ctx1 = { session: { auth: { current: slackAuth } }, turn: { id: "turn-2" }, memo: eval1.memo };
  await Promise.all([turnChatAudience(ctx1), turnChatAudience(ctx1)]);
  assert.equal(eval1.calls.filter(k => k.includes('"chat-audience"')).length, 1);

  const eval2 = strictMemo();
  const ctx2 = { session: { auth: { current: slackAuth } }, turn: { id: "turn-2" }, memo: eval2.memo };
  await turnChatAudience(ctx2);
  assert.equal(eval2.calls.filter(k => k.includes('"chat-audience"')).length, 1);
});

test("integration_search omits the effect parameter while keeping scheduled social/ads searches read-only", async t => {
  assert.equal(searchInput.safeParse({ service: "googledrive", query: "list files", effect: "read" }).success, false);
  const org = await makeTestOrg();
  const user = await makeTestUser();
  t.after(async () => {
    await dropTestOrgs([org]);
    await dropTestUsers([user]);
  });
  await makeTestMember(org, user);
  const ctx = {
    session: { auth: { current: memberAuth("waka-web", { orgId: org, userId: user, memberId: `m-${org}-${user}` }) } },
    abortSignal: AbortSignal.timeout(5_000),
  };
  const socialCalls: Record<string, unknown>[] = [];
  const entries = {
    connector_search_actions: {
      inputSchema: z.object({ q: z.string(), service: z.string().optional(), limit: z.number().optional() }),
      execute: async () => ({
        actions: [
          { actionId: "googledrive.files.list", service: "googledrive", name: "files.list", description: "List files" },
          { actionId: "googledrive.comments.list", service: "googledrive", name: "comments.list", description: "List comments" },
        ],
      }),
    },
    social_list_accounts: {
      inputSchema: z.object({ platform: z.string().optional() }),
      execute: async () => ({ accounts: [] }),
    },
    social_search_operations: {
      inputSchema: z.object({ q: z.string(), platform: z.string().optional(), limit: z.number().optional(), effect: z.string().optional() }),
      execute: async (input: Record<string, unknown>) => {
        socialCalls.push(input);
        return { operations: [{ operationId: "listPosts", effect: "read" }] };
      },
    },
  };
  const interactive = integrationTools({ ...process.env, AISA_API_KEY: "fixture" }, undefined, { entries })!;
  const scheduled = integrationTools({ ...process.env, AISA_API_KEY: "fixture" }, undefined, { scheduled: true, entries })!;
  const searchIds = async (tool: typeof interactive, input: Parameters<typeof interactive.integration_search.execute>[0]) =>
    ((await tool.integration_search.execute(input, ctx as never)) as { actions: Record<string, unknown>[] }).actions.map(a => a.actionId);

  assert.deepEqual(await searchIds(interactive, { service: "googledrive", query: "list files comments" }),
    ["googledrive.files.list", "googledrive.comments.list"]);
  assert.deepEqual(await searchIds(interactive, { source: "social", query: "posts" }), ["social:listPosts"]);
  assert.equal(socialCalls.at(-1)?.effect, undefined);
  assert.deepEqual(await searchIds(scheduled, { source: "social", query: "posts" }), ["social:listPosts"]);
  assert.equal(socialCalls.at(-1)?.effect, "read");
});

test("hides third-party chat-app connectors from connect, search and describe unless an account already exists", async t => {
  for (const service of ["slack", "slackbot", "telegram", "imessage", "microsoft_teams", "microsoft_teams_bot", "whatsapp", "chat_api_for_whatsapp"]) {
    assert.throws(() => connection({ action: "connect", service }), /Chat apps \(\/channels\)/);
    assert.throws(() => connection({ action: "reconnect", service, source: "oomol", account: "Legacy" }), /expired and cannot be signed in to again/);
    assert.equal(connection({ action: "disconnect", service, source: "oomol", account: "Legacy" }).name, "connector_disconnect");
  }
  const org = await makeTestOrg();
  const user = await makeTestUser();
  t.after(async () => {
    await dropTestOrgs([org]);
    await dropTestUsers([user]);
  });
  await makeTestMember(org, user);
  const ctx = {
    session: { auth: { current: memberAuth("waka-web", { orgId: org, userId: user, memberId: `m-${org}-${user}` }) } },
    abortSignal: AbortSignal.timeout(5_000),
  };
  let catalogCalls = 0;
  const tools = integrationTools({ ...process.env, AISA_API_KEY: "fixture" }, undefined, {
    entries: {
      connector_search_actions: {
        inputSchema: z.object({ q: z.string(), service: z.string().optional(), limit: z.number().optional() }),
        execute: async (input: { service?: string }) => {
          catalogCalls += 1;
          const all = [
            { actionId: "slack.post_message", service: "slack", name: "post_message", description: "Post to Slack" },
            { actionId: "telegram.send_message", service: "telegram", name: "send_message", description: "Send Telegram" },
            { actionId: "gmail.send_email", service: "gmail", name: "send_email", description: "Send Gmail" },
          ];
          return { actions: input.service ? all.filter((a) => a.service === input.service) : all };
        },
      },
      connector_list_actions: {
        inputSchema: z.object({ service: z.string() }),
        execute: async () => {
          catalogCalls += 1;
          return { actions: [{ actionId: "slack.post_message", service: "slack", name: "post_message" }] };
        },
      },
      connector_get_action: {
        inputSchema: z.object({ actionId: z.string() }),
        execute: async ({ actionId }: { actionId: string }) => ({
          action: { actionId, service: actionId.split(".")[0], operationType: "write", description: "Post" },
        }),
      },
    },
  })!;
  // Explicit search for a hidden chat app skips catalog lookup completely when unconnected.
  const explicit = await tools.integration_search.execute({ service: "slack", query: "post message" }, ctx as never) as { actions: Record<string, unknown>[] };
  assert.deepEqual(explicit.actions, []);
  assert.equal(catalogCalls, 0);
  // Broad keyword search filters out hidden chat-app actions while keeping normal apps.
  const broad = await tools.integration_search.execute({ query: "send message" }, ctx as never) as { actions: Record<string, unknown>[] };
  assert.deepEqual(broad.actions.map((a) => a.actionId), ["gmail.send_email"]);
  // Describing a hidden chat-app action without an existing account points to Chat apps.
  await assert.rejects(async () => {
    await tools.integration_describe.execute({ actionIds: ["slack.post_message"] }, ctx as never);
  }, /Chat apps \(\/channels\)/);
  // An existing legacy connection stays discoverable so callers do not break before migration.
  await db.insert(tables.connection).values({
    organizationId: org, provider: "slack", accountLabel: "Legacy Slack", status: "active",
    connectedByUserId: user, remoteUserId: "u-legacy", connectedAccountId: "ca-legacy", providerConfigId: "pc-legacy", remoteProjectId: "rp-legacy",
  });
  const legacySearch = await tools.integration_search.execute({ service: "slack", query: "post message" }, ctx as never) as { actions: Record<string, unknown>[] };
  assert.deepEqual(legacySearch.actions.map((a) => a.actionId), ["slack.post_message"]);
  const legacyDescribe = await tools.integration_describe.execute({ actionIds: ["slack.post_message"] }, ctx as never) as { actions: Record<string, unknown>[] };
  assert.deepEqual(legacyDescribe.actions.map((a) => a.actionId), ["slack.post_message"]);
});
