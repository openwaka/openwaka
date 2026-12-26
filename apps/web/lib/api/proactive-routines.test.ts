import assert from "node:assert/strict";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";

import { PATCH as toggle } from "../../app/api/orgs/[orgId]/proactive-routines/[kind]/route";
import { GET as list } from "../../app/api/orgs/[orgId]/proactive-routines/route";
import { GET as readTeam, PATCH as writeTeam } from "../../app/api/orgs/[orgId]/team/route";
import { PROACTIVE_PROMPTS } from "../../agent/lib/proactive-prompts";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { setSessionResolverForTests } from "../auth/session-user";
import type { RoutinesView } from "./proactive-routines";

after(() => db.$client.end());

test("members read routines and team settings; only admins change them", async t => {
  const orgId = await makeTestOrg(), otherOrg = await makeTestOrg();
  const admin = await makeTestUser(), member = await makeTestUser(), outsider = await makeTestUser();
  t.after(async () => {
    setSessionResolverForTests();
    await dropTestOrgs([orgId, otherOrg]);
    await dropTestUsers([admin, member, outsider]);
  });
  await makeTestMember(orgId, admin);
  await makeTestMember(orgId, member);
  await makeTestMember(otherOrg, outsider);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.userId, admin));
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.userId, outsider));
  const request = (user: string | null, body?: unknown, locale = "en") => {
    setSessionResolverForTests(async () => user);
    return new Request("https://example.test", { headers: { cookie: "waka_locale=" + locale }, ...(body !== undefined && { method: "PATCH", body: JSON.stringify(body) }) });
  };
  const routines = (user: string | null, locale?: string) => list(request(user, undefined, locale), { params: Promise.resolve({ orgId }) });
  const change = (user: string | null, body: unknown, kind = "heartbeat") => toggle(request(user, body), { params: Promise.resolve({ orgId, kind }) });
  const read = async (response: Response) => await response.json() as RoutinesView;

  assert.deepEqual([(await routines(null)).status, (await routines(outsider)).status], [401, 404]);
  const before = await read(await routines(member));
  assert.deepEqual([before.canManage, before.slackConnected, before.items.map(item => [item.kind, item.status, item.pauseReason, item.nextEligibleAt])],
    [false, false, [["heartbeat", "paused", "not_enabled", null], ["workflow_discovery", "paused", "not_enabled", null]]]);
  assert.equal(await db.$count(tables.proactiveRoutineState, eq(tables.proactiveRoutineState.organizationId, orgId)), 0, "reading creates nothing");
  assert.match((await read(await routines(member, "zh"))).items[0]!.title, /\p{Script=Han}/u);

  await db.insert(tables.slackConnection).values({
    organizationId: orgId, slackTeamId: "T" + orgId, slackTeamName: "Paper Kite", appId: "A", botUserId: "U", botTokenSealed: "unused",
  });
  const connected = await routines(admin), text = await connected.clone().text();
  assert.ok((await read(connected)).items.every(item => item.pauseReason === "not_enabled" && !item.nextEligibleAt), "connecting Slack starts nothing");
  for (const prompt of Object.values(PROACTIVE_PROMPTS)) assert.ok(!text.includes(prompt.slice(0, 60)), "instructions stay on the server");

  const events = captureProductEvents(t);
  assert.deepEqual([(await change(null, { action: "pause" })).status, (await change(member, { action: "pause" })).status,
    (await change(outsider, { action: "pause" })).status, (await change(admin, { action: "pause" }, "billing")).status], [401, 403, 404, 404]);
  for (const body of [{}, { action: "delete" }, { action: "pause", instructions: "Do more" }, null]) assert.equal((await change(admin, body)).status, 400);
  await events.none();

  assert.equal((await change(admin, { action: "pause" })).status, 200);
  await events.none();
  const started = (await read(await change(admin, { action: "resume" }))).items;
  assert.deepEqual(started.map(item => [item.status, item.pauseReason, !!item.nextEligibleAt]), [["active", null, true], ["paused", "not_enabled", false]]);
  assert.equal((await events.next()).properties.previous, "not_enabled");
  const paused = (await read(await change(admin, { action: "pause" }))).items[0]!;
  assert.deepEqual([paused.status, paused.pauseReason, paused.nextEligibleAt], ["paused", "manual", null]);
  assert.deepEqual(ownProperties(await events.next()), { product: "waka", org_id: orgId, source: "web", routine: "heartbeat", action: "pause", previous: "none" });
  assert.equal((await change(admin, { action: "pause" })).status, 200);
  await events.none();
  const resumed = (await read(await change(admin, { action: "resume" }))).items[0]!;
  assert.deepEqual([resumed.status, resumed.pauseReason, !!resumed.nextEligibleAt], ["active", null, true]);
  assert.equal((await events.next()).properties.previous, "manual");

  const settings = (user: string | null, body?: unknown) => (body === undefined ? readTeam : writeTeam)(request(user, body), { params: Promise.resolve({ orgId }) });
  assert.deepEqual(await (await settings(member)).json(), { coverOutOfOffice: false, approvalMode: "standard", nextStepSuggestions: true, canManage: false });
  assert.deepEqual([(await settings(null)).status, (await settings(outsider)).status, (await settings(member, { coverOutOfOffice: true })).status], [401, 404, 403]);
  for (const body of [{}, { coverOutOfOffice: "yes" }, { coverOutOfOffice: true, name: "Renamed" }]) assert.equal((await settings(admin, body)).status, 400);
  await events.none();
  assert.deepEqual(await (await settings(admin, { coverOutOfOffice: true })).json(), { coverOutOfOffice: true, approvalMode: "standard", nextStepSuggestions: true, canManage: true });
  assert.deepEqual(ownProperties(await events.next()), { product: "waka", org_id: orgId, source: "web", enabled: true });
  await settings(admin, { coverOutOfOffice: true });
  await events.none();

  const metadata = async () => (await db.query.organization.findFirst({ where: { id: orgId }, columns: { metadata: true } }))!.metadata;
  await db.update(tables.organization).set({ metadata: JSON.stringify({ kept: 1 }) }).where(eq(tables.organization.id, orgId));
  assert.deepEqual([(await settings(member, { approvalMode: "autonomous" })).status, (await settings(outsider, { approvalMode: "autonomous" })).status], [403, 404]);
  for (const body of [{ approvalMode: "off" }, { approvalMode: null }, { approvalMode: "manual", coverOutOfOffice: true }]) assert.equal((await settings(admin, body)).status, 400);
  await events.none();
  assert.equal((await (await settings(admin, { approvalMode: "manual" })).json()).approvalMode, "manual");
  assert.deepEqual(ownProperties(await events.next()), { product: "waka", org_id: orgId, source: "web", mode: "manual" });
  await settings(admin, { approvalMode: "manual" });
  await events.none();
  assert.deepEqual(await (await settings(member)).json(), { coverOutOfOffice: true, approvalMode: "manual", nextStepSuggestions: true, canManage: false });
  assert.deepEqual(JSON.parse((await metadata())!), { kept: 1, approvalMode: "manual" });
  await settings(admin, { approvalMode: "standard" });
  assert.deepEqual(JSON.parse((await metadata())!), { kept: 1 });
  assert.equal((await settings(member, { nextStepSuggestions: false })).status, 403);
  assert.equal((await settings(admin, { nextStepSuggestions: "off" })).status, 400);
  await events.next();
  assert.equal((await (await settings(admin, { nextStepSuggestions: false })).json()).nextStepSuggestions, false);
  assert.deepEqual(ownProperties(await events.next()), { product: "waka", org_id: orgId, source: "web", enabled: false });
  await settings(admin, { nextStepSuggestions: false });
  await events.none();
  assert.equal((await (await settings(member)).json()).nextStepSuggestions, false);
  assert.deepEqual(JSON.parse((await metadata())!), { kept: 1, nextStepSuggestions: false });
  await settings(admin, { nextStepSuggestions: true });
  assert.deepEqual(JSON.parse((await metadata())!), { kept: 1 });
  for (const value of [null, "", "not json", "null", JSON.stringify({ approvalMode: "off" })]) {
    await db.update(tables.organization).set({ metadata: value }).where(eq(tables.organization.id, orgId));
    assert.equal((await (await settings(member)).json()).approvalMode, "standard", String(value));
    assert.equal((await (await settings(admin, { approvalMode: "strict" })).json()).approvalMode, "strict", String(value));
  }
});
