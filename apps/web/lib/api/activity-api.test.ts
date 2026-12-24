import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";
import { db, sealChannelSecret, setGoalApproval, startGoal, tables, webConversationThreadId, type GoalActor, type ScheduledTaskOutcome } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";

import { GET, PATCH } from "../../app/api/orgs/[orgId]/activity/route";
import { activityCount, type Activity } from "../activity";
import { setSessionResolverForTests } from "../auth/session-user";
import { clearWaitingApprovals, saveWaitingApproval, type WaitingApproval } from "../waiting-approvals";
import { resolveMeContext } from "./me-context";

after(() => db.$client.end());

async function workspace(t: TestContext) {
  const orgId = await makeTestOrg();
  const [ada, bob] = [await makeTestUser(), await makeTestUser()];
  await makeTestMember(orgId, ada);
  await db.insert(tables.member).values({ id: `m-${orgId}-${bob}`, organizationId: orgId, userId: bob, role: "admin" });
  t.mock.property(process, "env", { ...process.env, CHANNEL_SECRET_KEY: "activity-tests-only", WAKA_BILLING: "", TELEGRAM_BOT_TOKEN: "" });
  let user: string | null = ada;
  setSessionResolverForTests(async () => user);
  t.after(async () => {
    setSessionResolverForTests();
    await clearWaitingApprovals({ orgId });
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:activity-dismissed"));
    await dropTestOrgs([orgId]);
    await dropTestUsers([ada, bob]);
  });
  const params = { params: Promise.resolve({ orgId }) };
  async function read() {
    const res = await GET(new Request("http://localhost"), params);
    return { status: res.status, body: await res.json() as Activity };
  }
  const dismiss = async (body: unknown) => (await PATCH(new Request("http://localhost", { method: "PATCH", body: JSON.stringify(body) }), params)).status;
  const card = (over: Partial<WaitingApproval> = {}) => saveWaitingApproval({ orgId, userId: ada, sessionId: randomUUID(), interactionId: randomUUID(),
    channel: "slack", title: "Send this email?", at: new Date().toISOString(), direct: false, room: "sales", url: "https://x.slack.com/archives/C1/p1", ...over });

  /** A task whose runs are given oldest first, as minutes ago. */
  type Run = { ago: number; status?: "missed" | "skipped" | "pending"; turn?: { status: "done" | "failed" | "unknown"; error?: string; outcome?: ScheduledTaskOutcome; approvalRefused?: boolean } };
  async function task(title: string, runs: Run[], over: Partial<typeof tables.reminder.$inferInsert> = {}) {
    const [chat] = await db.insert(tables.chat).values({ organizationId: orgId, platform: "web", channelId: randomUUID(), chatType: "p2p" }).returning();
    const [row] = await db.insert(tables.reminder).values({ organizationId: orgId, createdByUserId: ada, chatId: chat.id, title, instruction: "Do it",
      kind: "once", localStart: new Date(), timeZone: "UTC", status: "active", visibility: "personal", ...over }).returning();
    const ids: string[] = [];
    for (const run of runs) {
      const at = new Date(Date.now() - run.ago * 60_000), turnId = randomUUID();
      if (run.turn) await db.insert(tables.message).values([
        { id: turnId, turnId, organizationId: orgId, chatId: chat.id, role: "user", createdAt: at, parts: [{ type: "data-scheduled-trigger", data: { title, instruction: "Do it", taskOutcome: run.turn.outcome, approvalRefused: run.turn.approvalRefused } }] },
        { id: randomUUID(), turnId, organizationId: orgId, chatId: chat.id, role: "assistant", createdAt: at, finishedAt: at, parts: [], status: run.turn.status, error: run.turn.error },
      ]);
      const [occurrence] = await db.insert(tables.reminderOccurrence).values({ reminderId: row.id, scheduledAt: at,
        status: run.status ?? "executed", executedAt: run.turn ? at : null, messageId: run.turn ? turnId : null }).returning();
      ids.push(occurrence.id);
    }
    return { id: row.id, runs: ids };
  }
  return { orgId, ada, bob, read, dismiss, card, task, as: (id: string | null) => { user = id; } };
}

const failed = { status: "failed" as const, error: "model_failed" };
const fine = { status: "done" as const, outcome: "completed" as const };

test("a member sees only their own items, and an admin gets no more", async t => {
  const w = await workspace(t);
  await w.card();
  await w.card({ userId: w.bob, title: "Bob's card" });
  await w.task("Ada's report", [{ ago: 5, turn: failed }], { visibility: "org" });
  const { status, body } = await w.read();
  assert.equal(status, 200);
  assert.deepEqual(body.approvals.map(({ title, channel, room, url }) => ({ title, channel, room, url })),
    [{ title: "Send this email?", channel: "slack", room: "sales", url: "https://x.slack.com/archives/C1/p1" }]);
  assert.deepEqual(body.runs.map(run => run.title), ["Ada's report"]);
  w.as(w.bob);
  const bobs = (await w.read()).body;
  assert.deepEqual([bobs.approvals.map(item => item.title), bobs.goals, bobs.runs], [["Bob's card"], [], []]);
  w.as(null);
  assert.equal((await w.read()).status, 401);
});

test("a run is listed while the latest one failed, was missed, was blocked or stopped for an approval", async t => {
  const w = await workspace(t);
  await w.task("Failed", [{ ago: 90, turn: fine }, { ago: 4, turn: failed }]);
  await w.task("Missed", [{ ago: 3, status: "missed" }]);
  await w.task("Blocked", [{ ago: 2, turn: { status: "done", outcome: "blocked" } }], { status: "completed" });
  await w.task("Approval", [{ ago: 1, turn: { status: "failed", error: "approval_required" } }]);
  await w.task("Refused", [{ ago: 0.5, turn: { status: "done", outcome: "partial", approvalRefused: true } }]);
  await w.task("Another way", [{ ago: 5, turn: { ...fine, approvalRefused: true } }]);
  // Works again, only partly done, stopped, too old, skipped, or a goal's wake: none of these need a look here.
  await w.task("Recovered", [{ ago: 90, turn: failed }, { ago: 5, turn: fine }]);
  await w.task("Partial", [{ ago: 5, turn: { status: "done", outcome: "partial" } }]);
  await w.task("Cancelled", [{ ago: 5, turn: failed }], { status: "cancelled" });
  await w.task("Old", [{ ago: 7 * 24 * 60 + 5, turn: failed }]);
  await w.task("Skipped", [{ ago: 90, turn: failed }, { ago: 5, status: "skipped" }]);
  const { runs } = (await w.read()).body;
  assert.deepEqual(runs.map(run => [run.title, run.status, run.taskOutcome, run.reason]), [
    ["Refused", "completed", "partial", "approval_required"], ["Approval", "failed", null, "approval_required"], ["Blocked", "completed", "blocked", null],
    ["Missed", "missed", null, null], ["Failed", "failed", null, "model_failed"],
  ]);
});

test("dismissing hides one run until it is undone, and a later failure shows again", async t => {
  const w = await workspace(t);
  const { runs: [run] } = await w.task("Weekly report", [{ ago: 5, turn: failed }]);
  assert.equal(await w.dismiss({ runId: run, dismissed: true }), 200);
  assert.equal(await w.dismiss({ runId: run, dismissed: true }), 200, "repeating changes nothing");
  assert.equal(activityCount((await w.read()).body), 0);
  assert.equal(await w.dismiss({ runId: run, dismissed: false }), 200);
  assert.equal(activityCount((await w.read()).body), 1);
  await w.dismiss({ runId: run, dismissed: true });
  const task = await db.query.reminderOccurrence.findFirst({ where: { id: run } });
  await db.insert(tables.reminderOccurrence).values({ reminderId: task!.reminderId, scheduledAt: new Date(), status: "missed" });
  assert.equal((await w.read()).body.runs[0]?.status, "missed");
  for (const body of [null, {}, { runId: run }, { runId: "", dismissed: true }, { runId: run, dismissed: true, orgId: "x" }]) assert.equal(await w.dismiss(body), 400);
  w.as(w.bob);
  assert.equal(await w.dismiss({ runId: run, dismissed: true }), 404, "not even an admin");
});

test("a web goal question is private to the owner and leaves Activity on answer", async t => {
  const w = await workspace(t);
  const memberId = `m-${w.orgId}-${w.ada}`;
  const actor: GoalActor = { app: "web", organizationId: w.orgId, userId: w.ada, memberId,
    threadId: webConversationThreadId(memberId, "goal-" + randomUUID()) };
  const row = await startGoal(actor, { title: "Orders", instruction: "Count", plan: ["Count"], visibility: "org", capMicros: BigInt(1000) });
  await setGoalApproval(actor, "How many?", "question");
  assert.deepEqual((await w.read()).body.goals, [{ app: "web", id: row.id, title: row.title, question: "How many?", direct: true, room: null }]);
  w.as(w.bob);
  assert.deepEqual((await w.read()).body.goals, []);
  w.as(w.ada);
  await setGoalApproval(actor, null, "question");
  assert.deepEqual((await w.read()).body.goals, []);
});

test("a goal's question is listed until the goal waits on a card, which the approvals list", async t => {
  const w = await workspace(t);
  const slackTeamId = "T" + randomUUID().replaceAll("-", "").toUpperCase();
  await db.insert(tables.slackConnection).values({ organizationId: w.orgId, slackTeamId, slackTeamName: "Workspace", appId: "AAPP", botUserId: "UBOT", botTokenSealed: sealChannelSecret("xoxb-test") });
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) =>
    new URL(input instanceof Request ? input.url : input).hostname === "slack.com" ? Response.json({ ok: true, channel: { id: "CBUY", name: "buying" } }) : fetch(input, init));
  const actor: GoalActor = { app: "slack", organizationId: w.orgId, userId: w.ada, memberId: `m-${w.orgId}-${w.ada}`, teamId: slackTeamId, threadId: "CBUY:100.1" };
  const goal = await startGoal(actor, { title: "Buy laptops", instruction: "Ten laptops", capMicros: BigInt(1_000_000), plan: ["Compare"] });
  assert.deepEqual((await w.read()).body.goals, []);
  await db.update(tables.reminder).set({ board: { ...goal.board!, waitingFor: "Is the budget 20,000 or 30,000?" } }).where(eq(tables.reminder.id, goal.id));
  assert.deepEqual((await w.read()).body.goals, [{ id: goal.id, title: "Buy laptops", question: "Is the budget 20,000 or 30,000?", direct: false, room: "buying" }]);
  await setGoalApproval(actor, "Send this email?");
  assert.deepEqual((await w.read()).body.goals, []);
});

test("the menu shows Activity only while the flag is on, and only to pages that ask", async t => {
  const w = await workspace(t);
  const me = async (query = "") => (await resolveMeContext(new Request("http://localhost/api/me/context" + query))).body as { activity?: true };
  assert.equal((await me("?activity=1")).activity, undefined);
  process.env.WAKA_FLAG_ACTIVITY = w.orgId;
  assert.equal((await me("?activity=1")).activity, true);
  assert.equal((await me()).activity, undefined);
});
