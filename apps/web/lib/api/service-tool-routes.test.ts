import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { startFakeMcpServer } from "@waka/connector-client/testing";
import { db, sealMcpHeaders, sealMcpOAuth, tables, toolPolicyStore } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";

import { GET, PATCH } from "../../app/api/orgs/[orgId]/mcp-servers/[id]/tools/route";
import { captureProductEvents } from "../analytics/capture-fixture";
import { setSessionResolverForTests } from "../auth/session-user";
import { withMcpServer } from "../mcp-session";

process.env.CHANNEL_SECRET_KEY ||= "mcp-tools-test-secret-32-characters";
after(() => db.$client.end());

test("members see what each MCP tool may do, admins change it, and an unreachable server keeps what was set", async t => {
  const orgId = await makeTestOrg(), other = await makeTestOrg();
  const admin = await makeTestUser(), member = await makeTestUser();
  await db.insert(tables.member).values([
    { id: randomUUID(), userId: admin, organizationId: orgId, role: "admin" }, { id: randomUUID(), userId: admin, organizationId: other, role: "admin" },
    { id: randomUUID(), userId: member, organizationId: orgId, role: "member" },
  ]);
  const secret = "key-" + randomUUID();
  const fake = await startFakeMcpServer({ requireHeaders: { authorization: "Bearer " + secret }, tools: [
    { name: "list_orders", description: "Orders " + secret, annotations: { readOnlyHint: true } }, { name: "add order/note" }, { name: "drop", annotations: { destructiveHint: true, readOnlyHint: true } },
  ] });
  const saved = process.env;
  process.env = { ...saved, WAKA_MCP_ALLOW_PRIVATE: "1", WAKA_FLAG_UNIFIED_INTEGRATIONS: orgId };
  t.after(async () => {
    process.env = saved;
    setSessionResolverForTests();
    await fake.close();
    await dropTestOrgs([orgId, other]);
    await dropTestUsers([admin, member]);
  });
  const [server] = await db.insert(tables.mcpServer).values({ organizationId: orgId, name: "Desk", url: fake.url, headersCiphertext: sealMcpHeaders({ Authorization: "Bearer " + secret }) }).returning();
  let user: string | null = null;
  setSessionResolverForTests(async () => user);
  const request = (body?: unknown, org = orgId, id = server.id) => {
    const params = Promise.resolve({ orgId: org, id });
    return body === undefined ? GET(new Request("http://localhost"), { params }) : PATCH(new Request("http://localhost", { method: "PATCH", body: JSON.stringify(body) }), { params });
  };
  const modes = async () => (await (await request()).json()).tools.map((tool: Record<string, unknown>) => [tool.actionId, tool.available, tool.defaultMode, tool.overrideMode, tool.effectiveMode]);
  assert.equal((await request()).status, 401);
  user = member;
  const view = await (await request()).json();
  assert.deepEqual([view.canManage, view.server, view.probeError], [false, { id: server.id, name: "Desk" }, undefined]);
  assert.doesNotMatch(JSON.stringify(view), new RegExp(`${secret}|127\\.0\\.0\\.1`));
  assert.deepEqual(await modes(), [["list_orders", true, "auto", null, "auto"], ["add order/note", true, "auto", null, "auto"], ["drop", true, "ask", null, "ask"]]);
  const change = { actionId: "add order/note", mode: "ask" };
  for (const body of [change, { updates: [change] }, { resetAll: true }]) assert.equal((await request(body)).status, 403);
  user = admin;
  assert.equal((await request(change, other)).status, 404, "the flag is off for that team");
  process.env.WAKA_FLAG_UNIFIED_INTEGRATIONS = "1";
  assert.equal((await request(change, other)).status, 404, "another team's server");
  const events = captureProductEvents(t);
  for (const body of [{ ...change, mode: "never" }, { actionId: "unknown", mode: "auto" }, { updates: [change, change] }, { resetAll: true, ...change }, {}]) assert.equal((await request(body)).status, 400);
  await events.none();
  const updated = await request({ updates: [change, { actionId: "drop", mode: "off" }] });
  assert.deepEqual([updated.status, (await updated.json()).overrides], [200, { "add order/note": "ask", drop: "off" }]);
  const event = await events.next();
  assert.deepEqual([event.event, event.properties.scope, event.properties.mode, event.properties.entry_point], ["waka_approval_policy_changed", "team", "mixed", "tools"]);
  assert.doesNotMatch(JSON.stringify(event), /note|Desk/);

  await db.update(tables.mcpServer).set({ headersCiphertext: sealMcpHeaders({ Authorization: "Bearer wrong" }) }).where(eq(tables.mcpServer.id, server.id));
  assert.deepEqual(await modes(), [["add order/note", false, "auto", "ask", "ask"], ["drop", false, "auto", "off", "off"]]);
  assert.equal((await (await request()).json()).probeError.error, "unauthorized");
  assert.equal((await request({ ...change, mode: "auto" })).status, 502);
  assert.equal((await request({ ...change, mode: null })).status, 200, "a choice can be cleared without the server");
  user = member;
  assert.equal((await (await request()).json()).probeError.detail, undefined);
  user = admin;
  assert.equal((await request({ resetAll: true })).status, 200);
  assert.deepEqual(await modes(), []);
  assert.equal((await toolPolicyStore({ organizationId: orgId, source: "mcp", targetId: server.id }).list()).size, 0);
});

test("a refused OAuth token is refreshed once, and a server that is off is closed to the agent only", async t => {
  const orgId = await makeTestOrg();
  const fake = await startFakeMcpServer({ oauth: {}, tools: [{ name: "list" }] });
  process.env.WAKA_MCP_ALLOW_PRIVATE = "1";
  t.after(async () => { delete process.env.WAKA_MCP_ALLOW_PRIVATE; await fake.close(); await dropTestOrgs([orgId]); });
  const base = new URL(fake.url).origin;
  // Sign in as a browser would, to hold a real refresh token.
  const { createHash } = await import("node:crypto");
  const verifier = randomUUID() + randomUUID(), callback = "http://localhost/callback";
  const code = new URL((await fetch(`${base}/authorize?${new URLSearchParams({ response_type: "code", client_id: "c", redirect_uri: callback, code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url") })}`, { redirect: "manual" })).headers.get("location")!).searchParams.get("code")!;
  const tokens = await (await fetch(`${base}/token`, { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: "c", redirect_uri: callback, code_verifier: verifier }) })).json();
  const [server] = await db.insert(tables.mcpServer).values({ organizationId: orgId, name: "Desk", url: fake.url, oauthCiphertext: sealMcpOAuth({
    grant: { authorizationServer: base, client: { client_id: "c" }, tokens: { accessToken: "stale", refreshToken: tokens.refresh_token } },
  } as never) }).returning();
  let started = 0;
  const list = (source: "agent" | "web") => withMcpServer(orgId, server, { signal: AbortSignal.timeout(20_000), timeoutMs: 10_000, source }, async session => { started++; return (await session.listTools()).map(tool => tool.name); });
  assert.deepEqual(await list("agent"), ["list"]);
  assert.equal(fake.oauth!.refreshes, 1);
  assert.equal(started, 1, "the refused handshake ran nothing");
  await db.update(tables.mcpServer).set({ enabled: false }).where(eq(tables.mcpServer.id, server.id));
  await assert.rejects(list("agent"), /unavailable/);
  assert.deepEqual(await list("web"), ["list"]);
});
