import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { db, tables } from "@waka/db";
import { dropTestOrgs, makeTestOrg } from "@waka/db/testing";
import dynamic, { integrationTools } from "../tools/integrations";
import dynamicAds from "../tools/ads";
import dynamicSocial from "../tools/social";
import dynamicConnectors from "../tools/connectors";
import { turnChatAudience } from "../lib/chat-audience";
import { memberAuth } from "../lib/whatsapp-auth";
import { unifiedTurn } from "./flag";
import { connection, underlyingName } from "./routing";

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

test("a turn registers just one surface and omits management for scheduled runs", async t => {
  const previous = process.env;
  process.env = { ...previous, WAKA_FLAG_UNIFIED_INTEGRATIONS: "other,org", AISA_API_KEY: "fixture", OOMOL_PERSONAL_API_KEY: "fixture" };
  t.after(() => { process.env = previous; });
  const ctx = { session: { auth: { current: memberAuth("waka-web", { orgId: "org", userId: "a", memberId: "b" }) } } };
  const load = (tool: unknown) => dynamicEvaluate(tool)(ctx);
  const legacy = [dynamicAds, dynamicSocial, dynamicConnectors];
  for (const flag of ["other,org", "1", "0", "other", ""]) {
    process.env.WAKA_FLAG_UNIFIED_INTEGRATIONS = flag;
    const on = flag === "1" || flag.includes(",org");
    assert.equal(Object.keys(await load(dynamic) ?? {}).length, on ? 5 : 0);
    for (const entry of legacy) assert.equal(!!await load(entry), !on);
  }
  process.env.WAKA_FLAG_UNIFIED_INTEGRATIONS = "1";
  Object.assign(ctx.session.auth.current.attributes, { scheduledOccurrenceId: "task" });
  const scheduled = await load(dynamic);
  assert.deepEqual(Object.keys(scheduled), ["integration_search", "integration_describe", "integration_execute"]);
  const restricted = integrationTools(process.env, undefined, { entries: { connector_get_action: {} } })!;
  assert.ok(!restricted.integration_connect && !restricted.integration_manage);
  await assert.rejects(async () => restricted.integration_execute.execute({ actionId: "social:createPost" }, {} as never), /unavailable/);
});

test("unified integrations evaluation never calls ctx.memo twice with the same key on Slack or Teams", async t => {
  const previous = process.env;
  process.env = { ...previous, WAKA_FLAG_UNIFIED_INTEGRATIONS: "1", AISA_API_KEY: "fixture", OOMOL_PERSONAL_API_KEY: "fixture" };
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
    assert.equal(calls.filter(k => k.includes('"unified-integrations"')).length, 1, `${label} unified-integrations memo count`);
    if (label === "web") for (const key of ["integration-mcp-servers", "custom-apis"]) assert.equal(calls.filter(k => k.includes(`"${key}"`)).length, 1, key);
  }

  // Concurrent calls within one evaluation share a single ctx.memo invocation; a fresh evaluation invokes ctx.memo again.
  const slackAuth = memberAuth("waka-slack", { orgId: "org", userId: "u1", memberId: "m1" }, { slackTeamId: "T1", slackThreadId: "C1:1.0", slackUserId: "U1" });
  const eval1 = strictMemo();
  const ctx1 = { session: { auth: { current: slackAuth } }, turn: { id: "turn-2" }, memo: eval1.memo };
  await Promise.all([turnChatAudience(ctx1), turnChatAudience(ctx1), unifiedTurn(ctx1 as never), unifiedTurn(ctx1 as never)]);
  assert.equal(eval1.calls.filter(k => k.includes('"chat-audience"')).length, 1);
  assert.equal(eval1.calls.filter(k => k.includes('"unified-integrations"')).length, 1);

  const eval2 = strictMemo();
  const ctx2 = { session: { auth: { current: slackAuth } }, turn: { id: "turn-2" }, memo: eval2.memo };
  await Promise.all([turnChatAudience(ctx2), unifiedTurn(ctx2 as never)]);
  assert.equal(eval2.calls.filter(k => k.includes('"chat-audience"')).length, 1);
  assert.equal(eval2.calls.filter(k => k.includes('"unified-integrations"')).length, 1);
});
