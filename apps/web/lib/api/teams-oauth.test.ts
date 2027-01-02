import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db, listZipEntries, readZipEntry, tables } from "@waka/db";
import { eq, inArray } from "drizzle-orm";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { bindTeams, disconnectTeams, teamsStatus } from "./teams-connection";
import { readTeamsAuthority } from "../teams-config";
import { clearWaitingApprovals, listWaitingApprovals, saveWaitingApproval } from "../waiting-approvals";
import { teamsInstallation, authorizedTeamsTenant } from "./teams-oauth";

test("A verified Teams identity needs the matching tenant issuer, login nonce and directory role", () => {
  const tid = randomUUID();
  const nonce = randomUUID();
  const claims = {
    tid, nonce, iss: "https://login.microsoftonline.com/" + tid + "/v2.0",
    sub: "admin", ver: "2.0", wids: ["62e90394-69f5-4237-9190-012177145e10"],
  };
  assert.equal(authorizedTeamsTenant(claims, nonce), tid);
  assert.equal(authorizedTeamsTenant({ ...claims, wids: [randomUUID(), "69091246-20e8-4a56-aa4d-066075b2a7a8"] }, nonce), tid, "a Teams Administrator");
  assert.equal(authorizedTeamsTenant(claims, randomUUID()), null);
  const personal = "9188040d-6c67-4c5b-b112-36a304b66dad";
  assert.equal(authorizedTeamsTenant({
    ...claims, tid: personal, iss: "https://login.microsoftonline.com/" + personal + "/v2.0",
  }, nonce), null);
  for (const change of [{ wids: undefined }, { wids: [randomUUID()] }, { tid: randomUUID() }, { ver: "1.0" }]) {
    assert.equal(authorizedTeamsTenant({ ...claims, ...change }, nonce), null);
  }
  assert.equal(authorizedTeamsTenant(claims, nonce, [randomUUID(), tid]), tid);
  assert.equal(authorizedTeamsTenant(claims, nonce, [randomUUID()]), null);
});

test("The bot keeps its own Microsoft organization while other organizations may connect", () => {
  const [home, partner] = [randomUUID(), randomUUID()];
  const read = (TEAMS_TENANT_ID?: string, TEAMS_ALLOWED_TENANTS?: string) =>
    readTeamsAuthority({ NODE_ENV: "test", TEAMS_TENANT_ID, TEAMS_ALLOWED_TENANTS });
  assert.deepEqual(read(), { connectorTenant: "botframework.com", allowedTenants: undefined });
  assert.deepEqual(read(home.toUpperCase()), { connectorTenant: home, allowedTenants: [home] });
  assert.deepEqual(read(home, `${home}, ${partner.toUpperCase()},${home}`), { connectorTenant: home, allowedTenants: [home, partner] });
  assert.deepEqual(read(home, partner), { connectorTenant: home, allowedTenants: [partner] }, "the bot's own organization can be left out");
  assert.deepEqual(read(home, "*"), { connectorTenant: home, allowedTenants: undefined });
  for (const invalid of ["everyone", ",", `${home},partner`, `${home},*`]) assert.equal(read(home, invalid), null, invalid);
  assert.equal(read("invalid", home), null);
});

test("A Teams callback without its installation cookie fails before any binding", async t => {
  const previous = process.env.BETTER_AUTH_URL;
  process.env.BETTER_AUTH_URL = "https://app.example.test";
  t.after(() => {
    if (previous === undefined) delete process.env.BETTER_AUTH_URL;
    else process.env.BETTER_AUTH_URL = previous;
  });
  const oauth = teamsInstallation({ appId: randomUUID(), appPassword: randomUUID() }, async () => assert.fail());
  const response = await oauth.complete(new Request("https://app.example.test/api/teams/oauth/callback?code=test"));
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "https://app.example.test/channels?teams=invalid_state");
  assert.match(response.headers.get("set-cookie")!, /Max-Age=0/);
});

after(async () => { await db.$client.end(); });

test("Teams links are exclusive, survive a stale disconnect and require a current administrator", async t => {
  const userId = randomUUID();
  const first = randomUUID();
  const second = randomUUID();
  const tenantId = randomUUID();
  const previous = process.env.WAKA_FLAG_TEAMS_CHANNEL;
  process.env.WAKA_FLAG_TEAMS_CHANNEL = [first, second].join(",");
  t.after(async () => {
    if (previous === undefined) delete process.env.WAKA_FLAG_TEAMS_CHANNEL;
    else process.env.WAKA_FLAG_TEAMS_CHANNEL = previous;
    await db.delete(tables.organization).where(inArray(tables.organization.id, [first, second]));
    await db.delete(tables.user).where(eq(tables.user.id, userId));
  });
  await db.insert(tables.user).values({ id: userId, name: "Installer", email: userId + "@example.test" });
  await db.insert(tables.organization).values([first, second].map(id => ({ id, name: id, slug: id })));
  await db.insert(tables.member).values([first, second].map(organizationId => ({
    id: randomUUID(), userId, organizationId, role: "admin",
  })));

  const events = captureProductEvents(t);
  const actors = [first, second].map(organizationId => ({ organizationId, userId, tenantId }));
  const start = Date.now();
  const results = await Promise.all(actors.map(bindTeams));
  assert.deepEqual([...results].sort(), ["conflict", "connected"]);
  const actor = actors[results.indexOf("connected")]!;
  const orgId = actor.organizationId;
  assert.equal(await bindTeams({ ...actor, tenantId: randomUUID() }), "conflict");
  const initial = await teamsStatus(orgId, true);
  assert.equal(initial.tenantId, tenantId);
  assert.equal(initial.createdBy, "Installer");
  assert.ok(initial.connectionId);
  const link = await db.query.teamsConnection.findFirst({ where: { id: initial.connectionId }, columns: { createdAt: true } });
  assert.ok(link && link.createdAt.getTime() >= start - 5000 && link.createdAt.getTime() <= Date.now() + 5000,
    "installation time must match incoming UTC timestamps regardless of database time zone");
  const member = await teamsStatus(orgId, false);
  assert.equal(member.connectionId, null);
  assert.equal(member.tenantId, null);
  assert.equal(member.createdBy, null);

  process.env.WAKA_FLAG_TEAMS_CHANNEL = "0";
  const prefix = "openwaka:teams-notice:" + orgId;
  await db.insert(tables.chatStateCache).values({ keyPrefix: prefix, cacheKey: "room", value: initial.connectionId });
  const other = randomUUID();
  t.after(() => clearWaitingApprovals({ orgId: other }));
  for (const [team, channel] of [[orgId, "teams"], [orgId, "web"], [other, "teams"]] as const) await saveWaitingApproval({
    orgId: team, userId, sessionId: randomUUID(), interactionId: "card", channel, title: "Send?", at: new Date().toISOString(), direct: true, room: null, url: null });
  const cards = async (team: string) => (await listWaitingApprovals(team, userId)).map(card => card.channel);
  assert.equal(await disconnectTeams(actor, initial.connectionId), "removed");
  assert.deepEqual([await cards(orgId), await cards(other)], [["web"], ["teams"]], "only this team's Teams cards go");
  await clearWaitingApprovals({ orgId });
  assert.equal(await db.$count(tables.chatStateCache, eq(tables.chatStateCache.keyPrefix, prefix)), 0);
  assert.equal(await bindTeams(actor), "forbidden");
  process.env.WAKA_FLAG_TEAMS_CHANNEL = orgId;
  assert.equal(await bindTeams(actor), "connected");
  assert.equal(await disconnectTeams(actor, initial.connectionId), "stale");
  const current = await teamsStatus(orgId, true);
  assert.ok(current.connectionId);
  assert.notEqual(initial.connectionId, current.connectionId);
  await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.userId, userId));
  assert.equal(await disconnectTeams(actor, current.connectionId), "forbidden");
  for (const expected of ["waka_channel_connected", "waka_channel_disconnected", "waka_channel_connected"]) {
    const event = await events.next();
    assert.deepEqual([event.event, event.distinct_id], [expected, userId]);
    assert.deepEqual(ownProperties(event), { source: "web", product: "waka", org_id: orgId, channel: "teams" });
  }
  await events.none();
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  assert.equal((await teamsStatus(orgId, true)).connected, false);
  assert.equal(await bindTeams(actor), "forbidden");
});

test("First-team fallback completes a signed organizational login and denies a team switch", async t => {
  const { generateKeyPair, exportJWK, SignJWT } = await import("jose");
  const { setSessionResolverForTests, setActiveOrgResolverForTests } = await import("../auth/session-user");
  const { POST } = await import("../../app/api/orgs/[orgId]/channels/teams/install/route");
  const { GET } = await import("../../app/api/teams/oauth/callback/route");
  const userId = randomUUID();
  const orgId = randomUUID();
  const other = randomUUID();
  const app = randomUUID();
  const tenant = randomUUID();
  const origin = "https://app.example.test";
  const env = {
    BETTER_AUTH_URL: origin, TEAMS_TENANT_ID: "", TEAMS_ALLOWED_TENANTS: "", TEAMS_APP_ID: app, TEAMS_APP_PASSWORD: randomUUID(),
    WAKA_FLAG_TEAMS_CHANNEL: orgId, CHANNEL_SECRET_KEY: randomUUID(),
  };
  const saved = Object.entries(env).map(([key]) => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  let active: string | null = null;
  setSessionResolverForTests(async () => null);
  setActiveOrgResolverForTests(async () => active);
  t.after(async () => {
    setSessionResolverForTests();
    setActiveOrgResolverForTests();
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await db.delete(tables.organization).where(inArray(tables.organization.id, [orgId, other]));
    await db.delete(tables.user).where(eq(tables.user.id, userId));
  });
  const start = (id: string, query = "") => POST(new Request(origin + "/api/orgs/" + id + "/channels/teams/install" + query, {
    method: "POST", headers: { origin },
  }), { params: Promise.resolve({ orgId: id }) });
  assert.equal((await start(orgId)).status, 401);
  assert.equal((await start(other)).status, 401);
  await db.insert(tables.user).values({ id: userId, name: "Owner", email: userId + "@example.test" });
  await db.insert(tables.organization).values([orgId, other].map(id => ({ id, name: id, slug: id })));
  await db.insert(tables.member).values([orgId, other].map((organizationId, index) => ({
    id: randomUUID(), userId, organizationId, role: "admin", createdAt: new Date(1000 * (index + 1)),
  })));
  setSessionResolverForTests(async () => userId);
  await t.test("Admin downloads only the team-scoped package, even from a previous download link", async () => {
    const { GET: download } = await import("../../app/api/orgs/[orgId]/channels/teams/manifest/route");
    const get = (query: string) => download(new Request(origin + "/api/orgs/" + orgId + "/channels/teams/manifest" + query),
      { params: Promise.resolve({ orgId }) });
    for (const query of ["", "?variant=compat"]) {
      const response = await get(query);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "application/zip");
      assert.equal(response.headers.get("content-disposition"), 'attachment; filename="setall-teams-app.zip"');
      const bytes = new Uint8Array(await response.arrayBuffer());
      const entry = listZipEntries(bytes).find(entry => entry.path === "manifest.json");
      assert.ok(entry);
      const manifest = JSON.parse(new TextDecoder().decode(readZipEntry(bytes, entry)));
      assert.equal(manifest.bots[0].botId, app);
      assert.equal(manifest.authorization.permissions.resourceSpecific.some(
        (permission: { name: string }) => permission.name === "ChannelMember.Read.Group"), true);
    }
  });
  const legacy = await start(orgId);
  assert.equal(new URL(legacy.headers.get("location")!).pathname, "/organizations/oauth2/v2.0/authorize");
  process.env.TEAMS_TENANT_ID = "invalid";
  assert.equal((await start(orgId)).status, 404);
  process.env.TEAMS_TENANT_ID = tenant.toUpperCase();
  const response = await start(orgId);
  assert.equal(response.status, 303);
  const auth = new URL(response.headers.get("location")!);
  assert.equal(auth.pathname, "/" + tenant + "/oauth2/v2.0/authorize");
  assert.equal(auth.hostname, "login.microsoftonline.com");
  const complete = (started = response, result = "code=local") => {
    const params = new URL(started.headers.get("location")!).searchParams;
    const cookie = started.headers.get("set-cookie")!.split(";")[0]!;
    return GET(new Request(params.get("redirect_uri")! + "?" + result + "&state=" + params.get("state"), { headers: { cookie } }));
  };
  for (const [query, page] of [["", "/channels?teams=denied"], ["?from=setup", "/setup?app=teams&teams=denied"]]) {
    const declined = await complete(await start(orgId, query), "error=access_denied");
    assert.equal(declined.headers.get("location"), origin + page, "declining at Microsoft returns to where sign-in started");
    assert.match(declined.headers.get("set-cookie")!, /Max-Age=0/);
  }
  assert.equal((await teamsStatus(orgId, true)).connected, false);
  active = other;
  assert.equal((await complete()).headers.get("location"), origin + "/channels?teams=forbidden");
  active = null;
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const issuer = "https://login.microsoftonline.com/{tenantid}/v2.0";
  const key = { ...await exportJWK(publicKey), kid: "local", issuer };
  const sign = (tid: string, nonce = auth.searchParams.get("nonce"), wids = ["62e90394-69f5-4237-9190-012177145e10"]) => new SignJWT({
    tid, ver: "2.0", nonce, wids,
  }).setProtectedHeader({ alg: "RS256", kid: key.kid }).setAudience(app).setSubject("admin")
    .setIssuer(issuer.replace("{tenantid}", tid)).setIssuedAt().setExpirationTime("5m").sign(privateKey);
  const partner = randomUUID();
  let token = await sign(partner);
  t.mock.method(globalThis, "fetch", async (input: string | URL) => {
    const url = new URL(input);
    if (url.pathname === "/common/discovery/v2.0/keys") return Response.json({ keys: [key] });
    const tokenTenant = process.env.TEAMS_ALLOWED_TENANTS ? "organizations" : process.env.TEAMS_TENANT_ID?.toLowerCase() || "organizations";
    if (url.pathname === "/" + tokenTenant + "/oauth2/v2.0/token") return Response.json({ id_token: token });
    throw new Error("Unexpected request");
  });
  assert.equal((await complete()).headers.get("location"), origin + "/channels?teams=tenant_not_allowed");
  assert.equal((await complete(await start(orgId, "?from=setup"))).headers.get("location"), origin + "/setup?app=teams&teams=tenant_not_allowed",
    "sign-in started on the setup page returns there");
  assert.equal((await complete(await start(orgId, "?from=https://elsewhere.example"))).headers.get("location"), origin + "/channels?teams=tenant_not_allowed");
  assert.equal((await teamsStatus(orgId, true)).connected, false);
  token = await sign(tenant);
  process.env.TEAMS_TENANT_ID = "";
  assert.equal((await complete()).headers.get("location"), origin + "/channels?teams=invalid_state");
  process.env.TEAMS_TENANT_ID = tenant;
  assert.equal((await complete()).headers.get("location"), origin + "/channels?teams=connected");
  assert.equal((await teamsStatus(orgId, true)).tenantId, tenant);

  // A second organization on the same bot: its own team connects, an organization that is not listed cannot.
  process.env.TEAMS_ALLOWED_TENANTS = [tenant, partner].join(",");
  process.env.WAKA_FLAG_TEAMS_CHANNEL = [orgId, other].join(",");
  active = other;
  const connectAs = async (tid: string, wids?: string[]) => {
    const started = await start(other);
    const authorize = new URL(started.headers.get("location")!);
    assert.equal(authorize.pathname, "/organizations/oauth2/v2.0/authorize");
    token = await sign(tid, authorize.searchParams.get("nonce"), wids);
    return new URL((await complete(started)).headers.get("location")!).searchParams.get("teams");
  };
  assert.equal(await connectAs(randomUUID()), "tenant_not_allowed");
  assert.equal(await connectAs("9188040d-6c67-4c5b-b112-36a304b66dad"), "admin_required", "a personal account");
  assert.equal(await connectAs(partner, []), "admin_required");
  assert.equal(await connectAs(tenant), "conflict", "another team already holds this organization");
  assert.equal((await teamsStatus(other, true)).connected, false);
  assert.equal(await connectAs(partner, ["baf37b3a-610e-45da-9e62-d9d1e5e8914b"]), "admin_required", "a Teams Communications Administrator");
  assert.equal(await connectAs(partner, ["69091246-20e8-4a56-aa4d-066075b2a7a8"]), "connected", "a Teams Administrator");
  assert.equal((await teamsStatus(other, true)).tenantId, partner);
  assert.equal((await teamsStatus(orgId, true)).tenantId, tenant);
  process.env.TEAMS_ALLOWED_TENANTS = "";
  active = null;

  process.env.TEAMS_TENANT_ID = "";
  token = await sign(tenant, new URL(legacy.headers.get("location")!).searchParams.get("nonce"));
  assert.equal((await complete(legacy)).headers.get("location"), origin + "/channels?teams=conflict");
});
