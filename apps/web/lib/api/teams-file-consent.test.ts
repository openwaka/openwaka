import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";

import { setActiveOrgResolverForTests, setSessionResolverForTests } from "../auth/session-user";
import { readTeamsGraphSettings } from "../teams-config";
import { teamsStatus } from "./teams-connection";
import { completeTeamsFileConsent, disableTeamsFileAccess, startTeamsFileConsent } from "./teams-file-consent";

after(async () => { await db.$client.end(); });

test("Optional file consent requires the same admin and connection, plus a successful app-only Graph read", async t => {
  const orgId = randomUUID(), userId = randomUUID(), tenantId = randomUUID(), appId = randomUUID();
  const connectionId = randomUUID(), origin = "https://app.example.test";
  const env = {
    BETTER_AUTH_URL: origin, TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: "bot-test", TEAMS_GRAPH_APP_ID: appId,
    TEAMS_GRAPH_CERTIFICATE: "test-cert", TEAMS_GRAPH_PRIVATE_KEY: "test-key", CHANNEL_SECRET_KEY: randomUUID(),
    WAKA_FLAG_TEAMS_CHANNEL: orgId,
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  setSessionResolverForTests(async () => userId);
  setActiveOrgResolverForTests(async () => orgId);
  t.after(async () => {
    setSessionResolverForTests();
    setActiveOrgResolverForTests();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(eq(tables.user.id, userId));
  });
  await db.insert(tables.user).values({ id: userId, name: "Admin", email: userId + "@example.test" });
  await db.insert(tables.organization).values({ id: orgId, name: orgId, slug: orgId });
  await db.insert(tables.member).values({ id: randomUUID(), organizationId: orgId, role: "admin", userId });
  await db.insert(tables.teamsConnection).values({ id: connectionId, organizationId: orgId, teamsTenantId: tenantId });
  const endpoint = origin + "/api/teams/files/consent";
  const start = (from = origin) => startTeamsFileConsent(new Request(endpoint, {
    method: "POST", headers: { origin: from }, body: new URLSearchParams({ orgId, connectionId }),
  }));
  const disable = () => disableTeamsFileAccess(new Request(endpoint, {
    method: "DELETE", headers: { origin }, body: JSON.stringify({ orgId, connectionId }),
  }));
  assert.equal((await start("https://foreign.example")).status, 403);
  process.env.TEAMS_GRAPH_APP_ID = env.TEAMS_APP_ID;
  assert.equal(readTeamsGraphSettings(), null);
  assert.equal((await start()).status, 404);
  process.env.TEAMS_GRAPH_APP_ID = appId;

  const response = await start();
  const url = new URL(response.headers.get("location")!);
  assert.equal(url.origin + url.pathname, "https://login.microsoftonline.com/" + tenantId + "/v2.0/adminconsent");
  assert.equal(url.searchParams.get("scope"), "https://graph.microsoft.com/.default");
  assert.equal(url.searchParams.get("client_id"), appId);
  const callback = url.searchParams.get("redirect_uri");
  assert.equal(callback, endpoint + "/callback");
  const cookie = response.headers.get("set-cookie")!.split(";")[0]!;
  const query = { state: url.searchParams.get("state")!, tenant: tenantId, admin_consent: "True" };
  let probes = 0, allow = false;
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    assert.equal(input, "https://graph.microsoft.com/v1.0/sites/root/drive/root?$select=id");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer opaque-test-token");
    assert.equal(init.redirect, "error");
    probes++;
    return allow ? Response.json({ id: "root" }) : new Response(null, { status: 403 });
  });
  const complete = async (params = query, browserCookie = cookie) => {
    const response = await completeTeamsFileConsent(new Request(callback + "?" + new URLSearchParams(params), {
      headers: { cookie: browserCookie },
    }), async (tenant, fresh) => {
      assert.equal(tenant, tenantId);
      assert.equal(fresh, true);
      return "opaque-test-token";
    });
    assert.match(response.headers.get("set-cookie")!, /Max-Age=0/);
    return new URL(response.headers.get("location")!).searchParams.get("teams");
  };
  assert.equal(await complete(query, ""), "files_failed");
  assert.equal(await complete({ ...query, tenant: randomUUID() }), "files_failed");
  assert.equal(await complete({ ...query, state: randomUUID() }), "files_failed");
  assert.equal(await complete({ ...query, admin_consent: "False" }), "files_denied");
  setSessionResolverForTests(async () => null);
  assert.equal(await complete(), "files_failed");
  setSessionResolverForTests(async () => userId);
  assert.equal(probes, 0);
  assert.equal(await complete(), "files_failed");
  assert.equal((await teamsStatus(orgId, true)).fileReadEnabled, false);
  allow = true;
  assert.equal(await complete(), "files_enabled");
  assert.equal((await teamsStatus(orgId, true)).fileReadEnabled, true);
  process.env.TEAMS_GRAPH_APP_ID = randomUUID();
  assert.equal((await teamsStatus(orgId, true)).fileReadEnabled, false);
  delete process.env.TEAMS_GRAPH_CERTIFICATE;
  assert.equal((await disable()).status, 204);
  process.env.TEAMS_GRAPH_APP_ID = appId;
  process.env.TEAMS_GRAPH_CERTIFICATE = env.TEAMS_GRAPH_CERTIFICATE;
  assert.equal(await complete(), "files_failed");
  assert.equal(probes, 2);
  assert.equal((await teamsStatus(orgId, true)).fileReadEnabled, false);
});
