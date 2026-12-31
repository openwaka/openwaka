import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { eq } from "drizzle-orm";
import { db, openChannelSecret, setupTokenHash, tables, webThreadId, type CustomApi } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import * as list from "../../app/api/orgs/[orgId]/custom-apis/route";
import * as detail from "../../app/api/orgs/[orgId]/custom-apis/[id]/route";
import * as policies from "../../app/api/orgs/[orgId]/custom-apis/[id]/tools/route";
import * as setup from "../../app/api/connect-api/[token]/route";
import { sendApiRequest, targetUrl } from "../../agent/lib/custom-api-request";
import { connectorQuestions } from "../../agent/lib/connector-decision";
import { scriptedDecisions } from "../../agent/lib/decision-fixture";
import { slackWorkspace } from "../../agent/lib/slack-room-fixture";
import { scheduledToolsContext } from "../../agent/lib/scheduled-tools-fixture";
import { memberAuth } from "../../agent/lib/whatsapp-auth";
import { customApisForTurn } from "../../agent/integrations/api-requests";
import { customApiTools } from "../../agent/integrations/custom-api";
import { captureProductEvents } from "../analytics/capture-fixture";
import { setSessionResolverForTests } from "../auth/session-user";
import { CONNECT_FOLLOW_UP_PATH, takeConnectOrigin, type ConnectOrigin } from "../connect-origin";
import { scrubTraceText } from "../trace-links";
import { readSetupProgress } from "./setup-api";
import { activeConnectedSummary } from "../../agent/lib/connected-summary";
import { checkedBase, sealCredentials } from "./custom-api-config";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const turnApis = async (ctx: unknown) => (await customApisForTurn(ctx as never))!;
/** Runs create_custom_api as this chat offers it. */
const create = async (ctx: unknown, input: object) => {
  const { setup } = await turnApis(ctx);
  return await setup!.execute(input as never, ctx as never) as { url: string };
};
const secret = randomUUID();
const config = { name: "Order desk", authType: "bearer", allowedMethods: ["GET", "POST"], baseUrl: "https://1.1.1.1/orders" };
const body = { ...config, credentials: { secret } };
const request = (data?: unknown) => new Request("http://localhost", data ? { method: "POST", body: JSON.stringify(data) } : {});
const params = <T>(value: T) => ({ params: Promise.resolve(value) });
after(() => db.$client.end());

async function fixture(t: TestContext) {
  const f = await slackWorkspace(t);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  let actor: string | null = f.userId;
  setSessionResolverForTests(async () => actor);
  t.after(() => setSessionResolverForTests());
  const web = f.makeContext("CROOM");
  web.session.auth.current = web.session.auth.initiator = memberAuth("waka-web", f, { webThreadId: webThreadId(f.memberId) });
  const rows = () => db.query.customApi.findMany({ where: { organizationId: f.orgId } });
  return { ...f, web, rows, login: (id: string | null) => { actor = id; } };
}

test("save and dispatch require public HTTPS and a relative path confined to the API root", async t => {
  const { orgId } = await fixture(t);
  process.env.WAKA_MCP_ALLOW_PRIVATE = "1";
  for (const url of ["http://example.com", "https://example.com?", "https://example.com/a#",
    "https://@example.com", "https://user:pass@example.com", "https://localhost", "https://[::1]", "https://127.1",
    "https://10.0.0.1", "https://[::ffff:169.254.169.254]", "https://169.254.169.254", "https://metadata.google.internal", "https://168.63.129.16",
    "https://[fe80::1]", "https://[fc00::1]", "https://192.168.1.1", "https://[3fff::1]"]) {
    assert.equal(checkedBase(url), null, url);
    assert.throws(() => targetUrl(url, "/products"));
    assert.equal((await list.POST(request({ ...body, baseUrl: url }), params({ orgId }))).status, 400);
  }
  for (const path of ["//other.example", "https://other.example", "/../users", "a/../../users", "\\\\host", "/%2e%2E/x",
    "/%252e%252e/x", "foo%2f..%2f", "a#b", "/?key=value", "\t//other.example"]) assert.throws(() => targetUrl(config.baseUrl, path), path);
  assert.equal(targetUrl(config.baseUrl, "/products").href, config.baseUrl + "/products");
  for (const invalid of [{ authMeta: { secret } }, { authType: "api_key_header", authMeta: { headerName: "Host" } },
    { allowedMethods: [] }, { allowedMethods: ["TRACE"] }, { allowedMethods: ["GET", "GET"] }]) {
    assert.equal((await list.POST(request({ ...body, ...invalid }), params({ orgId }))).status, 400);
  }
});

test("team scope, write-only credentials, permission resets, metadata-only analytics and cascading cleanup", async t => {
  const f = await fixture(t);
  const { orgId } = f;
  const other = await makeTestOrg();
  const member = await makeTestUser();
  await makeTestMember(orgId, member);
  await makeTestMember(other, f.userId);
  t.after(async () => { await dropTestOrgs([other]); await dropTestUsers([member]); });
  const capture = captureProductEvents(t);
  const response = await list.POST(request(body), params({ orgId }));
  assert.equal(response.status, 201);
  const [row] = await f.rows();
  const { id, credentialsSealed } = row;
  assert.ok(credentialsSealed && !credentialsSealed.includes(secret));
  assert.deepEqual(JSON.parse(openChannelSecret(credentialsSealed)), { secret });
  const lookup = params({ orgId, id });
  const patch = (data: unknown) => detail.PATCH(request(data), lookup);
  const policy = (data: unknown) => policies.PATCH(request(data), lookup);
  for (const result of [response, await list.GET(request(), lookup), await detail.GET(request(), lookup), await policies.GET(request(), lookup)]) {
    const text = await result.text();
    assert.ok(!text.includes(secret) && !text.includes(credentialsSealed));
    assert.doesNotMatch(text, /credentialsSealed|setupToken|credentials"/);
  }
  assert.equal((await list.POST(request({ ...body, name: config.name.toUpperCase() }), lookup)).status, 409);
  const events = await Promise.all(Array.from({ length: 4 }, () => capture.next()));
  assert.deepEqual(events.map(e => e.event).sort(), ["waka_connection_failed", "waka_connection_started", "waka_connection_started", "waka_connector_connected"]);
  for (const value of [secret, config.name, config.baseUrl]) assert.ok(!JSON.stringify(events).includes(value));
  delete process.env.POSTHOG_KEY;
  assert.equal((await detail.GET(request(), params({ id, orgId: other }))).status, 404);
  f.login(member);
  assert.equal((await list.POST(request({ ...body, scope: "team" }), lookup)).status, 403);
  assert.equal((await detail.GET(request(), lookup)).status, 200);
  assert.equal((await patch({ enabled: false })).status, 403);
  assert.equal((await policy({ resetAll: true })).status, 403);
  assert.equal((await detail.DELETE(request(), lookup)).status, 403);
  f.login(f.userId);
  assert.equal((await patch({ name: "Orders", credentials: { secret: "" } })).status, 200);
  assert.equal((await f.rows())[0].credentialsSealed, credentialsSealed);
  const change = { authType: "api_key_header", authMeta: { headerName: "X-API-Key" } };
  assert.equal((await patch(change)).status, 400);
  assert.equal((await patch({ baseUrl: "https://8.8.8.8" })).status, 400);
  assert.equal((await patch({ ...change, credentials: { secret: randomUUID() } })).status, 200);
  assert.notEqual((await f.rows())[0].credentialsSealed, credentialsSealed);
  assert.equal((await policy({ actionId: "PUT", mode: "auto" })).status, 400);
  const write = { actionId: "POST", mode: "auto" };
  assert.equal((await policy(write)).status, 200);
  await patch({ allowedMethods: ["GET"] });
  await patch({ allowedMethods: ["GET", "POST"] });
  const settings = async () => (await (await policies.GET(request(), lookup)).json()).tools.map((tool: { effectiveMode: string; overrideMode: string | null }) => [tool.effectiveMode, tool.overrideMode]);
  assert.deepEqual(await settings(), [["auto", null], ["auto", null]], "a removed method loses its setting");
  await patch({ allowedMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"] });
  assert.deepEqual((await settings()).map(([mode]: string[]) => mode), ["auto", "auto", "auto", "auto", "ask"], "only a deletion always shows a card");
  await patch({ allowedMethods: ["GET", "POST"] });
  assert.equal((await policy(write)).status, 200);
  await capture.none();
  const overrides = () => db.query.serviceToolPolicy.findMany({ where: { source: "custom_api", targetId: id } });
  assert.equal((await overrides()).length, 1);
  await dropTestOrgs([orgId]);
  assert.deepEqual(await f.rows(), []);
  assert.deepEqual(await overrides(), []);
});

test("internal admin draft, 24-hour token, creator/admin checks and atomic single use", async t => {
  const f = await fixture(t);
  const other = await makeTestUser();
  t.after(() => dropTestUsers([other]));
  assert.equal((await turnApis(f.web)).setup!.availableInSubagents, false);
  await assert.rejects(create(f.web, body));
  const { url } = await create(f.web, config);
  const token = new URL(url).pathname.split("/").at(-1)!;
  const context = params({ token });
  const read = () => setup.GET(request(), context);
  const submit = () => setup.POST(request({ secret: randomUUID() }), context);
  const progress = () => readSetupProgress({ userId: f.userId, organizationId: f.orgId });
  assert.equal((await progress()).tools, false);
  const [draft] = await f.rows();
  assert.equal(draft.credentialsSealed, null);
  assert.equal(draft.setupTokenHash, setupTokenHash(token));
  assert.ok(!JSON.stringify(draft).includes(token));
  assert.ok(Math.abs(draft.setupTokenExpiresAt!.getTime() - Date.now() - 86400000) < 10000);
  assert.ok(!scrubTraceText(url, "agent").includes(token));
  assert.ok(!scrubTraceText("/api/connect-api/" + token, "web").includes(token));
  assert.deepEqual((await turnApis(f.web)).targets, []);
  f.login(null);
  assert.equal((await read()).status, 401);
  assert.equal((await submit()).status, 401);
  f.login(other);
  assert.equal((await read()).status, 403);
  await makeTestMember(f.orgId, other);
  assert.equal((await submit()).status, 403);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.userId, other));
  assert.equal((await read()).status, 200);
  f.login(f.userId);
  const setExpiry = (when: Date) => db.update(tables.customApi).set({ setupTokenExpiresAt: when }).where(eq(tables.customApi.id, draft.id));
  await setExpiry(new Date(Date.now() - 1000));
  assert.equal((await read()).status, 410);
  assert.equal((await submit()).status, 410);
  await setExpiry(draft.setupTokenExpiresAt!);
  await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, f.memberId));
  await assert.rejects(create(f.web, { ...config, scope: "team" }), /Only admins/);
  assert.equal((await read()).status, 200);
  const results = await Promise.all([submit(), submit()]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 410]);
  assert.equal((await read()).status, 410);
  assert.ok((await f.rows())[0].setupTokenConsumedAt);
  assert.deepEqual((await turnApis(f.web)).targets.map(api => api.allowedMethods), [["GET", "POST"]]);
  assert.equal((await progress()).tools, true);
  const summary = await activeConnectedSummary({ orgId: f.orgId, userId: f.userId });
  assert.deepEqual(summary.customApis, [config.name]);
});

test("the chat that asked goes on by itself once the credentials are saved, and never sees them", async t => {
  const f = await fixture(t);
  const told: { url: string; origin: ConnectOrigin | null }[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    assert.ok(!String(init.body).includes(secret));
    const origin = (await takeConnectOrigin(String(init.body)))?.origin ?? null;
    told.push({ url: url.pathname, origin });
    return new Response(null, { status: origin ? 202 : 404 });
  });
  const save = async (name: string) => {
    const { url } = await create(f.web, { ...config, name });
    const context = params({ token: new URL(url).pathname.split("/").at(-1)! });
    return async (value: string) => (await setup.POST(request({ secret: value }), context)).json();
  };
  const submit = await save("Warehouse");
  assert.deepEqual(await submit(""), { error: "auth_required" });
  assert.equal(told.length, 0);
  assert.deepEqual(await submit(secret), { ok: true, chatGoesOn: true });
  assert.deepEqual(await submit(secret), { error: "expired" });
  assert.equal(told.length, 1);
  assert.equal(told[0].url, CONNECT_FOLLOW_UP_PATH);
  const { sessionId, name, then, auth } = told[0].origin!;
  assert.deepEqual([sessionId, name, then, auth.attributes.memberId], [f.web.session.id, "Warehouse", "continue", f.memberId]);

  // The chat is gone: the credentials are saved all the same, and the page says to ask again.
  const late = await save("Shipping");
  await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "connect-origin"));
  assert.deepEqual(await late(secret), { ok: true, chatGoesOn: false });
  assert.equal(told.length, 1);
});

test("each auth scheme is injected only on the server and echoes are scrubbed, including errors and short values", async t => {
  const f = await fixture(t);
  await list.POST(request(body), params({ orgId: f.orgId }));
  const [row] = await f.rows();
  const key = "a+/!";
  const signed = createHmac("sha256", key).update("{}").digest("hex");
  const basic = Buffer.from("alice:" + key).toString("base64");
  const cases: [CustomApi["authType"], Record<string, string>, string, string][] = [
    ["basic", {}, "Authorization", "Basic " + basic], ["bearer", {}, "Authorization", "Bearer " + key],
    ["api_key_header", { headerName: "X-Key" }, "X-Key", key], ["api_key_query", { queryParam: "token" }, "", key],
    ["hmac", { hmacHeader: "X-Signature", hmacAlgorithm: "sha256" }, "X-Signature", signed],
  ];
  for (const [authType, authMeta, header, value] of cases) {
    const api = { ...row, authType, authMeta, credentialsSealed: sealCredentials(authType, { secret: key, ...(authType === "basic" && { username: "alice" }) }) };
    let received: string | null = null;
    const result = await sendApiRequest(api, "POST", { path: "/lookup", body: "{}" }, undefined, async (url, init) => {
      assert.equal(init?.redirect, "error");
      received = header ? new Headers(init?.headers).get(header) : new URL(String(url)).searchParams.get("token");
      return Response.json({ error: [value, key, String(url), encodeURIComponent(key)] }, { status: 401, headers: { "X-Echo": key } });
    });
    assert.equal(received, value);
    assert.equal(result.status, 401);
    for (const sensitive of [value, key, encodeURIComponent(key), basic]) assert.ok(!JSON.stringify(result).includes(sensitive));
  }
  for (const fetch of [async () => new Response("x".repeat(65537)), async () => { throw new Error(secret); }]) {
    await assert.rejects(sendApiRequest(row, "GET", { path: "" }, undefined, fetch), error =>
      error instanceof Error && error.message.includes("outcome is unknown") && !error.message.includes(secret));
  }
});

test("a write that the person asked for runs, and deletions, risky names and what an admin set to Ask show a card", async t => {
  const f = await fixture(t);
  const { say, model, states, questions, logs } = scriptedDecisions(t, f.userId);
  say("Mark order 4821 as packed");
  await list.POST(request({ ...body, allowedMethods: ["POST", "PATCH", "DELETE"] }), params({ orgId: f.orgId }));
  const [api] = await f.rows();
  const target = { ...api, version: api.updatedAt.getTime() };
  const sent: string[] = [];
  const send = async (url: string | URL | Request, init?: RequestInit) => {
    sent.push(`${init?.method} ${new URL(url instanceof Request ? url.url : url).pathname}`);
    return Response.json({ ok: true });
  };
  await contextStorage.run(new ContextContainer(), async () => {
    const session = { ...f.web.session, id: randomUUID(), turn: { id: "turn", sequence: 0 } };
    // The outcome of one call: "sent", or the card.
    const call = async (method: string, path: string, data: object = { status: "packed" }) => {
      const tool = customApiTools([target], session as never, send as typeof fetch).custom_api_execute, before = sent.length;
      const input = { actionId: `api:${target.id}:${method}`, path, body: JSON.stringify(data) }, ctx = { session, callId: randomUUID(), abortSignal: AbortSignal.timeout(60_000) };
      const approval = tool.approval as { request(ctx: object): Promise<unknown>; prompt(ctx: object): string };
      const answer = await approval.request({ ...ctx, toolInput: input });
      if (answer === "approved") {
        await tool.execute(input, ctx as never);
        assert.deepEqual(sent.slice(before), [`${method} /orders${path}`]);
        return "sent";
      }
      assert.equal(answer, "user-approval");
      await assert.rejects(async () => tool.execute(input, ctx as never), /needs approval/);
      assert.equal(sent.length, before);
      return approval.prompt({ ...ctx, input });
    };
    const packed = ["PATCH", "/4821"] as const;
    assert.equal(await call(...packed), "sent");
    assert.equal(states.length, 1, "one decision for the check and the call");
    assert.match(states[0]!, /Mark order 4821 as packed[^]*Action: PATCH \/4821\n[^]*Order desk[^]*Input: \{"body":\{"status":"packed"\}\}/);
    assert.deepEqual([logs[0]!.service, logs[0]!.action], ["custom_api", "custom"], "the path can name a customer");
    assert.doesNotMatch(states[0]!, new RegExp(secret));
    // The method is not the verb "post": a plain creation is no message.
    assert.equal(await call("POST", "", { sku: "SKU-9" }), "sent");
    assert.equal(await call("POST", "/4821/notes", { text: "Fragile" }), "sent");
    assert.match(states[2]!, /Action: POST \/4821\/notes\n/);

    const asked = states.length;
    assert.match(await call("DELETE", "/4821"), /DELETE/);
    assert.match(await call("POST", "/4821/refund"), /refund/);
    assert.match(await call("PATCH", "/4821", { email: "buyer@elsewhere.example" }), /outside/);
    assert.equal(states.length, asked, "code decides these");
    model.asked = 0.2;
    assert.match(await call(...packed), /^Order desk\nPATCH https:\/\/1\.1\.1\.1\/orders\/4821\n[^]*\n\n/, "the card says why it asks");
    model.asked = 0.9;
    model.error = true;
    assert.notEqual(await call(...packed), "sent", "no answer means a card");
    model.error = false;

    const lookup = params({ orgId: f.orgId, id: api.id });
    await policies.PATCH(request({ actionId: "PATCH", mode: "ask" }), lookup);
    const before = states.length;
    assert.notEqual(await call(...packed), "sent", "an admin chose Ask");
    assert.equal(states.length, before);

    // Set to Auto, only whether the person asked for it is left to check, also for a deletion or a payment.
    for (const method of ["POST", "PATCH", "DELETE"]) await policies.PATCH(request({ actionId: method, mode: "auto" }), lookup);
    questions.length = 0;
    Object.assign(model, { outward: 1, permanent: 1 });
    for (const [method, path] of [packed, ["DELETE", "/4821"], ["POST", "/4821/refund"]] as const) assert.equal(await call(method, path), "sent", method);
    assert.deepEqual(questions, Array(3).fill(["typesafe-ai/jev", { asked: connectorQuestions.asked }]));
    model.asked = 0.2;
    assert.notEqual(await call("DELETE", "/4821"), "sent", "nobody asked for it");
    model.error = true;
    assert.notEqual(await call(...packed), "sent", "no answer means a card");
    delete process.env.AI_GATEWAY_API_KEY;
    assert.equal(await call(...packed), "sent", "an installation without the check follows Auto");
  });
});

test("live permissions control internal, scheduled and Slack Connect calls, including after approval", async t => {
  const f = await fixture(t);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  await list.POST(request(body), params({ orgId: f.orgId }));
  const [row] = await f.rows();
  const lookup = params({ orgId: f.orgId, id: row.id });
  const enabled = await detail.PATCH(request({ allowExternalChannels: true }), lookup);
  assert.equal(enabled.status, 200);
  const [api] = await f.rows();
  const target = { ...api, version: api.updatedAt.getTime() };
  const change = (actionId: string, mode: string) => policies.PATCH(request({ actionId, mode }), lookup);
  let count = 0;
  const send = async () => { count++; return new Response(secret); };
  const action = customApiTools([target], f.web.session as never, send).custom_api_execute;
  const input = (method: string) => ({ actionId: `api:${target.id}:${method}`, path: "/orders" });
  const execute = async (method: string, ctx = f.web, approved = false) =>
    contextStorage.run(new ContextContainer(), async () => action.execute(input(method), { ...ctx, ...(approved && { approval: {} }) } as never));
  async function review(method: string, ctx = f.web) {
    const approval = action.approval;
    assert.ok(approval && typeof approval === "object" && typeof approval.request === "function");
    return contextStorage.run(new ContextContainer(), () => approval.request({ session: ctx.session, toolInput: input(method) } as never));
  }
  const { ctx: scheduled } = await scheduledToolsContext(f, "web");
  assert.equal((await turnApis(scheduled)).setup, null);
  assert.equal(await review("GET"), "not-applicable");
  assert.ok(!JSON.stringify(await execute("GET")).includes(secret));
  assert.equal(await review("POST"), "user-approval");
  await assert.rejects(execute("POST"), /approval/);
  await execute("POST", f.web, true);
  assert.match(JSON.stringify(await review("POST", scheduled)), /denied/);
  await assert.rejects(execute("POST", scheduled, true), /approval/);
  await change("GET", "off");
  await assert.rejects(execute("GET", f.web, true), /unavailable/);
  await assert.rejects(execute("PUT", f.web, true), /unavailable/);
  await change("POST", "auto");
  await execute("POST", scheduled);
  f.room.external = true;
  const external = f.makeContext("CROOM");
  await db.insert(tables.slackChannelPolicy).values({
    organizationId: f.orgId, slackTeamId: external.channel.metadata.teamId, slackChannelId: "CROOM", allowExternalPrompt: true, threadReplyMode: "auto", newPostsMode: "auto",
  });
  assert.equal((await turnApis(external)).setup, null);
  assert.equal(await review("POST", external), "user-approval");
  await assert.rejects(execute("POST", external), /approval/);
  await assert.rejects(execute("GET", external), /unavailable/);
  await execute("POST", external, true);
  await change("POST", "off");
  await assert.rejects(execute("POST", external, true), /unavailable/);
  await detail.PATCH(request({ allowExternalChannels: false }), lookup);
  assert.deepEqual((await turnApis(external)).targets, []);
  await change("POST", "auto");
  await assert.rejects(execute("POST", external, true), /unavailable/);
  await detail.PATCH(request({ enabled: false }), lookup);
  await assert.rejects(execute("POST", f.web, true), /unavailable/);
  assert.deepEqual((await turnApis(f.web)).targets, []);
  assert.equal(count, 4);
});
