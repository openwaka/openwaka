import { approvalCard } from "./approval-fixture";
import { integrationTools } from "../tools/integrations";
import { toolPolicyStore, db, tables, webThreadId } from "@waka/db";
import { sql, eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { after, before, test, type TestContext } from "node:test";

import dynamicAds, { adsTools } from "../tools/ads";
import { adsRequest } from "./ads-client";
import { aisaApiConfigFromEnv, orgProfileId, pickProfile, resetAisaCachesForTests } from "./aisa-api";
import { buildAdsCatalog, prepareAdsCall } from "./ads-catalog";
import { scriptedDecisions } from "./decision-fixture";
import { slackRoomFixture } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");

const KEY = "aisa-test-key-7f3a9";
const orgId = randomUUID();
const adminUserId = randomUUID();
const adminMemberId = randomUUID();
const memberUserId = randomUUID();
const memberMemberId = randomUUID();
const peerUserId = randomUUID();
const peerMemberId = randomUUID();
const adminEmail = `ads-admin-${adminUserId.slice(0, 6)}@example.test`;

const connectionParam = { name: "connectionId", in: "query", required: true, schema: { type: "string", pattern: "^adc_[0-9A-Za-z]+$" } };
const campaignParam = { name: "campaignId", in: "path", required: true, schema: { type: "string" } };
const json = (schema: Record<string, unknown>, required = true) => ({ required, content: { "application/json": { schema } } });
const openapi = {
  openapi: "3.1.0",
  paths: {
    "/apis/v1/ads/campaigns": {
      get: {
        operationId: "listCampaigns", summary: "List campaigns",
        parameters: [connectionParam, { name: "adAccountId", in: "query", schema: { type: "string" } }],
        "x-aisa-capabilities": { capability: "ads.list_campaigns@1", required_scope: "ads:read" },
      },
      post: {
        operationId: "createCampaign", summary: "Create a campaign", parameters: [connectionParam],
        "x-aisa-capabilities": { capability: "ads.create_ad_campaign@1", required_scope: "ads:spend", scope_rule: "Can spend money or change spend: needs ads:spend and X-Aisa-Confirm: spend." },
        requestBody: json({
          type: "object", required: ["name"],
          properties: {
            adAccountId: { type: "string" }, name: { type: "string" }, goal: { type: "string", enum: ["traffic", "awareness"] },
            budgetAmount: { type: "number", description: "Whole currency units." }, budgetType: { type: "string", enum: ["daily", "lifetime"] },
            startDate: { type: "string", format: "date-time" }, status: { type: "string", enum: ["ACTIVE", "PAUSED"], default: "PAUSED" },
            connectionId: { type: "string" },
          },
        }),
      },
    },
    "/apis/v1/ads/campaigns/{campaignId}": {
      get: { operationId: "getCampaign", summary: "Get a campaign", parameters: [campaignParam, connectionParam], "x-aisa-capabilities": { required_scope: "ads:read" } },
      patch: {
        operationId: "updateCampaign", summary: "Update a campaign", parameters: [campaignParam, connectionParam],
        "x-aisa-capabilities": { capability: "ads.update_ad_campaign@1", required_scope: "ads:write" },
        requestBody: json({ type: "object", properties: { name: { type: "string" }, budgetAmount: { type: "number" } } }),
      },
    },
    "/apis/v1/ads/campaigns/{campaignId}/status": {
      put: {
        operationId: "updateCampaignStatus", summary: "Pause or resume a campaign", parameters: [campaignParam, connectionParam],
        "x-aisa-capabilities": { required_scope: "ads:write", scope_rule: "Pausing needs ads:write; turning delivery on needs ads:spend and X-Aisa-Confirm: spend." },
        requestBody: json({ type: "object", required: ["status"], properties: { status: { type: "string", enum: ["ACTIVE", "PAUSED"] } } }),
      },
    },
    "/apis/v1/ads/labels": {
      post: {
        operationId: "createLabel", summary: "Create a Google Ads label", parameters: [connectionParam],
        "x-aisa-capabilities": { required_scope: "ads:write" },
        requestBody: json({ type: "object", properties: { name: { type: "string" } } }),
      },
    },
    "/apis/v1/ads/boost": {
      post: {
        operationId: "boostPost", summary: "Boost a post", parameters: [connectionParam],
        "x-aisa-capabilities": { required_scope: "ads:spend" },
        requestBody: json({
          type: "object",
          properties: {
            postId: { type: "string" }, budgetAmount: { type: "number" }, validateOnly: { type: "boolean" },
            status: { type: "string", enum: ["ACTIVE", "PAUSED"], default: "ACTIVE" },
          },
        }),
      },
    },
    // The same shapes as the live document: lists, lists of objects and settings nested in objects.
    "/apis/v1/ads/campaigns/{campaignId}/negative-keywords": {
      put: {
        operationId: "setNegativeKeywords", summary: "Set negative keywords", parameters: [campaignParam, connectionParam],
        "x-aisa-capabilities": { required_scope: "ads:write" },
        requestBody: json({
          type: "object", required: ["keywords"],
          properties: {
            platform: { type: "string" },
            keywords: { type: "array", items: { oneOf: [{ type: "string" }, { type: "object", properties: { text: { type: "string" }, matchType: { type: "string" } } }] } },
          },
        }),
      },
    },
    "/apis/v1/ads/campaigns/{campaignId}/assets": {
      delete: {
        operationId: "removeCampaignAssets", summary: "Remove assets from a campaign",
        parameters: [campaignParam, connectionParam, { name: "assetResourceNames", in: "query", schema: { type: "array", items: { type: "string" } } }],
        "x-aisa-capabilities": { required_scope: "ads:write" },
      },
    },
    "/apis/v1/ads/{adId}": {
      put: {
        operationId: "updateAd", summary: "Update an ad", parameters: [{ name: "adId", in: "path", required: true, schema: { type: "string" } }, connectionParam],
        "x-aisa-capabilities": { required_scope: "ads:spend" },
        requestBody: json({
          type: "object",
          properties: {
            name: { type: "string" }, budget: { type: "object", properties: { amount: { type: "number" }, type: { type: "string" } } },
            creative: { type: "object", properties: { headline: { type: "string" }, body: { type: "string" }, linkUrl: { type: "string" }, promotion: { type: "object" } } },
            targeting: {
              type: "object",
              properties: {
                countries: { type: "array", items: { type: "string" } }, interests: { type: "array", items: { type: "object" } },
                cities: { type: "array", items: { type: "object", properties: { key: { type: "string" }, radius: { type: "number" } } } },
              },
            },
          },
        }),
      },
    },
    "/apis/v1/ads/accounts/users": {
      post: {
        operationId: "assignAdAccountUser", summary: "Assign a user to an ad account", parameters: [connectionParam],
        "x-aisa-capabilities": { required_scope: "ads:write" },
        requestBody: json({ type: "object", properties: { adAccountId: { type: "string" }, userId: { type: "string" }, tasks: { type: "array", items: { type: "string" } } } }),
      },
    },
    "/apis/v1/ads/accounts": {
      get: { operationId: "listAdAccounts", summary: "List ad accounts", parameters: [connectionParam], "x-aisa-capabilities": { required_scope: "ads:read" } },
      post: {
        operationId: "createAdAccount", summary: "Create ad account", parameters: [connectionParam], "x-aisa-capabilities": { required_scope: "ads:spend" },
        requestBody: json({ type: "object", properties: { name: { type: "string" }, currency: { type: "string" }, businessId: { type: "string" }, validateOnly: { type: "boolean" } } }),
      },
      patch: {
        operationId: "updateAdAccount", summary: "Update ad account settings", parameters: [connectionParam], "x-aisa-capabilities": { required_scope: "ads:spend" },
        requestBody: json({ type: "object", properties: { adAccountId: { type: "string" }, name: { type: "string" }, spendCap: { type: ["number", "null"] } } }),
      },
    },
    "/apis/v1/ads/accounts/billing": {
      post: {
        operationId: "setUpBilling", summary: "Set up ad account billing", parameters: [connectionParam], "x-aisa-capabilities": { required_scope: "ads:spend" },
        requestBody: json({ type: "object", properties: { adAccountId: { type: "string" }, paymentsAccountId: { type: "string" }, spendingLimit: { type: "number" } } }),
      },
    },
    "/apis/v1/ads/conversions/goals": {
      patch: {
        operationId: "updateAccountGoals", summary: "Update account conversion goals", parameters: [connectionParam], "x-aisa-capabilities": { required_scope: "ads:write" },
        requestBody: json({ type: "object", properties: { adAccountId: { type: "string" }, goals: { type: "array", items: { type: "object" } } } }),
      },
    },
    "/apis/v1/ads/connections": { get: { operationId: "listConnections", summary: "List connections", parameters: [], "x-aisa-capabilities": { required_scope: "ads:read" } } },
    "/apis/v1/ads/rules": { get: { operationId: "listRules", summary: "List rules", parameters: [], "x-aisa-capabilities": { required_scope: "ads:read" } } },
    "/apis/v1/ads/experiments": {
      post: { operationId: "createExperiment", summary: "Create an experiment", parameters: [connectionParam], "x-aisa-status": "disabled", "x-aisa-capabilities": { required_scope: "ads:spend" } },
    },
  },
};

type Seen = { method: string; path: string; query: URLSearchParams; headers: IncomingHttpHeaders; body: Record<string, unknown> | undefined };
const seen: Seen[] = [];
const openapiAuth: (string | undefined)[] = [];
const profiles: { id: string; name: string; isDefault: boolean; createdAt: string }[] = [];
const connections = new Map<string, { id: string; platform: string; profileId: string; displayName: string; status: string }>();
const state = { patch: "ok" as "ok" | "unknown" | "confirm", raceOnCreate: false, profilePosts: 0, signIn: {} as Record<string, unknown> };

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://fake.test");
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  const body = text ? JSON.parse(text) as Record<string, unknown> : undefined;
  const send = (status: number, value: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(value));
  };
  const fail = (status: number, code: string, message: string) => send(status, { error: { code, message, type: "invalid_request_error" } });
  if (url.pathname === "/info/openapi/aisa-ads.json") {
    openapiAuth.push(req.headers.authorization);
    return send(200, openapi);
  }
  seen.push({ method: req.method ?? "GET", path: url.pathname, query: url.searchParams, headers: req.headers, body });
  if (req.headers.authorization !== `Bearer ${KEY}`) return fail(401, "unauthorized", "Invalid key.");
  const route = `${req.method} ${url.pathname}`;
  const confirmed = req.headers["x-aisa-confirm"] === "spend";
  if (route === "GET /apis/v1/social/profiles") {
    const start = Number(url.searchParams.get("cursor") ?? 0);
    const page = profiles.slice(start, start + 2);
    return send(200, { data: page, nextCursor: start + 2 < profiles.length ? String(start + 2) : null });
  }
  if (route === "POST /apis/v1/social/profiles") {
    state.profilePosts += 1;
    const name = String(body?.name);
    // Another instance created the same profile a moment earlier.
    if (state.raceOnCreate) profiles.push({ id: "prf_race_winner", name, isDefault: false, createdAt: "2026-01-01T00:00:00Z" });
    const created = { id: `prf_${randomUUID().slice(0, 8)}`, name, isDefault: false, createdAt: new Date().toISOString() };
    profiles.push(created);
    return send(201, created);
  }
  if (route === "GET /apis/v1/ads/connections") return send(200, { data: [...connections.values()], nextCursor: null });
  const connection = url.pathname.match(/^\/apis\/v1\/ads\/connections\/([^/]+)$/)?.[1];
  if (connection) {
    const found = connections.get(connection);
    if (!found) return fail(404, "not_found", "No such connection.");
    if (req.method === "DELETE") {
      found.status = "disconnected";
      return send(200, { id: found.id, status: "disconnected" });
    }
    return send(200, found);
  }
  if (route === "GET /apis/v1/ads/connect/sessions/cs_1") return send(200, state.signIn);
  const platform = url.pathname.match(/^\/apis\/v1\/ads\/connect\/([a-z]+)$/)?.[1];
  if (platform) {
    return send(200, { alreadyConnected: false, authUrl: "https://connect.example.test/s/cs_1", connectSessionId: "cs_1", expiresAt: new Date(Date.now() + 60_000).toISOString(), connection: null });
  }
  if (route === "GET /apis/v1/ads/accounts") {
    return send(200, { accounts: [{ id: "act_1", name: "Main account", currency: "USD", timezoneName: "America/New_York" }], stale: false });
  }
  if (route === "GET /apis/v1/ads/campaigns") {
    if (url.searchParams.get("adAccountId") === "leak") return fail(400, "invalid_parameter", `Key ${KEY} cannot read act_leak.`);
    return send(200, { data: [{ id: "cmp_1", name: "Spring", status: "PAUSED" }] });
  }
  if (route === "POST /apis/v1/ads/campaigns") {
    if (!confirmed) return fail(409, "confirmation_required", "Send X-Aisa-Confirm: spend.");
    return send(201, { id: "cmp_2", status: body?.status });
  }
  if (req.method === "PUT" && /^\/apis\/v1\/ads\/campaigns\/[^/]+\/status$/.test(url.pathname)) {
    if (body?.status === "ACTIVE" && !confirmed) return fail(409, "confirmation_required", "Send X-Aisa-Confirm: spend.");
    return send(200, { status: body?.status });
  }
  if (req.method === "PATCH" && /^\/apis\/v1\/ads\/campaigns\/[^/]+$/.test(url.pathname)) {
    if (state.patch === "unknown") return fail(502, "outcome_unknown", "The ad platform did not answer in time.");
    if (state.patch === "confirm") return fail(409, "confirmation_required", "A budget change needs X-Aisa-Confirm: spend.");
    return send(200, { id: url.pathname.split("/").at(-1), ...body });
  }
  if (/^(?:POST|PATCH) \/apis\/v1\/ads\/(?:accounts|accounts\/billing|conversions\/goals)$/.test(route)) return send(200, { success: true });
  if (route === "POST /apis/v1/ads/accounts/users") return send(200, { success: true });
  if (route === "POST /apis/v1/ads/labels") return send(201, { id: "label_1" });
  if (route === "POST /apis/v1/ads/boost") {
    if (body?.validateOnly === true) return send(200, { valid: true });
    if (!confirmed) return fail(409, "confirmation_required", "Send X-Aisa-Confirm: spend.");
    return send(201, { id: "boost_1" });
  }
  return fail(404, "not_found", `No route ${route}.`);
});

let testEnv: NodeJS.ProcessEnv;
let config: NonNullable<ReturnType<typeof aisaApiConfigFromEnv>>;
let teamProfile: string;

type LooseTool = {
  execute: (input: unknown, ctx: unknown) => Promise<Record<string, unknown>>;
  approval?: {
    request: (arg: unknown) => Promise<unknown>;
    response: (arg: unknown) => Promise<{ status: string; reason?: string }>;
    prompt: (arg: unknown) => string;
  };
};
let tools: Record<string, LooseTool>;
const signal = new AbortController().signal;

function makeSession(userId: string | null, memberId: string | null, authenticator: "waka-web" | "waka-slack" = "waka-web", extra: Record<string, string> = {}) {
  const auth = memberAuth(authenticator, { orgId, userId, memberId }, { ...(memberId && { webThreadId: webThreadId(memberId) }), ...extra });
  return { id: randomUUID(), auth: { current: auth, initiator: auth } };
}
type Session = ReturnType<typeof makeSession>;

const ask = (tool: LooseTool, session: Session, toolInput: unknown, callId: string) =>
  tool.approval!.request({ session, toolInput, abortSignal: signal, callId });
const respond = (tool: LooseTool, session: Session, callId: string, responder: Session = session, decision = "approve") =>
  tool.approval!.response({ session, request: { principal: session.auth.current, callId }, response: { principal: responder.auth.current, decision } });
/** approved: the requester answers the card first, as the chat does before execution. */
const run = async (tool: LooseTool, session: Session, input: unknown, callId: string, approved = false) => {
  if (approved) await respond(tool, session, callId);
  return tool.execute(input, {
    session, callId, abortSignal: signal,
    // The chat has no finished sign-in, so a tool that needs one stops here with its key.
    getToken: (provider: { getToken: () => Promise<unknown> }) => provider.getToken(),
    ...(approved && { approval: { responder: { type: "user", id: session.auth.current.principalId } } }),
  });
};
const runWithoutResponse = (tool: LooseTool, session: Session, input: unknown, callId: string) =>
  tool.execute(input, { session, callId, abortSignal: signal, approval: { responder: { type: "user", id: session.auth.current.principalId } } });
/** The admin in a shared Slack channel, where cards have a length limit and the chat is not private. */
async function adminRoom(t: TestContext) {
  const { attrs } = await slackRoomFixture(t, orgId, { USENDER: adminEmail });
  t.after(() => db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, orgId)));
  return makeSession(adminUserId, adminMemberId, "waka-slack", attrs("C123:123.45"));
}
const sent = (method: string, pattern: RegExp) => seen.filter((item) => item.method === method && pattern.test(item.path));

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  testEnv = { ...process.env, AISA_API_KEY: KEY, AISA_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  config = aisaApiConfigFromEnv(testEnv)!;
  await db.insert(tables.organization).values({ id: orgId, name: "Ads Test Org", slug: `ads-${orgId.slice(0, 8)}` });
  await db.insert(tables.user).values([
    { id: adminUserId, name: "Ana Admin", email: adminEmail, emailVerified: true, locale: "en" },
    { id: memberUserId, name: "Max Member", email: `ads-member-${memberUserId.slice(0, 6)}@example.test`, emailVerified: true, locale: "zh" },
    { id: peerUserId, name: "Pia Peer", email: `ads-peer-${peerUserId.slice(0, 6)}@example.test`, emailVerified: true, locale: "en" },
  ]);
  await db.insert(tables.member).values([
    { id: adminMemberId, organizationId: orgId, userId: adminUserId, role: "admin" },
    { id: memberMemberId, organizationId: orgId, userId: memberUserId, role: "member" },
    { id: peerMemberId, organizationId: orgId, userId: peerUserId, role: "member" },
  ]);
  tools = adsTools(testEnv) as unknown as Record<string, LooseTool>;
});

after(async () => {
  server.close();
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix IN ('ads-execute-target', 'ads-disconnect-target')`);
  await db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, orgId));
  await db.delete(tables.member).where(eq(tables.member.organizationId, orgId));
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  await db.delete(tables.user).where(inArray(tables.user.id, [adminUserId, memberUserId, peerUserId]));
  await db.$client.end();
});

test("the ads configuration needs a key and an HTTPS or loopback API", () => {
  const env = (values: Record<string, string>) => values as NodeJS.ProcessEnv;
  assert.equal(aisaApiConfigFromEnv(env({})), null);
  assert.deepEqual(aisaApiConfigFromEnv(env({ AISA_API_KEY: " k " })), { apiKey: "k", origin: "https://api.aisa.one" });
  assert.equal(aisaApiConfigFromEnv(env({ AISA_API_KEY: "k", AISA_API_URL: "http://api.example.test" })), null);
  assert.equal(aisaApiConfigFromEnv(env({ AISA_API_KEY: "k", AISA_API_URL: "https://ads.example.test/base/" }))?.origin, "https://ads.example.test");
  assert.equal(adsTools(env({})), null);
});

test("the catalog keeps connection-scoped ads operations and classifies them by declared scope", () => {
  const catalog = buildAdsCatalog(openapi);
  assert.deepEqual(catalog.operations.map((op) => op.operationId).sort(),
    ["assignAdAccountUser", "boostPost", "createAdAccount", "createCampaign", "createLabel", "getCampaign", "listAdAccounts", "listCampaigns", "removeCampaignAssets", "setNegativeKeywords", "setUpBilling", "updateAccountGoals", "updateAd", "updateAdAccount", "updateCampaign", "updateCampaignStatus"]);
  // Everything else, from campaigns to creatives, stays with every member's own approval.
  assert.deepEqual(catalog.operations.filter((op) => op.adminOnly).map((op) => op.operationId).sort(),
    ["assignAdAccountUser", "createAdAccount", "setUpBilling", "updateAccountGoals", "updateAdAccount"]);
  const status = catalog.byId.get("updateCampaignStatus")!;
  assert.equal(status.spendWhenActivating, true);
  const pause = prepareAdsCall(status, { operationId: status.operationId, connectionId: "adc_A1", pathParams: { campaignId: "c 1" }, body: { status: "PAUSED" } });
  assert.equal(pause.effect, "write");
  assert.equal(pause.path, "/apis/v1/ads/campaigns/c%201/status");
  for (const campaignId of [".", "..", " .. "]) {
    assert.throws(() => prepareAdsCall(status, { operationId: status.operationId, connectionId: "adc_A1", pathParams: { campaignId }, body: { status: "PAUSED" } }), /cannot be/);
  }
  assert.throws(() => prepareAdsCall(status, { operationId: status.operationId, connectionId: "adc_A1", pathParams: { campaignId: "c1" }, body: { status: "ACTIVE" } }), /startDelivery/);
  assert.equal(prepareAdsCall(status, { operationId: status.operationId, connectionId: "adc_A1", pathParams: { campaignId: "c1" }, body: { status: "ACTIVE" }, startDelivery: true }).effect, "spend");
  const create = catalog.byId.get("ads.create_ad_campaign@1")!;
  const paused = prepareAdsCall(create, { operationId: "createCampaign", connectionId: "adc_A1", body: { name: "X" } });
  assert.deepEqual([paused.effect, paused.body?.status, paused.startsDelivery, paused.defaults], ["spend", "PAUSED", false, { status: "PAUSED" }]);
  assert.throws(() => prepareAdsCall(create, { operationId: "createCampaign", connectionId: "adc_A1", body: { name: "X", profileId: "prf_other" } }), /profileId/);
  assert.throws(() => prepareAdsCall(create, { operationId: "createCampaign", connectionId: "adc_A1", body: { name: "X", connectionId: "adc_B1" } }), /only as connectionId/);
  assert.throws(() => prepareAdsCall(catalog.byId.get("listCampaigns")!, { operationId: "listCampaigns", connectionId: "adc_A1", query: { accountId: "1" } }), /Unknown query parameter "accountId"/);
  const boost = catalog.byId.get("boostPost")!;
  const check = prepareAdsCall(boost, { operationId: "boostPost", connectionId: "adc_A1", body: { postId: "p1", budgetAmount: 20, validateOnly: true } });
  assert.deepEqual([check.effect, check.body?.status], ["validate", "PAUSED"]);
});

test("reads before the first connection create no AIsa profile", async () => {
  resetAisaCachesForTests();
  const member = makeSession(memberUserId, memberMemberId);
  const listed = await run(tools.ads_list_connections, member, {}, "call-list-none");
  assert.deepEqual(listed.connections, []);
  assert.match(String(listed.hint), /No ad account is connected/);
  await run(tools.ads_search_operations, member, { q: "campaign" }, "call-search-none");
  await assert.rejects(() => run(tools.ads_execute, member, { operationId: "listCampaigns", connectionId: "adc_A1" }, "call-read-none"), /No ad account is connected/);
  assert.equal(state.profilePosts, 0);
  assert.equal(sent("POST", /^\/apis\/v1\/social\/profiles$/).length, 0);
});

test("each team gets one AIsa profile: found by name, created on first use, and the oldest duplicate wins", async () => {
  resetAisaCachesForTests();
  const dup = `org_dup_${randomUUID().slice(0, 6)}`;
  profiles.push(
    { id: "prf_newer", name: `waka-org-${dup}`, isDefault: false, createdAt: "2026-03-01T00:00:00Z" },
    { id: "prf_default", name: `waka-org-${dup}`, isDefault: true, createdAt: "2025-01-01T00:00:00Z" },
    { id: "prf_unrelated", name: "Marketing", isDefault: false, createdAt: "2024-01-01T00:00:00Z" },
    { id: "prf_oldest", name: `waka-org-${dup}`, isDefault: false, createdAt: "2026-01-01T00:00:00Z" },
  );
  assert.equal(await orgProfileId(config, dup, signal), "prf_oldest");
  assert.equal(state.profilePosts, 0);
  assert.equal(pickProfile([
    { id: "prf_b", name: "n", isDefault: false, createdAt: 5 }, { id: "prf_a", name: "n", isDefault: false, createdAt: 5 },
  ], "n")?.id, "prf_a");

  const fresh = [await orgProfileId(config, orgId, signal), await orgProfileId(config, orgId, signal)];
  assert.equal(fresh[0], fresh[1]);
  assert.equal(state.profilePosts, 1);
  assert.equal(profiles.find((item) => item.id === fresh[0])?.name, `waka-org-${orgId}`);
  teamProfile = fresh[0];

  // Two instances creating at once converge on the older profile.
  state.raceOnCreate = true;
  const raced = `org_race_${randomUUID().slice(0, 6)}`;
  const both = await Promise.all([orgProfileId(config, raced, signal), orgProfileId(config, raced, signal)]);
  state.raceOnCreate = false;
  assert.deepEqual(both, ["prf_race_winner", "prf_race_winner"]);
  assert.ok(seen.every((item) => item.headers.authorization === `Bearer ${KEY}`));

  connections.set("adc_A1", { id: "adc_A1", platform: "meta", profileId: teamProfile, displayName: "Acme Store", status: "active" });
  connections.set("adc_A2", { id: "adc_A2", platform: "google", profileId: teamProfile, displayName: "Old Google", status: "disconnected" });
  connections.set("adc_B1", { id: "adc_B1", platform: "meta", profileId: "prf_other_team", displayName: "Other Team Store", status: "active" });
});

test("members see only their team's connections and reads run without approval", async () => {
  const member = makeSession(memberUserId, memberMemberId);
  const listed = await run(tools.ads_list_connections, member, {}, "call-list");
  assert.deepEqual(listed.connections, [{ connectionId: "adc_A1", platform: "meta", platformName: "Meta Ads", name: "Acme Store", status: "active" }]);

  const read = { operationId: "listCampaigns", connectionId: "adc_A1" };
  assert.equal(await ask(tools.ads_execute, member, read, "call-read"), "not-applicable");
  const before = seen.length;
  const result = await run(tools.ads_execute, member, read, "call-read");
  assert.equal(result.ok, true);
  assert.deepEqual(result.result, { data: [{ id: "cmp_1", name: "Spring", status: "PAUSED" }] });
  const call = seen.slice(before).find((item) => item.path === "/apis/v1/ads/campaigns")!;
  assert.equal(call.query.get("connectionId"), "adc_A1");
  assert.equal(call.headers["x-aisa-confirm"], undefined);
  assert.deepEqual(openapiAuth.filter(Boolean), [], "the public OpenAPI is fetched without the key");

  await assert.rejects(() => run(tools.ads_execute, member, { operationId: "listCampaigns", connectionId: "adc_B1" }, "call-foreign"), /not one of this team's/);
  assert.equal(seen.filter((item) => item.path === "/apis/v1/ads/campaigns" && item.query.get("connectionId") === "adc_B1").length, 0);
  const foreign = await ask(tools.ads_execute, member, { operationId: "updateCampaign", connectionId: "adc_B1", pathParams: { campaignId: "cmp_9" }, body: { name: "Hijack" } }, "call-foreign-write");
  assert.match((foreign as { reason: string }).reason, /not one of this team's/);
  await assert.rejects(() => run(tools.ads_execute, member, { operationId: "listCampaigns", connectionId: "adc_A2" }, "call-gone"), /disconnected/);

  // A dot segment would resolve to another endpoint, and reads run without approval.
  const beforeDots = seen.length;
  for (const campaignId of [".", ".."]) {
    await assert.rejects(() => run(tools.ads_execute, member, { operationId: "getCampaign", connectionId: "adc_A1", pathParams: { campaignId } }, `call-dot-${campaignId.length}`), /cannot be/);
  }
  await assert.rejects(() => adsRequest(config, { method: "GET", path: "/apis/v1/ads/campaigns/../media", signal }), /dot segments/);
  assert.deepEqual(seen.slice(beforeDots).filter((item) => !item.path.startsWith("/apis/v1/ads/connections/")), []);

  await assert.rejects(() => run(tools.ads_execute, member, { ...read, query: { adAccountId: "leak" } }, "call-leak"), (error: Error) => {
    assert.match(error.message, /\[redacted\]/);
    assert.equal(error.message.includes(KEY), false);
    return true;
  });
});

test("a spend operation needs the requester's approval, is created paused and sends the spend confirmation", async () => {
  const member = makeSession(memberUserId, memberMemberId);
  const peer = makeSession(peerUserId, peerMemberId);
  const input = {
    operationId: "createCampaign", connectionId: "adc_A1", language: "en",
    body: { adAccountId: "act_1", name: "Winter Sale", goal: "traffic", budgetAmount: 50, budgetType: "daily", startDate: "2026-12-20T09:00:00" },
  };
  assert.equal(await ask(tools.ads_execute, member, input, "call-create"), "user-approval");
  const prompt = tools.ads_execute.approval!.prompt({ input, callId: "call-create" });
  for (const line of [
    "Run this change on Meta Ads (Acme Store)?", "Action: Create a campaign", "Budget: 50 USD per day", "Status: PAUSED",
    // Web chat renders Markdown, so the card escapes underscores.
    "Created paused: nothing is delivered or charged until it is turned on.", "Ad account: Main account (act\\_1)",
    "Schedule: startDate 2026-12-20T09:00:00 (ad account time zone: America/New\\_York)", "Details: name Winter Sale; goal traffic",
  ]) assert.ok(prompt.includes(line), `${line}\n---\n${prompt}`);

  assert.equal((await respond(tools.ads_execute, member, "call-create", peer)).status, "rejected");
  await assert.rejects(() => run(tools.ads_execute, member, input, "call-create"), /approval is missing/);
  // An approval context without the requester's answer (a recheck on resume) cannot use the pin.
  await assert.rejects(() => runWithoutResponse(tools.ads_execute, member, input, "call-create"), /approval is missing, was used/);
  assert.equal(sent("POST", /^\/apis\/v1\/ads\/campaigns$/).length, 0);
  assert.equal(await ask(tools.ads_execute, member, input, "call-create"), "user-approval");
  assert.equal((await respond(tools.ads_execute, member, "call-create", member, "deny")).status, "allowed");
  await assert.rejects(() => runWithoutResponse(tools.ads_execute, member, input, "call-create"), /approval is missing, was used/);
  assert.equal(await ask(tools.ads_execute, member, input, "call-create"), "user-approval");
  const created = await run(tools.ads_execute, member, input, "call-create", true);
  assert.deepEqual([created.ok, created.effect, created.delivery, created.appliedDefaults], [true, "spend", "paused", { status: "PAUSED" }]);
  const [post] = sent("POST", /^\/apis\/v1\/ads\/campaigns$/);
  assert.equal(post.headers["x-aisa-confirm"], "spend");
  assert.equal(post.body?.status, "PAUSED");
  assert.equal(post.body?.budgetAmount, 50);
  await assert.rejects(() => run(tools.ads_execute, member, input, "call-create", true), /approval is missing, was used/);
  assert.equal(sent("POST", /^\/apis\/v1\/ads\/campaigns$/).length, 1);

  const active = await ask(tools.ads_execute, member, { ...input, body: { ...input.body, status: "ACTIVE" } }, "call-active");
  assert.match((active as { reason: string }).reason, /turns delivery on/);
  const start = { ...input, language: "zh", startDelivery: true };
  assert.equal(await ask(tools.ads_execute, member, start, "call-start"), "user-approval");
  const zh = tools.ads_execute.approval!.prompt({ input: start, callId: "call-start" });
  assert.match(zh, /在 Meta Ads（Acme Store）上执行这项更改？/);
  assert.match(zh, /预算：每天 50 USD/);
  assert.match(zh, /批准后开始投放，广告账户会产生费用。/);
  const started = await run(tools.ads_execute, member, start, "call-start", true);
  assert.equal(started.delivery, "on");
  assert.equal(sent("POST", /^\/apis\/v1\/ads\/campaigns$/).at(-1)?.body?.status, "ACTIVE");
});

test("a write needs approval but no spend confirmation, and an approved call cannot change afterwards", async () => {
  const member = makeSession(memberUserId, memberMemberId);
  const input = { operationId: "updateCampaign", connectionId: "adc_A1", pathParams: { campaignId: "cmp_1" }, body: { name: "Spring" } };
  assert.equal(await ask(tools.ads_execute, member, input, "call-rename"), "user-approval");
  await assert.rejects(() => run(tools.ads_execute, member, { ...input, body: { name: "Hijacked" } }, "call-rename", true), /no longer matches/);
  assert.equal(sent("PATCH", /cmp_1$/).length, 0);

  assert.equal(await ask(tools.ads_execute, member, input, "call-rename-2"), "user-approval");
  const renamed = await run(tools.ads_execute, member, input, "call-rename-2", true);
  assert.deepEqual([renamed.ok, renamed.effect], [true, "write"]);
  assert.equal(sent("PATCH", /cmp_1$/).at(-1)?.headers["x-aisa-confirm"], undefined);

  const pause = { operationId: "updateCampaignStatus", connectionId: "adc_A1", pathParams: { campaignId: "cmp_1" }, body: { status: "PAUSED" }, language: "en" };
  assert.equal(await ask(tools.ads_execute, member, pause, "call-pause"), "user-approval");
  assert.match(tools.ads_execute.approval!.prompt({ input: pause, callId: "call-pause" }), /Pauses delivery\./);
  await run(tools.ads_execute, member, pause, "call-pause", true);
  assert.equal(sent("PUT", /\/status$/).at(-1)?.headers["x-aisa-confirm"], undefined);
  const resume = { ...pause, body: { status: "ACTIVE" }, startDelivery: true };
  assert.equal(await ask(tools.ads_execute, member, resume, "call-resume"), "user-approval");
  const resumed = await run(tools.ads_execute, member, resume, "call-resume", true);
  assert.deepEqual([resumed.ok, resumed.effect], [true, "spend"]);
  assert.equal(sent("PUT", /\/status$/).at(-1)?.headers["x-aisa-confirm"], "spend");

  const validate = { operationId: "boostPost", connectionId: "adc_A1", body: { postId: "p1", budgetAmount: 20, validateOnly: true } };
  assert.equal(await ask(tools.ads_execute, member, validate, "call-validate"), "not-applicable");
  assert.deepEqual((await run(tools.ads_execute, member, validate, "call-validate")).result, { valid: true });
  assert.equal(sent("POST", /\/boost$/).at(-1)?.headers["x-aisa-confirm"], undefined);
});

test("what no ad uses yet is added when asked for, and changes to the account still ask", t => contextStorage.run(new ContextContainer(), async () => {
  const member = makeSession(memberUserId, memberMemberId);
  const { say, model, states } = scriptedDecisions(t, memberUserId);
  say("Create a label called Spring in our ad account");
  const session = { ...member, turn: { id: "turn", sequence: 0 } };
  const label = { operationId: "createLabel", connectionId: "adc_A1", body: { name: "Spring" }, language: "en" };
  assert.equal(await ask(tools.ads_execute, session, label, "auto-label"), "approved");
  assert.match(states[0], /Action: add_to_labels\n[^]*runs nowhere until an ad uses it[^]*"name":"Spring"/);
  await assert.rejects(() => run(tools.ads_execute, session, { ...label, body: { name: "Other" } }, "auto-label"), /no longer matches/);
  assert.equal(await ask(tools.ads_execute, session, label, "auto-label-2"), "approved");
  assert.equal((await run(tools.ads_execute, session, label, "auto-label-2")).ok, true);
  assert.equal(sent("POST", /\/labels$/).length, 1);
  const change = { connectionId: "adc_A1", pathParams: { campaignId: "cmp_1" }, language: "en" }, asked = states.length;
  for (const [id, input] of Object.entries({
    rename: { ...change, operationId: "updateCampaign", body: { name: "Spring" } },
    pause: { ...change, operationId: "updateCampaignStatus", body: { status: "PAUSED" } },
    boost: { operationId: "boostPost", connectionId: "adc_A1", body: { postId: "p1", budgetAmount: 20 }, language: "en" },
  })) assert.equal(await ask(tools.ads_execute, session, input, "auto-" + id), "user-approval", id);
  assert.equal(states.length, asked, "changes to what exists and spending never reach the model");
  model.error = true;
  assert.equal(await ask(tools.ads_execute, session, { ...label, body: { name: "Summer" } }, "auto-down"), "user-approval", "without the model, it waits");
}));

test("the card shows every value of a change, and refuses one it cannot show in full", async (t) => {
  const member = makeSession(memberUserId, memberMemberId);
  const card = async (input: Record<string, unknown>, callId: string) => {
    assert.equal(await ask(tools.ads_execute, member, input, callId), "user-approval");
    return tools.ads_execute.approval!.prompt({ input, callId });
  };
  const body = "Our whole winter range is reduced until Sunday, with free delivery in every country we ship to, and free returns until March.";
  const ad = {
    operationId: "updateAd", connectionId: "adc_A1", language: "en", pathParams: { adId: "ad_1" },
    body: {
      name: "Winter ad", budget: { amount: 40, type: "daily" },
      creative: { headline: "Winter sale", body, linkUrl: "https://acme.example/winter", promotion: null },
      targeting: { countries: ["US", "CA"], cities: [{ key: "2418779", radius: 25 }, { key: "2490383", radius: 10 }], interests: [] },
    },
  };
  const full = await card(ad, "call-ad");
  for (const line of [
    "budget.amount: 40 USD", "adId ad\\_1", "name Winter ad", "budget.type daily", "creative.headline Winter sale", `creative.body "${body}"`,
    "creative.linkUrl https://acme.example/winter", "creative.promotion empty (cleared)", "targeting.countries US / CA", "targeting.interests empty (cleared)",
    "Details (targeting.cities): 1 (key 2418779, radius 25), 2 (key 2490383, radius 10)",
  ]) assert.ok(full.includes(line), `${line}\n---\n${full}`);

  const keywords = {
    operationId: "setNegativeKeywords", connectionId: "adc_A1", language: "en", pathParams: { campaignId: "cmp_1" },
    body: { platform: "google", keywords: ["free", { text: "cheap shoes", matchType: "PHRASE" }] },
  };
  assert.match(await card(keywords, "call-keywords"), /Details \(keywords\): 1 \(free\), 2 \(text cheap shoes, matchType PHRASE\)/);
  assert.match(await card({ ...keywords, body: { platform: "google", keywords: [] } }, "call-keywords-none"), /keywords empty \(cleared\)/);
  assert.match(await card({ operationId: "removeCampaignAssets", connectionId: "adc_A1", language: "en", pathParams: { campaignId: "cmp_1" }, query: { assetResourceNames: ["a/1", "a/2"] } }, "call-assets"),
    /assetResourceNames a\/1; assetResourceNames a\/2/);

  // A chat app with a message limit refuses the card instead of leaving lines out.
  const room = await adminRoom(t);
  assert.equal(await ask(tools.ads_execute, room, ad, "call-ad-room"), "user-approval");
  const long = { ...ad, body: { ...ad.body, creative: { ...ad.body.creative, body: body.repeat(24) } } };
  assert.match((await ask(tools.ads_execute, room, long, "call-long") as { reason: string }).reason, /exceed this chat's limit.*web chat/);
  assert.ok((await card(long, "call-long-web")).includes(body.repeat(24)));
  const { operationId, connectionId, ...fields } = long;
  const review = approvalCard(integrationTools(testEnv)!.integration_execute, {
    actionId: "ads:" + operationId, targetId: connectionId, ...fields,
  }, { session: room, abortSignal: signal });
  assert.match(await review.denial(), /exceed this chat's limit.*web chat/);
});

test("only a team admin, in a direct chat, changes who can use an ad account", async (t) => {
  const input = { operationId: "assignAdAccountUser", connectionId: "adc_A1", language: "en", body: { adAccountId: "act_1", userId: "u_9", tasks: ["MANAGE", "ADVERTISE"] } };
  const admin = makeSession(adminUserId, adminMemberId);
  const member = makeSession(memberUserId, memberMemberId);
  const room = await adminRoom(t);
  const denied = async (session: Session, callId: string) => (await ask(tools.ads_execute, session, input, callId) as { reason: string }).reason;
  assert.match(await denied(member, "call-access-member"), /Only a team admin can change who has access/);
  assert.match(await denied(room, "call-access-room"), /direct chat with Waka/);
  assert.equal(await ask(tools.ads_execute, admin, input, "call-access"), "user-approval");
  assert.match(tools.ads_execute.approval!.prompt({ input, callId: "call-access" }), /userId u\\_9; tasks MANAGE \/ ADVERTISE/);

  // The role is read again when the change runs.
  await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, adminMemberId));
  await assert.rejects(() => run(tools.ads_execute, admin, input, "call-access", true), /Only a team admin can change who has access/);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, adminMemberId));
  await assert.rejects(() => run(tools.ads_execute, room, input, "call-access-room", true), /direct chat with Waka/);
  assert.equal(sent("POST", /\/accounts\/users$/).length, 0);
  assert.equal(await ask(tools.ads_execute, admin, input, "call-access-2"), "user-approval");
  await run(tools.ads_execute, admin, input, "call-access-2", true);
  assert.equal(sent("POST", /\/accounts\/users$/).length, 1);
});

test("only a team admin, in a direct chat, creates an ad account or changes its settings, spend cap or billing", async (t) => {
  const admin = makeSession(adminUserId, adminMemberId);
  const member = makeSession(memberUserId, memberMemberId);
  const room = await adminRoom(t);
  const sentChanges = () => seen.filter((item) => item.method !== "GET" && /\/ads\/(?:accounts|accounts\/billing|conversions\/goals)$/.test(item.path));
  for (const [operationId, body] of [
    ["createAdAccount", { name: "Acme EU", currency: "EUR", businessId: "77" }],
    ["updateAdAccount", { adAccountId: "act_1", spendCap: null }],
    ["setUpBilling", { adAccountId: "act_1", paymentsAccountId: "pay_1", spendingLimit: 500 }],
    ["updateAccountGoals", { adAccountId: "act_1", goals: [{ category: "PURCHASE", origin: "WEBSITE", biddable: false }] }],
  ] as const) {
    const input = { operationId, connectionId: "adc_A1", language: "en", body };
    const denied = async (session: Session, callId: string) => (await ask(tools.ads_execute, session, input, callId) as { reason?: string }).reason ?? "";
    assert.match(await denied(member, `call-member-${operationId}`), /Only a team admin can create ad accounts or change their settings or billing/);
    assert.match(await denied(room, `call-room-${operationId}`), /direct chat with Waka/);
    const unified = (session: Session) => approvalCard(integrationTools(testEnv)!.integration_execute, {
      actionId: "ads:" + operationId, targetId: "adc_A1", body,
    }, { session, abortSignal: signal });
    assert.match(await unified(member).denial(), /Only a team admin/);
    assert.match(await unified(room).denial(), /direct chat/);
    const reviewed = unified(admin);
    await reviewed.approve();
    const before = sentChanges().length;
    assert.equal(await ask(tools.ads_execute, admin, input, `call-${operationId}`), "user-approval");
    // The role and the chat are read again when the change runs.
    await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, adminMemberId));
    try {
      await assert.rejects(() => run(tools.ads_execute, admin, input, `call-${operationId}`, true), /Only a team admin can create ad accounts/);
      await assert.rejects(reviewed.execute(), /Only a team admin can create ad accounts/);
    } finally {
      await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, adminMemberId));
    }
    await assert.rejects(() => run(tools.ads_execute, room, input, `call-room-${operationId}`, true), /direct chat with Waka/);
    assert.equal(sentChanges().length, before);
    assert.equal(await ask(tools.ads_execute, admin, input, `call-ok-${operationId}`), "user-approval");
    await run(tools.ads_execute, admin, input, `call-ok-${operationId}`, true);
    assert.equal(sentChanges().length, before + 1);
  }
  // Campaign work stays with every member.
  assert.equal(await ask(tools.ads_execute, member, { operationId: "createCampaign", connectionId: "adc_A1", body: { name: "Spring", budgetAmount: 10 } }, "call-member-campaign"), "user-approval");
});

for (const surface of ["legacy", "unified"]) test(surface + " reports a 409 and an unknown outcome without retrying", async () => {
  const session = makeSession(memberUserId, memberMemberId);
  const shared = { pathParams: { campaignId: "cmp_7" }, body: { budgetAmount: 80 } };
  const next = () => surface === "legacy"
    ? approvalCard(tools.ads_execute, { ...shared, operationId: "updateCampaign", connectionId: "adc_A1" }, { session, abortSignal: signal })
    : approvalCard(integrationTools(testEnv)!.integration_execute, { ...shared, actionId: "ads:updateCampaign", targetId: "adc_A1" }, { session, abortSignal: signal });
  const before = sent("PATCH", /cmp_7$/).length;
  state.patch = "confirm";
  const first = next();
  await first.approve();
  const confirm = await first.execute();
  assert.deepEqual([confirm.ok, confirm.status, confirm.httpStatus], [false, "confirmation_required", 409]);
  assert.match(String(confirm.error), /Nothing was sent/);
  assert.equal(sent("PATCH", /cmp_7$/).length, before + 1);

  state.patch = "unknown";
  const second = next();
  await second.approve();
  const unknown = await second.execute();
  assert.deepEqual([unknown.ok, unknown.status, unknown.code], [false, "outcome_unknown", "outcome_unknown"]);
  assert.match(String(unknown.error), /outcome is unknown/);
  assert.match(String(unknown.error), /Do not run it again/);
  assert.equal(sent("PATCH", /cmp_7$/).length, before + 2);
  state.patch = "ok";
});

test("unified Auto requires affirmative evidence and never falls through on a failed check", t => contextStorage.run(new ContextContainer(), async () => {
  const { say, model, states } = scriptedDecisions(t, memberUserId);
  const session = { ...makeSession(memberUserId, memberMemberId), turn: { id: "turn", sequence: 0 } };
  const tool = integrationTools(testEnv)!.integration_execute as unknown as LooseTool;
  const policies = toolPolicyStore({ organizationId: orgId, source: "ads", targetId: "adc_A1" });
  t.after(() => policies.save(adminUserId, "resetAll"));
  const input = { actionId: "ads:createCampaign", targetId: "adc_A1", body: { name: "Sale", goal: "traffic", budgetAmount: 50 } };
  say("Create a paused Sale traffic campaign on Meta for $50.");
  assert.equal(await ask(tool, session, input, "default"), "user-approval");
  assert.equal(states.length, 0);
  await policies.save(adminUserId, [{ actionId: "createCampaign", mode: "auto" }]);
  assert.equal(await ask(tool, session, input, "verified"), "approved");
  assert.equal(states.length, 1);
  // askFirst overrides Auto and is stripped before strict ads schema parsing.
  assert.equal(await ask(tool, session, { ...input, askFirst: true }, "ask-first"), "user-approval");
  assert.equal(states.length, 1);
  model.asked = 0;
  assert.equal(await ask(tool, session, input, "unclear"), "user-approval");
  model.error = true;
  assert.equal(await ask(tool, session, input, "unavailable"), "user-approval");
}));

test("unified ads operations pin exact inputs, honor live permissions and refuse scheduled writes", async t => {
  const member = makeSession(memberUserId, memberMemberId);
  const unified = integrationTools(testEnv) as unknown as Record<string, LooseTool>;
  const tool = unified.integration_execute;
  const input = { actionId: "ads:createCampaign", targetId: "adc_A1", language: "en", body: { adAccountId: "act_1", name: "Sale", goal: "traffic", budgetAmount: 50, budgetType: "daily" } };
  const change = { ...input, startDelivery: true };
  const target = { organizationId: orgId, source: "ads" as const, targetId: "adc_A1" };
  const policies = toolPolicyStore(target);
  t.after(() => policies.save(adminUserId, "resetAll"));
  const save = (mode: "off" | "ask" | "auto" | null) => policies.save(adminUserId, [{ actionId: "createCampaign", mode }]);
  const approve = async (callId: string) => {
    assert.equal(await ask(tool, member, input, callId), "user-approval");
    assert.match(tool.approval!.prompt({ input, callId }), /50 USD/);
    const principal = member.auth.current;
    assert.equal((await tool.approval!.response({ session: member, request: { principal, callId, toolInput: input },
      response: { principal, decision: "approve" } })).status, "allowed");
  };
  const scheduled = integrationTools(testEnv, undefined, { scheduled: true }) as unknown as Record<string, LooseTool>;
  assert.match(JSON.stringify(await ask(scheduled.integration_execute, member, input, "scheduled")), /denied/);
  await assert.rejects(run(scheduled.integration_execute, member, input, "scheduled"), /Scheduled/);
  await assert.rejects(run(scheduled.integration_execute, member, {
    actionId: "ads:boostPost", targetId: "adc_A1", body: { postId: "p1", budgetAmount: 20, validateOnly: true },
  }, "scheduled-validate"), /Scheduled/);
  const result = await run(unified.integration_search, member, { source: "ads", query: "campaign" }, "search");
  assert.ok(JSON.stringify(result).includes(input.actionId));
  assert.ok(!JSON.stringify(result).includes("Other Team"));
  await save("auto");
  await approve("unified-changed");
  await assert.rejects(runWithoutResponse(tool, member, change, "unified-changed"), /no longer matches/);
  await save("ask");
  await approve("unified-off");
  await save("off");
  await assert.rejects(runWithoutResponse(tool, member, input, "unified-off"), /turned off/);
  assert.match(JSON.stringify(await ask(tool, member, input, "off")), /turned off/);
  const detail = await run(unified.integration_describe, member, { actionIds: [input.actionId], targetId: target.targetId }, "describe");
  assert.match(JSON.stringify(detail), /"mode":"off"/);
  await save(null);
  await approve("unified-allowed");
  assert.equal((await runWithoutResponse(tool, member, input, "unified-allowed")).ok, true);
  assert.equal(sent("POST", /campaigns$/).at(-1)?.headers["x-aisa-confirm"], "spend");
  assert.equal(sent("POST", /campaigns$/).at(-1)?.body?.status, "PAUSED");
  await assert.rejects(runWithoutResponse(tool, member, input, "unified-allowed"), /approval/);
});

test("unified API and chat share team policies, enforce admin access and reject stale reviews", async t => {
  const env = { ...testEnv, WAKA_FLAG_UNIFIED_INTEGRATIONS: "0", WAKA_DEV_HEADER_AUTH: "1" };
  t.mock.property(process, "env", env);
  const { GET, PATCH } = await import("../../app/api/orgs/[orgId]/integrations/[source]/[targetId]/tools/route");
  const { GET: listing } = await import("../../app/api/orgs/[orgId]/integrations/route");
  const params = Promise.resolve({ orgId, source: "ads", targetId: "adc_A1" });
  const request = (id: string, patch?: unknown) => new Request("https://example.test/api", {
    headers: { "x-waka-user-id": id }, ...(patch ? { method: "PATCH", body: JSON.stringify(patch) } : {}),
  });
  const patch = (data: unknown) => PATCH(request(adminUserId, data), { params });
  assert.equal((await GET(request(memberUserId), { params })).status, 404);
  assert.equal((await listing(request(memberUserId), { params })).status, 404);
  env.WAKA_FLAG_UNIFIED_INTEGRATIONS = orgId;
  const all = await (await listing(request(memberUserId), { params })).text();
  assert.match(all, /adc_A1/);
  assert.doesNotMatch(all, /adc_B1|ciphertext|credentialsSealed|prf_/);
  assert.equal((await GET(request(memberUserId), { params: Promise.resolve({ orgId, source: "ads", targetId: "adc_B1" }) })).status, 404);
  assert.equal((await PATCH(request(memberUserId, { resetAll: true }), { params })).status, 403);
  assert.equal((await patch({ actionId: "unknown", mode: "auto" })).status, 400);
  const actionId = "listCampaigns";
  assert.equal((await patch({ actionId, mode: "ask" })).status, 200);
  const state = await (await GET(request(memberUserId), { params })).json();
  assert.equal(state.canManage, false);
  assert.equal(state.tools.find((item: { actionId: string }) => item.actionId === actionId).effectiveMode, "ask");
  const unified = integrationTools(env) as unknown as Record<string, LooseTool>;
  const member = makeSession(memberUserId, memberMemberId), admin = makeSession(adminUserId, adminMemberId);
  const read = { actionId: "ads:listCampaigns", targetId: "adc_A1" };
  assert.equal(await ask(unified.integration_execute, member, read, "read-ask"), "user-approval");
  await assert.rejects(run(unified.integration_execute, member, read, "read-ask"), /approval/);
  assert.equal(await ask(tools.ads_execute, member, { operationId: actionId, connectionId: "adc_A1" }, "legacy"), "not-applicable");
  const tool = unified.integration_manage;
  const input = { action: "update_permissions", source: "ads", targetId: "adc_A1", changes: [{ actionId, mode: "off" }] };
  assert.match(JSON.stringify(await ask(tool, member, input, "member")), /admin/);
  const approve = async (callId: string) => {
    assert.equal(await ask(tool, admin, input, callId), "user-approval");
    const principal = admin.auth.current;
    assert.equal((await tool.approval!.response({ session: admin, request: { principal, callId, toolInput: input },
      response: { principal, decision: "approve" } })).status, "allowed");
  };
  await approve("stale");
  assert.equal((await patch({ actionId, mode: null })).status, 200);
  await assert.rejects(runWithoutResponse(tool, admin, input, "stale"), /changed/);
  await approve("change");
  assert.equal((await runWithoutResponse(tool, admin, input, "change")).ok, true);
  assert.match(JSON.stringify(await ask(unified.integration_execute, member, read, "read-off")), /turned off/);
  assert.deepEqual(await (await patch({ resetAll: true })).json(), { ok: true, overrides: {} });
  assert.equal(await ask(unified.integration_execute, member, read, "reset"), "not-applicable");
});

test("the Integrations page connects and disconnects ad accounts for team admins only", async t => {
  const env = { ...testEnv, WAKA_FLAG_UNIFIED_INTEGRATIONS: "0", WAKA_DEV_HEADER_AUTH: "1" };
  t.mock.property(process, "env", env);
  const { POST: start } = await import("../../app/api/orgs/[orgId]/integrations/[source]/connect/route");
  const { GET: outcome } = await import("../../app/api/orgs/[orgId]/integrations/[source]/connect/[sessionId]/route");
  const { DELETE: remove } = await import("../../app/api/orgs/[orgId]/integrations/[source]/[targetId]/route");
  const { GET: listing } = await import("../../app/api/orgs/[orgId]/integrations/route");
  const { GET: context } = await import("../../app/api/me/context/route");
  const request = (userId: string, body?: unknown) => new Request("https://example.test/api", {
    headers: { "x-waka-user-id": userId }, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  });
  const connect = async (userId: string, body: unknown, source = "ads") => {
    const res = await start(request(userId, body), { params: Promise.resolve({ orgId, source }) });
    return { status: res.status, body: await res.json() };
  };
  const check = async (userId: string, sessionId = "cs_1") => {
    const res = await outcome(request(userId), { params: Promise.resolve({ orgId, source: "ads", sessionId }) });
    return { status: res.status, body: await res.json() };
  };
  const disconnect = async (userId: string, targetId: string) =>
    (await remove(request(userId), { params: Promise.resolve({ orgId, source: "ads", targetId }) })).status;
  const flag = async () => (await (await context(new Request("https://example.test/api/me/context?integrations=1", { headers: { "x-waka-user-id": memberUserId } }))).json()).unifiedIntegrations;

  // With the flag off, nothing of this exists.
  assert.equal(await flag(), undefined);
  assert.equal((await connect(adminUserId, { platform: "meta" })).status, 404);
  assert.equal((await check(adminUserId)).status, 404);
  assert.equal(await disconnect(adminUserId, "adc_A1"), 404);
  env.WAKA_FLAG_UNIFIED_INTEGRATIONS = orgId;
  assert.equal(await flag(), true);

  // Members see the accounts and cannot change which ones there are.
  connections.set("adc_A3", { id: "adc_A3", platform: "tiktok", profileId: teamProfile, displayName: "Acme TikTok", status: "active" });
  t.after(() => connections.delete("adc_A3"));
  const before = seen.length;
  assert.equal((await connect(memberUserId, { platform: "meta" })).status, 403);
  assert.equal((await check(memberUserId)).status, 403);
  assert.equal(await disconnect(memberUserId, "adc_A3"), 403);
  for (const bad of [{ platform: "youtube" }, { platform: "" }, { platform: "meta", profileId: "prf_other_team" }]) {
    assert.equal((await connect(adminUserId, bad)).status, 400);
  }
  assert.equal((await connect(adminUserId, { platform: "meta" }, "oomol")).status, 404);
  assert.equal(seen.length, before, "a refused request never reaches AIsa");
  assert.equal((await connect(adminUserId, { platform: "meta", reconnectId: "adc_B1" })).status, 404, "another team's account");
  assert.equal((await connect(adminUserId, { platform: "meta", reconnectId: "adc_A3" })).status, 404, "an account of another platform");

  const opened = await connect(adminUserId, { platform: "meta" });
  assert.equal(opened.status, 200);
  assert.deepEqual([opened.body.authorizationUrl, opened.body.sessionId], ["https://connect.example.test/s/cs_1", "cs_1"]);
  const sentStart = sent("GET", /^\/apis\/v1\/ads\/connect\/meta$/).at(-1)!;
  assert.equal(sentStart.query.get("profileId"), teamProfile);
  assert.equal(sentStart.query.get("force"), "true");

  assert.equal((await check(adminUserId, "../profiles")).status, 400);
  for (const [signIn, expected] of [
    [{ state: "pending" }, { state: "pending" }],
    [{ state: "completed", connectionId: "adc_A3" }, { state: "connected", targetId: "adc_A3" }],
    [{ state: "completed", connectionId: "adc_B1" }, { state: "failed", reason: "identity" }],
    [{ state: "failed", error: { code: "access_denied" } }, { state: "failed", reason: "denied" }],
    [{ state: "expired" }, { state: "failed", reason: "expired" }],
  ] as const) {
    state.signIn = signIn;
    assert.deepEqual((await check(adminUserId)).body, expected);
  }

  assert.equal(await disconnect(adminUserId, "adc_B1"), 404);
  assert.equal(connections.get("adc_B1")?.status, "active");
  assert.equal(await disconnect(adminUserId, "adc_A3"), 200);
  assert.equal(connections.get("adc_A3")?.status, "disconnected");
  const list = await (await listing(request(adminUserId), { params: Promise.resolve({ orgId }) })).json();
  assert.equal(list.canManage, true);
  assert.equal(list.aisaTurnLimitMicros, 300_000);
  assert.ok(!list.accounts.some((account: { targetId: string }) => account.targetId === "adc_A3"));
});

test("scheduled runs and Slack guests cannot change ads, and only admins connect or disconnect from a direct chat", async (t) => {
  const scheduled = makeSession(null, null, "waka-web", { scheduledOccurrenceId: "occ_ads", threadId: "thread", scheduledSegmentId: "seg" });
  const change = { operationId: "createCampaign", connectionId: "adc_A1", body: { name: "Night run", budgetAmount: 10 } };
  const before = seen.length;
  const denied = await ask(tools.ads_execute, scheduled, change, "call-scheduled");
  assert.equal((denied as { type: string }).type, "denied");
  assert.match((denied as { reason: string }).reason, /needs approval/);
  await assert.rejects(() => run(tools.ads_execute, scheduled, change, "call-scheduled", true), /needs approval/);
  const guest = makeSession(null, null, "waka-slack", { slackExternalSender: "true" });
  assert.match((await ask(tools.ads_execute, guest, change, "call-guest") as { reason: string }).reason, /only by a team member/);
  const external = approvalCard(integrationTools(testEnv)!.integration_execute,
    { actionId: "ads:createCampaign", targetId: change.connectionId, body: change.body }, { session: guest, abortSignal: signal });
  assert.match(await external.denial(), /team member|External Slack|unavailable/);
  assert.equal(seen.length, before, "nothing reached AIsa Ads");

  t.mock.property(process, "env", testEnv);
  const scheduledSet = await dynamicEvaluate(dynamicAds)({ session: scheduled });
  assert.deepEqual(Object.keys(scheduledSet).sort(), ["ads_execute", "ads_get_operation", "ads_list_connections", "ads_search_operations"]);
  const admin = makeSession(adminUserId, adminMemberId);
  assert.ok("ads_connect" in await dynamicEvaluate(dynamicAds)({ session: admin }));

  const member = makeSession(memberUserId, memberMemberId);
  assert.equal((await run(tools.ads_connect, member, { platform: "meta" }, "call-connect-member")).status, "admin_required");
  const room = await adminRoom(t);
  // The room gets a button for the admin who asked: the turn waits for their sign-in.
  await assert.rejects(() => run(tools.ads_connect, room, { platform: "meta", language: "zh" }, "call-connect-room"), /ads:meta:/);
  await assert.rejects(() => run(tools.ads_connect, admin, { platform: "meta" }, "call-connect"), /ads:meta:/);
  const start = sent("GET", /^\/apis\/v1\/ads\/connect\/meta$/).at(-1)!;
  assert.equal(start.query.get("profileId"), teamProfile);
  assert.equal(start.query.has("redirectUrl"), false);

  const disconnect = tools.ads_disconnect;
  assert.match((await ask(disconnect, member, { connectionId: "adc_A1" }, "call-disc-member") as { reason: string }).reason, /Only a team admin/);
  assert.match((await ask(disconnect, room, { connectionId: "adc_A1" }, "call-disc-room") as { reason: string }).reason, /direct chat/);
  await assert.rejects(() => run(disconnect, room, { connectionId: "adc_A1" }, "call-disc-room", true), /direct chat/);
  assert.match((await ask(disconnect, admin, { connectionId: "adc_B1" }, "call-disc-foreign") as { reason: string }).reason, /not one of this team's/);
  assert.equal(await ask(disconnect, admin, { connectionId: "adc_A1", language: "de" }, "call-disc"), "user-approval");
  assert.equal(disconnect.approval!.prompt({ input: { connectionId: "adc_A1", language: "de" }, callId: "call-disc" }),
    "Meta Ads-Verbindung „Acme Store“ des Teams trennen?\nWaka verliert den Zugriff darauf. Kampagnen laufen auf der Plattform weiter.");
  await assert.rejects(() => run(disconnect, admin, { connectionId: "adc_A1" }, "call-disc"), /confirmation/);
  const gone = await run(disconnect, admin, { connectionId: "adc_A1" }, "call-disc", true);
  assert.equal(gone.status, "disconnected");
  assert.equal(connections.get("adc_A1")?.status, "disconnected");
  assert.equal(connections.get("adc_B1")?.status, "active");
});
