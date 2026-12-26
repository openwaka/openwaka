import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import dynamic, { integrationTools } from "../tools/integrations";
import dynamicAds from "../tools/ads";
import dynamicSocial from "../tools/social";
import dynamicConnectors from "../tools/connectors";
import { memberAuth } from "../lib/whatsapp-auth";
import { connection, underlyingName } from "./routing";

const eve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = eve("#dynamic/definition.js");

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
