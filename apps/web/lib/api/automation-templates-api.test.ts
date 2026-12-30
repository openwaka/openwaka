import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";
import { db, deleteOrganizationDatabaseRecords, deleteUserDatabaseRecords, sealChannelSecret, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import { GET } from "../../app/api/orgs/[orgId]/automation-templates/route";
import { POST } from "../../app/api/orgs/[orgId]/automation-templates/[templateId]/install/route";
import { captureProductEvents } from "../analytics/capture-fixture";
import { setSessionResolverForTests } from "../auth/session-user";
import type { MemberTemplate } from "../automation-templates";

after(() => db.$client.end());

const team = "daily-channel-digest";
const personal = "morning-inbox-triage";

async function fixture(t: TestContext) {
  const orgId = await makeTestOrg(), otherOrg = await makeTestOrg();
  const alice = await makeTestUser(), bob = await makeTestUser();
  const memberId = randomUUID();
  await db.insert(tables.member).values([
    { id: memberId, organizationId: orgId, userId: alice, role: "member" },
    { id: randomUUID(), organizationId: orgId, userId: bob, role: "admin" },
    { id: randomUUID(), organizationId: otherOrg, userId: bob, role: "member" },
  ]);
  setSessionResolverForTests(async req => req.headers.get("actor"));
  t.after(async () => {
    setSessionResolverForTests();
    await dropTestOrgs([orgId, otherOrg]);
    await dropTestUsers([alice, bob]);
  });
  const list = (actor: string, id = orgId) => GET(new Request("http://localhost", { headers: { actor, "accept-language": "zh" } }),
    { params: Promise.resolve({ orgId: id }) });
  async function item(actor: string, template: string, id = orgId) {
    const { items }: { items: MemberTemplate[] } = await (await list(actor, id)).json();
    return items.find(i => i.id === template)!;
  }
  const post = (actor: string, templateId: string, body: unknown = {}, id = orgId) =>
    POST(new Request("http://localhost?locale=de", { method: "POST", headers: { actor }, body: JSON.stringify(body) }),
      { params: Promise.resolve({ orgId: id, templateId }) });
  return { orgId, otherOrg, alice, bob, memberId, list, item, post };
}

test("only members can read and start setup, with validated options and known IDs", async t => {
  const { list, post, alice, otherOrg } = await fixture(t);
  assert.equal((await list("")).status, 401);
  assert.equal((await post("", team)).status, 401);
  assert.equal((await list(alice, otherOrg)).status, 404);
  assert.equal((await post(alice, team, {}, otherOrg)).status, 404);
  assert.equal((await post(alice, "unknown")).status, 404);
  for (const body of [{ rerun: 1 }, { preferredChannel: "email" }, { scope: "team" }, null]) {
    assert.equal((await post(alice, personal, body)).status, 400);
  }
});

test("visible active accounts respect task scope, including private accounts and expired connections", async t => {
  const { orgId, alice, bob, memberId, item } = await fixture(t);
  assert.deepEqual((await item(alice, team)).missingTools, ["slack"]);
  assert.match((await item(alice, personal)).title, /收件箱/);
  for (const [provider, ownerMemberId, status] of [["gmail", memberId, "active"], ["linear", memberId, "active"],
    ["github", null, "active"], ["google_calendar", null, "expired"]] as const) {
    await db.insert(tables.connection).values({ organizationId: orgId, provider, ownerMemberId, status, remoteUserId: ownerMemberId ?? orgId,
      accountLabel: "Inbox", remoteProjectId: randomUUID(), providerConfigId: randomUUID(), connectedAccountId: randomUUID() });
  }
  assert.deepEqual((await item(alice, "weekly-shipping-summary")).missingTools, ["linear"]);
  assert.deepEqual((await item(alice, "meeting-follow-ups")).missingTools, ["google_calendar"]);
  assert.deepEqual((await item(bob, "meeting-follow-ups")).missingTools, ["gmail", "google_calendar"]);
  assert.deepEqual((await item(bob, "weekly-market-watch")).missingTools, []);
});

test("concurrent installs share one team marker, preserve the date on rerun and isolate personal installs", async t => {
  const { alice, bob, memberId, orgId, otherOrg, item, post } = await fixture(t);
  const events = captureProductEvents(t);
  assert.equal((await item(alice, team)).installedAt, null);
  const responses = await Promise.all([alice, bob].map(async actor => (await post(actor, team)).json()));
  assert.deepEqual(responses.map(r => r.alreadyInstalled).sort(), [false, true]);
  const event = await events.next();
  assert.equal(event.event, "waka_automation_template_started");
  assert.equal(event.properties.org_id, orgId);
  assert.equal(event.properties.scope, "team");
  assert.equal(event.properties.rerun, false);
  assert.doesNotMatch(JSON.stringify(event), /schedule_task|daily-channel|prompt/);
  const first = await item(bob, team);
  assert.ok(first.installed && first.installedAt && new Date(first.installedAt).toISOString() === first.installedAt);
  assert.equal((await item(bob, team, otherOrg)).installed, false);
  const repeat = await (await post(alice, team)).json();
  assert.equal(repeat.alreadyInstalled, true);
  assert.equal(repeat.destination, "web");
  assert.equal(repeat.slackUrl, null);
  assert.match(repeat.setupPrompt, /Team-Automatisierung/);
  assert.equal(new URL(repeat.chatUrl, "http://localhost").searchParams.get("prompt"), repeat.setupPrompt);
  await events.none();
  assert.equal((await (await post(alice, team, { rerun: true })).json()).alreadyInstalled, false);
  assert.equal((await events.next()).properties.rerun, true);
  assert.equal((await item(alice, team)).installedAt, first.installedAt);
  await post(bob, team, {}, otherOrg);
  assert.equal((await events.next()).properties.org_id, otherOrg);
  process.env.POSTHOG_KEY = "";
  await post(alice, personal);
  assert.equal((await item(alice, personal)).installed, true);
  assert.equal((await item(bob, personal)).installed, false);
  await events.none();
  const key = `${orgId}:personal:${alice}:${personal}`;
  const cacheRows = () => db.query.chatStateCache.findMany({ where: { keyPrefix: "automation-template-install",
    cacheKey: { in: [key, `${orgId}:team:team:${team}`] } } });
  const rows = await cacheRows();
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => row.expiresAt === null));
  assert.equal(await db.$count(tables.reminder, eq(tables.reminder.organizationId, orgId)), 0);
  const previous = `${otherOrg}:personal:${alice}:${personal}`;
  await db.insert(tables.chatStateCache).values({ keyPrefix: "automation-template-install", cacheKey: previous, value: "1" });
  await deleteUserDatabaseRecords({ userId: alice, email: alice + "@test.waka.invalid", waUserIds: [],
    keptMemberships: [{ organizationId: orgId, memberIds: [memberId], waUserId: null }] });
  assert.equal(await db.$count(tables.chatStateCache, eq(tables.chatStateCache.cacheKey, previous)), 0);
  assert.equal((await cacheRows()).length, 1);
  assert.equal((await item(bob, team)).installed, true);
  await deleteOrganizationDatabaseRecords(orgId, { memberIds: [], waUserIds: [], slackPlaceholderUserIds: [] });
  assert.deepEqual(await cacheRows(), []);
  assert.equal((await item(bob, team, otherOrg)).installed, true);
});

test("only a linked Slack member gets the workspace handoff, with web available on failure or by choice", async t => {
  const { orgId, alice, post, item } = await fixture(t);
  t.mock.property(process, "env", { ...process.env, CHANNEL_SECRET_KEY: randomUUID() });
  const email = alice + "@test.waka.invalid";
  await db.update(tables.user).set({ emailVerified: true }).where(eq(tables.user.id, alice));
  await db.insert(tables.slackConnection).values({ organizationId: orgId, appId: "A1", slackTeamId: "T1",
    slackTeamName: "Sales", botUserId: "U1", botTokenSealed: sealChannelSecret(randomUUID()) });
  assert.deepEqual((await item(alice, team)).missingTools, []);
  let linked = true;
  const calls = t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(new URL(url).pathname, "/api/users.lookupByEmail");
    return Response.json({ ok: true, user: { id: "U2", team_id: "T1", is_restricted: false, profile: { email: linked ? email : "other@example.test" } } });
  });
  const web = await (await post(alice, team, { preferredChannel: "web" })).json();
  assert.equal(web.destination, "web");
  assert.equal(calls.mock.callCount(), 0);
  const slack = await (await post(alice, team, { preferredChannel: "slack" })).json();
  assert.equal(slack.destination, "slack");
  assert.equal(slack.slackUrl, "https://slack.com/app_redirect?app=A1&team=T1");
  assert.equal(slack.chatUrl, web.chatUrl);
  linked = false;
  assert.equal((await (await post(alice, team)).json()).slackUrl, null);
  calls.mock.mockImplementation(async () => { throw new Error("offline"); });
  assert.equal((await (await post(alice, team)).json()).destination, "web");
});
