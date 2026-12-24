import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { createReminder, db, ensureChat, tables, webThreadId } from "@waka/db";
import { dropTestUsers, makeTestMember, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import { emptySessionView } from "eve/events";

import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { inferApprovalLocale } from "../../lib/approval-copy";
import { LOCALES } from "../../lib/locale";
import reminders from "../tools/reminders";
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
  await assert.rejects(first.unapproved, /requires approval/);
  assert.equal(await first.approve(), "Run this scheduled task now?\nTask · Digest\nDelivers to · Private Web chat with Waka\nCreator · Member");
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

test("only the creator or an admin can run a task, and only one that can run now", async t => {
  const { admin, adminMember, card, add, runs, adminCtx } = await setup(t);
  const theirs = await add("Admin report", { userId: admin, memberId: adminMember });
  const hidden = await add("Private", { userId: admin, memberId: adminMember, visibility: "personal" });
  const mine = await add("Mine"), paused = await add("Paused"), room = await add("Room", { platform: "slack" });
  await db.update(tables.reminder).set({ status: "paused" }).where(eq(tables.reminder.id, paused.id));
  for (const [id, reason] of [
    [theirs.id, /creator or a workspace admin/], [hidden.id, /not found/], [paused.id, /Resume it first/], [room.id, /only run on their schedule/], ["missing", /./],
  ] as const) assert.match(await card(id).denial(), reason);
  const asAdmin = card(mine.id, adminCtx);
  assert.match(await asAdmin.approve(), /Private Web chat with Waka \(Member\)/);
  assert.equal((await asAdmin.execute()).ok, true);
  assert.equal((await runs(mine.id))[0]?.triggeredByUserId, admin);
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
