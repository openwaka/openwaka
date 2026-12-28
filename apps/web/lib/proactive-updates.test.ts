import assert from "node:assert/strict";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";

import {
  claimRoutine, dueRoutines, markRoutineDelivered, nextDiscoveryAt, nextHeartbeatAt, pauseQuietRoutines, planRoutines, quietDecision,
  recordHumanActivity, routineTeam, setRoutinePaused, type QuietFacts,
} from "./proactive-updates";

after(() => db.$client.end());

const DAY = 86_400_000;
const at = (value: string) => new Date(value);

test("check-ins run at 9:00 and 15:00 in the team's time zone", () => {
  const next = (now: string, zone: string) => nextHeartbeatAt(at(now), zone).toISOString();
  assert.equal(next("2026-12-22T00:30:00Z", "Asia/Shanghai"), "2026-12-22T01:00:00.000Z");
  assert.equal(next("2026-12-22T01:00:00Z", "Asia/Shanghai"), "2026-12-22T07:00:00.000Z");
  assert.equal(next("2026-12-22T07:00:00Z", "Asia/Shanghai"), "2026-12-23T01:00:00.000Z");
  assert.equal(next("2026-12-31T16:00:00Z", "UTC"), "2027-01-01T09:00:00.000Z");
});

test("check-ins skip local weekends, including the switch to daylight time", () => {
  // Friday afternoon, Saturday and Sunday in New York. The clocks change on Sunday.
  for (const now of ["2027-03-12T20:00:00Z", "2027-03-13T12:00:00Z", "2027-03-14T12:00:00Z"]) {
    assert.equal(nextHeartbeatAt(at(now), "America/New_York").toISOString(), "2027-03-15T13:00:00.000Z");
  }
  // Already Saturday in Shanghai.
  assert.equal(nextHeartbeatAt(at("2026-12-25T17:00:00Z"), "Asia/Shanghai").toISOString(), "2026-12-28T01:00:00.000Z");
});

test("discovery waits 2, 5, 10, then 20 business days", () => {
  const friday = at("2026-12-04T12:00:00Z");
  const next = (proposals: number) => nextDiscoveryAt(friday, proposals, friday, "UTC").toISOString().slice(0, 10);
  assert.deepEqual([0, 1, 2, 3, 9].map(next), ["2026-12-08", "2026-12-11", "2026-12-18", "2027-01-01", "2027-01-01"]);
  // A date that passed while the team was quiet moves to the next business day.
  assert.equal(nextDiscoveryAt(friday, 0, at("2026-12-18T12:00:00Z"), "UTC").toISOString(), "2026-12-21T10:00:00.000Z");
});

test("quiet rules depend on the plan, the workspace size and an earlier resume", async () => {
  const now = at("2026-12-22T09:00:00Z");
  const ago = (days: number) => new Date(now.getTime() - days * DAY);
  const decide = (quietDays: number, facts: Partial<QuietFacts> = {}, members: number | null = 10) => quietDecision({
    now, paid: false, installedAt: ago(200), lastActivityAt: ago(quietDays), state: { createdAt: ago(200), pausedAt: null },
    slackMembers: async () => members, ...facts,
  });
  assert.deepEqual(await Promise.all([decide(1), decide(20.9), decide(21), decide(83.9), decide(84)]), ["run", "run", "wait", "wait", "quiet_free_84d"]);
  assert.deepEqual(await Promise.all([decide(21, { paid: true }), decide(300, { paid: true })]), ["run", "run"]);

  assert.equal(await decide(3, {}, 2), "quiet_small_workspace");
  assert.equal(await decide(3, { paid: true }, 1), "quiet_small_workspace");
  assert.equal(await decide(2.9, {}, 2), "run");
  assert.equal(await decide(3, { installedAt: ago(3.9) }, 2), "run");
  assert.equal(await decide(3, {}, 3), "run");
  assert.equal(await decide(3, {}, null), "run", "an unknown member count never pauses");

  // Resuming overrides the quiet period it answered, not a later one.
  const resumed = (days: number) => ({ state: { createdAt: ago(200), pausedAt: ago(days) } });
  assert.equal(await decide(10, resumed(2), 2), "run");
  assert.equal(await decide(90, resumed(2)), "wait");
  assert.equal(await decide(10, resumed(12), 2), "quiet_small_workspace");
  // Turning a routine on starts the count. It is not an answer to a pause.
  const turnedOn = (days: number) => ({ state: { createdAt: ago(days), pausedAt: null } });
  assert.equal(await decide(30, turnedOn(2), 2), "run");
  assert.equal(await decide(5, { ...turnedOn(4), paid: true }, 2), "quiet_small_workspace");
  // Without any recorded message, the time since the routine was turned on counts.
  assert.equal(await decide(0, { lastActivityAt: null, state: { createdAt: ago(5), pausedAt: null } }), "run");
  assert.equal(await decide(0, { lastActivityAt: null, state: { createdAt: ago(30), pausedAt: null } }), "wait");
});

test("planning, claiming, backoff and pauses in the database", async t => {
  const orgId = await makeTestOrg(), bare = await makeTestOrg(), userId = await makeTestUser();
  t.after(async () => {
    await dropTestOrgs([orgId, bare]);
    await dropTestUsers([userId]);
  });
  const now = at("2026-12-22T08:00:00Z");
  await db.insert(tables.slackConnection).values({
    organizationId: orgId, slackTeamId: "T" + orgId, slackTeamName: "Paper Kite", appId: "A", botUserId: "U", botTokenSealed: "unused",
    createdAt: at("2026-12-21T12:00:00Z"),
  });
  const rows = async () => Object.fromEntries((await db.query.proactiveRoutineState.findMany({ where: { organizationId: orgId } })).map(row => [row.kind, row]));
  await planRoutines(now);
  assert.deepEqual(await rows(), {}, "both are off until an admin turns them on");
  assert.equal(await setRoutinePaused({ organizationId: orgId, userId, kind: "heartbeat", paused: true, now }), null, "already off");
  const start = (kind: "heartbeat" | "workflow_discovery") => setRoutinePaused({ organizationId: orgId, userId, kind, paused: false, now });
  assert.equal((await Promise.all([start("heartbeat"), start("heartbeat")])).filter(Boolean).length, 1, "two admins start it once");
  assert.deepEqual(Object.keys(await rows()), ["heartbeat"], "each routine is turned on by itself");
  await start("workflow_discovery");
  let { heartbeat, workflow_discovery: discovery } = await rows();
  assert.equal(heartbeat!.pausedAt, null, "turning it on does not count as resuming it");
  assert.equal(heartbeat!.nextEligibleAt?.toISOString(), "2026-12-22T09:00:00.000Z");
  assert.equal(discovery!.nextEligibleAt?.toISOString(), "2026-12-23T10:00:00.000Z");
  await setRoutinePaused({ organizationId: bare, userId, kind: "heartbeat", paused: false, now });
  await planRoutines(now);
  assert.equal((await routineTeam(bare))!.proactiveRoutines[0]!.nextEligibleAt, null, "nothing is planned without Slack");

  const due = (await dueRoutines(at("2026-12-22T09:00:00Z"), 100)).filter(row => row.organizationId === orgId);
  assert.deepEqual(due.map(row => row.kind), ["heartbeat"]);
  const claims = await Promise.all([1, 2, 3].map(() => claimRoutine(due[0]!, at("2026-12-22T15:00:00Z"))));
  assert.equal(claims.filter(Boolean).length, 1, "overlapping ticks run it once");

  await markRoutineDelivered(discovery!, "UTC", at("2026-12-23T10:01:00Z"));
  discovery = (await rows()).workflow_discovery;
  assert.deepEqual([discovery!.proposalCount, discovery!.nextEligibleAt?.toISOString()], [1, "2026-12-30T10:00:00.000Z"]);

  const statuses = async () => Object.values(await rows()).map(row => row.pauseReason ?? row.status).sort();
  // The 84-day pause ends with the next message. A manual pause and the small-workspace pause do not.
  await pauseQuietRoutines(orgId, "quiet_free_84d", now);
  assert.deepEqual(await statuses(), ["quiet_free_84d", "quiet_free_84d"]);
  assert.equal((await dueRoutines(at("2027-12-22T09:00:00Z"), 100)).filter(row => row.organizationId === orgId).length, 0);
  await setRoutinePaused({ organizationId: orgId, userId, kind: "heartbeat", paused: true, now });
  await recordHumanActivity(orgId, now);
  assert.deepEqual(await statuses(), ["active", "manual"]);
  assert.equal((await rows()).workflow_discovery!.nextEligibleAt, null, "the schedule plans it again");
  await pauseQuietRoutines(orgId, "quiet_small_workspace", now);
  await recordHumanActivity(orgId, new Date(now.getTime() + 1_000));
  assert.deepEqual(await statuses(), ["manual", "quiet_small_workspace"]);
  heartbeat = (await rows()).heartbeat;
  assert.deepEqual([heartbeat!.pausedByUserId, heartbeat!.pauseReason], [userId, "manual"]);

  for (const kind of ["heartbeat", "workflow_discovery"] as const) await setRoutinePaused({ organizationId: orgId, userId, kind, paused: false, now });
  assert.deepEqual(await statuses(), ["active", "active"]);
  assert.ok((await rows()).heartbeat!.pausedAt, "a resume is remembered");
  assert.equal(await setRoutinePaused({ organizationId: orgId, userId, kind: "heartbeat", paused: false, now }), null, "nothing to change");

  await recordHumanActivity(orgId, new Date(now.getTime() + 1_000));

  // An older message never moves the latest activity back.
  await recordHumanActivity(orgId, at("2026-01-01T00:00:00Z"));
  assert.equal((await routineTeam(orgId))!.lastHumanActivityAt?.toISOString(), "2026-12-22T08:00:01.000Z");
  await assert.rejects(db.update(tables.proactiveRoutineState).set({ status: "paused" }).where(eq(tables.proactiveRoutineState.organizationId, orgId)));
});
