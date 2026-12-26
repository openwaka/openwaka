import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { createReminder, db, ensureChat, QUIET_TASK_PREFIX, tables, webThreadId } from "@waka/db";
import { dropTestUsers, makeTestMember, makeTestUser } from "@waka/db/testing";
import { describeInstant } from "@waka/db/reminder-schedule";
import { eq } from "drizzle-orm";
import { emptySessionView } from "eve/events";

import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { getReminderDetailForOrg, runReminderNowForOrg } from "../../lib/api/reminders-api";
import { resendResult } from "./resend-result";
import { slackWebhookContext } from "./slack-webhook";
import { requireSlackDeliveryTarget } from "./slack-auth";
import { inferApprovalLocale } from "../../lib/approval-copy";
import { LOCALES } from "../../lib/locale";
import reminders from "../tools/reminders";
import { reasonCopy } from "./connector-approval-copy";
import { scriptedDecisions } from "./decision-fixture";
import { approvalCard } from "./approval-fixture";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { slackWorkspace } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
const evaluate = dynamicEvaluate(reminders);
after(() => db.$client.end());

/** The Slack fixture's member as a plain member with web chat tasks, and an admin. */
async function setup(t: TestContext) {
  const f = await slackWorkspace(t);
  await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, f.memberId));
  const admin = await makeTestUser();
  t.after(() => dropTestUsers([admin]));
  await makeTestMember(f.orgId, admin);
  const adminMember = `m-${f.orgId}-${admin}`;
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, adminMember));
  const web = (userId: string, memberId: string) => {
    const ctx = { ...f.makeContext("CROOM"), view: emptySessionView() };
    ctx.session.auth.current = ctx.session.auth.initiator = memberAuth("waka-web", { orgId: f.orgId, userId, memberId }, { webThreadId: webThreadId(memberId) });
    return ctx;
  };
  const chatOf = async (memberId: string, platform: "web" | "slack" = "web") => (await ensureChat({
    organizationId: f.orgId, platform, channelId: platform === "web" ? webThreadId(memberId) : "CROOM:123.456", threadRootId: memberId, chatType: platform === "web" ? "p2p" : "group",
  })).id;
  const add = async (title: string, options: { userId?: string; memberId?: string; visibility?: "personal" | "org"; platform?: "web" | "slack" } = {}) => createReminder({
    organizationId: f.orgId, createdByUserId: options.userId ?? f.userId, chatId: await chatOf(options.memberId ?? f.memberId, options.platform),
    visibility: options.visibility ?? "org", title, instruction: "Summarize the orders", timeZone: "UTC", schedule: { kind: "interval", everyMinutes: 1440, start: "2026-01-01T09:00" },
  });
  const ctx = web(f.userId, f.memberId), adminCtx = web(admin, adminMember);
  const { run_scheduled_task: tool } = await evaluate(ctx);
  const card = (id: string, context: unknown = ctx, language = "en") => approvalCard(tool, { id, language }, context);
  const runs = (reminderId: string) => db.query.reminderOccurrence.findMany({ where: { reminderId, trigger: "manual" } });
  return { f, admin, adminMember, ctx, adminCtx, tool, card, add, runs };
}

test("run_scheduled_task queues one run after a card, and a second request within a minute reuses it", async t => {
  const { f, card, add, runs, tool } = await setup(t);
  assert.equal(tool.availableInSubagents, false);
  const task = await add("Digest");
  const events = captureProductEvents(t);
  const first = card(task.id), second = card(task.id);
  await assert.rejects(first.unapproved, /fresh approval/);
  assert.equal(await first.approve(), "Run this automation now?\nAutomation · Digest\nDelivers to · Private Web chat with Waka\nCreator · Member");
  await second.approve();
  assert.equal((await runs(task.id)).length, 0);
  const started = await first.execute();
  assert.deepEqual([started.ok, started.title, started.status, started.alreadyRequested], [true, "Digest", "pending", false]);
  assert.equal((await second.execute()).alreadyRequested, true);
  await assert.rejects(async () => first.execute(), /fresh approval/);
  const queued = await runs(task.id);
  assert.deepEqual(queued.map(run => run.triggeredByUserId), [f.userId]);
  const after = await db.query.reminder.findFirst({ where: { id: task.id } });
  assert.deepEqual([after?.nextRunAt, after?.status], [task.nextRunAt, "active"], "the schedule stays as it was");
  const sent = await events.next();
  assert.deepEqual([sent.event, sent.distinct_id, ownProperties(sent).source, ownProperties(sent).trigger], ["waka_scheduled_run_requested", f.userId, "agent", "manual"]);
  assert.doesNotMatch(JSON.stringify(ownProperties(sent)), /Digest|orders/);
  await events.none();
});

test("run now checks the request once and rechecks the saved audience before dispatch", async t => {
  const { f, add, card, runs } = await setup(t);
  const { say, states, logs, model } = scriptedDecisions(t, f.userId);
  say("Run my weekly report now");
  const task = await add("Weekly report");
  model.asked = 0;
  const ask = card(task.id);
  assert.equal(await ask.request(), "user-approval");
  assert.ok(ask.prompt().endsWith(reasonCopy.unrequested.en));
  await assert.rejects(ask.unapproved, /fresh approval/);
  model.asked = 1;
  const run = card(task.id);
  assert.equal(await run.request(), "approved");
  assert.match(states[1], /Action: run_scheduled_task[^]*Weekly report/);
  assert.equal((await run.unapproved()).ok, true);
  await assert.rejects(run.unapproved, /fresh approval/);
  assert.equal((await runs(task.id)).length, 1);

  const room = await add("Room", { platform: "slack" });
  const changed = card(room.id);
  assert.equal(await changed.request(), "approved");
  f.room.external = true;
  await assert.rejects(changed.unapproved, /fresh approval/);
  assert.equal(await card(room.id).request(), "user-approval");
  assert.equal((await runs(room.id)).length, 0);
  assert.equal(logs.length, 3);
});

test("only the creator or an admin can run a task, and only one that can run now", async t => {
  const { f, admin, adminMember, card, add, runs, adminCtx } = await setup(t);
  const theirs = await add("Admin report", { userId: admin, memberId: adminMember });
  const hidden = await add("Private", { userId: admin, memberId: adminMember, visibility: "personal" });
  const mine = await add("Mine"), paused = await add("Paused"), room = await add("Room", { platform: "slack" });
  await db.update(tables.reminder).set({ status: "paused" }).where(eq(tables.reminder.id, paused.id));
  for (const [id, reason] of [
    [theirs.id, /creator or a workspace admin/], [hidden.id, /not found/], [paused.id, /Resume it first/], ["missing", /./],
  ] as const) assert.match(await card(id).denial(), reason);
  const asAdmin = card(mine.id, adminCtx);
  assert.match(await asAdmin.approve(), /Private Web chat with Waka \(Member\)/);
  assert.equal((await asAdmin.execute()).ok, true);
  assert.equal((await runs(mine.id))[0]?.triggeredByUserId, admin);

  // A task that delivers to a chat app is left to its creator. Nobody else is told to ask an admin, who cannot run it either.
  const theirRoom = await add("Admin room", { userId: admin, memberId: adminMember, platform: "slack" });
  const creatorOnly = "Only the task's creator can run a task that delivers to Slack, Microsoft Teams or a private chat in another app.";
  assert.equal(await card(room.id, adminCtx).denial(), creatorOnly);
  assert.equal(await card(theirRoom.id).denial(), creatorOnly);
  const inRoom = card(room.id);
  assert.equal(await inRoom.approve(), "Run this automation now?\nAutomation · Room\nDelivers to · Slack · #partners (original thread)\nCreator · Member");
  assert.equal((await inRoom.execute()).destination, "Slack · channel (original thread)");
  assert.deepEqual((await runs(room.id)).map(run => run.triggeredByUserId), [f.userId]);
});

test("a run card in a shared chat names only this room or a public Slack channel", async t => {
  const { f, card } = await setup(t);
  const add = async (channelId: string) => createReminder({
    organizationId: f.orgId, createdByUserId: f.userId, visibility: "org", title: "Digest", instruction: "Summarize the orders", timeZone: "UTC",
    chatId: (await ensureChat({ organizationId: f.orgId, platform: "slack", channelId, threadRootId: f.memberId, chatType: "group" })).id,
    schedule: { kind: "interval", everyMinutes: 1440, start: "2026-01-01T09:00" },
  });
  const room = { ...f.makeContext("CPUBLIC"), view: emptySessionView() };
  assert.match(await card((await add("CPUBLIC:123.456")).id, room).approve(), /Delivers to · Slack · #partners \(this thread\)/);
  const hidden = await add("CPRIVATE:1.1");
  assert.match(await card(hidden.id, room).approve(), /Delivers to · Slack · channel \(original thread\)/);
  assert.match(await card(hidden.id).approve(), /Delivers to · Slack · #partners \(original thread\)/, "the creator's own chat can name it");
});

test("Send again reviews one saved run and its current destination without rerunning the task", async t => {
  const { f, ctx, admin, tool, runs } = await setup(t);
  const { task, ctx: job } = await scheduledToolsContext(f, "CPUBLIC");
  const { scheduledOccurrenceId: runId, scheduledSegmentId: segmentId } = job.session.auth.current.attributes as Record<string, string>;
  const actor = { userId: f.userId, organizationId: f.orgId };
  const detail = () => getReminderDetailForOrg(actor, task.id);
  const content = "Unseen report";
  const { default: slack, postScheduledSlackResult } = await import("../channels/slack");
  const attrs = job.session.auth.current.attributes as Record<string, string>;
  const { connection, teamId, channelId } = await requireSlackDeliveryTarget(f.orgId, attrs, { channelId: "CPUBLIC" });
  const adapter = Reflect.get(slack, "adapter");
  const channel = adapter.createAdapterContext({ state: { ...structuredClone(adapter.state), teamId,
    installationTeamId: teamId, channelId, threadTs: "" } });
  const fetch = globalThis.fetch;
  const posts: string[] = [];
  let failure = "refusal";
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).endsWith("/chat.postMessage")) return fetch(input, init);
    const data = String(init?.body);
    const body = new URLSearchParams(data.startsWith("{") ? JSON.parse(data) : data);
    if (failure === "timeout") throw new Error("Response lost");
    if (failure && data.includes("Unseen")) return Response.json({ ok: false, error: "not_in_channel" });
    posts.push(body.get("channel")!);
    return Response.json({ ok: true, channel: body.get("channel"), ts: "1.1", message: {} });
  });
  const send = (ctx: typeof job, id: string) => slackWebhookContext.run({ connection }, () =>
    postScheduledSlackResult({ channel, session: ctx.session }, id, content, true, id));
  await send(job, segmentId);
  assert.deepEqual(posts.splice(0), ["CPUBLIC"], "only the failure notice arrived");
  failure = "";
  assert.equal((await detail())?.runs[0]?.canResend, true);
  assert.ok(!JSON.stringify(await detail()).includes(content));
  const list = (await evaluate(ctx)).list_scheduled_tasks;
  const saved = await list.execute({ savedResults: true }, ctx);
  assert.equal(saved.savedResults[0].resendRunId, runId);
  assert.ok(!JSON.stringify(saved).includes(content));
  for (const language of LOCALES) {
    const local = approvalCard(tool, { id: task.id, resendRunId: runId, language }, ctx);
    assert.equal(await local.request(), "user-approval");
    assert.equal(inferApprovalLocale(local.prompt(), language === "en" ? "zh" : "en"), language);
    assert.ok(!local.prompt().includes(content));
  }
  const review = () => approvalCard(tool, { id: task.id, resendRunId: runId }, ctx);
  const card = review();
  await assert.rejects(card.unapproved, /fresh approval/);
  assert.match(await card.approve(), /Send this saved result again\?[\s\S]*Digest[\s\S]*Slack/);
  const next = await ensureChat({ organizationId: f.orgId, platform: "slack", channelId: "CNEW", threadRootId: f.memberId, chatType: "group" });
  await db.update(tables.reminder).set({ chatId: next.id }).where(eq(tables.reminder.id, task.id));
  await assert.rejects(card.execute, /changed in the meantime/);
  assert.equal((await runReminderNowForOrg(actor, task.id)).ok, false);
  const other = { organizationId: f.orgId, userId: admin, role: "admin" };
  await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.userId, admin));
  assert.deepEqual(await resendResult(other, task.id, runId), { ok: false, error: "forbidden" });
  assert.equal((await getReminderDetailForOrg({ ...other, role: "member" }, task.id))?.runs[0]?.canResend, false);
  f.room.external = true;
  assert.equal((await resendResult(actor, task.id, runId)).ok, false);
  assert.deepEqual(posts, []);
  f.room.external = false;
  const { say, model, states } = scriptedDecisions(t, f.userId);
  say("Resend that saved result");
  model.asked = 0;
  const ambiguous = review();
  assert.equal(await ambiguous.request(), "user-approval");
  assert.ok(ambiguous.prompt().endsWith(reasonCopy.unrequested.en));
  model.asked = 1;
  const approved = review();
  assert.equal(await approved.request(), "approved");
  assert.match(states[1], /"resendSavedResult":/);
  assert.ok(!states[1].includes(content));
  const events = captureProductEvents(t);
  assert.equal((await approved.unapproved()).status, "delivered");
  const event = await events.next();
  const resent = event.event === "waka_scheduled_result_resent" ? event : await events.next();
  assert.deepEqual([resent.event, resent.distinct_id, ownProperties(resent).channel, ownProperties(resent).outcome],
    ["waka_scheduled_result_resent", f.userId, "slack", "delivered"]);
  assert.ok(!JSON.stringify(resent).includes(content));
  assert.deepEqual(posts, ["CNEW"]);
  assert.equal((await detail())?.runs[0]?.status, "delivered");
  assert.equal((await resendResult(actor, task.id, runId)).ok, false);
  assert.equal((await runs(task.id)).length, 0);
  const otherJob = await scheduledToolsContext(f, "CPUBLIC");
  failure = "timeout";
  await send(otherJob.ctx, String(Reflect.get(otherJob.ctx.session.auth.current.attributes, "scheduledSegmentId")));
  const interrupted = (await getReminderDetailForOrg(actor, otherJob.task.id))!.runs[0]!;
  assert.equal(interrupted.status, "unknown");
  assert.ok(!interrupted.canResend);
  assert.deepEqual(posts, ["CNEW"]);

  const last = await scheduledToolsContext(f, "CPUBLIC");
  const ids = last.ctx.session.auth.current.attributes as Record<string, string>;
  failure = "";
  const delivered = await scheduledToolsContext(f, "CPUBLIC");
  const sentSegment = String(Reflect.get(delivered.ctx.session.auth.current.attributes, "scheduledSegmentId"));
  await send(delivered.ctx, sentSegment);
  assert.equal(posts.pop(), "CPUBLIC");
  const receipt = await db.query.message.findFirst({ where: { id: sentSegment }, columns: { parts: true } });
  assert.equal(Reflect.get((receipt!.parts as object[])[0]!, "toolCallId"), "1.1", "replies and emoji name the post's timestamp");
  failure = "refusal";
  await send(last.ctx, ids.scheduledSegmentId);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.userId, admin));
  assert.equal((await getReminderDetailForOrg(other, last.task.id))?.runs[0]?.canResend, true);
  await db.delete(tables.member).where(eq(tables.member.id, f.memberId));
  failure = "";
  assert.equal((await resendResult(other, last.task.id, ids.scheduledOccurrenceId)).ok, false);
  assert.deepEqual(posts, ["CNEW", "CPUBLIC"], "only the notice was posted before the creator left");
});

test("the task list says that a task was asked about or runs weekly, and Status active brings its schedule back", async t => {
  const { f, add, ctx } = await setup(t);
  const DAY = 86_400_000;
  await add("Plain", { platform: "slack" });
  const [asked, weekly] = [await add("Asked", { platform: "slack" }), await add("Weekly", { platform: "slack" })];
  const long = new Date(Date.now() - 60 * DAY);
  await db.update(tables.reminder).set({ updatedAt: long }).where(eq(tables.reminder.organizationId, f.orgId));
  for (const [task, days] of [[asked, 1], [weekly, 20]] as const) {
    await db.insert(tables.chatStateCache).values({ keyPrefix: QUIET_TASK_PREFIX, cacheKey: task.id, value: new Date(Date.now() - days * DAY).toISOString() });
  }
  const lastRun = new Date(weekly.nextRunAt!.getTime() - 2 * DAY);
  await db.insert(tables.reminderOccurrence).values({ reminderId: weekly.id, scheduledAt: lastRun, status: "pending" });
  const tools = await evaluate(ctx);
  const list = async () => Object.fromEntries((await tools.list_scheduled_tasks.execute({}, ctx)).tasks
    .map((task: { title: string; nextRunAt: string; stillNeeded?: string }) => [task.title, task]));
  const before = await list();
  assert.ok(!("stillNeeded" in before.Plain));
  assert.match(before.Asked.stillNeeded, /creator was asked .* Without an answer it runs once a week from .* Status active keeps the schedule/);
  assert.equal(before.Asked.nextRunAt, before.Plain.nextRunAt);
  assert.match(before.Weekly.stillNeeded, /^Runs once a week for now .* Status active brings the schedule back/);
  assert.equal(before.Weekly.nextRunAt, describeInstant(new Date(lastRun.getTime() + 7 * DAY), "UTC"));
  await approvalCard(tools.update_scheduled_task, { id: weekly.id, status: "active", language: "en" }, ctx).execute();
  const after = await list();
  assert.ok(!("stillNeeded" in after.Weekly));
  assert.equal(after.Weekly.nextRunAt, before.Plain.nextRunAt);
});

test("a task that changed after the card does not run", async t => {
  const { card, add, runs, f, ctx } = await setup(t);
  for (const [change, reason] of [
    [{ instruction: "Email everyone" }, /changed in the meantime/], [{ title: "Other" }, /changed in the meantime/], [{ status: "paused" as const }, /Resume it first/],
  ] as const) {
    const task = await add("Digest");
    const review = card(task.id);
    await review.approve();
    await db.update(tables.reminder).set(change).where(eq(tables.reminder.id, task.id));
    await assert.rejects(async () => review.execute(), reason);
    assert.equal((await runs(task.id)).length, 0);
  }
  const task = await add("Digest");
  const removed = card(task.id, ctx);
  await removed.approve();
  await db.delete(tables.member).where(eq(tables.member.id, f.memberId));
  await assert.rejects(async () => removed.execute(), /verified internal chat/);
});

test("scheduled, external and unverified contexts cannot run tasks, and the card covers four languages", async t => {
  const { f, card, add, runs, ctx } = await setup(t);
  const task = await add("Digest");
  const room = () => ({ ...f.makeContext("CROOM"), view: emptySessionView() });
  assert.ok((await evaluate(room())).run_scheduled_task);
  for (const flag of ["external", "guest", "senderGuest", "unavailable"] as const) {
    f.room[flag] = true;
    assert.equal((await evaluate(room()))?.run_scheduled_task, undefined, flag);
    assert.match(await card(task.id, room()).denial(), /verified internal chat/, flag);
    f.room[flag] = false;
  }
  const { ctx: run } = await scheduledToolsContext(f, "web", "personal");
  assert.equal((await evaluate({ ...run, view: emptySessionView() }))?.run_scheduled_task, undefined);
  assert.match(await card(task.id, run).denial(), /verified internal chat/);
  const headings = new Set<string>();
  for (const language of LOCALES) {
    const review = card(task.id, ctx, language);
    assert.equal(await review.request(), "user-approval");
    assert.equal(inferApprovalLocale(review.prompt(), language === "en" ? "zh" : "en"), language);
    headings.add(review.prompt().split("\n")[0]!);
  }
  assert.equal(headings.size, LOCALES.length);
  assert.equal((await runs(task.id)).length, 0);
});

// Eve fails the whole turn when one tool file reads the same memo key twice while it builds its tools.
test("management tool files read each memo once in a Slack room", async t => {
  const { f } = await setup(t);
  for (const file of ["connectors", "docs", "reminders", "usage_balance", "user_settings", "workspace_settings"]) {
    const { default: definition } = await import(`../tools/${file}`);
    const keys = new Set<string>();
    const memo = async (key: unknown, read: () => unknown) => {
      const name = JSON.stringify(key);
      assert.ok(!keys.has(name), `${file} reads ${name} twice`);
      keys.add(name);
      return read();
    };
    const tools = await dynamicEvaluate(definition)({ ...f.makeContext("CROOM"), view: emptySessionView(), memo });
    // Connector tools need a configured catalog. Their audience is read before that check.
    if (file !== "connectors") assert.ok(tools, file);
    if (file === "reminders") assert.ok(tools.run_scheduled_task);
  }
});
