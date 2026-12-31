import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";
import { activitySince, changeGoal, db, DOC_REQUEST_SENT_PREFIX, pruneActivityItems, publishDoc, sealChannelSecret, setGoalApproval, settleWaitingApproval, startGoal, tables, webConversationThreadId, type GoalActor, type ScheduledTaskOutcome } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser, MemoryBlobStore } from "@waka/db/testing";
import { and, eq, like } from "drizzle-orm";

import { teamsDestination } from "../../agent/lib/teams-scheduled";
import { GET, PATCH } from "../../app/api/orgs/[orgId]/activity/route";
import { GET as HISTORY } from "../../app/api/orgs/[orgId]/activity/history/route";
import { GET as REQUESTS } from "../../app/api/orgs/[orgId]/activity/requests/route";
import type { ActivityChange, ActivityFeed, ActivityItem, ActivityPage, ActivityRequests } from "../activity";
import { setSessionResolverForTests } from "../auth/session-user";
import { invalidateSlackConnections } from "../slack-connection";
import { clearWaitingApprovals, saveWaitingApproval, type WaitingApproval } from "../waiting-approvals";
import { claimDocRequest, decideDocRequest, recordSentDocRequest } from "./doc-access-requests";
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
    await dropTestOrgs([orgId]);
    await dropTestUsers([ada, bob]);
  });
  const params = { params: Promise.resolve({ orgId }) };
  async function read() {
    const res = await GET(new Request("http://localhost"), params);
    return { status: res.status, body: await res.json() as ActivityFeed };
  }
  const waiting = async () => (await read()).body.waiting;
  const page = async (query = "") => {
    const res = await HISTORY(new Request("http://localhost/?" + query), params);
    return { status: res.status, body: await res.json() as ActivityPage };
  };
  const history = async (query = "") => (await page(query)).body.items;
  const patch = async (body: unknown) => (await PATCH(new Request("http://localhost", { method: "PATCH", body: JSON.stringify(body) }), params)).status;
  const change = (id: string, change: ActivityChange) => patch({ id, change });
  const stored = () => db.select().from(tables.activityItem).where(eq(tables.activityItem.organizationId, orgId));
  const card = async (over: Partial<WaitingApproval> = {}) => {
    const saved: WaitingApproval = { orgId, userId: ada, sessionId: randomUUID(), interactionId: randomUUID(),
    channel: "slack", title: "Send this email?", at: new Date().toISOString(), direct: false, room: "sales", url: "https://x.slack.com/archives/C1/p1", ...over };
    await saveWaitingApproval(saved);
    return saved;
  };
  const goal = async (over: Partial<GoalActor> = {}) => {
    const memberId = `m-${orgId}-${ada}`;
    const actor = { app: "web", organizationId: orgId, userId: ada, memberId, threadId: webConversationThreadId(memberId, "goal-" + randomUUID()), ...over } as GoalActor;
    return { actor, row: await startGoal(actor, { title: "Orders", instruction: "Count", plan: ["Count"], visibility: "org", capMicros: BigInt(1000) }) };
  };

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
        { id: randomUUID(), turnId, organizationId: orgId, chatId: chat.id, role: "assistant", createdAt: at, finishedAt: run.turn.status === "unknown" ? null : at, parts: [], status: run.turn.status, error: run.turn.error },
      ]);
      const [occurrence] = await db.insert(tables.reminderOccurrence).values({ reminderId: row.id, scheduledAt: at,
        status: run.status ?? "executed", executedAt: run.turn ? at : null, messageId: run.turn ? turnId : null }).returning();
      ids.push(occurrence.id);
    }
    return { id: row.id, runs: ids };
  }
  /** Connects a workspace with these channels. */
  async function connectSlack(channels: Record<string, string>) {
    const slackTeamId = "T" + randomUUID().replaceAll("-", "").toUpperCase();
    await db.insert(tables.slackConnection).values({ organizationId: orgId, slackTeamId, slackTeamName: "Workspace", appId: "AAPP", botUserId: "UBOT", botTokenSealed: sealChannelSecret("xoxb-test") });
    const fetch = globalThis.fetch;
    t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
      if (new URL(input instanceof Request ? input.url : input).hostname !== "slack.com") return fetch(input, init);
      const id = new URLSearchParams(String(init?.body)).get("channel") ?? "";
      return Response.json(channels[id] ? { ok: true, channel: { id, name: channels[id] } } : { ok: false, error: "channel_not_found" });
    });
    return slackTeamId;
  }
  return { connectSlack, orgId, ada, bob, read, waiting, page, history, patch, change, stored, card, goal, task, as: (id: string | null) => { user = id; } };
}

const failed = { status: "failed" as const, error: "model_failed" };
const fine = { status: "done" as const, outcome: "completed" as const };

const names = (items: ActivityItem[]) => items.map(({ title, outcome }) => [title, outcome]);

test("a run that waits on a card is listed once, as its approval", async t => {
  const w = await workspace(t);
  const { runs: [run] } = await w.task("Weekly report", [{ ago: 5, turn: failed }]);
  await w.task("Another report", [{ ago: 5, turn: failed }]);
  await w.card({ run });
  assert.deepEqual((await w.waiting()).map(({ kind, title }) => [kind, title]).sort(), [["approval", "Send this email?"], ["run", "Another report"]]);
});

test("a member sees only their own items, and an admin gets no more", async t => {
  const w = await workspace(t);
  await w.card();
  const handled = await w.card({ title: "Post this?" });
  await settleWaitingApproval(handled.sessionId, handled.interactionId, "approved");
  await w.card({ userId: w.bob, title: "Bob's card" });
  await w.task("Ada's report", [{ ago: 90, turn: fine }, { ago: 5, turn: failed }], { visibility: "org" });
  const { status, body } = await w.read();
  assert.equal(status, 200);
  assert.deepEqual(body.waiting.filter(item => item.kind === "approval").map(({ title, source, room, url }) => ({ title, source, room, url })),
    [{ title: "Send this email?", source: "slack", room: "sales", url: "https://x.slack.com/archives/C1/p1" }]);
  assert.deepEqual(body.waiting.filter(item => item.kind === "run").map(run => run.title), ["Ada's report"]);
  assert.deepEqual(body.sources, ["slack", "task"]);
  const { approvals, goals, runs } = body as unknown as Record<string, unknown>;
  assert.deepEqual([approvals, goals, runs], [[], [], []], "a tab from before the history reads these");
  const mine = [...body.waiting, ...await w.history()];
  assert.deepEqual(names(mine).slice(2), [["Post this?", "approved"], ["Ada's report", "done"]]);

  w.as(w.bob);
  const bobs = (await w.read()).body;
  assert.deepEqual([bobs.waiting.map(item => item.title), bobs.sources], [["Bob's card"], ["slack"]]);
  assert.deepEqual(await w.history(), []);
  const before = await w.stored();
  for (const item of mine) for (const change of ["seen", "dismiss", "remove", "undo"] as const) assert.equal(await w.change(item.id, change), 404, "not even an admin");
  assert.deepEqual(await w.stored(), before);
  w.as(null);
  assert.deepEqual([(await w.read()).status, (await w.page()).status, await w.change(mine[0]!.id, "seen")], [401, 401, 401]);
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
  assert.deepEqual((await w.waiting()).map(({ title, run }) => [title, run!.status, run!.taskOutcome, run!.reason]), [
    ["Refused", "completed", "partial", "approval_required"], ["Approval", "failed", null, "approval_required"], ["Blocked", "completed", "blocked", null],
    ["Missed", "missed", null, null], ["Failed", "failed", null, "model_failed"],
  ]);
  // Everything else is in the history, except what never ran.
  assert.deepEqual((await w.history()).map(item => item.title).sort(), ["Another way", "Cancelled", "Failed", "Old", "Partial", "Recovered", "Recovered", "Skipped"]);
});

test("dismissing hides one run until it is undone, and a later failure shows again", async t => {
  const w = await workspace(t);
  const { runs: [run] } = await w.task("Weekly report", [{ ago: 5, turn: failed }]);
  assert.equal(await w.change(run, "dismiss"), 200);
  const first = await w.stored();
  assert.equal(await w.change(run, "dismiss"), 200, "repeating changes nothing");
  assert.deepEqual(await w.stored(), first);
  assert.deepEqual(await w.waiting(), []);
  assert.deepEqual((await w.history()).map(({ id, outcome, unread }) => ({ id, outcome, unread })), [{ id: run, outcome: "dismissed", unread: false }]);
  assert.equal(await w.change(run, "undo"), 200);
  assert.equal(await w.change(run, "undo"), 200);
  assert.deepEqual((await w.waiting()).map(({ id, unread }) => ({ id, unread })), [{ id: run, unread: true }]);
  assert.deepEqual(await w.history(), []);
  assert.deepEqual(await w.stored(), [], "nothing is left to keep");
  await w.change(run, "dismiss");
  const task = await db.query.reminderOccurrence.findFirst({ where: { id: run } });
  await db.insert(tables.reminderOccurrence).values({ reminderId: task!.reminderId, scheduledAt: new Date(), status: "missed" });
  assert.equal((await w.waiting())[0]?.run?.status, "missed");
  assert.deepEqual(names(await w.history()), [["Weekly report", "dismissed"]]);
  for (const body of [null, {}, { id: run }, { id: "", change: "dismiss" }, { id: run, change: "delete" }, { id: run, change: "dismiss", orgId: "x" }]) assert.equal(await w.patch(body), 400);
  assert.equal(await w.change(randomUUID(), "dismiss"), 404);
  w.as(w.bob);
  assert.equal(await w.change(run, "dismiss"), 404, "not even an admin");
});

test("a run in progress is in neither list", async t => {
  const w = await workspace(t);
  await w.task("At work", [{ ago: 2, turn: { status: "unknown" } }]);
  await w.task("Queued", [{ ago: 2, status: "pending" }]);
  assert.deepEqual([await w.waiting(), await w.history()], [[], []]);
});

test("a card keeps its ID and that it was seen when it is answered", async t => {
  const w = await workspace(t);
  const card = await w.card(), other = await w.card({ title: "Delete it?" });
  const [first] = (await w.waiting()).filter(item => item.title === card.title);
  assert.deepEqual([first!.unread, first!.outcome], [true, null]);
  await w.change(first!.id, "seen");
  await w.change(first!.id, "remove");
  assert.deepEqual((await w.waiting()).map(item => [item.title, item.unread]).sort(), [["Delete it?", true], ["Send this email?", false]], "an open card cannot be removed");
  await settleWaitingApproval(card.sessionId, card.interactionId, "expired");
  await settleWaitingApproval(other.sessionId, other.interactionId, "expired");
  const history = await w.history();
  assert.equal(history.find(item => item.title === card.title)!.id, first!.id);
  assert.deepEqual(history.map(item => [item.title, item.outcome, item.unread]).sort(), [["Delete it?", "expired", true], ["Send this email?", "expired", false]]);
  assert.deepEqual(await w.waiting(), []);
  // A handled card cannot be dismissed. Its buttons can expire before the request, so a later answer counts, but only one.
  await w.change(first!.id, "dismiss");
  await settleWaitingApproval(card.sessionId, card.interactionId, "withdrawn");
  assert.deepEqual((await w.history()).map(item => item.outcome), ["expired", "expired"]);
  await settleWaitingApproval(card.sessionId, card.interactionId, "approved");
  await settleWaitingApproval(card.sessionId, card.interactionId, "denied");
  assert.deepEqual(names(await w.history()), [["Send this email?", "approved"], ["Delete it?", "expired"]]);
});

test("a dismissed card comes back on undo while it waits, and shows its real end once it has one", async t => {
  const w = await workspace(t);
  const card = await w.card();
  const { id } = (await w.waiting())[0]!;
  await w.change(id, "seen");
  await w.change(id, "dismiss");
  assert.deepEqual([await w.waiting(), names(await w.history())], [[], [["Send this email?", "dismissed"]]]);
  await w.change(id, "undo");
  assert.deepEqual([(await w.waiting()).map(item => item.unread), await w.history()], [[false], []]);
  await w.change(id, "dismiss");
  await settleWaitingApproval(card.sessionId, card.interactionId, "denied");
  assert.deepEqual(names(await w.history()), [["Send this email?", "denied"]]);
  await w.change(id, "undo");
  assert.deepEqual(names(await w.history()), [["Send this email?", "denied"]]);
});

test("nothing is left of an opened card whose app was disconnected", async t => {
  const w = await workspace(t);
  const answered = await w.card({ channel: "teams" });
  await settleWaitingApproval(answered.sessionId, answered.interactionId, "approved");
  await w.card({ channel: "teams" });
  await w.card({ channel: "web" });
  for (const { id } of await w.waiting()) await w.change(id, "seen");
  await clearWaitingApprovals({ orgId: w.orgId, channel: "teams" });
  assert.deepEqual((await w.stored()).map(row => [row.channel, row.outcome]).sort(), [["teams", "approved"], ["web", null]]);
});

test("a removed item leaves the history until it is undone", async t => {
  const w = await workspace(t);
  const card = await w.card();
  await settleWaitingApproval(card.sessionId, card.interactionId, "approved");
  const { runs: [run] } = await w.task("Report", [{ ago: 5, turn: { ...fine, outcome: "partial" } }]);
  const before = await w.history();
  assert.deepEqual(before.map(item => [item.title, item.unread]), [["Send this email?", false], ["Report", true]]);
  for (const { id } of [...before, ...before]) assert.equal(await w.change(id, "remove"), 200);
  assert.deepEqual(await w.history(), []);
  assert.deepEqual((await w.read()).body.sources, []);
  for (const { id } of [...before, ...before]) assert.equal(await w.change(id, "undo"), 200);
  assert.deepEqual(await w.history(), before);
  await w.change(run, "seen");
  assert.deepEqual((await w.history()).map(item => [item.title, item.unread, item.outcome]), [["Send this email?", false, "approved"], ["Report", false, "done"]]);
});

test("an answer from someone who just left ends the card and adds no history", async t => {
  const w = await workspace(t);
  const card = await w.card();
  await db.delete(tables.member).where(and(eq(tables.member.organizationId, w.orgId), eq(tables.member.userId, w.ada)));
  await settleWaitingApproval(card.sessionId, card.interactionId, "approved");
  assert.deepEqual(await w.stored(), [], "someone who left gets no history");
  assert.equal(await db.$count(tables.chatStateCache, eq(tables.chatStateCache.cacheKey, card.sessionId + "/" + card.interactionId)), 0);
});

test("the history has cards and runs in one order, without a gap or a repeat between pages", async t => {
  const w = await workspace(t);
  const at = new Date(Date.now() - 60 * 60_000);
  // 40 runs and 40 cards. Most share one time to the millisecond.
  const { id: taskId } = await w.task("Report", []);
  await db.insert(tables.reminderOccurrence).values(Array.from({ length: 40 }, (_, i) => ({ reminderId: taskId, scheduledAt: new Date(at.getTime() - i * 1000), executedAt: i < 30 ? at : new Date(at.getTime() - i * 1000), status: "executed" as const })));
  for (let i = 0; i < 40; i++) {
    const card = await w.card(i % 4 === 1 ? { channel: "email", url: "/approvals/" + randomUUID() } : { channel: i % 2 ? "web" : "slack" });
    await settleWaitingApproval(card.sessionId, card.interactionId, "approved", i < 30 ? at : new Date(at.getTime() - i * 1000 - 500));
  }
  const walk = async (query: string) => {
    const pages: ActivityItem[][] = [];
    for (let next: string | null = ""; next !== null;) {
      const { body } = await w.page(`${query}${next && "&before=" + encodeURIComponent(next)}`) as { body: ActivityPage };
      pages.push(body.items);
      next = body.next;
    }
    return pages;
  };
  const pages = await walk(""), all = pages.flat();
  assert.deepEqual(pages.map(items => items.length), [30, 30, 20]);
  assert.equal(new Set(all.map(item => item.id)).size, 80);
  const key = (item: ActivityItem) => item.at + "_" + item.id;
  assert.deepEqual(all.map(item => item.at), all.map(item => item.at).toSorted().reverse());
  // Seeing a run moves it from one source to the other, and not in the list.
  await w.change(all.find(item => item.kind === "run")!.id, "seen");
  assert.deepEqual((await walk("")).flat().map(key), all.map(key));
  for (const [source, count] of [["task", 40], ["slack", 20], ["web", 10], ["email", 10], ["goal", 0]] as const) {
    assert.deepEqual((await walk("source=" + source)).flat().map(item => item.source), Array(count).fill(source));
  }
  for (const query of ["source=unknown", "before=yesterday", "before=2026-01-01T00:00:00.000Z"]) assert.equal((await w.page(query)).status, 400);
});

test("only recent results are new, one without anything to say never is, and nothing older than 12 months is listed", async t => {
  const w = await workspace(t);
  const day = 24 * 60;
  await w.task("Recent", [{ ago: 6 * day, turn: { ...fine, outcome: "partial" } }]);
  await w.task("Quiet", [{ ago: 5, turn: fine }]);
  await w.task("Old", [{ ago: 8 * day, turn: { ...fine, outcome: "partial" } }]);
  await w.task("Ancient", [{ ago: 370 * day, turn: fine }]);
  assert.deepEqual((await w.history()).map(item => [item.title, item.unread]), [["Quiet", false], ["Recent", true], ["Old", false]]);
});

test("a result names the channel it went to and never what it said", async t => {
  const w = await workspace(t);
  await w.connectSlack({ CROOM: "reports" });
  const sent = [{ type: "tool-post_message", toolCallId: "a", state: "output-available", input: { message: "Revenue fell by half" }, output: {} }];
  for (const [title, ago, platform, channelId, chatType] of [["Room", 5, "slack", "CROOM", "group"], ["Unknown room", 6, "slack", "CGONE", "group"], ["Private", 7, "telegram", "42", "p2p"]] as const) {
    const { runs: [run] } = await w.task(title, [{ ago, turn: fine }]);
    const { messageId } = (await db.query.reminderOccurrence.findFirst({ where: { id: run } }))!;
    const [chat] = await db.insert(tables.chat).values({ organizationId: w.orgId, platform, channelId, chatType }).returning();
    await db.update(tables.message).set({ chatId: chat!.id }).where(eq(tables.message.turnId, messageId!));
    await db.update(tables.message).set({ parts: sent }).where(and(eq(tables.message.turnId, messageId!), eq(tables.message.role, "assistant")));
  }
  const items = await w.history();
  assert.deepEqual(items.map(({ title, direct, run, unread }) => [title, run!.status, run!.sentTo, direct, unread]),
    [["Room", "delivered", "#reports", false, true], ["Unknown room", "delivered", null, false, true], ["Private", "delivered", null, true, true]]);
  assert.doesNotMatch(JSON.stringify(items), /Revenue/);
});

test("items go with the membership and with the team", async t => {
  const w = await workspace(t);
  const { runs: [run] } = await w.task("Report", [{ ago: 5, turn: fine }]);
  const settle = async (userId: string) => {
    const card = await w.card({ userId });
    await settleWaitingApproval(card.sessionId, card.interactionId, "approved");
  };
  await w.change(run, "remove");
  await settle(w.ada);
  await settle(w.bob);
  await db.delete(tables.member).where(and(eq(tables.member.organizationId, w.orgId), eq(tables.member.userId, w.ada)));
  assert.deepEqual((await w.stored()).map(row => row.userId), [w.bob]);
  await db.delete(tables.organization).where(eq(tables.organization.id, w.orgId));
  assert.deepEqual(await w.stored(), []);
});

test("the daily cleanup removes what the page no longer shows", async t => {
  const w = await workspace(t);
  const since = activitySince();
  const [recent, old] = [new Date(since.getTime() + 60_000), new Date(since.getTime() - 60_000)];
  const base = { organizationId: w.orgId, userId: w.ada, kind: "approval", title: "Send?", channel: "web" } as const;
  await db.insert(tables.activityItem).values([
    { ...base, id: randomUUID(), outcome: "approved", at: old }, { ...base, id: randomUUID(), seenAt: old },
    { ...base, id: "kept-" + w.orgId, outcome: "approved", at: recent }, { ...base, id: randomUUID(), outcome: "approved", at: old, seenAt: recent }, { ...base, id: randomUUID(), outcome: "approved", at: old, removedAt: recent },
  ]);
  const dismissed = { keyPrefix: "openwaka:activity-dismissed", value: "{}" };
  await db.insert(tables.chatStateCache).values([{ ...dismissed, cacheKey: "old-" + w.orgId, expiresAt: new Date(0) }, { ...dismissed, cacheKey: "new-" + w.orgId, expiresAt: new Date(Date.now() + 60_000) }]);
  t.after(() => db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.cacheKey, "new-" + w.orgId)));
  assert.ok(await pruneActivityItems() >= 4);
  assert.deepEqual((await w.stored()).map(row => row.id), ["kept-" + w.orgId], "opening or removing an old item does not keep it longer");
  assert.deepEqual((await db.select({ key: tables.chatStateCache.cacheKey }).from(tables.chatStateCache).where(like(tables.chatStateCache.cacheKey, "%-" + w.orgId))).map(row => row.key), ["new-" + w.orgId]);
});

test("a web goal question is private to the owner and is kept as answered", async t => {
  const w = await workspace(t);
  const { actor, row } = await w.goal();
  await setGoalApproval(actor, "How many?", "question");
  const [{ id, at, ...item }] = await w.waiting() as [ActivityItem];
  assert.ok(at);
  assert.deepEqual(item, { kind: "question", source: "goal", title: row.title, question: "How many?", direct: true, room: null, url: null, href: "/goals/" + row.id, run: null, unread: true, outcome: null });
  await w.change(id, "seen");
  w.as(w.bob);
  assert.deepEqual(await w.waiting(), []);
  assert.equal(await w.change(id, "dismiss"), 404);
  w.as(w.ada);
  await setGoalApproval(actor, null, "question");
  assert.deepEqual(await w.waiting(), []);
  assert.deepEqual((await w.history("source=goal")).map(({ id, title, question, outcome, unread }) => ({ id, title, question, outcome, unread })),
    [{ id, title: row.title, question: "How many?", outcome: "answered", unread: false }]);
  assert.deepEqual((await w.read()).body.sources, ["goal"]);
});

test("a question ends with its goal: withdrawn on stop, answered when the owner's words finish it, unknown after a check", async t => {
  const w = await workspace(t);
  for (const by of ["stop", "owner", "check"] as const) {
    const { actor, row } = await w.goal();
    await setGoalApproval(actor, by + "?", "question");
    await w.change((await w.waiting())[0].id, "seen");
    await changeGoal(by === "check" ? { ...actor, wakeId: row.id } as GoalActor : actor, row.id, by === "stop" ? { action: "stop" } : { action: "finish", result: "Done" });
  }
  assert.deepEqual((await w.history()).map(item => [item.question, item.outcome]), [["owner?", "answered"], ["stop?", "withdrawn"]]);
  assert.deepEqual(await w.waiting(), []);
  assert.equal((await w.stored()).length, 2, "nothing is left of the question whose end nobody knows");
});

test("a check that puts its question in other words answers nothing", async t => {
  const w = await workspace(t);
  const { actor, row } = await w.goal();
  const update = (waitingFor?: string, wakeId?: string) => changeGoal({ ...actor, wakeId } as GoalActor, row.id, { action: "update", plan: [{ step: "Count", done: false }], progress: "Counting", waitingFor });
  await update("Which store?");
  await update("Which of the two stores?", row.id);
  assert.deepEqual([(await w.waiting()).map(item => item.question), await w.history()], [["Which of the two stores?"], []]);
  // The owner's own turn takes it off, and a check can too, once it found the answer.
  await update("Which day?");
  await update(undefined, row.id);
  assert.deepEqual((await w.history()).map(item => [item.question, item.outcome]), [["Which day?", "answered"], ["Which of the two stores?", "answered"]]);
});

test("a goal's question is listed until the goal waits on a card, which the approvals list", async t => {
  const w = await workspace(t);
  const slackTeamId = await w.connectSlack({ CBUY: "buying" });
  const actor: GoalActor = { app: "slack", organizationId: w.orgId, userId: w.ada, memberId: `m-${w.orgId}-${w.ada}`, teamId: slackTeamId, threadId: "CBUY:100.1" };
  const goal = await startGoal(actor, { title: "Buy laptops", instruction: "Ten laptops", capMicros: BigInt(1_000_000), plan: ["Compare"] });
  assert.deepEqual(await w.waiting(), []);
  await db.update(tables.reminder).set({ board: { ...goal.board!, waitingFor: "Is the budget 20,000 or 30,000?" } }).where(eq(tables.reminder.id, goal.id));
  assert.deepEqual((await w.waiting()).map(({ href, title, question, direct, room }) => ({ href, title, question, direct, room })),
    [{ href: "/goals/" + goal.id, title: "Buy laptops", question: "Is the budget 20,000 or 30,000?", direct: false, room: "buying" }]);
  assert.deepEqual((await w.read()).body.connected, ["slack"]);
  await setGoalApproval(actor, "Send this email?");
  assert.deepEqual(await w.waiting(), []);
});

test("the menu shows Activity only while the flag is on, and only to pages that ask", async t => {
  const w = await workspace(t);
  const me = async (query = "") => (await resolveMeContext(new Request("http://localhost/api/me/context" + query))).body as { activity?: true };
  assert.equal((await me("?activity=1")).activity, undefined);
  process.env.WAKA_FLAG_ACTIVITY = w.orgId;
  assert.equal((await me("?activity=1")).activity, true);
  assert.equal((await me()).activity, undefined);
});

test("activity feed reports openRequests and the requests route enforces org membership", async t => {
  const w = await workspace(t);
  const mia = await makeTestUser();
  await makeTestMember(w.orgId, mia);
  const outsiderOrg = await makeTestOrg();
  const outsider = await makeTestUser();
  await makeTestMember(outsiderOrg, outsider);
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, DOC_REQUEST_SENT_PREFIX + mia));
    await dropTestOrgs([outsiderOrg]);
    await dropTestUsers([mia, outsider]);
  });

  const html = Buffer.from("<!doctype html><html><head><title>T</title></head><body>Doc</body></html>");
  const { doc } = await publishDoc({
    actor: { organizationId: w.orgId, userId: w.ada }, blobs: new MemoryBlobStore(), title: "Roadmap",
    source: html, bytes: html, assets: [], sourceFormat: "html", visibility: "specific",
  });
  const miaMemberId = `m-${w.orgId}-${mia}`;
  await recordSentDocRequest(mia, doc.id);
  await claimDocRequest({ docId: doc.id, memberId: miaMemberId });

  const params = { params: Promise.resolve({ orgId: w.orgId }) };
  const readRequests = async () => {
    const res = await REQUESTS(new Request("http://localhost"), params);
    return { status: res.status, body: await res.json() as ActivityRequests };
  };

  // Ada (creator) has openRequests === 1 and sees the received request.
  assert.equal((await w.read()).body.openRequests, 1);
  const adaReq = await readRequests();
  assert.equal(adaReq.status, 200);
  assert.equal(adaReq.body.received.length, 1);
  assert.equal(adaReq.body.received[0]!.state, "open");
  assert.equal(adaReq.body.received[0]!.title, "Roadmap");
  assert.deepEqual(adaReq.body.sent, []);

  // Mia (regular member requester) has openRequests === 0 and sees the neutral sent request.
  w.as(mia);
  assert.equal((await w.read()).body.openRequests, 0);
  const miaReq = await readRequests();
  assert.equal(miaReq.status, 200);
  assert.deepEqual(miaReq.body.received, []);
  assert.equal(miaReq.body.sent.length, 1);
  assert.equal(miaReq.body.sent[0]!.state, "sent");
  assert.equal(miaReq.body.sent[0]!.title, null);

  // Outsider gets 404, unauthenticated gets 401.
  w.as(outsider);
  assert.equal((await readRequests()).status, 404);
  w.as(null);
  assert.equal((await readRequests()).status, 401);

  // Once Ada decides, openRequests drops to 0 and Mia sees allowed + real title.
  w.as(w.ada);
  await decideDocRequest({ organizationId: w.orgId, userId: w.ada }, { docId: doc.id, memberId: miaMemberId }, "allow", "web");
  assert.equal((await w.read()).body.openRequests, 0);
  w.as(mia);
  const miaAfter = await readRequests();
  assert.equal(miaAfter.body.sent[0]!.state, "allowed");
  assert.equal(miaAfter.body.sent[0]!.title, "Roadmap");
});

test("unified-goals routes web goal waiting items to side chat and Slack questions to verified permalinks without leaking private channels or breaking Teams", async t => {
  const w = await workspace(t);
  await db.update(tables.user).set({ emailVerified: true }).where(eq(tables.user.id, w.ada));
  const [adaUser] = await db.select({ email: tables.user.email }).from(tables.user).where(eq(tables.user.id, w.ada));
  const slackTeamId = "T" + randomUUID().replaceAll("-", "").toUpperCase();
  await db.insert(tables.slackConnection).values({
    organizationId: w.orgId,
    slackTeamId,
    slackTeamName: "Workspace",
    appId: "AAPP",
    botUserId: "UBOT",
    botTokenSealed: sealChannelSecret("xoxb-test"),
  });
  invalidateSlackConnections();
  const origFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== "slack.com") return origFetch(input, init);
    const body = new URLSearchParams(String(init?.body));
    const op = url.pathname.split("/").at(-1);
    const channel = body.get("channel") ?? "";
    if (op === "users.lookupByEmail") {
      return Response.json({ ok: true, user: { id: "UADA", team_id: slackTeamId, is_restricted: false, profile: { email: adaUser?.email } } });
    }
    if (op === "conversations.info") {
      if (channel === "CPUB") return Response.json({ ok: true, channel: { id: "CPUB", name: "sales", is_channel: true, is_private: false, is_shared: false, is_member: true } });
      if (channel === "CPRIV") return Response.json({ ok: true, channel: { id: "CPRIV", name: "secret-deals", is_channel: true, is_private: true, is_shared: false, is_member: true } });
      return Response.json({ ok: false, error: "channel_not_found" });
    }
    if (op === "conversations.members") {
      // Ada is NOT a member of CPRIV, so private channel name and permalink must never leak.
      return Response.json({ ok: true, members: ["UBOT"] });
    }
    if (op === "chat.getPermalink") {
      return Response.json({ ok: true, permalink: `https://workspace.slack.com/archives/${channel}/p${(body.get("message_ts") ?? "").replace(".", "")}` });
    }
    return Response.json({ ok: false });
  });

  // 1. Web-initiated goal with waiting question
  const webGoal = await w.goal();
  await setGoalApproval(webGoal.actor, "Pick Saturday?", "question");

  // 2. Web-initiated goal with waiting approval card
  const webApprovalGoal = await w.goal();
  await w.card({ channel: "web", title: "Send 12 invites?", direct: true, room: null, url: "/goals/" + webApprovalGoal.row.id });

  // 3. Teams-initiated goal (has postTo with Teams destination) with waiting question + approval card
  const teamsGoal = await w.goal();
  const teamsPostTo = teamsDestination({
    teamsConnectionId: "conn-1",
    teamsTenantId: "tenant-1",
    teamsUserId: "29:user",
    teamsAadObjectId: "aad-1",
    teamsConversationType: "channel",
    teamsConversationId: "19:room@thread.v2;messageid=root",
    teamsReplyToId: "root",
  })!.channelId;
  await db.update(tables.reminder)
    .set({ board: { ...teamsGoal.row.board!, postTo: teamsPostTo, waitingFor: "Approve in Teams?", waitingSince: new Date().toISOString() } as typeof teamsGoal.row.board })
    .where(eq(tables.reminder.id, teamsGoal.row.id));
  await w.card({ channel: "web", title: "Teams approval card?", direct: false, room: null, url: "/goals/" + teamsGoal.row.id });

  // 4. Slack public channel goal (verified accessible)
  const slackPubActor: GoalActor = { app: "slack", organizationId: w.orgId, userId: w.ada, memberId: `m-${w.orgId}-${w.ada}`, teamId: slackTeamId, threadId: "CPUB:1700000001.000100" };
  const slackPubGoal = await startGoal(slackPubActor, { title: "Slack public goal", instruction: "Track", capMicros: BigInt(1000), plan: ["Step"] });
  await db.update(tables.reminder)
    .set({ board: { ...slackPubGoal.board!, waitingFor: "Confirm Slack public?", waitingSince: new Date().toISOString() } as typeof slackPubGoal.board })
    .where(eq(tables.reminder.id, slackPubGoal.id));

  // 5. Slack private channel goal where owner is no longer in channel (must not expose channel name or permalink)
  const slackPrivActor: GoalActor = { app: "slack", organizationId: w.orgId, userId: w.ada, memberId: `m-${w.orgId}-${w.ada}`, teamId: slackTeamId, threadId: "CPRIV:1700000002.000200" };
  const slackPrivGoal = await startGoal(slackPrivActor, { title: "Slack private goal", instruction: "Track", capMicros: BigInt(1000), plan: ["Step"] });
  await db.update(tables.reminder)
    .set({ board: { ...slackPrivGoal.board!, waitingFor: "Confirm Slack private?", waitingSince: new Date().toISOString() } as typeof slackPrivGoal.board })
    .where(eq(tables.reminder.id, slackPrivGoal.id));

  // With unified-goals OFF: all goal questions and web approvals stay on /goals/{id}
  const offItems = await w.waiting();
  assert.equal(offItems.find((i) => i.question === "Pick Saturday?")?.href, "/goals/" + webGoal.row.id);
  assert.equal(offItems.find((i) => i.title === "Send 12 invites?")?.href, "/goals/" + webApprovalGoal.row.id);
  assert.equal(offItems.find((i) => i.question === "Confirm Slack public?")?.href, "/goals/" + slackPubGoal.id);

  // With unified-goals ON:
  process.env.WAKA_FLAG_UNIFIED_GOALS = w.orgId;
  const onItems = await w.waiting();

  const webQ = onItems.find((i) => i.question === "Pick Saturday?");
  assert.equal(webQ?.href, `/goals?chat=${webGoal.row.id}&focus=waiting`);
  assert.equal(webQ?.url, null);

  const webCard = onItems.find((i) => i.title === "Send 12 invites?");
  assert.equal(webCard?.href, `/goals?chat=${webApprovalGoal.row.id}&focus=waiting`);
  assert.equal(webCard?.url, null);

  const teamsQ = onItems.find((i) => i.question === "Approve in Teams?");
  assert.equal(teamsQ?.href, "/goals/" + teamsGoal.row.id, "Teams goal question stays on /goals/{id}");
  const teamsCard = onItems.find((i) => i.title === "Teams approval card?");
  assert.equal(teamsCard?.href, "/goals/" + teamsGoal.row.id, "Teams goal approval stays on /goals/{id}");

  const slackPubQ = onItems.find((i) => i.question === "Confirm Slack public?");
  assert.equal(slackPubQ?.url, "https://workspace.slack.com/archives/CPUB/p1700000001000100");
  assert.equal(slackPubQ?.href, null);
  assert.equal(slackPubQ?.room, "sales");

  const slackPrivQ = onItems.find((i) => i.question === "Confirm Slack private?");
  assert.equal(slackPrivQ?.url, null, "unverified private Slack channel permalink is withheld");
  assert.equal(slackPrivQ?.room, null, "unverified private Slack channel name is withheld");
  assert.equal(slackPrivQ?.href, "/goals/" + slackPrivGoal.id, "falls back cleanly without dead end");
});
