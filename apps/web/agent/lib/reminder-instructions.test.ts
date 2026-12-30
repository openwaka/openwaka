import { createReminder, db, ensureChat, requireRow, tables, webThreadId } from "@waka/db";
import { dropTestUsers, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";

import type { DynamicContext } from "eve/instructions";

import { linkJobTask, startJob } from "../../lib/jobs";
import jobTask from "../instructions/job-task";
import localTime from "../instructions/local-time";
import reminders from "../instructions/reminders";
import workingDirectory from "../instructions/working-directory";
import { slackWorkspace } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");

const orgId = randomUUID();
const userId = randomUUID();
const memberId = randomUUID();
type Result = { content: string; role?: string } | null;

before(async () => {
  await db.insert(tables.organization).values({ id: orgId, name: "Reminder instructions test", slug: orgId });
  await db.insert(tables.user).values({ id: userId, name: "Member", email: `${userId}@example.test`, locale: "en", timeZone: "Asia/Shanghai" });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
});

after(async () => {
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId)).returning().then(([row]) => requireRow(row));
  await db.delete(tables.user).where(eq(tables.user.id, userId));
  await db.$client.end();
});

/** A web session whose memo keeps results per definition and canonical key, as Eve's does. */
function session(attributes: Record<string, unknown> = {}, who: { orgId: string; userId: string; memberId: string } = { orgId, userId, memberId }) {
  const memos = new Map<string, unknown>();
  const auth = memberAuth("waka-web", who, { webThreadId: webThreadId(who.memberId), ...attributes });
  return (definition: unknown, turnId: string, now: Date) => {
    const ctx = {
      session: { auth: { current: auth } }, turn: { id: turnId, status: "running", input: [] }, now,
      memo: async (key: unknown, run: () => unknown) => {
        const id = `${String(definition === localTime)}:${JSON.stringify(key)}`;
        if (!memos.has(id)) memos.set(id, await run());
        return memos.get(id);
      },
    } as unknown as DynamicContext;
    return dynamicEvaluate(definition)(ctx) as Promise<Result>;
  };
}

const t0 = new Date("2026-12-10T01:02:00Z");
const t1 = new Date(t0.getTime() + 60_000);

test("the system reminder block is byte-identical a minute later; the local time is one user line fixed per turn", async () => {
  const run = session();
  const first = await run(reminders, "turn-1", t0);
  const later = await run(reminders, "turn-1", t1);
  const nextTurn = await run(reminders, "turn-2", t1);
  assert.ok(first && later && nextTurn);
  assert.equal(first.role ?? "system", "system");
  assert.equal(later.content, first.content);
  assert.equal(nextTurn.content, first.content);
  assert.doesNotMatch(first.content, /Shanghai/, "it would change with the speaker in a shared room");
  assert.doesNotMatch(first.content, /\d{2}:\d{2}/);

  const clock = await run(localTime, "turn-1", t0);
  assert.ok(clock);
  assert.deepEqual({ role: clock.role, content: clock.content },
    { role: "user", content: "The user's current local time is 2026-12-10T09:02 in Asia/Shanghai." });
  assert.equal((await run(localTime, "turn-1", t1))?.content, clock.content);
  assert.equal((await run(localTime, "turn-2", t1))?.content, "The user's current local time is 2026-12-10T09:03 in Asia/Shanghai.");
});

test("web chat gives its budget example in credits when billing is on, and in US$ without it", async t => {
  t.mock.property(process, "env", { ...process.env, WAKA_BILLING: "1" });
  assert.match((await session()(reminders, "turn-1", t0))!.content, /'this run cost about 170 credits, so I suggest a 200-credit per-run budget'/);
  process.env.WAKA_BILLING = "";
  assert.match((await session()(reminders, "turn-1", t0))!.content, /'this run cost about \$0\.42, so I suggest a \$0\.50 per-run budget'/);
});

test("a scheduled run gets neither the reminder block nor the local time", async () => {
  const run = session({ scheduledOccurrenceId: "occ-1" });
  assert.equal(await run(reminders, "turn-1", t0), null);
  assert.equal(await run(localTime, "turn-1", t0), null);
});

test("Slack channel and DM reminder instructions state exact delivery rules, channel name, and quiet confirmation", async (t) => {
  const { makeContext, room } = await slackWorkspace(t);
  room.name = "team-updates";

  const channelResult = await dynamicEvaluate(reminders)(makeContext("C0123456789") as unknown as DynamicContext) as Result;
  assert.ok(channelResult);
  assert.match(channelResult.content, /This is a shared Slack channel \(#team-updates\)/);
  assert.match(channelResult.content, /default to this exact Slack thread/);
  assert.match(channelResult.content, /slackChannel "current" to schedule_task/);
  assert.match(channelResult.content, /another joined Slack channel/);
  assert.match(channelResult.content, /DM delivery.*create a new task in a DM/);
  assert.match(channelResult.content, /update_scheduled_task with slackChannel.*"current".*approval/);
  assert.match(channelResult.content, /do not volunteer that it is a team task or that personal tasks require a direct chat/);
  assert.match(channelResult.content, /Never print bare Slack channel or user IDs/);

  const dmResult = await dynamicEvaluate(reminders)(makeContext("D0123456789") as unknown as DynamicContext) as Result;
  assert.ok(dmResult);
  assert.match(dmResult.content, /Tasks default to this Slack DM/);
  assert.match(dmResult.content, /joined Slack channel.*slackChannel to schedule_task/);
  assert.match(dmResult.content, /update_scheduled_task with slackChannel.*Never move personal tasks, move across platforms or move a task to a DM/);
  assert.doesNotMatch(dmResult.content, /shared Slack channel/);
});

test("a direct chat without mounted storage is told where relative paths start", async t => {
  const vercel = process.env.VERCEL;
  delete process.env.VERCEL;
  t.after(() => { if (vercel === undefined) delete process.env.VERCEL; else process.env.VERCEL = vercel; });
  const f = await slackWorkspace(t);
  const read = async (channel?: string) => channel
    ? (await dynamicEvaluate(workingDirectory)(f.makeContext(channel)) as Result)?.content
    : (await session()(workingDirectory, "turn-1", t0))?.content;
  assert.match(await read() ?? "", /start from \/workspace,/);
  assert.match(await read("DDM") ?? "", /start from \/workspace,/);
  assert.equal(await read("CINTERNAL"), undefined, "a room works in /team/workspace");
  process.env.VERCEL = "1";
  assert.equal(await read(), undefined);
  assert.equal(await read("DDM"), undefined);
});

test("the conversation about a job is told which task runs it, and again only when something about that task changed", async (t) => {
  const job = "a1b2c3d4e5f6a7b8c9d0e1f2", thread = webThreadId(memberId, job);
  const ben = { orgId, userId: await makeTestUser(), memberId: randomUUID() };
  await db.insert(tables.member).values({ id: ben.memberId, organizationId: orgId, userId: ben.userId, role: "admin" });
  t.after(() => dropTestUsers([ben.userId]));
  let turns = 0;
  /** What a new turn is told. */
  const told = (webThread: string, attributes: Record<string, string> = {}, who?: typeof ben) =>
    session({ webThreadId: webThread, ...attributes }, who)(jobTask, `turn-${turns += 1}`, t0);
  const chatIn = (platform: "web" | "slack" | "telegram", channelId: string) => ensureChat({
    organizationId: orgId, platform, channelId, threadRootId: platform === "slack" ? "" : memberId, chatType: platform === "slack" ? "group" : "p2p",
  });
  const teamTask = (chatId: string, title: string, instruction = "Do it.") => createReminder({
    organizationId: orgId, createdByUserId: userId, chatId, title, instruction, visibility: "org", timeZone: "Asia/Shanghai",
    schedule: { kind: "weekly", minuteOfDay: 540, weekdays: [1] },
  });
  async function ran(reminderId: string, chatId: string, minutesAgo: number, text?: string) {
    const at = new Date(Date.now() - minutesAgo * 60_000), turnId = randomUUID(), row = { turnId, organizationId: orgId, chatId, createdAt: at };
    const parts = text === undefined ? [] : [{ type: "tool-post_message" as const, toolCallId: "post", state: "output-available" as const, input: { text }, output: { ok: true } }];
    await db.insert(tables.message).values([{ ...row, id: turnId, role: "user", parts: [] }, { ...row, id: randomUUID(), role: "assistant", parts, status: "done", finishedAt: at }]);
    await db.insert(tables.reminderOccurrence).values({ reminderId, scheduledAt: at, executedAt: at, status: "executed", messageId: turnId });
  }

  assert.equal(await told(thread), null, "there is no such job");
  await startJob(memberId, job, { title: "Sales", service: null, taskId: null });
  assert.equal(await told(thread), null, "no task runs it");
  const sales = await chatIn("web", webThreadId(memberId));
  const digest = await teamTask(sales.id, "Sales digest", "Compare “orders” with last week.\nLeave out tests.");
  await linkJobTask(thread, digest.id);
  const first = await told(thread);
  assert.equal(first?.role, "user", "the system prompt must not change with the task");
  for (const part of [`"id":"${digest.id}"`, '"title":"Sales digest"', '"schedule":{"kind":"weekly","time":"09:00","weekdays":[1]}', 
    '"instruction":"Compare “orders” with last week.\\nLeave out tests."', "no result of it yet"]) assert.ok(first!.content.includes(part), `${part} in ${first!.content}`);

  await ran(digest.id, sales.id, 30, "Orders fell by 12%.");
  const second = (await told(thread))!.content;
  assert.match(second, /latest result, from the run at .+ \(Asia\/Shanghai\): "Orders fell by 12%\."/);
  // The next run is planned, and one that found nothing says nothing. Neither is news.
  await ran(digest.id, sales.id, 20);
  await db.update(tables.reminder).set({ nextRunAt: new Date(Date.now() + 9 * 86_400_000) }).where(eq(tables.reminder.id, digest.id));
  assert.equal((await told(thread))?.content, second);
  // A run that shares this session reads the same, or Eve would add the text again after it. One in its own session does not need it.
  const run = { scheduledOccurrenceId: "occ-1" };
  assert.equal((await told(thread, { ...run, scheduledContextMode: "conversation" }))?.content, second);
  assert.equal(await told(thread, { ...run, scheduledContextMode: "task" }), null);
  // Nobody hears of it anywhere else.
  assert.equal(await told(webThreadId(memberId)), null);
  assert.equal(await told(webThreadId(memberId, "f2e1d0c9b8a7f6e5d4c3b2a1")), null);
  assert.equal(await told(thread, {}, ben), null, "not even an admin who names the conversation");

  // A turn that changes the task keeps what it was told at its start.
  const talk = session({ webThreadId: thread });
  await talk(jobTask, "change", t0);
  await db.update(tables.reminder).set({ minuteOfDay: 600 }).where(eq(tables.reminder.id, digest.id));
  assert.equal((await talk(jobTask, "change", t1))?.content, second);
  assert.match((await talk(jobTask, "after", t1))!.content, /"time":"10:00"/);
  await db.update(tables.reminder).set({ status: "cancelled" }).where(eq(tables.reminder.id, digest.id));
  const gone = (await told(thread))!.content;
  assert.match(gone, /was cancelled.*Ignore every earlier description/);
  assert.doesNotMatch(gone, /Sales digest|Orders/);

  // What a task writes to another chat app is told to nobody here, not even its creator.
  const channel = await chatIn("slack", "CSALES"), posted = await teamTask(channel.id, "Posts");
  await ran(posted.id, channel.id, 10, "Salaries rose by 4%.");
  await startJob(memberId, posted.id, { title: "Posts", service: null, taskId: posted.id });
  const elsewhere = (await told(webThreadId(memberId, posted.id)))!.content;
  assert.match(elsewhere, /"destination":"Slack · channel \(new top-level channel post\)".*\n.*no result of it yet that this person can see/);
  const direct = await chatIn("telegram", "telegram:1");
  const payroll = await teamTask(direct.id, "Payroll");
  await ran(payroll.id, direct.id, 10, "Salaries rose by 4%.");
  for (const id of [memberId, ben.memberId]) await startJob(id, payroll.id, { title: "Payroll", service: null, taskId: payroll.id });
  const seen = (await told(webThreadId(ben.memberId, payroll.id), {}, ben))!.content;
  assert.match(seen, /"title":"Payroll"/);
  assert.match(seen, /no result of it yet that this person can see/);
  assert.doesNotMatch(seen, /Salaries/);
  assert.doesNotMatch((await told(webThreadId(memberId, payroll.id)))!.content, /Salaries/);
  await db.update(tables.reminder).set({ visibility: "personal" }).where(eq(tables.reminder.id, payroll.id));
  assert.match((await told(webThreadId(ben.memberId, payroll.id), {}, ben))!.content, /no longer see it. Ignore every earlier/);

  t.mock.method(db.query.reminder, "findMany", async () => { throw new Error("The database is away."); });
  assert.equal(await told(webThreadId(memberId, payroll.id)), null, "a turn goes on without the text");
});
