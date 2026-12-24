import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";
import { CHARGE_ROW_ID_PREFIX, changeGoal, db, sealChannelSecret, setGoalApproval, startGoal, tables, parseWebThreadId, webConversationThreadId, webThreadId, type GoalActor } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";

import { GET as list } from "../../app/api/orgs/[orgId]/goals/route";
import { GET as read, PATCH as change } from "../../app/api/orgs/[orgId]/goals/[goalId]/route";
import { captureProductEvents } from "../analytics/capture-fixture";
import { setSessionResolverForTests } from "../auth/session-user";
import type { GoalDetail, GoalSummary } from "../goals";
import { invalidateSlackConnections } from "../slack-connection";
import { resolveMeContext } from "./me-context";

after(() => db.$client.end());

const credit = 2_500;

/** A team with Slack, its member Ada signed in, and a second member Bob who is an admin. */
async function workspace(t: TestContext, { billing = true, slackFails = false } = {}) {
  const orgId = await makeTestOrg();
  const [ada, bob] = [await makeTestUser(), await makeTestUser()];
  await makeTestMember(orgId, ada);
  await db.insert(tables.member).values({ id: `m-${orgId}-${bob}`, organizationId: orgId, userId: bob, role: "admin" });
  t.mock.property(process, "env", {
    ...process.env, WAKA_FLAG_SLACK_GOALS: "1", CHANNEL_SECRET_KEY: "goals-api-tests-only", WAKA_BILLING: billing ? "1" : "", WAKA_CREDIT_USD: "0.0025", WAKA_CREDIT_MARKUP: "1",
  });
  const teamId = "T" + randomUUID().replaceAll("-", "").toUpperCase();
  await db.insert(tables.slackConnection).values({
    organizationId: orgId, slackTeamId: teamId, slackTeamName: "Workspace", appId: "AAPP", botUserId: "UBOT", botTokenSealed: sealChannelSecret("xoxb-test"),
  });
  invalidateSlackConnections();
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== "slack.com") return fetch(input, init);
    if (slackFails) return Response.json({ ok: false, error: "missing_scope" });
    const body = new URLSearchParams(String(init?.body)), channel = body.get("channel");
    if (url.pathname.endsWith("/conversations.info")) return Response.json({ ok: true, channel: { id: channel, name: "sales" } });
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
  async function spend(row: { id: string; chatId: string | null }, credits: number) {
    const [turn, charge] = [randomUUID(), randomUUID()];
    const base = { organizationId: orgId, chatId: row.chatId!, parts: [] };
    await db.insert(tables.message).values([
      { ...base, id: turn, turnId: turn, role: "user" },
      { ...base, id: CHARGE_ROW_ID_PREFIX + turn, turnId: CHARGE_ROW_ID_PREFIX + turn, role: "user" },
      { ...base, id: charge, turnId: CHARGE_ROW_ID_PREFIX + turn, role: "assistant", status: "done", costMicrosUsd: credits * credit },
    ]);
    await db.insert(tables.reminderOccurrence).values({ reminderId: row.id, scheduledAt: new Date(), messageId: turn });
  }
  const request = (body?: unknown) => new Request("http://localhost", body === undefined ? {} : { method: "PATCH", body: JSON.stringify(body) });
  return {
    orgId, ada, bob, goal, spend,
    as: (id: string | null) => { user = id; },
    list: async (org = orgId) => {
      const res = await list(request(), { params: Promise.resolve({ orgId: org }) });
      return { status: res.status, body: await res.json() as { goals: GoalSummary[]; webGoals: boolean; slackUrl: string | null } };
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
  assert.deepEqual([body.goals[1].direct, body.goals[1].channelName, body.goals[2].direct, body.goals[2].channelName], [false, "sales", true, null]);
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
  assert.deepEqual((await w.read(row.id)).goal.credits, { used: 40, cap: 100 });
  assert.deepEqual(await w.change(row.id, { action: "cap", capCredits: 40 }), [400, "goal_cap_too_low"]);
  assert.deepEqual((await w.read(row.id)).goal.credits, { used: 40, cap: 100 });
  assert.deepEqual(await w.change(row.id, { action: "cap", capCredits: 41 }), [200, undefined]);
  await changed("cap");
  assert.deepEqual((await w.read(row.id)).goal.credits, { used: 40, cap: 41 });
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
  assert.equal(goal.channelName, null);
  assert.match(goal.slackUrl!, /app_redirect/, "the link falls back to Waka in Slack");
  assert.equal((await w.list()).body.goals.length, 1);
});

test("the menu shows Goals with Slack connected or a goal of one's own, and only to pages that ask", async (t) => {
  const w = await workspace(t);
  const shown = async (query = "?goals=1") => (await resolveMeContext(new Request("http://localhost/api/me/context" + query))).body;
  assert.equal("goals" in await shown(""), false, "open tabs of the version before the field reject it");
  assert.equal("goals" in await shown(), true);
  process.env.WAKA_FLAG_SLACK_GOALS = "";
  assert.equal("goals" in await shown(), false, "the team does not have goals yet");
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

test("without Slack, web goals have separate chats, a private default and an exact team view", async t => {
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
  const keys = ["access", "app", "id", "title", "state", "steps", "visibility", "waitingSince", "nextCheckAt", "endedAt", "mine", "owner", "progress"];
  const { body } = await w.list();
  assert.equal(body.goals.length, 1);
  assert.deepEqual(Object.keys(body.goals[0]).sort(), keys.sort());
  const shared = (await w.read(id)).goal;
  assert.deepEqual(Object.keys(shared).sort(), [...keys, "plan", "result", "credits"].sort());
  assert.deepEqual(Object.keys(shared.owner), ["name"]);
  assert.deepEqual([shared.mine, shared.visibility, shared.state], [false, "org", "waiting"]);
  assert.doesNotMatch(JSON.stringify(shared), /Private|Reworded|goal-/);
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
  const sent: { text: string; to: string[] }[] = [];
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
  assert.match(sent[0].text, /Ada.*Ziel/);
  assert.ok(sent[0].text.includes(input.title) && sent[0].text.includes("/goals/" + id));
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
  assert.equal((await w.change(id, { action: "cap", capCredits: 300 }))[0], 404);
  w.as(third);
  const team = (await w.read(id)).goal;
  assert.equal(team.access, "team");
  assert.ok(!("people" in team) && !("conversation" in team));
  w.as(w.ada);
  await changeGoal(actor, id, { action: "finish", result: "Done" });
  assert.equal((await w.read(id)).goal.people?.length, 1);
  assert.equal((await w.change(id, people([])))[0], 200);
  w.as(w.bob);
  assert.equal((await w.read(id)).goal.access, "team");
  w.as(w.ada);
  assert.equal((await w.change(id, people([colleague])))[0], 200);
  assert.equal(sent.length, 2);
});
