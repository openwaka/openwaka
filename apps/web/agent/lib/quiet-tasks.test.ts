import { createReminder, db, DOC_REQUEST_PREFIX, DOC_REQUEST_SENT_PREFIX, ensureChat, tables, telegramThreadId, webThreadId } from "@waka/db";
import type { Schedule } from "@waka/db/reminder-schedule";
import { asc, eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";

import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { getReminderDetailForOrg, listRemindersForOrg, updateReminderForOrg } from "../../lib/api/reminders-api";
import { claimQuestion, openDeliveredQuestion, pruneQuietTasks, readQuietTask, recordDocOpened } from "../../lib/quiet-tasks";
import { answerQuietQuestion } from "./quiet-question";
import { finishScheduledRun, recordToolUse, scheduledDeliveryParts, unfinishedRunLine } from "./scheduled-result";
import { dispatchDueReminders } from "./scheduled-run";
import { placeholderEmail } from "./slack-member";
import { slackWorkspace } from "./slack-room-fixture";
import { recordSlackInboundEvent } from "./slack-thread-cache";
import { runScheduledTaskSummaries, summaryTeamsForTick } from "./task-summaries";
import { loadWebChannel } from "./web-channel-fixture";

after(() => db.$client.end());

const MINUTE = 60_000;
const DAY = 86_400_000;
const EVERY_DAY: Schedule = { kind: "weekly", minuteOfDay: 9 * 60, weekdays: [1, 2, 3, 4, 5, 6, 7] };
const LINE = /\n\nI didn’t hear back, so this now runs once a week\. \[Change it back\]\(\S+\/reminders\/[\w-]+\?org=[\w-]+\)$/;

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
  const fakeModel = async () => ({
    text: JSON.stringify({ recommendations: { [task.id]: "Switch this automation to weekly or pause it." } }),
    finishReason: "stop",
    costMicrosUsd: 0,
    modelId: "test-fast",
    inputTokens: 100,
    outputTokens: 20,
    cachedInputTokens: 0,
  });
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
  return { ...workspace, actor, chat, task, posts, slack, runs, tick, until, reload, rows, question, detail };
}

type Case = Awaited<ReturnType<typeof setup>>;
const slots = (item: Case, from: string) => item.runs.filter(run => run.at > from).map(run => run.at);
const person = (item: Case, channel: string, at: string, threadTs?: string) => db.query.slackConnection.findFirst({ where: { organizationId: item.orgId } })
  .then(app => recordSlackInboundEvent(app!, { type: "event_callback", event: {
    type: "message", channel, user: "USENDER", text: "<@UBOT> thanks", ts: `${Date.parse(at) / 1_000}.000200`, ...(threadTs && { thread_ts: threadTs }),
  } }));

test("a daily task nobody reacts to asks its creator once, then runs once a week and says so", async t => {
  const item = await setup(t);
  await item.until("2026-09-07T09:00:00Z");
  assert.equal(item.posts.length, 0);
  assert.equal(item.slack.reads, 0, "Slack is read only once the database says to ask");
  // Two servers poll the same slot.
  const slot = new Date("2026-09-08T09:00:00Z");
  await Promise.all([item.tick(slot), item.tick(slot)]);
  assert.equal(item.posts.length, 1);
  assert.equal(item.posts[0]!.channel, "DCREATOR");
  assert.match(item.posts[0]!.text, /Weekly automation summary/);
  assert.deepEqual(item.posts[0]!.blocks?.[2]?.elements?.map(button => button.action_id), [
    "waka_summary_weekly", "waka_summary_pause", "waka_summary_keep", "waka_summary_open",
  ]);
  const section = item.posts[0]!.blocks?.[1]?.text;
  assert.equal(section?.type, "mrkdwn");
  assert.match(section.text, new RegExp(`<https?://[^|]+/reminders/${item.task.id}\\?org=${item.actor.organizationId}\\|Sales digest>`));
  assert.match(section.text, /If I don’t hear back by 15 Sept, I’ll run it once a week\./);
  assert.equal(item.runs.at(-1)!.at, slot.toISOString(), "the run goes ahead");
  assert.equal((await item.detail()).weeklyFrom, "2026-09-15T09:00:05.000Z");

  await item.until("2026-10-01T09:00:00Z");
  // A week of usual runs while the creator can answer. The last of them starts the weekly pace.
  assert.deepEqual(slots(item, "2026-09-08T10"), [
    "2026-09-09", "2026-09-10", "2026-09-11", "2026-09-12", "2026-09-13", "2026-09-14", "2026-09-15", "2026-09-22", "2026-09-29",
  ].map(day => day + "T09:00:00.000Z"));
  assert.deepEqual(item.runs.map(run => LINE.test(run.line)), item.runs.map(run => run.at > "2026-09-16"));
  assert.ok(item.runs.filter(run => run.at < "2026-09-16").every(run => run.line === ""));
  // Passed over slots leave nothing, not even a missed run.
  assert.deepEqual((await item.rows()).map(row => row.status), item.runs.map(() => "executed"));
  assert.equal(item.posts.length, 1);
  assert.equal((await item.reload()).status, "active");
  assert.equal((await item.detail()).nextRunAt, "2026-10-06T09:00:00.000Z");
  assert.equal((await listRemindersForOrg(item.actor)).items[0]!.nextRunAt, "2026-10-06T09:00:00.000Z");
});

test("a creator Waka knows only from Slack gets the question without a link to a page they cannot open", async t => {
  const item = await setup(t);
  const { slackTeamId } = (await db.query.slackConnection.findFirst({ where: { organizationId: item.orgId } }))!;
  await db.update(tables.user).set({ email: placeholderEmail(slackTeamId, "USENDER"), emailVerified: false }).where(eq(tables.user.id, item.userId));
  await ensureChat({ organizationId: item.orgId, platform: "slack", channelId: "DCREATOR", threadRootId: item.memberId, chatType: "p2p" });
  await item.until("2026-09-08T09:00:00Z");
  assert.equal(item.posts.length, 1);
  assert.doesNotMatch(item.posts[0]!.blocks?.[1]?.text?.text ?? "", /https?:\/\//);
  assert.deepEqual(item.posts[0]!.blocks?.[2]?.elements?.map(button => button.action_id), [
    "waka_summary_weekly", "waka_summary_pause", "waka_summary_keep",
  ]);
});

test("an hourly and a weekday task also go to once a week, at the same local time across a clock change", async t => {
  await t.test("weekdays", async t => {
    // Berlin leaves summer time on 25 October.
    const item = await setup(t, { schedule: { kind: "weekly", minuteOfDay: 9 * 60, weekdays: [1, 2, 3, 4, 5] }, timeZone: "Europe/Berlin", from: "2026-10-08T00:00:00Z" });
    await item.until("2026-11-10T08:00:00Z");
    assert.equal(item.posts.length, 1);
    assert.deepEqual(slots(item, "2026-10-22"), ["2026-10-22T07:00:00.000Z", "2026-10-29T08:00:00.000Z", "2026-11-05T08:00:00.000Z"]);
  });
  await t.test("hourly", async t => {
    const item = await setup(t, { schedule: { kind: "interval", everyMinutes: 60, start: "2026-09-01T00:30" } });
    // Skips to the last hours before each decision, since every run takes a real one's work.
    const skipTo = (at: string) => db.update(tables.reminder).set({ nextRunAt: new Date(at), updatedAt: new Date("2026-09-01T00:00:00Z") })
      .where(eq(tables.reminder.id, item.task.id));
    await skipTo("2026-09-20T00:30:00Z");
    await item.until("2026-09-20T05:30:00Z");
    assert.equal(item.posts.length, 1);
    await skipTo("2026-09-27T04:30:00Z");
    await item.until("2026-10-05T12:30:00Z");
    assert.deepEqual(slots(item, "2026-09-21"), ["2026-09-27T04:30:00.000Z", "2026-09-27T05:30:00.000Z", "2026-10-04T05:30:00.000Z"]);
  });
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
    assert.equal(item.posts.length, 1);
    assert.match(item.posts[0]!.text, /Weekly automation summary/);
    assert.ok(await item.question());
  });
}

test("without the summary rollout, an unread task still sends its original private question", async t => {
  const item = await setup(t, { summaries: false });
  await item.until("2026-09-09T09:00:00Z");
  assert.equal(item.posts.length, 1);
  assert.match(item.posts[0]!.text, /Should it stay as it is/);
  assert.ok(await item.question());
});

const signs: Record<string, (item: Case, at: string) => Promise<unknown>> = {
  "a reply in a result's thread": (item, at) => person(item, "CROOM", at, item.runs.at(-2)!.ts),
  "an emoji on one of the last five results": async (item) => item.slack.emoji.set(item.runs.at(-3)!.ts, ["UBOT", "ULISTENER"]),
  "an opened Doc from a result": (item, at) => recordDocOpened(item.task.id, new Date(at)),
  "Keep": (item, at) => updateReminderForOrg(item.actor, item.task.id, { status: "active" }).then(result => {
    assert.ok(result.ok);
    return db.update(tables.reminder).set({ updatedAt: new Date(at) }).where(eq(tables.reminder.id, item.task.id));
  }),
  "an edit": (item, at) => db.update(tables.reminder).set({ title: "Digest", updatedAt: new Date(at) }).where(eq(tables.reminder.id, item.task.id)),
  "Run now": (item, at) => db.insert(tables.reminderOccurrence).values({
    reminderId: item.task.id, trigger: "manual", triggeredByUserId: item.userId, scheduledAt: new Date(at), createdAt: new Date(at), status: "executed",
  }),
};

for (const [name, react] of Object.entries(signs)) {
  test(`${name} alone prevents the question, and alone brings the usual schedule back`, async t => {
    await t.test("before the question", async t => {
      const item = await setup(t);
      await item.until("2026-09-07T09:00:00Z");
      await react(item, "2026-09-07T12:00:00Z");
      await item.until("2026-09-09T09:00:00Z");
      assert.equal(item.posts.length, 0);
      assert.equal(await item.question(), undefined);
    });
    await t.test("the day after the question", async t => {
      const item = await setup(t);
      await item.until("2026-09-09T09:00:00Z");
      assert.equal(item.posts.length, 1);
      await react(item, "2026-09-09T12:00:00Z");
      await item.until("2026-09-18T09:00:00Z");
      assert.equal(slots(item, "2026-09-09T10").length, 9, "every slot, also once the week is over");
      assert.equal((await item.detail()).weeklyFrom, null);
      assert.equal(item.posts.length, 1);
    });
    await t.test("while it runs once a week", async t => {
      const item = await setup(t);
      await item.until("2026-09-24T09:00:00Z");
      assert.equal(item.posts.length, 1);
      assert.deepEqual(slots(item, "2026-09-16"), ["2026-09-22T09:00:00.000Z"]);
      await react(item, "2026-09-24T12:00:00Z");
      await item.until("2026-10-02T09:00:00Z");
      assert.equal(slots(item, "2026-09-24").length, 8, "every slot from the next one on");
      assert.equal(slots(item, "2026-09-24")[0], "2026-09-25T09:00:00.000Z");
      assert.ok(item.runs.filter(run => run.at > "2026-09-24").every(run => run.line === ""));
      assert.equal(item.posts.length, 1, "not asked again for 90 days");
      assert.equal((await item.detail()).weeklyFrom, null);
    });
  });
}

test("the result of Run now does not say that nobody answered", async t => {
  const item = await setup(t);
  await item.until("2026-09-24T09:00:00Z");
  const at = new Date("2026-09-24T12:00:00Z");
  await db.insert(tables.reminderOccurrence).values({ reminderId: item.task.id, trigger: "manual", triggeredByUserId: item.userId, scheduledAt: at, createdAt: at });
  await item.tick(at);
  assert.deepEqual(item.runs.slice(-2).map(run => [run.at, LINE.test(run.line)]), [["2026-09-22T09:00:00.000Z", true], [at.toISOString(), false]]);
});

test("a message in the private chat counts where Waka stores it, and a web task takes part only then", async t => {
  await t.test("Slack DM", async t => {
    const item = await setup(t, { target: "DCREATOR" });
    await item.until("2026-09-07T09:00:00Z");
    await person(item, "DCREATOR", "2026-09-07T12:00:00Z");
    await item.until("2026-09-09T09:00:00Z");
    assert.equal(item.posts.length, 0);
  });
  const notices = async (item: Case) => (await db.query.chatStateLists.findMany({ columns: { listKey: true, value: true } }))
    .filter(row => row.listKey.includes(item.memberId)).map(row => row.value);
  const anchor = (item: Case, id: string, at: string) => db.insert(tables.message).values({
    id, turnId: id, organizationId: item.orgId, chatId: item.chat.id, role: "user", parts: [], createdAt: new Date(at),
  });
  await t.test("web chat without billing", async t => {
    const item = await setup(t, { target: "web" });
    await item.until("2026-09-12T09:00:00Z");
    assert.deepEqual(await notices(item), []);
  });
  await t.test("web chat with billing", async t => {
    await loadWebChannel();
    const item = await setup(t, { target: "web" });
    // The fixture gives each test its own environment.
    process.env.WAKA_BILLING = "1";
    await item.until("2026-09-06T09:00:00Z");
    // The charge of the task's own run is no message by a person.
    const run = await db.query.reminderOccurrence.findFirst({ where: { reminderId: item.task.id }, columns: { messageId: true } });
    await anchor(item, "eve-" + run!.messageId, "2026-09-07T09:00:00Z");
    await item.until("2026-09-08T09:00:00Z");
    const [notice, ...more] = await notices(item);
    assert.equal(more.length, 0);
    assert.match(notice!, /Weekly automation summary/);
    assert.match(notice!, /No recent signs anyone reads this\./);
    assert.match(notice!, new RegExp(`/reminders/${item.task.id}`));
    await item.until("2026-09-24T09:00:00Z");
    assert.deepEqual(slots(item, "2026-09-16"), ["2026-09-22T09:00:00.000Z"]);
    await anchor(item, "eve-" + randomUUID(), "2026-09-24T12:00:00Z");
    await item.until("2026-09-26T09:00:00Z");
    assert.equal(slots(item, "2026-09-24").length, 2);
  });
});

test("outside Slack the creator gets a link in their own chat of that app, in their language", async t => {
  const item = await setup(t);
  await item.until("2026-09-07T09:00:00Z");
  Object.assign(process.env, { WAKA_BILLING: "1", TELEGRAM_BOT_TOKEN: "123:test" });
  const telegramUserId = String(randomInt(1e9, 1e10));
  await db.insert(tables.telegramBinding).values({ memberId: item.memberId, telegramUserId, boundAt: new Date() });
  await db.update(tables.user).set({ locale: "de" }).where(eq(tables.user.id, item.userId));
  await db.update(tables.chat).set({ platform: "telegram", chatType: "p2p", channelId: telegramThreadId(telegramUserId) }).where(eq(tables.chat.id, item.chat.id));
  const sent: { chat_id: string; rich_message: { markdown: string } }[] = [];
  const { fetch } = globalThis;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).startsWith("https://api.telegram.org/")) return fetch(input, init);
    if (String(input).endsWith("/sendRichMessage")) sent.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true, result: { message_id: 1, date: 1, chat: { id: Number(telegramUserId), type: "private" }, text: "" } });
  });
  await item.tick(new Date("2026-09-08T09:00:00Z"));
  assert.deepEqual([sent.length, String(sent[0]?.chat_id), item.posts.length], [1, telegramUserId, 0]);
  assert.match(sent[0]!.rich_message.markdown, /Wöchentliche Aufgaben-Zusammenfassung/);
  assert.match(sent[0]!.rich_message.markdown, new RegExp(`\\[In Konsole bearbeiten\\]\\(.*/reminders/${item.task.id}\\?org=${item.orgId}\\)`));
  assert.equal((await item.question())?.expiresAt, null, "the question is open");
});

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

test("goals, memory tasks, paused tasks and chats that keep no replies are left alone", async t => {
  const item = await setup(t);
  await item.until("2026-09-07T09:00:00Z");
  const row = await item.reload(), now = new Date("2026-09-08T09:00:05Z");
  assert.ok(await readQuietTask(row, now));
  for (const change of [{ capMicros: 1_000_000 }, { executionMode: "memory" }, { status: "paused" }, { createdByUserId: null }]) {
    assert.equal(await readQuietTask({ ...row, ...change } as typeof row, now), null, JSON.stringify(change));
  }
  const chat = (values: Partial<typeof tables.chat.$inferInsert>) => db.update(tables.chat).set(values).where(eq(tables.chat.id, item.chat.id));
  process.env.WAKA_BILLING = "1";
  // A WhatsApp chat accepts no question after a silent day, and a Teams room keeps no replies.
  for (const values of [{ platform: "whatsapp", chatType: "p2p" }, { platform: "teams", chatType: "group" }] as const) {
    await chat(values);
    assert.equal(await readQuietTask(row, now), null, values.platform);
  }
  await chat({ platform: "slack" });
  assert.ok(await readQuietTask(row, now));
  await db.delete(tables.member).where(eq(tables.member.id, item.memberId));
  assert.equal(await readQuietTask(row, now), null, "a creator who left");
});

test("an in-flight weekly run still reserves its slot on the next daily tick", async t => {
  const item = await setup(t);
  await item.until("2026-09-21T09:00:00Z");
  assert.equal((await item.detail()).nextRunAt, "2026-09-22T09:00:00.000Z");
  await item.tick(new Date("2026-09-22T09:00:00Z"), { running: true });
  const before = await item.rows();
  assert.equal(before.at(-1)!.at.toISOString(), "2026-09-22T09:00:00.000Z");
  assert.equal((await item.detail()).nextRunAt, "2026-09-29T09:00:00.000Z");
  await item.tick(new Date("2026-09-23T09:00:00Z"));
  assert.deepEqual(await item.rows(), before, "the next slot was skipped without creating a run");
});

test("a failed run counts neither as unread nor as the week's run", async t => {
  const item = await setup(t);
  // One failure among the first runs, then one in the week the task first runs weekly.
  await item.until("2026-09-23T09:00:00Z", slot => ({ failed: ["2026-09-05", "2026-09-22"].includes(slot.toISOString().slice(0, 10)) }));
  assert.equal(item.posts.length, 1);
  assert.deepEqual((await item.rows()).map(row => row.at.toISOString().slice(0, 10)).slice(-3), ["2026-09-15", "2026-09-22", "2026-09-23"]);
});

test("a question that did not arrive never slows the task", async t => {
  const item = await setup(t);
  item.slack.refuse = true;
  await item.until("2026-09-20T09:00:00Z");
  assert.equal(item.runs.length, 20);
  assert.ok(item.runs.every(run => run.line === ""));
  assert.equal((await item.detail()).weeklyFrom, null);
});

test("when Slack does not answer, the task is not asked about and runs as usual", async t => {
  await t.test("before the question", async t => {
    const item = await setup(t);
    item.slack.down = true;
    await item.until("2026-09-10T09:00:00Z");
    assert.equal(item.runs.length, 10);
    assert.equal(item.posts.length, 0);
    item.slack.down = false;
    await item.until("2026-09-11T09:00:00Z");
    assert.equal(item.posts.length, 1);
  });
  await t.test("while it runs once a week", async t => {
    const item = await setup(t);
    await item.until("2026-09-16T09:00:00Z");
    assert.deepEqual(slots(item, "2026-09-16"), []);
    item.slack.down = true;
    await item.until("2026-09-18T09:00:00Z");
    assert.equal(slots(item, "2026-09-16").length, 2);
  });
  await t.test("a check that fails in the database", async t => {
    const item = await setup(t);
    await item.until("2026-09-16T09:00:00Z");
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, item.orgId));
    await item.until("2026-09-17T09:00:00Z");
    // The run itself fails without its workspace, but its slot was not passed over.
    assert.equal((await item.rows()).at(-1)!.at.toISOString(), "2026-09-17T09:00:00.000Z");
  });
});

test("a creator gets at most one question a day", async t => {
  const item = await setup(t);
  await item.until("2026-09-07T09:00:00Z");
  const other = await createReminder({
    organizationId: item.orgId, createdByUserId: item.userId, chatId: item.chat.id, visibility: "org", title: "Other", instruction: "Check",
    timeZone: "UTC", schedule: EVERY_DAY, now: new Date("2026-09-01T00:00:00Z"),
  });
  const claimed = await Promise.all([item.task, other].map(task => claimQuestion(task, new Date("2026-09-08T09:00:05Z"))));
  assert.deepEqual(claimed.toSorted(), [false, true]);
  const left = claimed[0] ? other : item.task;
  assert.equal(await claimQuestion(left, new Date("2026-09-08T23:00:00Z")), false);
  assert.equal(await claimQuestion(left, new Date("2026-09-09T08:00:00Z")), true);
  assert.equal(await claimQuestion(left, new Date("2026-12-07T08:00:00Z")), false, "within 90 days");
  assert.equal(await claimQuestion(left, new Date("2026-12-09T08:00:00Z")), true);
});

test("the legacy Slack buttons still work once, and only for the creator", async t => {
  const ask = async (t: TestContext) => {
    const item = await setup(t);
    const askedAt = new Date("2026-09-08T09:00:05Z");
    await item.until("2026-09-07T09:00:00Z");
    await openDeliveredQuestion(item.task.id, askedAt);
    const payload = JSON.stringify({ id: item.task.id, askedAt: askedAt.toISOString() });
    return { item, member: { orgId: item.orgId, userId: item.userId }, keep: payload, pause: payload };
  };
  await t.test("Keep", async t => {
    const { item, member, keep, pause } = await ask(t);
    assert.equal(await answerQuietQuestion({ ...member, userId: randomUUID() }, keep, false), null);
    assert.equal(await answerQuietQuestion({ ...member, orgId: randomUUID() }, keep, false), null);
    const answers = await Promise.all([answerQuietQuestion(member, keep, false), answerQuietQuestion(member, keep, false)]);
    assert.deepEqual(answers.map(answer => answer?.card?.text ?? answer?.notice).toSorted(), ["This is already answered.", "“Sales digest” stays as it is."]);
    assert.equal((await answerQuietQuestion(member, pause, true))?.notice, "This is already answered.");
    assert.equal((await item.reload()).status, "active");
    await item.until("2026-09-20T09:00:00Z");
    assert.equal(slots(item, "2026-09-09").length, 12);
  });
  await t.test("Pause", async t => {
    const { item, member, pause } = await ask(t);
    assert.equal((await answerQuietQuestion(member, pause, true))?.card?.text, "“Sales digest” is paused.");
    assert.equal((await item.reload()).status, "paused");
    assert.equal((await answerQuietQuestion(member, pause, true))?.notice, "This is already answered.");
  });
  await t.test("an old question", async t => {
    const { item, member, pause } = await ask(t);
    const old = JSON.stringify({ ...JSON.parse(pause), askedAt: "2026-01-01T00:00:00.000Z" });
    assert.equal((await answerQuietQuestion(member, old, true))?.notice, "This is already answered.");
    assert.equal((await item.reload()).status, "active");
  });
});

test("product analytics say what happened to a question and how it was answered, never about what", async t => {
  const item = await setup(t);
  await item.until("2026-09-07T09:00:00Z");
  const events = captureProductEvents(t);
  const next = async () => {
    for (;;) {
      const event = await events.next();
      if (event.event !== "waka_quiet_task_changed") continue;
      assert.equal(event.distinct_id, item.userId);
      assert.doesNotMatch(JSON.stringify(event), /digest|sales/i);
      const { action, channel, answered_by } = ownProperties(event);
      return [action, channel, answered_by];
    }
  };
  await item.until("2026-09-08T09:00:00Z");
  assert.deepEqual(await next(), ["asked", "slack", undefined]);
  await item.until("2026-09-17T09:00:00Z");
  assert.deepEqual(await next(), ["weekly", "slack", undefined]);
  await signs["an opened Doc from a result"]!(item, "2026-09-17T12:00:00Z");
  await item.until("2026-09-18T09:00:00Z");
  assert.deepEqual(await next(), ["kept", "slack", "doc"]);
  // Answered in the console, before the next slot.
  for (const [change, action, by] of [[{ status: "active" }, "kept", "console"], [{ title: "Report" }, "kept", "edit"], [{ status: "paused" }, "paused", "console"]] as const) {
    await db.update(tables.chatStateCache).set({ expiresAt: null }).where(eq(tables.chatStateCache.cacheKey, item.task.id));
    assert.ok((await updateReminderForOrg(item.actor, item.task.id, change)).ok);
    assert.deepEqual(await next(), [action, "slack", by]);
  }
});

test("an opened Doc is noted at most once an hour, without the reader", async () => {
  const id = randomUUID();
  const read = () => db.query.chatStateCache.findFirst({ where: { keyPrefix: "openwaka:doc-opened", cacheKey: id } });
  const at = new Date("2026-09-01T09:00:00Z");
  await recordDocOpened(id, at);
  await recordDocOpened(id, new Date(at.getTime() + 59 * MINUTE));
  const row = await read();
  assert.deepEqual(row, { keyPrefix: "openwaka:doc-opened", cacheKey: id, value: "", updatedAt: at, expiresAt: new Date(at.getTime() + 30 * DAY) });
  await recordDocOpened(id, new Date(at.getTime() + 61 * MINUTE));
  assert.equal((await read())!.updatedAt.getTime(), at.getTime() + 61 * MINUTE);
  await pruneQuietTasks(new Date(at.getTime() + 32 * DAY));
  assert.equal(await read(), undefined);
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
  await item.until("2026-09-08T09:00:00Z");
  await pruneQuietTasks();
  assert.ok(await item.question());
  await db.update(tables.reminder).set({ status: "cancelled" }).where(eq(tables.reminder.id, item.task.id));
  await pruneQuietTasks();
  assert.equal(await item.question(), undefined);
});
