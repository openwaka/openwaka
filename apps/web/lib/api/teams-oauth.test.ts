import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";
import { eq, inArray } from "drizzle-orm";
import { bindTeams, disconnectTeams, teamsStatus } from "./teams-connection";
import { teamsInstallation, authorizedTeamsTenant } from "./teams-oauth";

test("A verified Teams identity needs the matching tenant issuer, login nonce and directory role", () => {
  const tid = randomUUID();
  const nonce = randomUUID();
  const claims = {
    tid, nonce, iss: "https://login.microsoftonline.com/" + tid + "/v2.0",
    sub: "admin", ver: "2.0", wids: ["62e90394-69f5-4237-9190-012177145e10"],
  };
  assert.equal(authorizedTeamsTenant(claims, nonce), tid);
  assert.equal(authorizedTeamsTenant(claims, randomUUID()), null);
  const personal = "9188040d-6c67-4c5b-b112-36a304b66dad";
  assert.equal(authorizedTeamsTenant({
    ...claims, tid: personal, iss: "https://login.microsoftonline.com/" + personal + "/v2.0",
  }, nonce), null);
  for (const change of [{ wids: undefined }, { wids: [randomUUID()] }, { tid: randomUUID() }, { ver: "1.0" }]) {
    assert.equal(authorizedTeamsTenant({ ...claims, ...change }, nonce), null);
  }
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

  const actors = [first, second].map(organizationId => ({ organizationId, userId, tenantId }));
  const results = await Promise.all(actors.map(bindTeams));
  assert.deepEqual([...results].sort(), ["conflict", "connected"]);
  const actor = actors[results.indexOf("connected")]!;
  const orgId = actor.organizationId;
  assert.equal(await bindTeams({ ...actor, tenantId: randomUUID() }), "conflict");
  const initial = await teamsStatus(orgId, true);
  assert.equal(initial.tenantId, tenantId);
  assert.equal(initial.createdBy, "Installer");
  assert.ok(initial.connectionId);
  const member = await teamsStatus(orgId, false);
  assert.equal(member.connectionId, null);
  assert.equal(member.tenantId, null);
  assert.equal(member.createdBy, null);

  process.env.WAKA_FLAG_TEAMS_CHANNEL = "0";
  assert.equal(await disconnectTeams(actor, initial.connectionId), "removed");
  assert.equal(await bindTeams(actor), "forbidden");
  process.env.WAKA_FLAG_TEAMS_CHANNEL = orgId;
  assert.equal(await bindTeams(actor), "connected");
  assert.equal(await disconnectTeams(actor, initial.connectionId), "stale");
  const current = await teamsStatus(orgId, true);
  assert.ok(current.connectionId);
  assert.notEqual(initial.connectionId, current.connectionId);
  await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.userId, userId));
  assert.equal(await disconnectTeams(actor, current.connectionId), "forbidden");
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  assert.equal((await teamsStatus(orgId, true)).connected, false);
  assert.equal(await bindTeams(actor), "forbidden");
});
