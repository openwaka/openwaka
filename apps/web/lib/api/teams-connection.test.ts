import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { consumeTeamsBindCode, db, listZipEntries, readZipEntry, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { readTeamsThread, recordTeamsPost } from "../../agent/lib/teams-thread-cache";
import { GET as manifest } from "../../app/api/orgs/[orgId]/channels/teams/manifest/route";
import { DELETE, GET, PATCH, POST } from "../../app/api/orgs/[orgId]/channels/teams/route";
import { captureProductEvents } from "../analytics/capture-fixture";
import { setSessionResolverForTests } from "../auth/session-user";
import { teamsConnectionForTenant } from "../teams-connection";

const orgId = randomUUID();
const admin = randomUUID();
const member = randomUUID();
const appId = randomUUID();
const tenantId = randomUUID();
const base = "https://app.example.test";
const path = `/api/orgs/${orgId}/channels/teams`;
const manifestUrl = path + "/manifest";

before(async () => {
  Object.assign(process.env, { MICROSOFT_APP_ID: appId, MICROSOFT_APP_PASSWORD: randomUUID(), MICROSOFT_TENANT_ID: tenantId,
    BETTER_AUTH_URL: base, WAKA_DOCS_PUBLIC_ORIGIN: "https://docs.example.test", TEAMS_BOT_NAME: "Sales" });
  delete process.env.TEAMS_STORE_APP_ID;
  await makeTestOrg(orgId);
  await makeTestUser(admin);
  await makeTestUser(member);
  await makeTestMember(orgId, member);
  await db.insert(tables.member).values({ id: randomUUID(), organizationId: orgId, userId: admin, role: "admin" });
});

after(async () => {
  setSessionResolverForTests();
  await dropTestOrgs([orgId]);
  await dropTestUsers([admin, member]);
  await db.$client.end();
});

function request(route: typeof GET, actor: string | null, body?: unknown) {
  setSessionResolverForTests(async () => actor);
  const method = route === POST ? "POST" : route === PATCH ? "PATCH" : route === DELETE ? "DELETE" : "GET";
  return route(new Request(base + (route === manifest ? manifestUrl : path), { method, body: JSON.stringify(body) }),
    { params: Promise.resolve({ orgId }) });
}

test("Teams status is member-only and all mutations and downloads require an admin", async () => {
  for (const route of [GET, POST, PATCH, DELETE, manifest]) {
    assert.equal((await request(route, null)).status, 401);
    assert.equal((await request(route, randomUUID())).status, 404);
    if (route !== GET) assert.equal((await request(route, member)).status, 403);
  }
  const status = { configured: true, connected: false, canManage: true, allowExternalChannels: true, allowTeamAccountsInChannels: true,
    tenantName: null, connectedAt: null, manifestUrl, storeInstallUrl: null, openUrl: null };
  assert.deepEqual(await (await request(GET, admin)).json(), status);
  assert.deepEqual(await (await request(GET, member)).json(), { ...status, canManage: false, manifestUrl: null });
  assert.equal((await request(PATCH, admin, { allowExternalChannels: false })).status, 404);
});

test("an unconfigured deployment does not issue codes, links or ZIPs", async t => {
  t.mock.property(process, "env", { ...process.env, MICROSOFT_APP_ID: "", TEAMS_APP_ID: "", TEAMS_STORE_APP_ID: "store" });
  const status = await (await request(GET, admin)).json();
  assert.equal(status.configured, false);
  assert.equal(status.manifestUrl, null);
  assert.equal(status.storeInstallUrl, null);
  assert.equal((await request(POST, admin)).status, 503);
  assert.equal((await request(manifest, admin)).status, 503);
});

test("admin package uses the deployment origins and never exposes credentials", async () => {
  const response = await request(manifest, admin);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/zip");
  assert.equal(response.headers.get("content-disposition"), 'attachment; filename="waka-teams-app.zip"');
  assert.equal(response.headers.get("cache-control"), "no-store");
  const bytes = new Uint8Array(await response.arrayBuffer());
  const file = listZipEntries(bytes).find(entry => entry.path === "manifest.json")!;
  const raw = Buffer.from(readZipEntry(bytes, file)).toString();
  assert.ok(!raw.includes(process.env.MICROSOFT_APP_PASSWORD!));
  const data = JSON.parse(raw);
  assert.equal(data.id, appId);
  assert.equal(data.name.short, "Sales");
  assert.deepEqual(data.validDomains, ["app.example.test", "docs.example.test"]);
});

test("Teams binding, settings, cache invalidation and disconnect operate on one organization", async t => {
  const events = captureProductEvents(t);
  process.env.TEAMS_STORE_APP_ID = "store";
  const start = Date.now();
  const issued = await request(POST, admin);
  assert.equal(issued.status, 200);
  const binding = await issued.json();
  assert.match(binding.code, /^TEAMS(?:-[A-Z0-9]{4}){4}$/);
  assert.ok(Date.parse(binding.expiresAt) >= start + 600_000 && Date.parse(binding.expiresAt) <= Date.now() + 600_000);
  assert.equal(binding.storeInstallUrl, "https://teams.microsoft.com/l/app/store");
  assert.equal(binding.manifestUrl, manifestUrl);
  const row = await consumeTeamsBindCode({ code: binding.code, teamsTenantId: tenantId, tenantName: "Sales",
    serviceUrl: "https://smba.trafficmanager.net/emea/", botId: "28:" + appId });
  assert.ok(row);
  const status = await (await request(GET, member)).json();
  assert.equal(status.tenantName, "Sales");
  assert.equal(status.openUrl, "https://teams.microsoft.com/l/chat/0/0?users=28:" + appId);
  assert.equal(status.storeInstallUrl, null);
  assert.equal(status.manifestUrl, null);
  assert.equal((await teamsConnectionForTenant(tenantId))?.allowExternalChannels, true);
  for (const body of [{}, null, { allowExternalChannels: 1 }, { other: false, allowTeamAccountsInChannels: true }]) {
    assert.equal((await request(PATCH, admin, body)).status, 400);
  }
  const patch = await (await request(PATCH, admin, { allowExternalChannels: false })).json();
  assert.equal(patch.connectedAt, status.connectedAt);
  assert.equal(patch.allowTeamAccountsInChannels, true);
  assert.equal((await teamsConnectionForTenant(tenantId))?.allowExternalChannels, false);
  const both = await (await request(PATCH, admin, { allowTeamAccountsInChannels: false, allowExternalChannels: true })).json();
  assert.equal(both.allowTeamAccountsInChannels, false);
  assert.equal(both.allowExternalChannels, true);
  await request(POST, admin);
  const thread = { conversationId: "room", replyToActivityId: "root" };
  await recordTeamsPost(row, thread, "post", "test");
  assert.ok((await readTeamsThread(row, thread)).followed);
  const where = { organizationId: orgId };
  await db.insert(tables.teamsChannelPolicy).values({ ...where, teamsTenantId: tenantId, teamsConversationId: "room" });
  assert.equal((await (await request(DELETE, admin)).json()).connected, false);
  assert.equal(await teamsConnectionForTenant(tenantId), null);
  assert.equal(await db.query.teamsBindCode.findFirst({ where }), undefined);
  assert.equal(await db.query.teamsChannelPolicy.findFirst({ where }), undefined);
  assert.equal((await readTeamsThread(row, thread)).followed, false);
  const event = await events.next();
  assert.equal(event.event, "waka_channel_disconnected");
  assert.equal(event.properties.channel, "teams");
  assert.equal(event.properties.org_id, orgId);
  await request(DELETE, admin);
  await events.none();
});
