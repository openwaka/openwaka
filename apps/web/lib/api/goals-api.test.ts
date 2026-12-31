import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";
import { CHARGE_ROW_ID_PREFIX, createReminder, approvedGoal, changeGoal, db, pauseGoal, goalLogGiven, sealChannelSecret, setGoalApproval, setGoalPeople, startGoal, tables, parseWebThreadId, webConversationThreadId, webThreadId, type GoalActor } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { and, eq } from "drizzle-orm";

import { GET as list } from "../../app/api/orgs/[orgId]/goals/route";
import { GET as read, PATCH as change } from "../../app/api/orgs/[orgId]/goals/[goalId]/route";
import { captureProductEvents } from "../analytics/capture-fixture";
import { setSessionResolverForTests } from "../auth/session-user";
import { goalLinkPath, type GoalDetail, type GoalSummary, type TeamGoals } from "../goals";
import { invalidateSlackConnections } from "../slack-connection";
import { changeGoalForMember } from "./goals-api";
import { getReminderDetailForOrg } from "./reminders-api";
import { resolveMeContext } from "./me-context";

after(() => db.$client.end());

const credit = 2_500;

/** A channel in Slack, public unless `kind` says otherwise, and who is in it. Of an `unreadable` one Slack only says that. */
type Room = { kind?: "private" | "group" | "unreadable"; external?: boolean; members?: string[]; name?: string };
/** What Slack says about a person's account: a full member unless given here. */
type Account = "none" | "guest";

/** A team with Slack, its member Ada signed in, and a second member Bob who is an admin. */
async function workspace(t: TestContext, { billing = true, slackFails = false } = {}) {
  const orgId = await makeTestOrg();
  const [ada, bob] = [await makeTestUser(), await makeTestUser()];
  await makeTestMember(orgId, ada);
  await db.insert(tables.member).values({ id: `m-${orgId}-${bob}`, organizationId: orgId, userId: bob, role: "admin" });
  for (const [id, name] of [[ada, "Ada"], [bob, "Bob"]]) {
    await db.update(tables.user).set({ name, email: `${name.toLowerCase()}-${randomUUID()}@example.test`, emailVerified: true }).where(eq(tables.user.id, id));
  }
  t.mock.property(process, "env", {
    ...process.env, WAKA_FLAG_SLACK_GOALS: "1", CHANNEL_SECRET_KEY: "goals-api-tests-only", WAKA_BILLING: billing ? "1" : "", WAKA_CREDIT_USD: "0.0025", WAKA_CREDIT_MARKUP: "1",
  });
  const teamId = "T" + randomUUID().replaceAll("-", "").toUpperCase();
  await db.insert(tables.slackConnection).values({
    organizationId: orgId, slackTeamId: teamId, slackTeamName: "Workspace", appId: "AAPP", botUserId: "UBOT", botTokenSealed: sealChannelSecret("xoxb-test"),
  });
  invalidateSlackConnections();
  const fetch = globalThis.fetch;
  const asked: string[] = [];
  const rooms: Record<string, Room> = {};
  const accounts: Record<string, Account> = {};
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== "slack.com") return fetch(input, init);
    const body = new URLSearchParams(String(init?.body)), channel = body.get("channel");
    const operation = url.pathname.split("/").at(-1)!, room = rooms[channel!];
    asked.push([operation, channel ?? body.get("email")].join(" "));
    if (slackFails) return Response.json({ ok: false, error: "missing_scope" });
    if (operation === "conversations.info") return Response.json(room && room.kind !== "unreadable" ? { ok: true, channel: {
      id: channel, ...(room.name ? { name: room.name } : {}), is_channel: room.kind !== "group", is_mpim: room.kind === "group", is_private: !!room.kind, is_shared: !!room.external, is_ext_shared: !!room.external,
    } } : { ok: false, error: "channel_not_found" });
    if (operation === "conversations.members") return Response.json({ ok: true, members: ["UBOT", ...room?.members ?? []] });
    if (operation === "users.lookupByEmail") {
      const email = body.get("email")!;
      const id = "U" + email.split("-")[0].toUpperCase();
      if (accounts[id] === "none") return Response.json({ ok: false, error: "users_not_found" });
      return Response.json({ ok: true, user: { id, team_id: teamId, is_restricted: accounts[id] === "guest", profile: { email } } });
    }
    if (url.pathname.endsWith("/chat.getPermalink")) return Response.json({ ok: true, permalink: `https://team.slack.com/archives/${channel}/p${body.get("message_ts")}` });
    throw new Error("Unexpected Slack call: " + url.pathname);
  });
  let user: string | null = ada;
  setSessionResolverForTests(async () => user);
  t.after(async () => {
    setSessionResolverForTests();
    await dropTestOrgs([orgId]);
    await dropTestUsers([ada, bob]);
  });

  let thread = 0;
  async function goal(userId: string, title: string, channel = "DADA") {
    const actor: GoalActor = { app: "slack", organizationId: orgId, userId, memberId: `m-${orgId}-${userId}`, teamId, threadId: `${channel}:100.${++thread}` };
    return { actor, row: await startGoal(actor, { title, instruction: "Ten confirmed calls", capMicros: BigInt(100 * credit), plan: ["Find people", "Book calls"] }) };
  }
  let checks = 0;
  async function spend(row: { id: string; chatId: string | null }, credits: number) {
    const [turn, charge] = [randomUUID(), randomUUID()];
    const base = { organizationId: orgId, chatId: row.chatId!, parts: [] };
    await db.insert(tables.message).values([
      { ...base, id: turn, turnId: turn, role: "user" },
      { ...base, id: CHARGE_ROW_ID_PREFIX + turn, turnId: CHARGE_ROW_ID_PREFIX + turn, role: "user" },
      { ...base, id: charge, turnId: CHARGE_ROW_ID_PREFIX + turn, role: "assistant", status: "done", costMicrosUsd: credits * credit },
    ]);
    // Two checks can be made within a millisecond, and a goal has only one at any time.
    await db.insert(tables.reminderOccurrence).values({ reminderId: row.id, scheduledAt: new Date(Date.now() + ++checks), messageId: turn });
  }
  /** The goal has waited this many hours for an answer. */
  async function wait({ actor, row }: { actor: GoalActor; row: { id: string } }, hours: number, waitingFor = "Which one?") {
    await changeGoal(actor, row.id, { action: "update", plan: [{ step: "Find people", done: false }], progress: "Found 40", waitingFor });
    const { board } = (await db.query.reminder.findFirst({ where: { id: row.id }, columns: { board: true } }))!;
    await db.update(tables.reminder).set({ board: { ...board!, waitingSince: ago(hours) } as typeof board }).where(eq(tables.reminder.id, row.id));
  }
  const request = (body?: unknown) => new Request("http://localhost", body === undefined ? {} : { method: "PATCH", body: JSON.stringify(body) });
  return {
    orgId, ada, bob, goal, spend, wait, asked, rooms, accounts,
    as: (id: string | null) => { user = id; },
    list: async (org = orgId) => {
      const res = await list(request(), { params: Promise.resolve({ orgId: org }) });
      return { status: res.status, body: await res.json() as { goals: GoalSummary[]; webGoals: boolean; slackUrl: string | null } };
    },
    /** The goals of others that only the Goals page reads. */
    scope: async <Body = { goals: GoalSummary[] }>(scope: "channels" | "team") => {
      const res = await list(new Request("http://localhost?scope=" + scope), { params: Promise.resolve({ orgId }) });
      const text = await res.text();
      return { status: res.status, text, body: JSON.parse(text) as Body };
    },
    read: async (id: string, org = orgId) => {
      const res = await read(request(), { params: Promise.resolve({ orgId: org, goalId: id }) });
      return { status: res.status, goal: (await res.json() as { goal: GoalDetail }).goal };
    },
    change: async (id: string, body: unknown, org = orgId) => {
      const res = await change(request(body), { params: Promise.resolve({ orgId: org, goalId: id }) });
      return [res.status, (await res.json() as { error?: string }).error] as const;
    },
  };
}

const ago = (hours: number) => new Date(Date.now() - hours * 60 * 60_000).toISOString();

test("only an enabled task creator with access gets the original Slack thread", async t => {
  const w = await workspace(t);
  w.rooms.CREPORTS = { kind: "private", members: [] };
  const { row } = await w.goal(w.ada, "Reports", "CREPORTS");
  const task = await createReminder({ organizationId: w.orgId, createdByUserId: w.ada, chatId: row.chatId, title: "Report",
    instruction: "Check the report", visibility: "org", schedule: { kind: "weekly", weekdays: [1], minuteOfDay: 600 }, timeZone: "UTC" });
  const read = (userId: string) => getReminderDetailForOrg({ organizationId: w.orgId, userId }, task.id);
  process.env.WAKA_FLAG_UNIFIED_GOALS = "0";
  const original = await read(w.ada);
  assert.ok(original && !("sourceUrl" in original));
  process.env.WAKA_FLAG_UNIFIED_GOALS = w.orgId;
  assert.deepEqual(await read(w.ada), original);
  w.rooms.CREPORTS = {};
  assert.equal((await read(w.bob))?.sourceUrl, undefined);
  const direct = await w.goal(w.ada, "Direct", "DREPORTS");
  await db.update(tables.reminder).set({ chatId: direct.row.chatId }).where(eq(tables.reminder.id, task.id));
  assert.match((await read(w.ada))?.sourceUrl ?? "", /^https:\/\/team\.slack\.com\/archives\/DREPORTS\/p100/);
  let aborted = false;
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener("abort", () => {
      aborted = true;
      reject(init.signal?.reason);
    });
  }));
  const start = performance.now();
  const detail = await read(w.ada);
  assert.equal(detail?.id, task.id);
  assert.equal(detail?.sourceUrl, undefined);
  assert.equal(aborted, true);
  assert.ok(performance.now() - start < 3_000, "a stalled provider cannot hold the dialog until the normal verification timeout");
});

test("only new console tabs of enabled teams get unified goals", async t => {
  const w = await workspace(t);
  delete process.env.FLAGS;
  delete process.env.WAKA_FLAG_UNIFIED_GOALS;
  const enabled = async (query = "?unifiedGoals=1") =>
    "unifiedGoals" in (await resolveMeContext(new Request("http://localhost/api/me/context" + query))).body;
  assert.equal(await enabled(), false);
  process.env.WAKA_FLAG_UNIFIED_GOALS = w.ada;
  assert.equal(await enabled(), false, "a user ID cannot turn it on");
  process.env.WAKA_FLAG_UNIFIED_GOALS = w.orgId;
  assert.equal(await enabled("?goals=1&activity=1"), false);
  assert.equal(await enabled(), true);
  w.as(w.bob);
  assert.equal(await enabled(), true);
});

test("lists and detail distinguish owner, access, credit and legacy pauses", async t => {
  const w = await workspace(t);
  const { row, actor } = await w.goal(w.ada, "Waiting");
  const reason = async (expected: GoalSummary["pausedFor"]) => {
    const [summary] = (await w.list()).body.goals;
    assert.equal(summary.createdAt, row.createdAt.toISOString());
    assert.equal(summary.pausedFor, expected);
    assert.equal((await w.read(row.id)).goal.pausedFor, expected);
  };
  await reason(null);
  await pauseGoal(w.orgId, row.id);
  await setGoalApproval(actor, "Send?");
  await reason("access");
  await w.change(row.id, { action: "resume" });
  assert.equal("pausedFor" in (await db.query.reminder.findFirst({ where: { id: row.id } }))!.board!, false);
  await w.change(row.id, { action: "pause" });
  await reason("owner");
  await db.update(tables.reminder).set({ board: row.board }).where(eq(tables.reminder.id, row.id));
  await reason("owner");
  assert.deepEqual(await w.change(row.id, { action: "complete" }), [409, "conflict"]);
  await w.change(row.id, { action: "pause" });
  await w.spend(row, 100);
  await reason("owner"); // A late charge cannot change why the owner paused.
  assert.deepEqual(await w.change(row.id, { action: "complete" }), [409, "conflict"]);
  await db.update(tables.reminder).set({ board: row.board }).where(eq(tables.reminder.id, row.id));
  await reason("credits");
  assert.equal((await w.list()).body.goals[0]?.capped, true);
  assert.deepEqual(await w.change(row.id, { action: "reopen" }), [400, "goal_cap_too_low"]);
  await w.change(row.id, { action: "cap", capCredits: 200 });
  await reason(null);
  // Team-level credits pause while under the goal's own cap omits `capped` so the UI distinguishes it from own-cap exhaustion.
  await pauseGoal(w.orgId, row.id, { reason: "credits" });
  await reason("credits");
  assert.equal((await w.list()).body.goals[0]?.capped, undefined);
  await w.change(row.id, { action: "resume" });
  await reason(null);
  await changeGoal(actor, row.id, { action: "finish", result: "Done" });
  await w.spend(row, 100);
  assert.deepEqual(await w.change(row.id, { action: "reopen" }), [400, "goal_cap_too_low"]);
});

for (const reason of ["credits", "access", "legacy"] as const) test(`a goal paused for ${reason} can be marked complete without starting work`, async t => {
  const w = await workspace(t);
  const { row } = await w.goal(w.ada, "Waiting");
  if (reason !== "access") await w.spend(row, 100);
  if (reason === "legacy") await db.update(tables.reminder).set({ status: "paused", nextRunAt: null }).where(eq(tables.reminder.id, row.id));
  else await pauseGoal(w.orgId, row.id, { reason });
  assert.equal((await w.read(row.id)).goal.pausedFor, reason === "access" ? "access" : "credits");
  assert.deepEqual(await w.change(row.id, { action: "complete" }), [200, undefined]);
  const [item] = (await w.list()).body.goals;
  const { goal } = await w.read(row.id);
  for (const summary of [item, goal]) assert.deepEqual([summary.state, summary.pausedFor, summary.nextCheckAt], ["paused", "owner", null]);
  assert.deepEqual(await w.change(row.id, { action: "complete" }), [409, "conflict"]);
  if (reason !== "access") assert.deepEqual(await w.change(row.id, { action: "reopen" }), [400, "goal_cap_too_low"]);
});

test("a new goal in the Slack thread prevents reopening the old one", async t => {
  const w = await workspace(t);
  const { row, actor } = await w.goal(w.ada, "Old", "CSALES");
  await changeGoal(actor, row.id, { action: "finish", result: "Done" });
  await startGoal({ ...actor, userId: w.bob, memberId: `m-${w.orgId}-${w.bob}` },
    { title: "New", instruction: "Review", capMicros: BigInt(100 * credit), plan: ["Check"] });
  assert.deepEqual(await w.change(row.id, { action: "reopen" }), [409, "conflict"]);
  assert.equal((await w.read(row.id)).goal.state, "done");
});

test("a member lists and reads their own goals in every state", async (t) => {
  const w = await workspace(t);
  const done = await w.goal(w.ada, "Done");
  await changeGoal(done.actor, done.row.id, { action: "finish", result: "All booked" });
  const active = await w.goal(w.ada, "Active");
  await changeGoal(active.actor, active.row.id, { action: "update", plan: [{ step: "Find people", done: true }, { step: "Book calls", done: false }], progress: "Found 40" });
  await changeGoal(active.actor, active.row.id, { action: "update", plan: [{ step: "Find people", done: true }, { step: "Book calls", done: false }], progress: "Booked 2" });
  const waiting = await w.goal(w.ada, "Waiting", "CSALES");
  await changeGoal(waiting.actor, waiting.row.id, { action: "update", plan: [{ step: "Find people", done: false }], progress: "List ready", waitingFor: "Approve the email" });
  const stopped = await w.goal(w.ada, "Stopped");
  await changeGoal(stopped.actor, stopped.row.id, { action: "stop" });
  const paused = await w.goal(w.ada, "Paused");
  await changeGoal(paused.actor, paused.row.id, { action: "pause" });

  const { body } = await w.list();
  assert.deepEqual(body.goals.map((goal) => [goal.title, goal.state]),
    [["Paused", "paused"], ["Waiting", "waiting"], ["Active", "active"], ["Stopped", "stopped"], ["Done", "done"]]);
  assert.deepEqual(body.goals.map((goal) => [Boolean(goal.nextCheckAt), Boolean(goal.endedAt)]),
    [[false, false], [true, false], [true, false], [false, true], [false, true]]);
  assert.deepEqual(w.asked, [], "every page reads the list, so it never asks Slack");
  assert.deepEqual(body.goals.map((goal) => goal.waitingFor), [null, "Approve the email", null, null, null]);
  assert.match(body.slackUrl!, /^https:\/\/slack\.com\/app_redirect\?app=AAPP/);

  const { goal } = await w.read(active.row.id);
  assert.equal(goal.doneWhen, "Ten confirmed calls");
  assert.deepEqual(goal.log!.map((entry) => entry.text), ["Booked 2", "Found 40"]);
  assert.deepEqual(goal.plan.map((step) => step.done), [true, false]);
  assert.match(goal.slackUrl!, /^https:\/\/team\.slack\.com\/archives\/DADA\/p100\./);
  assert.equal((await w.read(waiting.row.id)).goal.waitingFor, "Approve the email");
  await setGoalApproval(active.actor, "Send an email to pat@example.com?");
  await changeGoal(active.actor, active.row.id, { action: "update", plan: [{ step: "Book calls", done: false }], progress: "Drafted" });
  const card = (await w.read(active.row.id)).goal;
  assert.deepEqual([card.state, card.waitingFor], ["waiting", "Send an email to pat@example.com?"], "an open card outlives other updates");
  const own = (await w.list()).body.goals;
  assert.deepEqual(["Active", "Waiting"].map((title) => own.find((goal) => goal.title === title)).map((goal) => [goal!.waitingFor, goal!.approval]),
    [["Send an email to pat@example.com?", true], ["Approve the email", undefined]], "the list tells a card from a question");
  await setGoalApproval(active.actor, null);
  assert.equal((await w.read(active.row.id)).goal.state, "active");
  assert.equal((await w.read(done.row.id)).goal.result, "All booked");
});

test("nobody but the creator can see or change a goal", async (t) => {
  const w = await workspace(t);
  const [otherOrg, stranger] = [await makeTestOrg(), await makeTestUser()];
  t.after(async () => {
    await dropTestOrgs([otherOrg]);
    await dropTestUsers([stranger]);
  });
  await makeTestMember(otherOrg, stranger);
  const { row } = await w.goal(w.ada, "Private", "CSALES");
  const hidden = async (org?: string) => {
    assert.equal((await w.read(row.id, org)).status, 404);
    for (const body of [{ action: "pause" }, { action: "stop" }, { action: "cap", capCredits: 500 }]) assert.equal((await w.change(row.id, body, org))[0], 404);
  };
  w.as(w.bob);
  assert.deepEqual((await w.list()).body.goals, [], "an admin sees no one else's goals");
  await hidden();
  w.as(stranger);
  assert.equal((await w.list()).status, 404);
  await hidden();
  await hidden(otherOrg);
  w.as(null);
  assert.equal((await w.read(row.id)).status, 401);
  w.as(w.ada);
  assert.equal((await w.read(row.id)).status, 200);
  assert.equal((await w.read("missing")).status, 404);
  await db.delete(tables.member).where(eq(tables.member.id, `m-${w.orgId}-${w.ada}`));
  assert.equal((await w.list()).status, 404);
  await hidden();
});

test("the creator pauses, resumes, stops and changes the cap", async (t) => {
  const w = await workspace(t);
  const events = captureProductEvents(t);
  const { row } = await w.goal(w.ada, "Mine");
  const state = async () => (await w.read(row.id)).goal.state;
  const changed = async (action: string) => {
    const event = await events.next();
    assert.deepEqual([event.event, event.distinct_id, event.properties.action, event.properties.org_id, event.properties.source], ["waka_goal_changed", w.ada, action, w.orgId, "web"]);
    assert.doesNotMatch(JSON.stringify(event), new RegExp(`Mine|${row.id}`));
  };
  assert.deepEqual(await w.change(row.id, { action: "pause" }), [200, undefined]);
  await changed("pause");
  assert.equal(await state(), "paused");
  assert.deepEqual(await w.change(row.id, { action: "resume" }), [200, undefined]);
  await changed("resume");
  assert.equal(await state(), "active");

  await w.spend(row, 40);
  assert.deepEqual((await w.read(row.id)).goal.credits, { used: 40, cap: 100, checksLeft: 0 });
  assert.deepEqual(await w.change(row.id, { action: "cap", capCredits: 40 }), [400, "goal_cap_too_low"]);
  assert.deepEqual((await w.read(row.id)).goal.credits, { used: 40, cap: 100, checksLeft: 0 });
  assert.deepEqual(await w.change(row.id, { action: "cap", capCredits: 41 }), [200, undefined]);
  await changed("cap");
  assert.deepEqual((await w.read(row.id)).goal.credits, { used: 40, cap: 41, checksLeft: 0 });
  for (const body of [null, {}, { action: "finish" }, { action: "cap" }, { action: "cap", capCredits: 41.5 }, { action: "cap", capCredits: "500" }, { action: "stop", capCredits: 5 }]) {
    assert.deepEqual(await w.change(row.id, body), [400, "invalid_input"]);
  }

  // At its cap the goal is paused and cannot go on until the cap is raised, which also resumes it.
  await w.spend(row, 1);
  await w.change(row.id, { action: "pause" });
  await changed("pause");
  assert.deepEqual(await w.change(row.id, { action: "resume" }), [400, "goal_cap_too_low"]);
  assert.deepEqual(await w.change(row.id, { action: "cap", capCredits: 60 }), [200, undefined]);
  await changed("cap");
  assert.equal(await state(), "active");

  assert.deepEqual(await w.change(row.id, { action: "stop" }), [200, undefined]);
  await changed("stop");
  assert.equal(await state(), "stopped");
  assert.deepEqual(await w.change(row.id, { action: "resume" }), [409, "conflict"]);
  await events.none();
});

test("credits are left out while billing is off", async (t) => {
  const w = await workspace(t, { billing: false });
  const { row } = await w.goal(w.ada, "Free");
  await w.spend(row, 500);
  assert.equal("credits" in (await w.read(row.id)).goal, false);
  assert.deepEqual(await w.change(row.id, { action: "pause" }), [200, undefined]);
  assert.deepEqual(await w.change(row.id, { action: "resume" }), [200, undefined]);
});

test("what wakes a goal is listed without provider IDs, and goals show while Slack does not answer", async (t) => {
  const w = await workspace(t, { slackFails: true });
  const { actor, row } = await w.goal(w.ada, "Watching", "CSALES");
  const sources = await db.insert(tables.eventSource).values([
    { organizationId: w.orgId, kind: "app", name: "Gmail · ada@example.test", appTriggerId: "gmail.on_message_received", appTriggerConfig: {}, ownerMemberId: actor.memberId },
    { organizationId: w.orgId, kind: "slack_channel", name: "#deals", slackTeamId: actor.teamId, slackChannelId: "CDEALS", ownerMemberId: actor.memberId },
    { organizationId: w.orgId, kind: "webhook", name: "Orders", webhookAuthMode: "hmac_sha256", webhookSecretSealed: "sealed" },
    { organizationId: w.orgId, kind: "webhook", name: "Paused", status: "paused", webhookAuthMode: "hmac_sha256", webhookSecretSealed: "sealed" },
  ]).returning();
  await db.insert(tables.eventHandler).values(sources.map((source, i) => ({
    organizationId: w.orgId, sourceId: source.id, reminderId: row.id, title: "Watching", instruction: "Continue the goal.", createdAt: new Date(i),
    match: ([{ threadId: ["secret-thread"] }, { channel: ["CDEALS"] }, { order: ["secret-order"] }, { order: ["x"] }] as Record<string, string[]>[])[i],
  })));
  const { goal } = await w.read(row.id);
  assert.deepEqual(goal.watches, [
    { on: "email", name: "Gmail · ada@example.test" },
    { on: "message", name: "#deals" },
    { on: "event", name: "Orders" },
  ]);
  assert.doesNotMatch(JSON.stringify(goal), /secret|CDEALS/);
  assert.match(goal.slackUrl!, /app_redirect/, "the link falls back to Setall in Slack");
  assert.equal((await w.list()).body.goals.length, 1);
});

test("the menu shows Goals unless the team turned them off and has none, and only to pages that ask", async (t) => {
  const w = await workspace(t);
  const shown = async (query = "?goals=1") => (await resolveMeContext(new Request("http://localhost/api/me/context" + query))).body;
  assert.equal("goals" in await shown(""), false, "open tabs of the version before the field reject it");
  assert.equal("goals" in await shown(), true);
  delete process.env.FLAGS;
  delete process.env.WAKA_FLAG_WEB_GOALS;
  process.env.WAKA_FLAG_SLACK_GOALS = "0";
  assert.equal("goals" in await shown(), true, "goals on the web need no setting");
  process.env.WAKA_FLAG_WEB_GOALS = "0";
  delete process.env.WAKA_FLAG_SLACK_GOALS;
  assert.equal("goals" in await shown(), true, "Slack goals need no setting");
  process.env.WAKA_FLAG_SLACK_GOALS = "0";
  assert.equal("goals" in await shown(), false, "goals are turned off");
  await w.goal(w.ada, "Mine");
  await db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, w.orgId));
  assert.equal("goals" in await shown(), true, "a goal keeps the page reachable without Slack or the flag");
  assert.equal((await w.list()).body.slackUrl, null);
  w.as(w.bob);
  assert.equal("goals" in await shown(), false);
});

test("the list keeps all unfinished goals and the 100 most recently closed goals", async t => {
  const w = await workspace(t);
  const { row } = await w.goal(w.ada, "Still active");
  await db.insert(tables.reminder).values(Array.from({ length: 101 }, (_, i) => ({
    ...row, id: randomUUID(), title: "Closed " + i, nextRunAt: null, updatedAt: new Date(Date.now() - i * 1000),
    status: i % 2 ? "completed" as const : "cancelled" as const,
  })));
  const { goals } = (await w.list()).body;
  assert.equal(goals.length, 101);
  assert.equal(goals[0].id, row.id);
  assert.equal(goals.at(-1)?.title, "Closed 99");
});

test("only long URL-safe goal IDs select a private conversation under the signed-in membership", () => {
  const id = "goal-" + "a0-_".repeat(6);
  assert.deepEqual(parseWebThreadId(webConversationThreadId("a", id)), { memberId: "a", conversation: id });
  for (const invalid of [undefined, "chat", "random", id.slice(0, -1), id + ":", id + "/", id + "\n", `web:b:${id}`]) {
    assert.equal(webConversationThreadId("a", invalid), webThreadId("a"));
    if (invalid !== "chat") assert.equal(parseWebThreadId(`web:a:${invalid}`), null);
  }
});

test("without Slack, web goals have separate chats and a private default, and an open one shows the team everything and lets it change nothing", async t => {
  const w = await workspace(t);
  await db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, w.orgId));
  process.env.WAKA_FLAG_SLACK_GOALS = "0";
  process.env.WAKA_FLAG_WEB_GOALS = w.orgId;
  const menu = async () => "goals" in (await resolveMeContext(new Request("http://localhost/api/me/context?goals=1"))).body;
  assert.ok(await menu());
  assert.equal((await w.list()).body.webGoals, true);
  const memberId = `m-${w.orgId}-${w.ada}`;
  const conversation = "goal-" + randomUUID();
  const actor: GoalActor = { app: "web", organizationId: w.orgId, memberId, userId: w.ada, threadId: webConversationThreadId(memberId, conversation) };
  const input = { title: "Book calls", instruction: "Private criteria", plan: ["Find people"], capMicros: BigInt(100 * credit) };
  for (const threadId of [webThreadId(memberId), webConversationThreadId("another", conversation)]) {
    await assert.rejects(startGoal({ ...actor, threadId }, input));
  }
  const { id, chatId } = await startGoal(actor, input);
  const second = await startGoal({ ...actor, threadId: webConversationThreadId(memberId, "goal-" + randomUUID()) }, input);
  assert.notEqual(chatId, second.chatId);
  const update = { action: "update" as const, progress: "Booked one", plan: [{ step: "Find people", done: true }] };
  await changeGoal(actor, id, { ...update, waitingFor: "Private question" });
  const { goal } = await w.read(id);
  assert.deepEqual([goal.app, goal.mine, goal.conversation, goal.visibility, goal.steps], ["web", true, conversation, "personal", { done: 1, total: 1 }]);
  assert.ok(goal.waitingSince);
  await changeGoal(actor, id, { ...update, waitingFor: "Reworded" });
  await setGoalApproval(actor, "Private approval");
  assert.equal((await w.read(id)).goal.waitingSince, goal.waitingSince);
  process.env.WAKA_FLAG_WEB_GOALS = "0";
  w.as(w.bob);
  assert.equal(await menu(), false);
  assert.equal((await w.list()).body.goals.length, 0);
  assert.equal((await w.read(id)).status, 404);
  assert.equal((await w.change(id, { action: "cap", capCredits: 200 }))[0], 404);
  w.as(w.ada);
  const events = captureProductEvents(t);
  assert.equal((await w.change(id, { action: "visibility", visibility: "org" }))[0], 200);
  assert.equal((await events.next()).properties.action, "visibility");
  w.as(w.bob);
  assert.ok(await menu());
  const { body } = await w.list();
  assert.deepEqual(body.goals.map(goal => [goal.id, goal.access, goal.waitingFor]), [[id, "team", "Private approval"]]);
  const shared = (await w.read(id)).goal;
  assert.deepEqual([shared.mine, shared.access, shared.visibility, shared.state, shared.people], [false, "team", "org", "waiting", []]);
  assert.deepEqual([shared.conversation, shared.doneWhen, shared.waitingFor, shared.log?.[0].text], [actor.threadId, "Private criteria", "Private approval", "Booked one"]);
  assert.deepEqual(shared.owner, { name: "Ada", userId: w.ada });
  for (const action of ["stop", "pause", "resume", "visibility"]) {
    assert.equal((await w.change(id, action === "visibility" ? { action, visibility: "personal" } : { action }))[0], 404);
  }
  assert.equal((await w.change(id, { action: "cap", capCredits: 200 }))[0], 200);
  assert.equal((await w.read(id)).goal.credits?.cap, 200);
  w.as(w.ada);
  await setGoalApproval(actor, null);
  await changeGoal(actor, id, update);
  assert.equal((await w.read(id)).goal.waitingSince, null);
  await changeGoal(actor, id, { action: "finish", result: "Done" });
  await assert.rejects(startGoal(actor, input), /new conversation/);
  const endedAt = (await w.read(id)).goal.endedAt;
  assert.equal((await w.change(id, { action: "visibility", visibility: "personal" }))[0], 200);
  assert.equal((await w.read(id)).goal.endedAt, endedAt);
  w.as(w.bob);
  assert.equal((await w.read(id)).status, 404);
});

test("participants get the conversation independently of team visibility and only the owner can manage it", async t => {
  const w = await workspace(t);
  const other = await makeTestOrg();
  const third = await makeTestUser(), outsider = await makeTestUser();
  t.after(async () => { await dropTestOrgs([other]); await dropTestUsers([third, outsider]); });
  await makeTestMember(w.orgId, third);
  await makeTestMember(other, outsider);
  process.env.WAKA_FLAG_SLACK_GOALS = process.env.WAKA_FLAG_WEB_GOALS = "0";
  const memberId = `m-${w.orgId}-${w.ada}`, colleague = `m-${w.orgId}-${w.bob}`;
  await db.update(tables.user).set({ name: "Ada" }).where(eq(tables.user.id, w.ada));
  await db.update(tables.user).set({ email: "bob@example.test", name: "Bob", locale: "de" }).where(eq(tables.user.id, w.bob));
  const conversation = "goal-" + randomUUID();
  const actor = { app: "web" as const, organizationId: w.orgId, memberId, userId: w.ada, threadId: webConversationThreadId(memberId, conversation) };
  const input = { title: "Book calls", instruction: "Call clients", capMicros: BigInt(100 * credit), plan: ["Call"] };
  const { id } = await startGoal(actor, input);
  const slack = await w.goal(w.ada, "Slack");
  const people = (memberIds: string[]) => ({ action: "people", memberIds });
  assert.equal((await w.change(slack.row.id, people([colleague])))[0], 400);
  for (const ids of [[memberId], [colleague, colleague], [colleague, `m-${other}-${outsider}`], Array(21).fill(colleague)]) {
    assert.equal((await w.change(id, people(ids)))[0], 400);
  }
  assert.deepEqual((await w.read(id)).goal.people, []);
  const sent: { subject: string; text: string; to: string[] }[] = [];
  Object.assign(process.env, { RESEND_API_KEY: "fixture", RESEND_EMAIL_DOMAIN: "example.test", BETTER_AUTH_URL: "https://waka.example.test" });
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(String(url), "https://api.resend.com/emails");
    sent.push(JSON.parse(String(init.body)));
    return Response.json({ id: randomUUID() });
  });
  const events = captureProductEvents(t);
  await Promise.all([1, 2].map(async () => assert.equal((await w.change(id, people([colleague])))[0], 200)));
  assert.equal((await events.next()).properties.action, "people");
  assert.equal((await events.next()).properties.action, "people");
  assert.deepEqual(sent.map(mail => mail.to), [["bob@example.test"]]);
  assert.equal(sent[0].subject, "Ada hat ein Ziel mit Ihnen geteilt");
  assert.ok(sent[0].text.includes(input.title) && sent[0].text.includes(goalLinkPath(w.orgId, id)));
  const own = (await w.read(id)).goal;
  assert.equal(own.access, "owner");
  assert.deepEqual(own.people, [{ memberId: colleague, name: "Bob" }]);
  w.as(w.bob);
  assert.equal(own.conversation, conversation);
  assert.deepEqual((await w.read(id)).goal, { ...own, mine: false, access: "participant", conversation: actor.threadId });
  assert.equal((await w.list()).body.goals[0].access, "participant");
  assert.ok("goals" in (await resolveMeContext(new Request("http://localhost/api/me/context?goals=1"))).body);
  for (const change of [people([]), { action: "pause" }, { action: "cap", capCredits: 300 }, { action: "visibility", visibility: "org" }]) {
    assert.equal((await w.change(id, change))[0], 404);
  }
  await events.none();
  w.as(third);
  assert.equal((await w.read(id)).status, 404);
  w.as(w.ada);
  await w.change(id, { action: "visibility", visibility: "org" });
  w.as(w.bob);
  assert.equal((await w.read(id)).goal.access, "participant");
  assert.equal((await w.change(id, { action: "cap", capCredits: 300 }))[0], 200);
  assert.equal((await w.change(id, { action: "pause" }))[0], 404);
  w.as(third);
  const team = (await w.read(id)).goal;
  assert.deepEqual([team.access, team.conversation, team.people], ["team", actor.threadId, [{ memberId: colleague, name: "Bob" }]]);
  assert.equal((await w.change(id, people([`m-${w.orgId}-${third}`])))[0], 404, "nobody adds themselves");
  w.as(w.ada);
  await changeGoal(actor, id, { action: "finish", result: "Done" });
  assert.equal((await w.read(id)).goal.people?.length, 1);
  assert.equal((await w.change(id, people([])))[0], 200);
  w.as(w.bob);
  assert.equal((await w.read(id)).goal.access, "team");
  w.as(outsider);
  assert.equal((await w.read(id)).status, 404);
  w.as(w.ada);
  assert.equal((await w.change(id, people([colleague])))[0], 200);
  assert.equal(sent.length, 2);
});

/** A web goal of Ada with Bob and Cleo in it, and what the handover mail says. */
async function shared(t: TestContext) {
  const w = await workspace(t);
  const cleo = await makeTestUser();
  t.after(() => dropTestUsers([cleo]));
  await makeTestMember(w.orgId, cleo);
  await db.update(tables.user).set({ name: "Cleo" }).where(eq(tables.user.id, cleo));
  const [ada, bob, third] = [w.ada, w.bob, cleo].map(id => `m-${w.orgId}-${id}`);
  const begin = async (title = "Book calls", visibility: "org" | "personal" = "org", people = [bob, third]) => {
    const actor = { app: "web" as const, organizationId: w.orgId, memberId: ada, userId: w.ada, threadId: webConversationThreadId(ada, "goal-" + randomUUID()) };
    const row = await startGoal(actor, { title, instruction: "Ten confirmed calls", capMicros: BigInt(100 * credit), plan: ["Find people", "Book calls"], visibility });
    await setGoalPeople(actor, row.id, people);
    return { actor, row };
  };
  const mails: { subject: string; to: string[]; text: string }[] = [];
  Object.assign(process.env, { RESEND_API_KEY: "fixture", RESEND_EMAIL_DOMAIN: "example.test", BETTER_AUTH_URL: "https://waka.example.test" });
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(String(url), "https://api.resend.com/emails");
    mails.push(JSON.parse(String(init.body)));
    return Response.json({ id: randomUUID() });
  });
  const stored = (id: string) => db.query.reminder.findFirst({ where: { id } }).then(row => row!);
  const by = async (user: string, id: string, body: unknown) => { w.as(user); return w.change(id, body); };
  const seen = async (user: string, id: string) => { w.as(user); return (await w.read(id)).goal; };
  return { ...w, cleo, ids: { ada, bob, cleo: third }, begin, mails, stored, by, seen };
}

test("only the owner can mark an active goal complete and it reads as an owner pause", async t => {
  const w = await shared(t);
  const { row: { id } } = await w.begin("Book calls", "personal", [w.ids.bob]);
  const events = captureProductEvents(t);
  const complete = { action: "complete" };
  for (const other of [w.bob, w.cleo]) assert.deepEqual(await w.by(other, id, complete), [404, "not_found"]);
  w.as(w.ada);
  assert.deepEqual(await w.change(id, complete), [200, undefined]);
  const { goal } = await w.read(id);
  assert.deepEqual([goal.state, goal.pausedFor, goal.nextCheckAt], ["paused", "owner", null]);
  assert.deepEqual(await w.change(id, complete), [409, "conflict"]);
  const event = await events.next();
  assert.deepEqual([event.event, event.properties.action], ["waka_goal_changed", "complete"]);
  await events.none();
  assert.deepEqual(await w.change(id, { action: "reopen" }), [200, undefined]);
  assert.equal((await w.read(id)).goal.pausedFor, null);
  await w.change(id, { action: "pause" });
  assert.deepEqual(await w.change(id, complete), [409, "conflict"], "cannot relax a pause");
});

test("only the owner can reopen a completed goal over its cap with a new limit above spending", async t => {
  const w = await shared(t);
  const { actor, row } = await w.begin();
  await changeGoal(actor, row.id, { action: "finish", result: "All booked" });
  await w.spend(row, 120);
  const before = await w.stored(row.id);
  const reopen = (capCredits?: number) => ({ action: "reopen", capCredits });
  for (const cap of [undefined, 110, 120]) assert.deepEqual(await w.change(row.id, reopen(cap)), [400, "goal_cap_too_low"]);
  for (const cap of [0, 1.5, 1_000_000_001]) assert.deepEqual(await w.change(row.id, reopen(cap)), [400, "invalid_input"]);
  assert.deepEqual(await w.by(w.bob, row.id, reopen(150)), [404, "not_found"], "even a team admin cannot reopen it");
  assert.deepEqual(await w.stored(row.id), before);
  assert.deepEqual(await w.by(w.ada, row.id, reopen(150)), [200, undefined]);
  const { goal } = await w.read(row.id);
  assert.deepEqual([goal.state, goal.credits?.cap, goal.credits?.used], ["active", 150, 120]);
  assert.ok(goal.nextCheckAt);
});

test("only the owner can reopen, with the original approval, spend and next check", async t => {
  const w = await shared(t);
  const { actor, row } = await w.begin("Book calls", "personal", [w.ids.bob]);
  const { id } = row;
  const at = new Date(Math.ceil(Date.now() / 60_000) * 60_000 + 3600_000);
  await changeGoal(actor, id, { action: "check", at });
  await w.spend(row, 30);
  await changeGoal(actor, id, { action: "finish", result: "All booked", plan: [{ step: "Edited", done: true }] });
  assert.equal(await approvedGoal(actor, "web", actor.threadId, id), undefined);
  const events = captureProductEvents(t);
  const reopen = { action: "reopen" };
  for (const other of [w.bob, w.cleo]) assert.deepEqual(await w.by(other, id, reopen), [404, "not_found"]);
  w.as(w.ada);
  const results = await Promise.all([w.change(id, reopen), w.change(id, reopen)]);
  assert.deepEqual(results.sort(), [[200, undefined], [409, "conflict"]]);
  const after = (await w.read(id)).goal;
  assert.deepEqual([after.state, after.credits?.used, after.nextCheckAt, after.result, after.log?.[0].text],
    ["active", 30, at.toISOString(), null, "All booked"]);
  assert.deepEqual((await approvedGoal(actor, "web", actor.threadId, id))?.plan, ["Find people", "Book calls"]);
  const event = await events.next();
  assert.deepEqual([event.event, event.distinct_id, event.properties.org_id, event.properties.action], ["waka_goal_changed", w.ada, w.orgId, "reopen"]);
  assert.doesNotMatch(JSON.stringify(event), new RegExp(id + "|Book calls"));
  await events.none();
});

test("an offer changes nothing about the goal, and ends with a decline, a take-back, a removal, the goal or 14 days", async t => {
  const w = await shared(t), { ids } = w, { row: { id }, actor } = await w.begin();
  const offer = (memberId: string | null) => ({ action: "offer", memberId });
  const accept = { action: "accept" };
  const before = await w.stored(id);
  const offered = async (name?: string) => {
    assert.deepEqual(await w.stored(id), before, "the goal and its next check stay as they are");
    assert.deepEqual((await w.seen(w.ada, id)).offer, name ? { name } : undefined);
  };
  const events = captureProductEvents(t);
  const recorded = async (action: string) => assert.equal((await events.next()).properties.action, action);

  // Only the owner offers, and only to someone who is in the goal.
  const outside = await makeTestUser();
  t.after(() => dropTestUsers([outside]));
  await makeTestMember(w.orgId, outside);
  for (const memberId of [`m-${w.orgId}-${outside}`, ids.ada, "unknown"]) assert.deepEqual(await w.by(w.ada, id, offer(memberId)), [400, "invalid_input"]);
  assert.deepEqual(await w.by(w.bob, id, offer(ids.cleo)), [409, "conflict"], "an admin, while the owner is in the team");
  for (const change of [offer(null), accept]) for (const user of [w.ada, w.bob]) assert.deepEqual(await w.by(user, id, change), [409, "conflict"], "nothing was offered");
  await offered();

  assert.deepEqual(await w.by(w.ada, id, offer(ids.bob)), [200, undefined]);
  await recorded("offer");
  await offered("Bob");
  assert.deepEqual((await w.seen(w.bob, id)).offer, { name: "Bob" });
  assert.ok(!("offer" in await w.seen(w.cleo, id)) && !("offer" in await w.seen(outside, id)), "only for the two of them");
  assert.equal(w.mails.length, 1);
  assert.equal(w.mails[0].subject, "Ada wants to hand a goal over to you");
  assert.match(w.mails[0].to[0], /^bob-/);
  assert.ok(w.mails[0].text.includes(goalLinkPath(w.orgId, id)));
  for (const user of [w.ada, w.cleo, outside]) assert.deepEqual(await w.by(user, id, accept), [409, "conflict"]);
  for (const user of [w.cleo, outside]) assert.deepEqual(await w.by(user, id, offer(null)), [409, "conflict"]);
  await w.by(w.ada, id, { action: "visibility", visibility: "personal" });
  await recorded("visibility");
  assert.deepEqual(await w.by(outside, id, accept), [404, "not_found"]);
  await w.by(w.ada, id, { action: "visibility", visibility: "org" });
  await recorded("visibility");
  assert.equal((await w.stored(id)).nextRunAt?.getTime(), before.nextRunAt?.getTime());
  Object.assign(before, await w.stored(id));

  // Repeating an offer sends no second mail. Another one replaces it.
  await w.by(w.ada, id, offer(ids.bob));
  await recorded("offer");
  assert.equal(w.mails.length, 1);
  await w.by(w.ada, id, offer(ids.cleo));
  await recorded("offer");
  assert.equal(w.mails.length, 2);
  for (const change of [accept, offer(null)]) assert.deepEqual(await w.by(w.bob, id, change), [409, "conflict"], "the earlier person");
  await offered("Cleo");
  const [entry] = await db.query.chatStateCache.findMany({ where: { keyPrefix: "web", cacheKey: "goal-offer:" + id } });
  assert.equal(entry.value, ids.cleo);
  const days = (entry.expiresAt!.getTime() - Date.now()) / 86_400_000;
  assert.ok(days > 13.9 && days <= 14);

  assert.deepEqual(await w.by(w.cleo, id, offer(null)), [200, undefined]);
  await recorded("decline");
  await offered();
  const again = async () => { await w.by(w.ada, id, offer(ids.bob)); await recorded("offer"); await offered("Bob"); };
  await again();
  assert.deepEqual(await w.by(w.ada, id, offer(null)), [200, undefined]);
  await recorded("take_back");
  await offered();
  assert.deepEqual(await w.by(w.bob, id, accept), [409, "conflict"]);

  await again();
  await db.update(tables.chatStateCache).set({ expiresAt: new Date() }).where(eq(tables.chatStateCache.cacheKey, "goal-offer:" + id));
  await offered();
  assert.deepEqual(await w.by(w.bob, id, accept), [409, "conflict"], "after 14 days");
  await again();
  for (const memberIds of [[ids.cleo], [ids.cleo, ids.bob]]) {
    await w.by(w.ada, id, { action: "people", memberIds });
    await recorded("people");
    await offered();
  }
  assert.deepEqual(await w.by(w.bob, id, accept), [409, "conflict"], "removed, then added again");
  await again();
  await db.delete(tables.member).where(eq(tables.member.id, ids.bob));
  await offered();
  await makeTestMember(w.orgId, w.bob);
  await setGoalPeople(actor, id, [ids.bob]);
  await again();
  await w.by(w.ada, id, { action: "stop" });
  assert.deepEqual(await db.query.chatStateCache.findMany({ where: { cacheKey: "goal-offer:" + id } }), [], "the offer ends with the goal");
  for (const [user, change] of [[w.bob, accept], [w.ada, offer(ids.bob)]] as const) assert.deepEqual(await w.by(user, id, change), [409, "conflict"]);
  w.as(w.ada);
  assert.deepEqual(await w.change((await w.goal(w.ada, "Slack", "CSALES")).row.id, offer(ids.bob)), [409, "conflict"], "a Slack goal");
});

test("accepting ends the old goal and starts one goal of the new owner, with the credits that are left", async t => {
  const w = await shared(t), { ids } = w, { row, actor } = await w.begin(), { id } = row;
  const plan = [{ step: "Find people", done: true }, { step: "Book calls", done: false }];
  await changeGoal(actor, id, { action: "update", plan, progress: "Found 40" });
  await changeGoal(actor, id, { action: "update", plan, progress: "Booked 2", waitingFor: "Which day?" });
  await setGoalApproval(actor, "Send the email?");
  await w.spend(row, 60);
  const [source] = await db.insert(tables.eventSource).values({ organizationId: w.orgId, kind: "webhook", name: "Orders", webhookAuthMode: "hmac_sha256", webhookSecretSealed: "sealed" }).returning();
  await db.insert(tables.eventHandler).values({ organizationId: w.orgId, sourceId: source.id, reminderId: id, title: "Orders", instruction: "", createdByUserId: w.ada, match: { status: ["open"] } });
  await db.insert(tables.chatStateCache).values({ keyPrefix: "web", cacheKey: `goal-grants:${id}:${w.ada}:${actor.threadId}`, value: '["account"]', expiresAt: new Date(Date.now() + 60_000) });
  await w.by(w.ada, id, { action: "offer", memberId: ids.bob });
  const old = await w.stored(id);

  w.as(w.bob);
  // More credits than are left are not B's to take with the goal.
  const both = await Promise.all([1, 2].map(() => w.change(id, { action: "accept", capCredits: 500 })));
  assert.deepEqual(both.map(([status]) => status).sort(), [200, 409], "two accepts at the same moment");
  const mine = await db.query.reminder.findMany({ where: { organizationId: w.orgId, createdByUserId: w.bob }, with: { chat: true } });
  assert.equal(mine.length, 1);
  const [next] = mine, { chat } = next;
  const [entry] = next.board!.log.slice(-1);
  assert.equal(entry.text, "Ada handed this goal over to Bob.");
  assert.partialDeepStrictEqual(next, { title: row.title, instruction: row.instruction, status: "active", visibility: "personal", capMicros: BigInt(40 * credit),
    board: { plan, progress: "Booked 2", log: [...old.board!.log, entry] } });
  assert.deepEqual(Object.keys(JSON.parse(JSON.stringify(next.board))).sort(), ["log", "plan", "progress", "takenFrom", "takenOver"], "nothing that waited for Ada comes along");
  const wait = next.nextRunAt!.getTime() - Date.now();
  assert.ok(wait > 0 && wait <= 120_000);
  assert.equal(chat!.threadRootId, ids.bob);
  assert.equal(parseWebThreadId(chat!.channelId)?.memberId, ids.bob);
  assert.match(parseWebThreadId(chat!.channelId)?.conversation ?? "", /^goal-/);
  assert.deepEqual(await db.query.eventHandler.findMany({ where: { organizationId: w.orgId } }), []);
  assert.deepEqual(await db.query.chatStateCache.findMany({ where: { keyPrefix: "web", cacheKey: { like: `goal-%:${next.id}%` } } }), [], "no account is approved");

  const ended = await w.stored(id);
  assert.deepEqual({ ...ended, updatedAt: null }, { ...old, updatedAt: null, status: "cancelled", nextRunAt: null, scheduleVersion: old.scheduleVersion + 1,
    board: { ...old.board, log: [...old.board!.log, entry] } }, "as Stop does, with one more line in the log");
  for (const user of [w.ada, w.bob, w.cleo]) {
    const goal = await w.seen(user, id);
    assert.deepEqual([goal.state, goal.conversation, goal.log![0], goal.offer], ["stopped", user === w.ada ? parseWebThreadId(actor.threadId)!.conversation : actor.threadId, entry, undefined]);
    assert.equal(goal.credits!.used + 40, goal.credits!.cap);
    const summary = (await w.list()).body.goals.find(goal => goal.id === id)!;
    for (const item of [goal, summary]) {
      if (user === w.bob) assert.equal(item.replacedBy, next.id);
      else assert.equal("replacedBy" in item, false);
    }
  }
  assert.deepEqual(await w.by(w.ada, id, { action: "reopen" }), [409, "conflict"]);
  const taken = await w.seen(w.bob, next.id);
  assert.deepEqual([taken.access, taken.people, taken.log![0], taken.credits], ["owner", [], entry, { used: 0, cap: 40, checksLeft: 0 }]);
  for (const user of [w.ada, w.cleo]) {
    w.as(user);
    assert.equal((await w.read(next.id)).status, 404, "nobody else, until the new owner adds them");
  }
});

test("a goal that was taken over leads to the one before it, for those who can open that conversation", async t => {
  const w = await shared(t), { ids } = w;
  const handOver = async (id: string, from: string, to: string) => {
    await w.by(from, id, { action: "offer", memberId: `m-${w.orgId}-${to}` });
    assert.equal((await w.by(to, id, { action: "accept" }))[0], 200);
    const row = await db.query.reminder.findFirst({ where: { organizationId: w.orgId, createdByUserId: to }, with: { chat: true } });
    const actor = { app: "web" as const, organizationId: w.orgId, memberId: `m-${w.orgId}-${to}`, userId: to, threadId: row!.chat!.channelId };
    return { id: row!.id, actor };
  };
  const { row: { id: first } } = await w.begin("Book calls", "personal", [ids.bob]);
  assert.equal((await w.seen(w.bob, first)).earlier, undefined);
  const { id: second, actor } = await handOver(first, w.ada, w.bob);
  assert.equal((await w.seen(w.bob, second)).earlier, first);
  await w.by(w.bob, second, { action: "people", memberIds: [ids.ada, ids.cleo] });
  assert.equal((await w.seen(w.ada, second)).earlier, first);
  assert.equal(await w.seen(w.cleo, first), undefined);
  assert.ok(!("earlier" in await w.seen(w.cleo, second)), "Cleo was not in the first conversation");

  await goalLogGiven(second);
  await changeGoal(actor, second, { action: "update", plan: [{ step: "Book calls", done: false }], progress: "Booked 3" });
  await setGoalApproval(actor, "Send the email?");
  await w.by(w.bob, second, { action: "pause" });
  assert.equal((await w.seen(w.bob, second)).earlier, first, "whatever else is saved");

  // Each goal leads to the one right before it.
  const { id: third, actor: last } = await handOver(second, w.bob, w.cleo);
  await changeGoal(last, third, { action: "finish", result: "Ten calls" });
  assert.equal((await w.seen(w.cleo, third)).earlier, second);
  assert.ok(!("earlier" in await w.seen(w.cleo, second)));
  await w.by(w.ada, first, { action: "people", memberIds: [] });
  assert.ok(!("earlier" in await w.seen(w.bob, second)), "Bob can no longer open it");
  await w.by(w.ada, first, { action: "visibility", visibility: "org" });
  assert.equal((await w.seen(w.bob, second)).earlier, first, "the whole team can");
});

test("without credits left, taking over needs a new cap and changes nothing before it has one", async t => {
  const w = await shared(t), { row } = await w.begin();
  await w.spend(row, 103);
  await w.by(w.ada, row.id, { action: "offer", memberId: w.ids.bob });
  const before = await w.stored(row.id);
  for (const accept of [{ action: "accept" }, { action: "accept" }]) assert.deepEqual(await w.by(w.bob, row.id, accept), [400, "goal_cap_too_low"]);
  for (const capCredits of [0, -5, 1.5]) assert.deepEqual(await w.by(w.bob, row.id, { action: "accept", capCredits }), [400, "invalid_input"]);
  assert.deepEqual(await w.stored(row.id), before);
  assert.deepEqual((await w.seen(w.bob, row.id)).offer, { name: "Bob" });
  assert.equal((await w.list()).body.goals.length, 1);
  const events = captureProductEvents(t);
  const response = await change(new Request("http://localhost", { method: "PATCH", body: JSON.stringify({ action: "accept", capCredits: 50 }) }),
    { params: Promise.resolve({ orgId: w.orgId, goalId: row.id }) });
  const { goalId } = await response.json() as { goalId: string };
  assert.equal((await events.next()).properties.action, "accept");
  assert.deepEqual((await w.seen(w.bob, goalId)).credits, { used: 0, cap: 50, checksLeft: 0 });
  assert.equal((await w.stored(row.id)).status, "cancelled");
});

test("an admin reads and takes over the unfinished web goal of someone who left the team, and only until they are back", async t => {
  const w = await shared(t), { ids } = w, plan = [{ step: "Find people", done: true }, { step: "Book calls", done: false }];
  const [dan, eve] = await Promise.all([makeTestUser(), makeTestUser()]), elsewhere = await makeTestOrg();
  t.after(async () => { await dropTestOrgs([elsewhere]); await dropTestUsers([dan, eve]); });
  await db.update(tables.user).set({ name: "Dan" }).where(eq(tables.user.id, dan));
  // What Cleo and Ada are in another team never counts in this one.
  await db.insert(tables.member).values([[w.orgId, dan], [elsewhere, eve], [elsewhere, w.cleo], [elsewhere, w.ada]].map(([organizationId, userId]) => ({ id: `m-${organizationId}-${userId}`, organizationId, userId, role: "admin" })));
  const { row: { id }, actor } = await w.begin("Hire a cook", "personal", []);
  await changeGoal(actor, id, { action: "update", plan, progress: "Booked 2", waitingFor: "Which day?" });
  await w.spend({ id, chatId: (await w.stored(id)).chatId }, 60);
  const [source] = await db.insert(tables.eventSource).values({ organizationId: w.orgId, kind: "webhook", name: "Orders", webhookAuthMode: "hmac_sha256", webhookSecretSealed: "sealed" }).returning();
  await db.insert(tables.eventHandler).values({ organizationId: w.orgId, sourceId: source.id, reminderId: id, title: "Orders", instruction: "", createdByUserId: w.ada, match: { status: ["open"] } });
  await db.insert(tables.chatStateCache).values({ keyPrefix: "web", cacheKey: `goal-grants:${id}:${w.ada}:${actor.threadId}`, value: '["account"]', expiresAt: new Date(Date.now() + 60_000) });
  const ended = await w.begin("Rent a van", "personal", []), slack = await w.goal(w.ada, "Secret raise");
  await changeGoal(ended.actor, ended.row.id, { action: "finish", result: "Secret result" });
  const before = await w.stored(id), accept = { action: "accept" };
  const team = async () => { w.as(w.bob); return (await w.scope<TeamGoals>("team")).body; };
  const hidden = async (user: string, goal = id) => {
    w.as(user);
    assert.equal((await w.read(goal)).status, 404);
    assert.deepEqual(await w.change(goal, accept), [404, "not_found"]);
    assert.ok((await w.list()).body.goals.every(item => item.id !== goal));
  };

  for (const user of [w.bob, w.cleo]) await hidden(user);
  assert.partialDeepStrictEqual(await team(), { goals: [], private: [{ name: "Ada", open: 2 }] }, "only a number, while the owner is in the team");
  const leave = () => db.delete(tables.member).where(and(eq(tables.member.organizationId, w.orgId), eq(tables.member.userId, w.ada)));
  const rejoin = () => db.insert(tables.member).values({ id: randomUUID(), organizationId: w.orgId, userId: w.ada, role: "member" });
  await leave();
  await hidden(w.cleo);
  w.as(eve);
  assert.equal((await w.read(id)).status, 404, "an admin of another team");
  assert.deepEqual(await changeGoalForMember({ organizationId: elsewhere, userId: eve, role: "admin" }, id, accept), { ok: false, error: "not_found" });
  for (const goal of [ended.row.id, slack.row.id]) await hidden(w.bob, goal);

  const listed = await team();
  assert.deepEqual(listed.goals.map(({ title, state, owner, takeOver, creditsUsed }) => [title, state, owner.name, takeOver, creditsUsed]), [["Hire a cook", "paused", "Ada", "left", 60]]);
  assert.partialDeepStrictEqual(listed.private, [{ name: "Ada", open: 1 }], "the Slack goal stays a number");
  const seen = await w.seen(w.bob, id);
  assert.partialDeepStrictEqual(seen, { mine: false, takeOver: "left", doneWhen: "Ten confirmed calls", progress: "Booked 2", plan, people: [], conversation: actor.threadId, credits: { used: 60, cap: 100 } });
  assert.equal(seen.log!.length, 1);
  for (const change of [{ action: "pause" }, { action: "resume" }, { action: "stop" }, { action: "cap", capCredits: 500 }, { action: "visibility", visibility: "org" },
    { action: "people", memberIds: [ids.bob] }, { action: "offer", memberId: ids.cleo }, { action: "offer", memberId: null }]) {
    assert.ok([404, 409].includes((await w.by(w.bob, id, change))[0] as number), change.action);
  }
  await rejoin();
  await hidden(w.bob);
  await leave();
  await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, ids.bob));
  await hidden(w.bob);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, ids.bob));
  assert.deepEqual(await w.stored(id), before, "whoever reads it changes nothing");

  const events = captureProductEvents(t);
  const both = await Promise.all([w.bob, dan].map(userId => changeGoalForMember({ organizationId: w.orgId, userId, role: "admin" }, id, accept)));
  assert.deepEqual(both.map(result => result.ok).sort(), [false, true], "two admins at the same moment");
  assert.equal((await events.next()).properties.action, "take_over");
  const [first, second, name] = both[0].ok ? [w.bob, dan, "Bob"] : [dan, w.bob, "Dan"];
  const goals = await db.query.reminder.findMany({ where: { organizationId: w.orgId, createdByUserId: { in: [w.bob, dan] } }, with: { chat: true } });
  assert.equal(goals.length, 1);
  const [next] = goals, entry = next.board!.log.at(-1)!;
  assert.equal(entry.text, `${name} took this goal over after Ada left the team.`);
  assert.partialDeepStrictEqual(next, { title: "Hire a cook", instruction: "Ten confirmed calls", createdByUserId: first, status: "active", visibility: "personal", capMicros: BigInt(40 * credit),
    board: { plan, progress: "Booked 2", log: [...before.board!.log, entry] } });
  assert.deepEqual(Object.keys(JSON.parse(JSON.stringify(next.board))).sort(), ["log", "plan", "progress", "takenFrom", "takenOver"], "nothing that waited for Ada comes along");
  assert.equal(next.chat!.threadRootId, `m-${w.orgId}-${first}`);
  assert.deepEqual(await db.query.eventHandler.findMany({ where: { organizationId: w.orgId } }), []);
  assert.deepEqual(await db.query.chatStateCache.findMany({ where: { keyPrefix: "web", cacheKey: { like: `goal-%:${next.id}%` } } }), [], "no account is approved");

  assert.partialDeepStrictEqual(await w.seen(first, id), { state: "stopped", access: "participant", conversation: actor.threadId });
  assert.equal((await w.seen(first, next.id)).earlier, id);
  assert.ok(!("takeOver" in await w.seen(first, id)));
  w.as(second);
  for (const goal of [id, next.id]) assert.equal((await w.read(goal)).status, 404, "the goal has ended, and the new one is personal");
  await rejoin();
  assert.equal((await w.seen(first, id)).conversation, actor.threadId, "also after the old owner is back");
});

test("someone who left the team and came back finds their unfinished web goal paused and goes on with it", async t => {
  const w = await shared(t), { row: { id }, actor } = await w.begin("Hire a cook", "personal", []);
  await w.spend({ id, chatId: (await w.stored(id)).chatId }, 60);
  const ended = await w.begin("Rent a van", "personal", []), before = await w.stored(id), accept = { action: "accept" };
  await changeGoal(ended.actor, ended.row.id, { action: "finish", result: "Rented" });
  await db.delete(tables.member).where(and(eq(tables.member.organizationId, w.orgId), eq(tables.member.userId, w.ada)));
  w.as(w.ada);
  assert.ok((await w.read(id)).status !== 200, "not while they are out of the team");
  const memberId = randomUUID();
  await db.insert(tables.member).values({ id: memberId, organizationId: w.orgId, userId: w.ada, role: "member" });

  assert.partialDeepStrictEqual(await w.seen(w.ada, id), { mine: false, takeOver: "returned", state: "paused", conversation: actor.threadId, people: [] });
  assert.deepEqual((await w.list()).body.goals.map(goal => [goal.title, goal.takeOver]), [["Hire a cook", "returned"]], "a finished one stays closed");
  for (const user of [w.bob, w.cleo]) assert.deepEqual(await w.by(user, id, accept), [404, "not_found"], "an admin's right ended");
  for (const change of [{ action: "resume" }, { action: "stop" }, { action: "people", memberIds: [w.ids.bob] }]) {
    assert.ok([404, 409].includes((await w.by(w.ada, id, change))[0] as number), change.action);
  }
  assert.deepEqual(await w.stored(id), before);

  assert.equal((await w.by(w.ada, id, accept))[0], 200);
  const next = (await db.query.reminder.findMany({ where: { organizationId: w.orgId, status: "active" }, with: { chat: true } }))[0]!;
  assert.partialDeepStrictEqual(next, { title: "Hire a cook", createdByUserId: w.ada, capMicros: BigInt(40 * credit), chat: { threadRootId: memberId } });
  assert.equal(next.board!.log.at(-1)!.text, "Ada came back to the team and continued this goal.");
  assert.partialDeepStrictEqual(await w.seen(w.ada, id), { state: "stopped", conversation: actor.threadId });
  assert.partialDeepStrictEqual(await w.seen(w.ada, next.id), { mine: true, state: "active", earlier: id });
  assert.deepEqual(await w.by(w.ada, id, accept), [409, "conflict"], "once");
});

test("an admin finds every goal that waits longer than a day, and private ones only as numbers next to a name", async t => {
  const w = await workspace(t);
  const carla = await makeTestUser();
  t.after(() => dropTestUsers([carla]));
  await makeTestMember(w.orgId, carla);
  await db.update(tables.user).set({ name: "Carla" }).where(eq(tables.user.id, carla));
  w.rooms.COPEN = {};
  w.rooms.CLOSED = { kind: "private", members: ["UADA"] };
  w.rooms.GROUP = { kind: "group", members: ["UADA", "UBOB"] };
  const web = async (userId: string, title: string, visibility: "org" | "personal") => {
    const memberId = `m-${w.orgId}-${userId}`;
    const actor: GoalActor = { app: "web", organizationId: w.orgId, memberId, userId, threadId: webConversationThreadId(memberId, "goal-" + randomUUID()) };
    const row = await startGoal(actor, { title, instruction: "Secret criteria", plan: ["Secret step"], capMicros: BigInt(100 * credit) });
    if (visibility === "org") await db.update(tables.reminder).set({ visibility }).where(eq(tables.reminder.id, row.id));
    return { actor, row };
  };
  const checks = (row: { id: string }, hours: number) => db.update(tables.reminder).set({ nextRunAt: new Date(ago(-hours)) }).where(eq(tables.reminder.id, row.id));

  // Started in another order than the one they are listed in, whichever way it is read.
  const long = await w.goal(w.ada, "Waits 30 hours", "COPEN");
  await checks((await w.goal(w.ada, "Checked soon", "COPEN")).row, 2);
  const paused = await w.goal(w.bob, "Paused", "DBOB");
  await changeGoal(paused.actor, paused.row.id, { action: "pause" });
  const longest = await web(carla, "Waits 3 days", "org");
  const ended = await w.goal(w.ada, "Ended", "COPEN");
  await changeGoal(ended.actor, ended.row.id, { action: "finish", result: "All booked" });
  await checks((await w.goal(w.ada, "Checked later", "COPEN")).row, 48);
  const short = await w.goal(w.ada, "Waits 2 hours", "COPEN");
  await w.wait(short, 2, "Secret question");
  await w.wait(long, 30, "Secret question");
  await w.wait(longest, 72, "Open question");
  await w.spend(long.row, 12);

  const dm = await w.goal(w.ada, "Secret raise");
  const closed = await w.goal(w.ada, "Secret hire", "CLOSED");
  const group = await w.goal(w.ada, "Secret trip", "GROUP");
  const gone = await w.goal(w.ada, "Secret and done");
  await w.wait(dm, 25, "Secret question");
  await setGoalApproval(dm.actor, "Secret approval");
  await w.wait(closed, 23, "Secret question");
  await changeGoal(group.actor, group.row.id, { action: "update", plan: [{ step: "Secret step", done: true }], progress: "Secret progress" });
  await changeGoal(gone.actor, gone.row.id, { action: "finish", result: "Secret result" });
  await w.spend(dm.row, 7);
  await w.spend(closed.row, 5);
  await web(carla, "Secret move", "personal");

  w.as(w.bob);
  const queries = t.mock.method(db, "execute");
  const { status, text, body } = await w.scope<TeamGoals>("team");
  assert.equal(status, 200);
  assert.deepEqual(body.goals.map(goal => [goal.title, goal.state, goal.owner.name, goal.creditsUsed]), [
    ["Waits 3 days", "waiting", "Carla", 0], ["Waits 30 hours", "waiting", "Ada", 12], ["Waits 2 hours", "waiting", "Ada", 0],
    ["Checked soon", "active", "Ada", 0], ["Checked later", "active", "Ada", 0], ["Paused", "paused", "Bob", 0], ["Ended", "done", "Ada", 0],
  ]);
  assert.deepEqual(body.goals.map(goal => !!goal.waitingSince), [true, true, true, false, false, false, false]);
  assert.equal(body.goals[0].waitingFor, "Open question");
  assert.deepEqual(body.private, [
    { name: "Ada", open: 3, creditsUsed: 12, waitingLong: 1 },
    { name: "Carla", open: 1, creditsUsed: 0, waitingLong: 0 },
  ]);
  assert.doesNotMatch(text, /Secret/, "neither a title, question, step, progress nor result of a private goal, nor what one in a Slack channel asks");
  assert.equal(queries.mock.callCount(), 1, "one query for the credits of all goals");
  assert.deepEqual(w.asked.filter(call => call.startsWith("conversations.info")).sort(), ["COPEN", "CLOSED", "GROUP"].map(id => "conversations.info " + id).sort(), "each channel once, a direct message never");
  for (const { row } of [dm, closed, group]) assert.equal((await w.read(row.id)).status, 404);

  w.rooms.CLOSED.members!.push("UBOB");
  const inside = (await w.scope<TeamGoals>("team")).body;
  assert.ok(inside.goals.some(goal => goal.title === "Secret hire"));
  assert.deepEqual(inside.private[0], { name: "Ada", open: 2, creditsUsed: 7, waitingLong: 1 });
  process.env.WAKA_BILLING = "";
  assert.doesNotMatch((await w.scope("team")).text, /credits/);
});

test("the team view keeps the 100 goals that ended last and all others", async t => {
  const w = await workspace(t);
  const { row } = await w.goal(w.bob, "Still active", "DBOB");
  await db.insert(tables.reminder).values(Array.from({ length: 101 }, (_, i) => ({
    ...row, id: randomUUID(), title: "Closed " + i, nextRunAt: null, updatedAt: new Date(Date.now() - i * 1000), status: i % 2 ? "completed" as const : "cancelled" as const,
  })));
  w.as(w.bob);
  const { goals } = (await w.scope<TeamGoals>("team")).body;
  assert.deepEqual([goals.length, goals[0].title, goals[1].title, goals.at(-1)?.title], [101, "Still active", "Closed 0", "Closed 99"]);
});

test("a member sees the goals of a Slack channel while they can open it", async t => {
  const w = await workspace(t);
  Object.assign(w.rooms, {
    COPEN: {}, CTEAM: { kind: "private", members: ["UADA"] }, COTHER: { kind: "private", members: ["UBOB"] }, GROUP: { kind: "group", members: ["UADA"] },
    CPARTNER: { external: true }, CDEAL: { external: true, kind: "private", members: ["UADA"] }, CLIENT: { external: true, kind: "private" },
    CGONE: { kind: "unreadable", members: ["UADA"] },
  } satisfies Record<string, Room>);
  const rows = new Map<string, string>();
  for (const channel of ["DBOB", ...Object.keys(w.rooms)]) rows.set(channel, (await w.goal(w.bob, channel, channel)).row.id);
  await w.goal(w.ada, "Mine", "COPEN");
  const titles = async () => (await w.scope("channels")).body.goals.map(goal => goal.title).sort();

  assert.equal((await w.list()).body.goals.length, 1);
  assert.equal(w.asked.length, 0, "the list that every page reads never asks Slack");
  assert.deepEqual(await titles(), ["CDEAL", "COPEN", "CPARTNER", "CTEAM"]);
  assert.equal(new Set(w.asked).size, w.asked.length, "each question once");
  assert.ok(!w.asked.some(call => call.endsWith("DBOB")));

  const id = rows.get("CTEAM")!;
  const { goal } = await w.read(id);
  assert.deepEqual(Object.keys(goal).sort(), ["access", "app", "createdAt", "credits", "endedAt", "id", "mine", "nextCheckAt", "owner", "pausedFor", "plan", "progress", "result", "slackUrl", "state", "steps", "title", "visibility", "waitingSince"]);
  assert.deepEqual([goal.mine, goal.access, goal.owner], [false, "team", { name: "Bob", userId: w.bob }]);
  assert.match(goal.slackUrl!, /^https:\/\/team\.slack\.com\/archives\/CTEAM\/p100\./);
  for (const body of [{ action: "pause" }, { action: "stop" }, { action: "cap", capCredits: 500 }, { action: "visibility", visibility: "personal" }, { action: "people", memberIds: [] }]) {
    assert.notEqual((await w.change(id, body))[0], 200);
  }
  for (const channel of ["DBOB", "CGONE", "COTHER", "GROUP", "CLIENT"]) assert.equal((await w.read(rows.get(channel)!)).status, 404, channel);

  const refused = await w.scope<{ error: string }>("team");
  assert.deepEqual([refused.status, refused.body], [403, { error: "forbidden_role" }]);

  w.rooms.CTEAM.members = [];
  assert.deepEqual(await titles(), ["CDEAL", "COPEN", "CPARTNER"]);
  assert.equal((await w.read(id)).status, 404);
});

test("a member without a full Slack account sees no goal of a channel, public or not", async t => {
  const w = await workspace(t);
  Object.assign(w.rooms, { COPEN: {}, CTEAM: { kind: "private", members: ["UBOB"] } } satisfies Record<string, Room>);
  const { row } = await w.goal(w.ada, "Public channel", "COPEN");
  await w.goal(w.ada, "Private channel", "CTEAM");
  w.as(w.bob);
  const seen = async () => [(await w.scope("channels")).body.goals.length, (await w.scope<TeamGoals>("team")).body.goals.length, (await w.read(row.id)).status];
  for (const account of ["none", "guest"] as const) {
    w.accounts.UBOB = account;
    assert.deepEqual(await seen(), [0, 0, 404], account);
  }
  delete w.accounts.UBOB;
  assert.deepEqual(await seen(), [2, 2, 200]);
  const infos = w.asked.filter(call => call.startsWith("conversations.info"));
  assert.equal(new Set(infos).size, infos.length, "what kind of channel it is, once a minute");
});

test("while Slack does not answer in time, the lists load and channel goals of others stay hidden", async t => {
  const w = await workspace(t);
  w.rooms.COPEN = {};
  await w.wait(await w.goal(w.ada, "Channel goal", "COPEN"), 30);
  await w.goal(w.bob, "Mine", "DBOB");
  w.as(w.bob);
  const hidden = async () => {
    assert.deepEqual((await w.list()).body.goals.map(goal => goal.title), ["Mine"]);
    assert.deepEqual((await w.scope("channels")).body, { goals: [] });
    const { status, body } = await w.scope<TeamGoals>("team");
    assert.deepEqual([status, body.goals.map(goal => goal.title), body.private], [200, ["Mine"], [{ name: "Ada", open: 1, creditsUsed: 0, waitingLong: 1 }]]);
  };
  const late = t.mock.method(AbortSignal, "timeout", () => AbortSignal.abort());
  await hidden();
  late.mock.restore();
  assert.equal((await w.scope("channels")).body.goals.length, 1);
  await db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, w.orgId));
  invalidateSlackConnections();
  await hidden();
});

test("the page estimates the checks that are left from the goal's own latest ones, and only its owner sees what the talk cost", async t => {
  const w = await shared(t), { row } = await w.begin();
  await db.update(tables.reminder).set({ capMicros: BigInt(2400 * credit) }).where(eq(tables.reminder.id, row.id));
  const credits = async (user = w.ada) => (await w.seen(user, row.id)).credits;
  assert.deepEqual(await credits(), { used: 0, cap: 2400, checksLeft: 4 });
  for (const cost of [900, 100, 200]) await w.spend(row, cost);
  // None of them has ended yet.
  assert.deepEqual(await credits(), { used: 1200, cap: 2400, checksLeft: 2 });
  const runs = await db.query.reminderOccurrence.findMany({ where: { reminderId: row.id }, orderBy: { scheduledAt: "asc" } });
  await db.insert(tables.message).values(runs.map(({ messageId }) => ({ id: randomUUID(), turnId: messageId!, organizationId: w.orgId, chatId: row.chatId!, parts: [], role: "assistant" as const, status: "done", finishedAt: new Date() })));
  assert.deepEqual(await credits(), { used: 1200, cap: 2400, checksLeft: 1 }, "use the highest completed check, even when the others are cheaper");
  await w.spend(row, 300);
  const [last] = await db.query.reminderOccurrence.findMany({ where: { reminderId: row.id }, orderBy: { scheduledAt: "desc" }, limit: 1 });
  await db.insert(tables.message).values({ id: randomUUID(), turnId: last!.messageId!, organizationId: w.orgId, chatId: row.chatId!, parts: [], role: "assistant", status: "done", finishedAt: new Date() });
  await db.update(tables.reminder).set({ capMicros: BigInt(2500 * credit) }).where(eq(tables.reminder.id, row.id));
  assert.deepEqual(await credits(), { used: 1500, cap: 2500, checksLeft: 2 }, "the oldest check has dropped out and the reference is higher than the last three");
  await db.insert(tables.message).values({ id: randomUUID(), turnId: last!.messageId!, organizationId: w.orgId, chatId: row.chatId!, parts: [], role: "assistant", status: "done", costMicrosUsd: 30 * credit });
  assert.deepEqual(await credits(), { used: 1500, cap: 2500, checksLeft: 2, talk: 30 });
  assert.deepEqual(await credits(w.bob), { used: 1500, cap: 2500, checksLeft: 2 });
});

test("the goal check estimate counts a continuation on the same check, with no change to the cap or spend", async t => {
  const w = await shared(t), { row } = await w.begin();
  const cap = (n: number) => db.update(tables.reminder).set({ capMicros: BigInt(n * credit) }).where(eq(tables.reminder.id, row.id));
  const credits = async () => (await w.seen(w.ada, row.id)).credits;
  await cap(1237);
  await w.spend(row, 322);
  const run = await db.query.reminderOccurrence.findFirst({ where: { reminderId: row.id } });
  const base = { organizationId: w.orgId, chatId: row.chatId!, parts: [], role: "assistant" as const, status: "done" as const };
  await db.insert(tables.message).values({ ...base, id: randomUUID(), turnId: run!.messageId!, finishedAt: new Date() });
  assert.deepEqual(await credits(), { used: 322, cap: 1237, checksLeft: 1 }, "915 remaining does not promise two more checks");
  await db.insert(tables.message).values({ ...base, id: randomUUID(), turnId: CHARGE_ROW_ID_PREFIX + run!.messageId!, costMicrosUsd: 329 * credit });
  assert.deepEqual(await credits(), { used: 651, cap: 1237, checksLeft: 0 });
  await cap(1302);
  assert.deepEqual(await credits(), { used: 651, cap: 1302, checksLeft: 1 });
  await cap(651);
  assert.deepEqual(await credits(), { used: 651, cap: 651 });
});

test("unified-goals exposes verified origin sources without leaking private Slack channel names, and keeps flag-off responses unchanged", async t => {
  const w = await workspace(t);
  Object.assign(w.rooms, {
    CSALES: { name: "sales" },
    CSECRET: { kind: "private", name: "secret-deals", members: ["UADA"] },
    CKICKED: { kind: "private", name: "former-private", members: [] },
  } satisfies Record<string, Room>);
  const publicGoal = (await w.goal(w.ada, "Public channel goal", "CSALES")).row;
  const secretGoal = (await w.goal(w.ada, "Private channel goal", "CSECRET")).row;
  const kickedGoal = (await w.goal(w.ada, "Removed from private", "CKICKED")).row;
  const dmGoal = (await w.goal(w.ada, "Slack DM goal", "DADA")).row;

  // Flag OFF: no `source` field on list or detail, and no `ownSources` on channels scope
  const prevFlag = process.env.WAKA_FLAG_UNIFIED_GOALS;
  delete process.env.WAKA_FLAG_UNIFIED_GOALS;
  try {
    w.as(w.ada);
    assert.equal((await w.list()).body.goals.every((g) => !("source" in g)), true);
    assert.equal("source" in (await w.read(publicGoal.id)).goal, false);
    assert.equal("ownSources" in (await w.scope("channels")).body, false);

    // Flag ON for this team:
    process.env.WAKA_FLAG_UNIFIED_GOALS = w.orgId;

    // 1. Ada (member of CSECRET, NOT member of CKICKED):
    const adaChannels = (await w.scope<{ goals: GoalSummary[]; ownSources?: Record<string, { app: "slack"; channelName?: string; slackUrl: string | null }> }>("channels")).body;
    assert.equal(adaChannels.ownSources?.[publicGoal.id]?.channelName, "sales");
    assert.match(adaChannels.ownSources?.[publicGoal.id]?.slackUrl ?? "", /\/archives\/CSALES\//);
    assert.equal(adaChannels.ownSources?.[secretGoal.id]?.channelName, "secret-deals");
    // Removed from CKICKED -> channelName MUST NOT be leaked, falls back to app-only Slack
    assert.equal(adaChannels.ownSources?.[kickedGoal.id]?.app, "slack");
    assert.equal(adaChannels.ownSources?.[kickedGoal.id]?.channelName, undefined);
    // Slack DM -> app-only Slack
    assert.equal(adaChannels.ownSources?.[dmGoal.id]?.app, "slack");
    assert.equal(adaChannels.ownSources?.[dmGoal.id]?.channelName, undefined);

    // Detail endpoint matches the same verification rules
    assert.deepEqual((await w.read(publicGoal.id)).goal.source, { app: "slack", channelName: "sales" });
    assert.deepEqual((await w.read(secretGoal.id)).goal.source, { app: "slack", channelName: "secret-deals" });
    assert.deepEqual((await w.read(kickedGoal.id)).goal.source, { app: "slack" });
    assert.deepEqual((await w.read(dmGoal.id)).goal.source, { app: "slack" });

    // 2. Bob (NOT in CSECRET): sees public CSALES with channelName "sales", NEVER sees CSECRET or its name
    w.as(w.bob);
    const bobChannels = (await w.scope<{ goals: GoalSummary[]; ownSources?: Record<string, unknown> }>("channels")).body;
    assert.deepEqual(bobChannels.goals.map((g) => g.id), [publicGoal.id]);
    assert.deepEqual(bobChannels.goals[0]?.source, { app: "slack", channelName: "sales" });
    assert.match(bobChannels.goals[0]?.slackUrl ?? "", /\/archives\/CSALES\//);
    assert.equal(JSON.stringify(bobChannels).includes("secret-deals"), false, "private channel name never leaked to non-member");
    assert.equal((await w.read(secretGoal.id)).status, 404);
  } finally {
    if (prevFlag === undefined) delete process.env.WAKA_FLAG_UNIFIED_GOALS;
    else process.env.WAKA_FLAG_UNIFIED_GOALS = prevFlag;
  }
});
