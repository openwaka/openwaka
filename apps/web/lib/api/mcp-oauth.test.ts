import { db, openMcpOAuth, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import { startFakeMcpServer, type FakeMcpServer } from "@waka/connector-client/testing";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { MCP_OAUTH_COOKIE, completeMcpOAuth, mcpClientMetadata, startMcpOAuth } from "./mcp-oauth";
import { addMcpServer, editMcpServer, listMcpServerViews, testMcpServer } from "./mcp-servers";
import type { OrgActor, OrgContextResult } from "./org-context";

/** OAuth for team MCP servers on the page side: start, callback, and what the page sees. */

process.env.CHANNEL_SECRET_KEY ||= "web-mcp-oauth-test-secret-32-chr";
const env = { ...process.env, BETTER_AUTH_URL: "http://localhost:3000", WAKA_MCP_ALLOW_PRIVATE: "1" } as NodeJS.ProcessEnv;
const orgId = randomUUID();
const admin = randomUUID();
const otherAdmin = randomUUID();
const asAdmin: OrgActor = { organizationId: orgId, userId: admin, role: "admin" };
const asMember: OrgActor = { organizationId: orgId, userId: randomUUID(), role: "member" };
let fake: FakeMcpServer;
let previousAllow: string | undefined;

before(async () => {
  previousAllow = process.env.WAKA_MCP_ALLOW_PRIVATE;
  process.env.WAKA_MCP_ALLOW_PRIVATE = "1";
  fake = await startFakeMcpServer({ tools: [{ name: "today", description: "Today's notes." }], oauth: {} });
  await db.insert(tables.user).values({ id: admin, name: "Ada", email: `${admin}@example.com` });
  await db.insert(tables.organization).values({ id: orgId, name: "OAuth team", slug: orgId });
});

after(async () => {
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  await db.delete(tables.user).where(eq(tables.user.id, admin));
  await db.$client.end();
  await fake.close();
  if (previousAllow === undefined) delete process.env.WAKA_MCP_ALLOW_PRIVATE;
  else process.env.WAKA_MCP_ALLOW_PRIVATE = previousAllow;
});

const signedIn = (actor: OrgActor) => async (): Promise<OrgContextResult> => ({ ok: true, actor });

/** Start, let the fake authorization server approve, and call back. Returns the callback response. */
async function authorize(id: string, override: { state?: string; actor?: OrgActor; cookie?: (value: string) => string } = {}): Promise<Response> {
  const started = await startMcpOAuth(asAdmin, id, env);
  assert.ok(started.ok, JSON.stringify(started));
  const cookieValue = started.cookie.split(";")[0]!;
  const location = (await fetch(started.authorizationUrl, { redirect: "manual" })).headers.get("location")!;
  const back = new URL(location);
  assert.equal(back.origin + back.pathname, "http://localhost:3000/api/mcp-oauth/callback");
  if (override.state) back.searchParams.set("state", override.state);
  const cookie = override.cookie ? override.cookie(cookieValue) : cookieValue;
  return completeMcpOAuth(new Request(back, { headers: { cookie } }), env, signedIn(override.actor ?? asAdmin));
}

async function serverView(id: string) {
  return (await listMcpServerViews(asAdmin)).servers.find((server) => server.id === id)!;
}

describe("mcp oauth", () => {
  it("adds an OAuth server that is not authorized yet; only admins can", async () => {
    assert.deepEqual(await addMcpServer(asMember, { name: "N", url: fake.url, auth: { type: "oauth" } }), { ok: false, status: 403, error: "forbidden_role" });
    const added = await addMcpServer(asAdmin, { name: "Notes", url: fake.url, auth: { type: "oauth" } });
    assert.ok(added.ok);
    assert.deepEqual(added.ok && added.server.auth, { type: "oauth", headerNames: [], authorized: false });
    const tested = await testMcpServer(asAdmin, { id: added.ok ? added.server.id : "" });
    assert.deepEqual(tested.ok && tested.result, { ok: false, error: "not_authorized" });
    assert.deepEqual(await testMcpServer(asAdmin, { url: fake.url, auth: { type: "oauth" } }), { ok: false, status: 400, error: "invalid_auth" });
  });

  it("authorizes through the callback, then tests with the stored token", async (t) => {
    const events = captureProductEvents(t);
    const added = await addMcpServer(asAdmin, { name: "Daily", url: fake.url, auth: { type: "oauth" } });
    const id = added.ok ? added.server.id : "";
    assert.deepEqual(await startMcpOAuth(asMember, id, env), { ok: false, status: 403, error: "forbidden_role" });

    await events.none();
    const done = await authorize(id);
    assert.equal(done.status, 302);
    assert.equal(done.headers.get("location"), "http://localhost:3000/connector/callback");
    assert.match(done.headers.get("set-cookie") ?? "", new RegExp(`${MCP_OAUTH_COOKIE}_[a-zA-Z0-9_-]{32}=; Path=/api/mcp-oauth/callback; Max-Age=0`));
    assert.equal((await serverView(id)).auth.authorized, true);
    // Live data in Docs stops when someone else signs in, so the grant remembers who did.
    const { oauthCiphertext } = (await db.query.mcpServer.findFirst({ where: { id } }))!;
    assert.equal(openMcpOAuth(oauthCiphertext!).signedInBy, admin);

    const tested = await testMcpServer(asMember, { id, manual: true });
    assert.ok(tested.ok && tested.result.ok, JSON.stringify(tested));
    assert.deepEqual(tested.ok && tested.result.ok && tested.result.tools.map((tool) => tool.name), ["today"]);
    assert.equal((await events.next()).event, "waka_connection_started");
    const connected = await events.next();
    assert.deepEqual([connected.event, connected.distinct_id], ["waka_connector_connected", admin]);
    assert.deepEqual(ownProperties(connected), { source: "web", product: "waka", org_id: orgId, connector: "custom_mcp", auth: "oauth", scope: "team", reconnect: false });
    assert.equal((await events.next()).event, "waka_connection_test_finished");
    await authorize(id);
    assert.equal((await events.next()).event, "waka_connection_started");
    assert.equal((await events.next()).properties.reconnect, true);
  });

  it("keeps the server unauthorized when the state, the admin, or the cookie does not match", async (t) => {
    const events = captureProductEvents(t);
    const added = await addMcpServer(asAdmin, { name: "Strict", url: fake.url, auth: { type: "oauth" } });
    const id = added.ok ? added.server.id : "";
    await authorize(id, { state: "forged-state" });
    await authorize(id, { actor: { organizationId: orgId, userId: otherAdmin, role: "admin" } });
    await authorize(id, { cookie: value => value.split("=")[0] + "=garbage" });
    assert.equal((await serverView(id)).auth.authorized, false);
    for (let i = 0; i < 3; i++) assert.equal((await events.next()).event, "waka_connection_started");
    await events.none();
  });

  it("binds parallel authorizations to the latest flow for each server and its locked URL", async () => {
    const open = async (name: string) => {
      const added = await addMcpServer(asAdmin, { name, url: fake.url, auth: { type: "oauth" } });
      assert.ok(added.ok);
      const id = added.server.id;
      const result = await startMcpOAuth(asAdmin, id, env);
      assert.ok(result.ok);
      const back = (await fetch(result.authorizationUrl, { redirect: "manual" })).headers.get("location")!;
      return { id, cookie: result.cookie.split(";")[0], back };
    };
    const a = await open("First tab"), b = await open("Second tab");
    const finish = (back: string) => completeMcpOAuth(new Request(back, { headers: { cookie: [a.cookie, b.cookie].join("; ") } }), env, signedIn(asAdmin));
    const response = await finish(a.back);
    assert.ok(response.headers.get("set-cookie")?.startsWith(a.cookie.split("=")[0] + "="));
    assert.equal((await serverView(a.id)).auth.authorized, true);
    await db.update(tables.mcpServer).set({ url: fake.url + "?new" }).where(eq(tables.mcpServer.id, b.id));
    await finish(b.back);
    assert.equal((await serverView(b.id)).auth.authorized, false);
    const c = await open("Reopened");
    assert.ok((await startMcpOAuth(asAdmin, c.id, env)).ok);
    await completeMcpOAuth(new Request(c.back, { headers: { cookie: c.cookie } }), env, signedIn(asAdmin));
    assert.equal((await serverView(c.id)).auth.authorized, false);
  });

  it("drops the grant when the URL changes", async () => {
    const added = await addMcpServer(asAdmin, { name: "Moved", url: fake.url, auth: { type: "oauth" } });
    const id = added.ok ? added.server.id : "";
    await authorize(id);
    assert.equal((await serverView(id)).auth.authorized, true);
    const edited = await editMcpServer(asAdmin, id, { url: `${fake.url}?v=2` });
    assert.deepEqual(edited.ok && edited.server.auth, { type: "oauth", headerNames: [], authorized: false });
    const switched = await editMcpServer(asAdmin, id, { auth: { type: "bearer", token: "abc123456" } });
    assert.deepEqual(switched.ok && switched.server.auth, { type: "bearer", headerNames: ["Authorization"] });
  });

  it("serves the client ID metadata document only for HTTPS deployments", () => {
    assert.equal(mcpClientMetadata(env), null);
    const doc = mcpClientMetadata({ ...process.env, BETTER_AUTH_URL: "https://openwaka.com" });
    assert.deepEqual(doc, {
      client_id: "https://openwaka.com/oauth/mcp-client",
      client_name: "Setall",
      client_uri: "https://openwaka.com",
      logo_uri: "https://openwaka.com/apple-icon.png",
      redirect_uris: ["https://openwaka.com/api/mcp-oauth/callback"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
  });
});
