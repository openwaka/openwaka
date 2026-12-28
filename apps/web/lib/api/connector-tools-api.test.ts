import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db, tables, setConnectionToolPolicy, listConnectionToolPolicies } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { GET, PATCH } from "../../app/api/orgs/[orgId]/connectors/[service]/accounts/[id]/tools/route";
import { setSessionResolverForTests } from "../auth/session-user";
import { captureProductEvents } from "../analytics/capture-fixture";

after(() => db.$client.end());

test("tool policies are visible in scope and writable by the owner or team admin only", async t => {
  const orgId = await makeTestOrg();
  const admin = await makeTestUser(), member = await makeTestUser();
  const owner = randomUUID();
  const service = "store";
  await db.insert(tables.member).values([
    { id: randomUUID(), userId: admin, organizationId: orgId, role: "admin" },
    { id: owner, userId: member, organizationId: orgId, role: "member" },
  ]);
  const [team, personal] = await db.insert(tables.connection).values([null, owner].map(ownerMemberId => ({
    organizationId: orgId, ownerMemberId, remoteUserId: ownerMemberId ?? orgId, provider: service, accountLabel: ownerMemberId ? "Mine" : "Shared",
  }))).returning();
  t.after(async () => {
    setSessionResolverForTests();
    await dropTestOrgs([orgId]);
    await dropTestUsers([admin, member]);
  });
  let user: string | null = null;
  setSessionResolverForTests(async () => user);
  const read = "store.list", write = "store.delete";
  const actions: { id: string; service: string; operationType?: string }[] = [{ id: read, service, operationType: "read" }, { id: write, service, operationType: "destructive" }];
  t.mock.property(process, "env", { ...process.env, OOMOL_PERSONAL_API_KEY: "fixture" });
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.match(url, /\/v1\/actions\?service=store$/);
    return Response.json({ data: actions });
  });
  const events = captureProductEvents(t);
  const request = (id: string, body?: unknown) => {
    const params = Promise.resolve({ orgId, service, id });
    return body === undefined ? GET(new Request("http://localhost"), { params })
      : PATCH(new Request("http://localhost", { method: "PATCH", body: JSON.stringify(body) }), { params });
  };
  assert.equal((await request(team.id)).status, 401);
  user = "nonmember";
  assert.equal((await request(team.id)).status, 404);
  user = admin;
  const one = { actionId: read, mode: "ask" };
  assert.equal((await request(personal.id)).status, 404);
  assert.equal((await request(personal.id, one)).status, 404);
  await setConnectionToolPolicy({ connectionId: team.id, actionId: "retired", mode: "off", updatedByUserId: admin });
  user = member;
  const view = await (await request(team.id)).json();
  assert.equal(view.canManage, false);
  assert.deepEqual(view.tools.map((tool: { effectiveMode: string }) => tool.effectiveMode), ["auto", "auto", "off"], "a chat can delete once the person asked for it");
  assert.equal(view.tools[2].available, false);
  assert.deepEqual(Object.keys(view).filter(key => /mode/i.test(key)), []);
  for (const body of [one, { updates: [one] }, { resetAll: true }]) assert.equal((await request(team.id, body)).status, 403);
  await events.none();
  assert.equal((await request(personal.id, one)).status, 200);
  const event = await events.next();
  assert.equal(event.event, "waka_approval_policy_changed");
  assert.equal(event.properties.scope, "personal");
  assert.equal(event.properties.mode, "ask");
  assert.doesNotMatch(JSON.stringify(event), /store.list|Mine/);
  assert.equal((await (await request(personal.id)).json()).tools[0].overrideMode, "ask");
  user = admin;
  for (const body of [{ actionId: read, mode: "invalid" }, { actionId: "unknown", mode: "auto" },
    { updates: [one, one] }, { updates: Array(501).fill(one) }, { resetAll: true, ...one }]) {
    assert.equal((await request(team.id, body)).status, 400);
  }
  await events.none();
  const bulk = await request(team.id, { updates: [one, { actionId: write, mode: "auto" }, { actionId: "retired", mode: null }] });
  assert.deepEqual(await bulk.json(), { ok: true, overrides: { [read]: "ask", [write]: "auto" } });
  assert.equal((await events.next()).properties.mode, "mixed");
  assert.equal((await request(team.id, { actionId: read, mode: null })).status, 200);
  assert.equal((await events.next()).properties.mode, "reset");
  assert.deepEqual(await (await request(team.id, { resetAll: true })).json(), { ok: true, overrides: {} });
  assert.equal((await events.next()).properties.entry_point, "tools");
  assert.equal((await listConnectionToolPolicies(personal.id)).size, 1);
  // A tool whose type is unknown must not show up as Auto.
  delete actions[1].operationType;
  const untyped = await request(team.id);
  assert.notEqual(untyped.status, 200);
  assert.equal((await untyped.json()).tools, undefined);
});
