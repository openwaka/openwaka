import { createReminder, db, DOC_REQUEST_PREFIX, DOC_REQUEST_SENT_PREFIX, ensureChat, tables, QUIET_TASK_PREFIX, webThreadId } from "@waka/db";
import type { Schedule } from "@waka/db/reminder-schedule";
import { asc, eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";

import { getReminderDetailForOrg } from "../../lib/api/reminders-api";
import { pruneQuietTasks } from "../../lib/quiet-tasks";
import { answerQuietQuestion } from "./quiet-question";
import { finishScheduledRun, recordToolUse, scheduledDeliveryParts, unfinishedRunLine } from "./scheduled-result";
import { dispatchDueReminders } from "./scheduled-run";
import { slackWorkspace } from "./slack-room-fixture";
import { runScheduledTaskSummaries, summaryTeamsForTick } from "./task-summaries";

after(() => db.$client.end());

const MINUTE = 60_000;
const EVERY_DAY: Schedule = { kind: "weekly", minuteOfDay: 9 * 60, weekdays: [1, 2, 3, 4, 5, 6, 7] };

type Post = { channel: string; text: string; blocks?: { text?: { type: string; text: string }; elements?: { action_id: string; value: string }[] }[] };
type Run = { running?: boolean; tool?: boolean; text?: string; failed?: boolean };

/** A Slack workspace whose member created a task on 1 September, and a scheduler that runs it at simulated times. */
async function setup(t: TestContext, { summaries = true, schedule = EVERY_DAY, timeZone = "UTC", target = "CROOM", from = "2026-09-01T00:00:00Z" }: {
  summaries?: boolean; schedule?: Schedule; timeZone?: string; target?: string; from?: string;
} = {}) {
  const workspace = await slackWorkspace(t);
  const { orgId: organizationId, userId, memberId } = workspace;
  const actor = { organizationId, userId, role: "admin" };
  const posts: Post[] = [];
  const slack = { emoji: new Map<string, string[]>(), down: false, refuse: false, reads: 0 };
  const { fetch } = globalThis;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const raw = String(init?.body);
    const body = raw.startsWith("{") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    if (url.pathname.endsWith("/conversations.open")) return Response.json({ ok: true, channel: { id: "DCREATOR" } });
    if (url.pathname.endsWith("/chat.postMessage")) {
      if (slack.refuse) throw new DOMException("Request timed out", "TimeoutError");
      posts.push({ ...body, blocks: typeof body.blocks === "string" ? JSON.parse(body.blocks) : body.blocks });
      return Response.json({ ok: true, channel: "DCREATOR", ts: "1.1" });
    }
    if (url.pathname.endsWith("/reactions.get")) {
      slack.reads++;
      if (slack.down) throw new DOMException("The operation timed out.", "TimeoutError");
      return Response.json({ ok: true, message: { reactions: [{ name: "eyes", users: slack.emoji.get(String(body.timestamp)) ?? ["UBOT"] }] } });
    }
    return fetch(input, init);
  });
  const web = target === "web";
  const chat = await ensureChat({
    organizationId, platform: web ? "web" : "slack", channelId: web ? webThreadId(memberId) : target, threadRootId: memberId,
    chatType: web || target.startsWith("D") ? "p2p" : "group",
  });
  const created = new Date(from);
  const task = await createReminder({
    organizationId, createdByUserId: userId, chatId: chat.id, visibility: web ? "personal" : "org", contextMode: "task", title: "Sales\n digest",
    instruction: "Summarize sales", timeZone, schedule, now: created,
  });
  await db.update(tables.reminder).set({ updatedAt: created }).where(eq(tables.reminder.id, task.id));
  /** Every run that started: its slot, the timestamp of its Slack post and the line under its result. */
  const runs: { at: string; ts: string; line: string }[] = [];
  let calls = 0;
  const fakeModel = async () => { calls++; throw new Error("healthy deliveries must not call a model"); };
  const tick = async (at: Date, run: Run = {}, summaryTeams = summaries ? new Set([organizationId]) : new Set<string>()) => {
    const now = new Date(at.getTime() + 5_000);
    if (summaryTeams.has(organizationId)) await runScheduledTaskSummaries({ now, force: true, scope: { organizationId, userId }, callModel: fakeModel });
    await dispatchDueReminders(async ({ auth }) => {
      const { scheduledSegmentId, scheduledAt } = auth.attributes as Record<string, string>;
      const segmentId = scheduledSegmentId!, slot = scheduledAt!;
      const { tool = true, text = `Sales are up: https://waka.example/p/${task.id}`, failed } = run;
      const ts = `${Date.parse(slot) / 1_000 + 30}.000100`;
      const { line } = await unfinishedRunLine(segmentId, true);
      if (run.running) {
        await db.update(tables.message).set({ status: "running", finishedAt: null }).where(eq(tables.message.id, segmentId));
        return;
      }
      if (tool) await recordToolUse(segmentId);
      await finishScheduledRun(segmentId, failed ? "model_error" : null, text && !failed ? scheduledDeliveryParts(ts, text, []) : []);
      if (!failed) runs.push({ at: slot, ts, line });
    }, now, { reminderIds: [task.id], summaryTeams });
  };
  const reload = () => db.query.reminder.findFirst({ where: { id: task.id } }).then(found => found!);
  /** Runs every slot that comes due up to this time, as a scheduler that polls every minute would. */
  const until = async (end: string | Date, run?: Run | ((slot: Date) => Run)) => {
    for (;;) {
      const { nextRunAt, status } = await reload();
      if (status !== "active" || !nextRunAt || nextRunAt > new Date(end)) return;
      await tick(nextRunAt, typeof run === "function" ? run(nextRunAt) : run);
    }
  };
  const rows = () => db.select({ at: tables.reminderOccurrence.scheduledAt, status: tables.reminderOccurrence.status }).from(tables.reminderOccurrence)
    .where(eq(tables.reminderOccurrence.reminderId, task.id)).orderBy(asc(tables.reminderOccurrence.scheduledAt));
  const question = () => db.query.chatStateCache.findFirst({ where: { keyPrefix: "openwaka:quiet-task", cacheKey: task.id } });
  const detail = async () => (await getReminderDetailForOrg(actor, task.id))!;
  return { ...workspace, modelCalls: () => calls, actor, chat, task, posts, slack, runs, tick, until, reload, rows, question, detail };
}

type Case = Awaited<ReturnType<typeof setup>>;
const slots = (item: Case, from: string) => item.runs.filter(run => run.at > from).map(run => run.at);
for (const summaries of [true, false]) {
  test(`no interaction never sends a question or skips daily slots (summaries ${summaries})`, async t => {
    const item = await setup(t, { summaries });
    await item.until("2026-09-07T09:00:00Z");
    const slot = new Date("2026-09-08T09:00:00Z");
    await Promise.all([item.tick(slot), item.tick(slot)]);
    await item.until("2026-09-23T09:00:00Z");
    assert.equal(item.runs.length, 23);
    assert.equal(item.slack.reads, 0);
    assert.equal(item.posts.length, 0);
    assert.equal(item.modelCalls(), 0);
    assert.equal(await item.question(), undefined);
    assert.equal((await item.detail()).weeklyFrom, null);
    assert.ok(item.runs.every(run => run.line === ""));
  });

  test(`legacy unanswered questions have no effect on delivery or the next run (summaries ${summaries})`, async t => {
    const item = await setup(t, { summaries });
    await item.until("2026-09-07T09:00:00Z");
    await legacyQuestion(item.task.id);
    await item.until("2026-09-22T09:00:00Z");
    assert.equal(item.posts.length, 0);
    assert.equal(item.slack.reads, 0);
    assert.equal(item.modelCalls(), 0);
    assert.equal(item.runs.length, 22);
    assert.equal(slots(item, "2026-09-15T10").length, 7);
    assert.ok(item.runs.every(run => run.line === ""));
    const detail = await item.detail();
    assert.equal(detail.weeklyFrom, null);
    assert.equal(detail.nextRunAt, "2026-09-23T09:00:00.000Z");
    assert.equal((await item.reload()).status, "active");
  });
}

async function legacyQuestion(id: string) {
  await db.insert(tables.chatStateCache).values({ keyPrefix: QUIET_TASK_PREFIX, cacheKey: id, value: "2026-09-08T09:00:05.000Z" });
}

test("an explicitly weekly schedule stays weekly without interaction", async t => {
  const item = await setup(t, { schedule: { ...EVERY_DAY, weekdays: [3] } });
  await legacyQuestion(item.task.id);
  await item.until("2026-09-30T09:00:00Z");
  assert.deepEqual(item.runs.map(run => run.at.slice(8, 10)), ["02", "09", "16", "23", "30"]);
  assert.equal(item.posts.length, 0);
});

for (const failure of [false, true]) {
  test(`weekly summaries are on by default ${failure ? "when flag evaluation fails" : "without a flag"}`, async t => {
    const item = await setup(t);
    delete process.env.WAKA_FLAG_TASK_SUMMARIES;
    delete process.env.FLAGS;
    await item.until("2026-09-07T09:00:00Z");
    const teams = await summaryTeamsForTick(failure ? async id => {
      if (id === item.orgId) throw new Error("flag unavailable");
      return false;
    } : undefined);
    assert.ok(teams.has(item.orgId));
    await item.tick(new Date("2026-09-08T09:00:00Z"), {}, new Set(teams));
    assert.equal(item.posts.length, 0);
    assert.equal(await item.question(), undefined);
  });
}

test("tasks that must stay as they are are never asked about", async t => {
  const never = async (name: string, options: Parameters<typeof setup>[1], run?: Run | ((slot: Date) => Run)) => t.test(name, async t => {
    const item = await setup(t, options);
    await item.until(options?.schedule ? "2026-10-07T09:00:00Z" : "2026-09-16T09:00:00Z", run);
    assert.equal(item.posts.length, 0);
    assert.equal(await item.question(), undefined);
    assert.ok((await item.rows()).every(row => row.status === "executed"));
  });
  // A run from before the release has no mark either.
  await never("a plain reminder, which uses no tool", {}, { tool: false });
  await never("a monitor that was silent once in five runs", {}, slot => ({ text: slot.getUTCDate() % 5 ? "Sales fell." : "" }));
  await never("a weekly task", { schedule: { ...EVERY_DAY, weekdays: [3] } });
  await never("a task every four days", { schedule: { kind: "interval", everyMinutes: 4 * 1440, start: "2026-09-01T09:00" } });
  await never("a one-time task", { schedule: { kind: "once", at: "2026-09-08T09:00" } });
});

test("malformed or expired Slack questions cannot pause an automation", async t => {
  const item = await setup(t);
  const member = { orgId: item.orgId, userId: item.userId };
  assert.equal(await answerQuietQuestion(member, "not-json"), null);
  const value = JSON.stringify({ id: item.task.id, askedAt: "2026-09-08T09:00:05.000Z" });
  assert.equal(await answerQuietQuestion({ ...member, userId: randomUUID() }, value), null);
  assert.match((await answerQuietQuestion(member, value))!.notice, /expired/);
  assert.equal((await item.reload()).status, "active");
});

test("a request to open a Doc goes when it expires", async t => {
  const keyPrefix = DOC_REQUEST_PREFIX + randomUUID();
  const sentPrefix = DOC_REQUEST_SENT_PREFIX + randomUUID();
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, keyPrefix));
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, sentPrefix));
  });
  await db.insert(tables.chatStateCache).values([-1, 1].flatMap(minutes => [
    { keyPrefix, cacheKey: minutes < 0 ? "expired" : "open", value: "open", expiresAt: new Date(Date.now() + minutes * MINUTE) },
    { keyPrefix: sentPrefix, cacheKey: minutes < 0 ? "expired" : "sent", value: JSON.stringify({ requestedAt: new Date().toISOString() }), expiresAt: new Date(Date.now() + minutes * MINUTE) },
  ]));
  await pruneQuietTasks();
  const left = await db.query.chatStateCache.findMany({ where: { keyPrefix } });
  const leftSent = await db.query.chatStateCache.findMany({ where: { keyPrefix: sentPrefix } });
  assert.deepEqual(left.map(({ cacheKey }) => cacheKey), ["open"]);
  assert.deepEqual(leftSent.map(({ cacheKey }) => cacheKey), ["sent"]);
});

test("a question goes with its task", async t => {
  const item = await setup(t);
  await legacyQuestion(item.task.id);
  await pruneQuietTasks();
  assert.ok(await item.question());
  await db.update(tables.reminder).set({ status: "cancelled" }).where(eq(tables.reminder.id, item.task.id));
  await pruneQuietTasks();
  assert.equal(await item.question(), undefined);
});
