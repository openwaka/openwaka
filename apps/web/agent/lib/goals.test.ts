import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import {
  changeGoal, changeVisibleGoal, db, goalSpend, grantManualCredits, listGoals, listOwnGoals, pauseGoal,
  pollDueReminders, readOwnGoal, startGoal, tables,
} from "@waka/db";
import { makeTestMember, makeTestUser, dropTestUsers } from "@waka/db/testing";
import { visibleReminderWhere } from "@waka/db/reminder-management";
import { and, eq } from "drizzle-orm";
import { inferApprovalLocale } from "@waka/protocol/approval-copy";
import slack from "../channels/slack";
import credits from "../hooks/credits";
import scheduled from "../hooks/scheduled";
import goals from "../tools/goal";
import { scheduledRunTools } from "../tools/reminders";
import { approvalCard } from "./approval-fixture";
import { registerAisaAsyncJob, settleAisaAsyncJob } from "./aisa-async-charges";
import { goalActor, goalMayRun, postGoalPaused, settleGoal } from "./goals";
import { failScheduledRun } from "./scheduled-result";
import { scheduledWrapUp } from "./scheduled-wrap-up";
import { dispatchDueReminders, scheduledSessionAddress } from "./scheduled-run";
import { slackSessionAddress } from "./slack-auth";
import { captureSlackDms, slackWorkspace } from "./slack-room-fixture";
import { turnMark } from "./turn-limits";
import { recordAisaCallCharge, recordTurnCharge } from "./turn-credits";

const eve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { ContextContainer, contextStorage } = eve("#context/container.js");
const evaluate = eve("#dynamic/definition.js").dynamicEvaluate(goals);
delete process.env.FLAGS;
delete process.env.WAKA_FLAG_SLACK_GOALS;
after(() => db.$client.end());

const proposal = { action: "start", title: "Interviews", doneWhen: "Ten confirmed interviews by January 15",
  plan: ["Check availability", "Review replies"], capCredits: 1 };
type Job = Parameters<Parameters<typeof dispatchDueReminders>[0]>[0];

async function fixture(t: TestContext, billing = false) {
  const f = await slackWorkspace(t);
  Object.assign(process.env, { WAKA_BILLING: billing ? "1" : "", WAKA_CREDIT_USD: "0.0025", WAKA_CREDIT_MARKUP: "1.25" });
  const ctx = f.makeContext("DCREATOR");
  const { goal } = await evaluate(ctx);
  const actor = await goalActor(ctx.session.auth);
  assert.ok(actor);
  const card = approvalCard(goal, proposal, ctx);
  await assert.rejects(card.unapproved, /approval/);
  assert.deepEqual(await listGoals(actor), []);
  const prompt = await card.approve();
  assert.doesNotMatch(prompt, /Everyone in the channel/);
  for (const part of [proposal.doneWhen, ...proposal.plan, "own accounts", ...billing ? ["Credit cap", "This may not cover one check. The work right after approval counts too."] : ["Billing is off"]]) {
    assert.ok(prompt.includes(part), prompt);
  }
  const started = await card.execute();
  const [row] = await listGoals(actor);
  const read = async () => (await listGoals(actor, row.id))[0];
  async function tick(at = row.nextRunAt!) {
    const jobs: Job[] = [];
    await dispatchDueReminders(async job => { jobs.push(job); }, at, { reminderIds: [row.id] });
    return jobs;
  }
  return { f, ctx, actor, goal, row, read, tick, started };
}

test("a private Slack goal loses read-only Site access if its DM peer becomes a guest", async t => {
  const { f, tick } = await fixture(t);
  Object.assign(process.env, { WAKA_SITES_ORGS: f.orgId, WAKA_SITES_NEON_ORG_ID: "org", WAKA_SITES_NEON_API_KEY: "fake",
    WAKA_SITES_VERCEL_TOKEN: "fake", WAKA_SITES_VERCEL_TEAM_ID: "team" });
  const [{ auth: current }] = await tick();
  const ctx = { session: { auth: { current } } };
  const tools = eve("#dynamic/definition.js").dynamicEvaluate((await import("../tools/sites")).default);
  const offered = await tools(ctx);
  assert.deepEqual(Object.keys(offered ?? {}), ["site_data"]);
  f.room.senderGuest = true;
  assert.equal(await tools(ctx), null);
  await assert.rejects(async () => offered.site_data.execute({ action: "query", docId: "private", statement: "SELECT 1" }, ctx), /private goal|verify/);
});

test("Slack offers goals by default in DMs and internal channels only", async t => {
  const { makeContext, room } = await slackWorkspace(t);
  for (const channel of ["DCREATOR", "CPUBLIC", "CPRIVATE"]) {
    assert.ok((await evaluate(makeContext(channel)))?.goal, channel);
  }
  assert.equal(await evaluate(makeContext("GGROUP")), null);
  room.guest = true;
  assert.equal(await evaluate(makeContext("CGUEST")), null);
  room.guest = false;
  room.senderGuest = true;
  assert.equal(await evaluate(makeContext("DGUEST")), null);
});

test("turning off Slack goals blocks starts but a running goal still wakes with its tool", async t => {
  const { ctx, f, tick } = await fixture(t);
  process.env.WAKA_FLAG_SLACK_GOALS = "another-team";
  assert.equal(await evaluate(ctx), null);
  process.env.WAKA_FLAG_SLACK_GOALS = "0";
  assert.equal(await evaluate(ctx), null);
  assert.equal(await evaluate(f.makeContext("CPUBLIC")), null);
  const [job] = await tick();
  assert.ok((await evaluate({ ...ctx, session: { ...ctx.session, auth: { current: job.auth, initiator: job.auth } } })).goal);
});

test("start, account and watch cards disclose channel visibility only in channels in every locale", async t => {
  const f = await slackWorkspace(t);
  const [account] = await db.insert(tables.connection).values({
    organizationId: f.orgId, provider: "gmail", accountLabel: "Orders", ownerMemberId: f.memberId,
    connectedAccountId: "orders", remoteUserId: "user", providerConfigId: "pc", remoteProjectId: f.orgId,
    status: "active", connectedByUserId: f.userId,
  }).returning();
  const phrases = { en: "Everyone in the channel", zh: "频道内所有人", de: "Alle im Kanal", "pt-BR": "Todos no canal" };
  for (const [locale, phrase] of Object.entries(phrases)) {
    await db.update(tables.user).set({ locale }).where(eq(tables.user.id, f.userId));
    for (const channel of ["DCREATOR", "CPUBLIC"]) {
      const ctx = f.makeContext(channel);
      const { goal } = await evaluate(ctx);
      const start = approvalCard(goal, proposal, ctx);
      const prompts = [await start.approve()];
      await start.execute();
      for (const input of [{ action: "authorize", connectionId: account.id },
        { action: "watch", webhook: "Orders", match: { status: ["open"] } }]) {
        const card = approvalCard(goal, input, ctx);
        assert.equal(await card.request(), "user-approval");
        prompts.push(card.prompt());
        await card.answer("deny");
      }
      for (const prompt of prompts) assert.equal(prompt.split(phrase).length - 1, channel === "CPUBLIC" ? 1 : 0, prompt);
      await goal.execute({ action: "stop" }, ctx);
    }
  }
});

test("a channel card masks the email of a personal account, and a private one keeps it", async t => {
  const f = await slackWorkspace(t);
  const accounts = await db.insert(tables.connection).values([["ada.home@example.com", f.memberId], ["Ada (ada@example.com)", f.memberId], ["Orders", f.memberId], ["team@example.com", null]]
    .map(([accountLabel, ownerMemberId], i) => ({
      organizationId: f.orgId, provider: "gmail", accountLabel, ownerMemberId, connectedAccountId: "account-" + i, remoteUserId: "user",
      providerConfigId: "pc", remoteProjectId: f.orgId, status: "active", connectedByUserId: f.userId,
    }))).returning();
  const masked = ["gmail · a***@example.com", "gmail · Ada (a***@example.com)", "gmail · Orders", "gmail · team@example.com"];
  for (const channel of ["DCREATOR", "CPUBLIC"]) {
    const expected = channel === "CPUBLIC" ? masked : accounts.map(account => "gmail · " + account.accountLabel);
    const ctx = f.makeContext(channel), named = (prompt: string) => prompt.split("\n").filter(line => line.startsWith("gmail · "));
    const { goal } = await evaluate(ctx);
    const start = approvalCard(goal, { ...proposal, connectionIds: accounts.map(account => account.id) }, ctx);
    assert.deepEqual(named(await start.approve()), expected);
    await contextStorage.run(new ContextContainer(), () => start.execute());
    const authorize = approvalCard(goal, { action: "authorize", connectionId: accounts[0]!.id }, ctx);
    assert.equal(await authorize.request(), "user-approval");
    assert.deepEqual(named(authorize.prompt()), expected.slice(0, 1));
    await authorize.answer("deny");
    await goal.execute({ action: "stop" }, ctx);
  }
});

test("goal cards use the language of the goal, like their buttons, over the account language", async t => {
  const f = await slackWorkspace(t);
  const ctx = f.makeContext("DCREATOR");
  const { goal } = await evaluate(ctx);
  const zh = { ...proposal, title: "核对首页标题", doneWhen: "两次标题一致", plan: ["第一次查", "第二次查"] };
  const start = approvalCard(goal, zh, ctx);
  const prompts = [await start.approve()];
  await start.execute();
  for (const input of [{ action: "cap", capCredits: 2 }, { action: "watch", webhook: "Orders", match: { status: ["open"] } }]) {
    const card = approvalCard(goal, input, ctx);
    assert.equal(await card.request(), "user-approval");
    prompts.push(card.prompt());
    await card.answer("deny");
  }
  assert.match(prompts.at(-1)!, /X-Waka-Event-Id/);
  for (const prompt of prompts) {
    assert.match(prompt.split("\n")[0], /[\u3400-\u9fff]/);
    assert.equal(inferApprovalLocale(prompt, "en"), "zh");
  }
  // An English goal that starts with a verb keeps the member's language on the card and its buttons.
  await goal.execute({ action: "stop" }, ctx);
  await db.update(tables.user).set({ locale: "zh" }).where(eq(tables.user.id, f.userId));
  const english = await approvalCard(goal, { ...proposal, title: "Make ten calls" }, ctx).approve();
  assert.match(english, /^开始这个目标？/);
});

test("a progress-only goal update keeps completed steps and the scheduled Gmail check", async t => {
  const { goal, ctx, actor, row, read } = await fixture(t);
  const plan = proposal.plan.map((step, i) => ({ step, done: i === 0 }));
  await goal.execute({ action: "update", plan, progress: "Sent invitations" }, ctx);
  const scheduled = await changeGoal(actor, row.id, { action: "check", gmail: true, at: new Date(Date.now() + 86400_000) });
  const input = goal.inputSchema.parse({ action: "update", progress: "Two confirmed" });
  assert.equal(await approvalCard(goal, input, ctx).request(), "not-applicable");
  const saved = await goal.execute(input, ctx);
  assert.deepEqual(saved.board.plan, plan);
  assert.partialDeepStrictEqual(await read(), { nextRunAt: scheduled.nextRunAt, localStart: scheduled.localStart,
    board: { plan, progress: input.progress, gmailCheck: true } });
});

test("a goal update with steps and at replaces the hourly fallback in one write", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-01T10:00:00+08:00") });
  const { goal, ctx, row, read } = await fixture(t);
  const plan = proposal.plan.map((step, i) => ({ step, done: i === 0 }));
  const at = "2027-01-04T10:00:00+08:00";
  const saved = await goal.execute({ action: "update", progress: "Two confirmed", plan, at }, ctx);
  assert.equal(saved.nextRunAt, new Date(at).toISOString());
  assert.partialDeepStrictEqual(await read(), { nextRunAt: new Date(at), localStart: new Date(at),
    scheduleVersion: row.scheduleVersion + 1, board: { plan, progress: "Two confirmed" } });
});

test("a goal update with waitingFor and at keeps the plan and rounds up like check", async t => {
  const { goal, ctx, row, actor, read } = await fixture(t);
  await changeGoal(actor, row.id, { action: "check", gmail: true, at: row.nextRunAt! });
  const at = new Date(row.nextRunAt!.getTime() + 1000).toISOString();
  const input = { action: "update", progress: "Two confirmed", waitingFor: "Which time works?", at };
  const saved = await goal.execute(input, ctx);
  const updated = await read();
  const check = await goal.execute({ action: "check", at }, ctx);
  assert.equal(saved.nextRunAt, check.nextRunAt);
  assert.equal(updated.board?.gmailCheck, undefined);
  assert.partialDeepStrictEqual(updated.board, { plan: row.board!.plan, progress: input.progress, waitingFor: input.waitingFor });
});

test("a goal update rejects invalid or past check times without changing the board or schedule", async t => {
  const { goal, ctx, row, read } = await fixture(t);
  const input = { action: "update", progress: "Two confirmed", plan: [{ step: "Review", done: true }], waitingFor: "Which date?" };
  for (const [at, reason] of [["tomorrow", /at.*ISO.*time zone/], ["2020-01-01T00:00:00Z", /future check time/]] as const) {
    await assert.rejects(goal.execute({ action: "check", at }, ctx), reason);
    await assert.rejects(goal.execute({ ...input, at }, ctx), reason);
    assert.deepEqual(await read(), row);
  }
});

test("a goal update cannot schedule a check from a subagent or on a paused goal", async t => {
  const { goal, ctx, row, read } = await fixture(t);
  const at = new Date(Date.now() + 86400_000).toISOString();
  const inputs = [{ action: "check", at }, { action: "update", progress: "Two confirmed", at }];
  for (const input of inputs) await assert.rejects(goal.execute(input, { ...ctx, session: { ...ctx.session, parent: {} } }), /verified/);
  assert.deepEqual(await read(), row);
  await goal.execute({ action: "pause" }, ctx);
  const paused = await read();
  for (const input of inputs) await assert.rejects(goal.execute(input, ctx), /Resume the goal first/);
  assert.deepEqual(await read(), paused);
});

test("the board keeps step flags and 50 timestamped entries, while a wake sees only current progress", async t => {
  const { actor, row, goal, ctx, read, tick } = await fixture(t);
  assert.deepEqual(row.board, { plan: proposal.plan.map(step => ({ step, done: false })), log: [] });
  const plan = proposal.plan.map((step, i) => ({ step, done: i === 0 }));
  const update = (progress: string) => goal.execute({ action: "update", progress, plan, waitingFor: "A reply" }, ctx);
  await assert.rejects(update("a".repeat(501)), /Invalid tool arguments/);
  for (let i = 0; i < 51; i++) await changeGoal(actor, row.id, { action: "update", plan, progress: "Update " + i });
  const saved = await update("Two confirmed");
  assert.equal("log" in saved.board, false);
  await update("Two confirmed");
  const board = (await read()).board!;
  assert.equal(board.log.length, 50);
  assert.equal(board.log[0].text, "Update 2");
  assert.equal(board.log.at(-1)?.text, "Two confirmed");
  assert.ok(board.log.every(({ at }, i) => Number.isFinite(Date.parse(at)) && (!i || board.log[i - 1].at <= at)));
  const [job] = await tick();
  assert.match(job.text, /"done":true/);
  assert.match(job.text, /Two confirmed/);
  assert.match(job.text, /A reply/);
  assert.doesNotMatch(job.text, /"log"|Update 50/);
  assert.match(job.text, /Ask before the first email outside the company/, "also when the send tool is set to Auto");
  const approvedPlan = () => db.$count(tables.chatStateCache, and(eq(tables.chatStateCache.cacheKey, row.id), eq(tables.chatStateCache.keyPrefix, "openwaka:approved-goal-plan")));
  assert.equal(await approvedPlan(), 1);
  const posts = captureSlackDms(t);
  const finishedGoal = await goal.execute({ action: "finish", result: "Ten confirmed" }, ctx);
  assert.deepEqual(posts.filter(([kind]) => kind === "post").map(post => post[2]), ["Ten confirmed"]);
  assert.equal(goal.endsTurn(finishedGoal), true);
  assert.equal(goal.endsTurn(await goal.execute({ action: "read" }, ctx)), false);
  assert.equal(await approvedPlan(), 1, "the original approval survives completion");
  const finished = await readOwnGoal(actor, row.id);
  assert.equal(finished?.status, "completed");
  assert.equal(finished?.board?.result, "Ten confirmed");
  assert.equal(finished?.board?.waitingFor, undefined);
  assert.equal(finished?.board?.log.length, 50);
  assert.equal(finished?.board?.log.at(-1)?.text, "Ten confirmed");
});

test("creator controls work across threads, list all statuses newest first and exclude other members", async t => {
  const { actor, row } = await fixture(t);
  const { organizationId, userId, memberId } = actor;
  const creator = { organizationId, userId, memberId };
  const add = (threadId: string) => startGoal({ ...actor, threadId },
    { title: "Orders", instruction: "All received", plan: ["Check"], capMicros: BigInt(1000) });
  assert.equal((await changeVisibleGoal(creator, row.id, { action: "pause" })).status, "paused");
  assert.equal((await changeVisibleGoal(creator, row.id, { action: "cap", capMicros: BigInt(5000) })).status, "paused");
  assert.equal((await changeVisibleGoal(creator, row.id, { action: "resume" })).status, "active");
  await changeVisibleGoal(creator, row.id, { action: "stop" });
  await assert.rejects(changeVisibleGoal(creator, row.id, { action: "resume" }));
  const completed = await add(actor.threadId);
  const plan = [{ step: "Check", done: true }];
  await changeGoal(actor, completed.id, { action: "update", plan, progress: "All done" });
  await changeGoal(actor, completed.id, { action: "finish", result: "All done" });
  assert.equal((await readOwnGoal(creator, completed.id))?.board?.log.length, 1);
  const paused = await add("CPRIVATE:123.456");
  await changeVisibleGoal(creator, paused.id, { action: "pause" });
  const active = await add("CPUBLIC:123.456");
  assert.deepEqual((await listOwnGoals(creator)).map(r => r.id), [active.id, paused.id, completed.id, row.id]);
  assert.equal(await readOwnGoal(creator, ""), null);
  await assert.rejects(listOwnGoals({ ...creator, organizationId: "different" }));
  await db.delete(tables.member).where(eq(tables.member.id, memberId));
  await assert.rejects(readOwnGoal(creator, row.id));
  await assert.rejects(changeVisibleGoal(creator, active.id, { action: "pause" }));
});

for (const outcome of ["completed", "failed", "cancelled"]) test(`Slack goal keeps its check after a ${outcome} approval turn`, async t => {
  const { ctx, tick, read, started } = await fixture(t);
  assert.equal(started.nextStep, "Do the first step now in this turn. Set the next check for when you need it.");
  assert.equal((await tick(new Date(Date.now() + 2 * 60_000))).length, 0, "no extra check while approval is working");
  await scheduled.events["turn.settled"]!({ data: { outcome } } as never, ctx as never);
  const { nextRunAt } = await read();
  assert.ok(nextRunAt);
  assert.equal((await tick(nextRunAt)).length, 1);
  assert.equal((await tick(nextRunAt)).length, 0);
});

test("one approved DM goal continues its session without a reply and reschedules beyond ordinary follow-up limits", async t => {
  const { ctx, actor, goal, row, read, tick } = await fixture(t);
  assert.match(await approvalCard(goal, proposal, ctx).denial(), /current goal/);
  assert.equal(await db.query.reminder.findFirst({ where: { id: row.id, ...visibleReminderWhere(actor) } }), undefined);
  await db.update(tables.reminder).set({ instruction: "!deep " + row.instruction }).where(eq(tables.reminder.id, row.id));
  for (let i = 1; i <= 5; i++) {
    const [job] = await tick((await read()).nextRunAt!);
    assert.ok(job);
    // Only a scheduled task picks its model level in the instruction.
    assert.equal("scheduledModelCommand" in job.auth.attributes, false);
    assert.equal((await read()).status, "active");
    const conn = { id: "installed", allowTeamAccountsInChannels: true };
    assert.equal(scheduledSessionAddress("slack", actor.threadId, job.auth, conn), slackSessionAddress(actor.threadId, conn, ctx.session.auth.current.attributes));
    const wake = { ...ctx, session: { ...ctx.session, auth: { current: job.auth } } };
    assert.equal(await scheduledRunTools(wake as never), null);
    assert.equal(await goalMayRun(wake.session.auth), true);
    const tools = await evaluate(wake);
    await tools.goal.execute({ action: "check", at: new Date(Date.now() + i * 8 * 86400_000).toISOString() }, wake);
    assert.ok((await read()).nextRunAt);
  }
  assert.equal(await db.$count(tables.reminderOccurrence, eq(tables.reminderOccurrence.reminderId, row.id)), 5);
});

for (const { outcome, retryAfter, check, requests, expected } of [
  { outcome: "refused", requests: 1, expected: "refused" },
  { outcome: "rate limited", retryAfter: "1", requests: 2, expected: "posted" },
  { outcome: "rate limited twice", retryAfter: "0", requests: 2, expected: "refused" },
  { outcome: "timeout", requests: 1, expected: "unknown" },
  { outcome: "internal_error", requests: 1, expected: "unknown" },
  { outcome: "refused check", check: true, requests: 1, expected: "refused" },
  { outcome: "Retry-After 3 on approval", retryAfter: "3", requests: 1, expected: "refused" },
  { outcome: "Retry-After 30 during a check", retryAfter: "30", check: true, requests: 1, expected: "refused" },
  { outcome: "timeout after retry", retryAfter: "0", requests: 2, expected: "unknown" },
]) {
  test("Slack goal result: " + outcome, async t => {
    const { ctx, goal, actor, row, tick } = await fixture(t);
    const auth = check ? { current: (await tick())[0].auth } : ctx.session.auth;
    const result = "| Store | Orders |\n| --- | --- |\n| Port | 137 |\n\n来源 https://example.com/orders。";
    const previous = globalThis.fetch;
    let attempts = 0, accepted = 0;
    t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
      if (!String(input).endsWith("/chat.postMessage")) return previous(input, init);
      // A fetch with an expired signal never reaches Slack.
      init?.signal?.throwIfAborted();
      attempts++;
      if (retryAfter && (attempts === 1 || outcome === "rate limited twice")) return new Response(null, { status: 429, headers: { "retry-after": retryAfter } });
      if (outcome === "timeout" || outcome === "timeout after retry") throw new DOMException("Timed out", "TimeoutError");
      if (!retryAfter) return Response.json({ ok: false, error: outcome === "internal_error" ? outcome : "invalid_blocks" });
      const raw = String(init?.body);
      const body = raw.startsWith("{") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
      const blocks = typeof body.blocks === "string" ? JSON.parse(body.blocks) : body.blocks;
      assert.equal(body.thread_ts, "123.456");
      assert.equal(body.markdown_text, undefined);
      assert.equal(blocks[0].type, "table");
      assert.ok(blocks[1].text.includes("[https://example.com/orders](https://example.com/orders)。"));
      accepted++;
      return Response.json({ ok: true, ts: "1.2", channel: "DCREATOR" });
    });
    const input = { action: "finish", result };
    const output = await goal.execute(input, { ...ctx, session: { ...ctx.session, auth } });
    assert.equal(attempts, requests);
    assert.equal(accepted, expected === "posted" ? 1 : 0);
    assert.equal(goal.endsTurn(output), expected !== "refused");
    assert.equal((await readOwnGoal(actor, row.id))?.board?.result, result);
    if (expected === "refused") assert.equal(output.result, result);
    else assert.equal(output.resultPosted, accepted === 1);
    if (check) {
      const turnId = ctx.turn.id, callId = "finish";
      const events = [
        { type: "turn.started", data: { turnId, follows: null, cause: { deliveryId: "d" } } },
        { type: "call.requested", scope: { turnId }, data: { callId, owner: { turnId }, capability: { kind: "tool", name: "goal" }, input } },
        { type: "call.settled", scope: { turnId }, data: { callId, outcome: "completed", output } },
      ] as const;
      const { emptySessionView, foldLine } = eve("#protocol/session-projection/fold.js");
      const { snapshotOf } = eve("#protocol/session-projection/session-view.js");
      const view = emptySessionView();
      for (const event of events) foldLine(view, { facts: [event] }, view.position, { retention: "operational" });
      const cancel = t.mock.fn();
      const request = (id: string) => credits.events["model.requested"]!({ data: { owner: { turnId: id } } } as never, { session: { auth }, view: snapshotOf(view), cancel } as never);
      await request(turnId);
      assert.equal(cancel.mock.callCount(), 0, "the refused check can still reply");
      const posts: unknown[] = [];
      const adapter = Reflect.get(slack, "adapter");
      const { channelId, threadTs, teamId } = ctx.channel.metadata;
      const context = new ContextContainer();
      context.set(eve("#context/keys.js").SessionKey, { sessionId: ctx.session.id, ...ctx.session, auth });
      await contextStorage.run(context, () => adapter["content.completed"]({
        type: "content.completed", scope: { turnId }, data: { kind: "text", phase: "reply", value: result, partId: "reply" },
      }, {
        session: { ...ctx.session, auth }, view, slack: ctx.channel.metadata,
        state: { ...structuredClone(adapter.state), channelId, threadTs, installationTeamId: teamId },
        thread: { post: async (message: unknown) => { posts.push(message); return { id: "reply" }; } },
      }));
      assert.equal(posts.length, 1, "the ordinary Slack reply can reach the original thread");
      assert.match(JSON.stringify(posts[0]), /Port.*137.*example.com/);
      await request("another");
      assert.equal(cancel.mock.callCount(), 1, "a later turn cannot resume the completed goal");
    }
  });
}

test("a finishing wake posts its complete result and saves the final plan, while the history keeps a short copy", async t => {
  const { ctx, actor, goal, row, tick } = await fixture(t);
  const posts = captureSlackDms(t);
  const [job] = await tick();
  const result = "1. Museum Café, 11:00 to 19:00\n" + "x".repeat(900);
  const plan = [{ step: "Find a café", done: true }];
  await changeGoal(actor, row.id, { action: "update", plan: [...plan, { step: "Ask again", done: false }], progress: "Waiting" });
  await goal.execute({ action: "finish", result, plan }, { ...ctx, session: { ...ctx.session, auth: { current: job.auth, initiator: job.auth } } });
  assert.deepEqual(posts.filter(([kind]) => kind === "post").map(post => post[2]), [result]);
  const board = (await readOwnGoal(actor, row.id))?.board;
  assert.equal(board?.result, result);
  assert.deepEqual([board?.plan, board?.progress], [plan, undefined]);
  assert.equal(board?.log.at(-1)?.text.length, 500);
});

test("moving a goal check between poll and claim supersedes the pending occurrence", async t => {
  const { actor, row, tick } = await fixture(t);
  const { outcomes } = await pollDueReminders({ now: row.nextRunAt!, reminderIds: [row.id], dispatch: () => {} });
  assert.equal(outcomes[0].outcome, "queued");
  const moved = await changeGoal(actor, row.id, { action: "check", at: new Date(row.nextRunAt!.getTime() + 3600_000) });
  assert.deepEqual(await tick(), []);
  assert.equal((await tick(moved.nextRunAt!)).length, 1);
});

test("a check that ends while the next one is due leaves that one in place", async t => {
  const { actor, row, read, tick } = await fixture(t);
  const [running] = await tick();
  const next = await changeGoal(actor, row.id, { action: "check", at: new Date(row.nextRunAt!.getTime() + 60_000) });
  // The next check is due and queued, but not claimed yet.
  await pollDueReminders({ now: next.nextRunAt!, reminderIds: [row.id], dispatch: () => {} });
  await settleGoal({ current: running.auth });
  assert.equal((await tick(next.nextRunAt!)).length, 1);
  assert.equal((await read()).nextRunAt, null);
});

test("reopening after a missed deadline schedules one future check and never replays the old one", async t => {
  const { actor, row, tick } = await fixture(t);
  await changeGoal(actor, row.id, { action: "finish", result: "Done" });
  t.mock.timers.enable({ apis: ["Date"], now: +row.nextRunAt! + 60_000 });
  const next = await changeVisibleGoal(actor, row.id, { action: "reopen" });
  assert.ok(+next.nextRunAt! > Date.now());
  await assert.rejects(changeVisibleGoal(actor, row.id, { action: "reopen" }));
  assert.deepEqual(await tick(new Date()), []);
  assert.equal((await tick(next.nextRunAt!)).length, 1);
  assert.deepEqual(await tick(next.nextRunAt!), []);
});

for (const action of ["pause", "stop", "access", "credits"] as const) test(`a running goal check stops immediately on ${action}`, async t => {
  const { actor, row, tick } = await fixture(t);
  const [job] = await tick();
  if (action === "pause" || action === "stop") await changeVisibleGoal(actor, row.id, { action });
  else {
    await pauseGoal(actor.organizationId, row.id, { reason: action });
    await changeVisibleGoal(actor, row.id, { action: "complete" });
  }
  assert.equal(await goalMayRun({ current: job.auth }, true), false);
  await assert.rejects(changeGoal({ ...actor, wakeId: row.id }, row.id, { action: "finish", result: "Too late" }));
});

test("losing access overrides marking a goal complete", async t => {
  const { actor, row, tick, read } = await fixture(t);
  const [job] = await tick();
  await changeVisibleGoal(actor, row.id, { action: "complete" });
  assert.equal(await pauseGoal(actor.organizationId, row.id), true);
  assert.equal((await read()).board?.pausedFor, "access");
  await changeVisibleGoal(actor, row.id, { action: "complete" });
  assert.equal((await read()).board?.finishCurrentCheck, undefined);
  assert.equal(await goalMayRun({ current: job.auth }, true), false);
});

for (const action of ["same deadline", "later deadline", "ordinary check"]) test("marking complete lets an in-flight check save progress without starting another check: " + action, async t => {
  const { actor, row, tick, read } = await fixture(t);
  const [job] = await tick();
  const wake = { ...actor, wakeId: row.id };
  const due = new Date(row.nextRunAt!.getTime() + 86400_000);
  await changeGoal(wake, row.id, { action: "check", gmail: true, at: due });
  const { emptySessionView, foldLine } = eve("#protocol/session-projection/fold.js");
  const { snapshotOf } = eve("#protocol/session-projection/session-view.js");
  const view = emptySessionView(), turnId = "working";
  foldLine(view, { facts: [
    { type: "turn.started", data: { turnId, cause: { deliveryId: "d" } } },
    { type: "model.requested", data: { runId: "r", owner: { turnId } } },
    { type: "model.settled", data: { runId: "r", outcome: "completed" } },
  ] }, view.position, { retention: "operational" });
  await changeVisibleGoal(actor, row.id, { action: "complete" });
  const auth = { current: job.auth }, cancel = t.mock.fn();
  await credits.events["model.requested"]!({ data: { owner: { turnId } } } as never, { session: { auth }, view: snapshotOf(view), cancel } as never);
  assert.equal(cancel.mock.callCount(), 0);
  const at = action === "later deadline" ? new Date(due.getTime() + 60_000) : due;
  await changeGoal(wake, row.id, { action: "update", progress: "Found two", plan: [], at: action === "ordinary check" ? undefined : at });
  if (action === "ordinary check") await changeGoal(wake, row.id, { action: "check", at });
  await settleGoal(auth);
  const paused = await read();
  assert.partialDeepStrictEqual(paused, { status: "paused", nextRunAt: null, localStart: at, board: { progress: "Found two", pausedFor: "complete" } });
  assert.equal(paused.board?.gmailCheck, action === "same deadline" ? true : undefined);
  assert.deepEqual(await tick(at), []);
  assert.equal(await goalMayRun(auth), false, "a queued check cannot start");
  if (action === "ordinary check") {
    await changeVisibleGoal(actor, row.id, { action: "pause" });
    assert.equal(await goalMayRun(auth, true), false, "an explicit pause overrides completion");
    return;
  }
  await changeVisibleGoal(actor, row.id, { action: "reopen" });
  const reopened = await read();
  assert.deepEqual(reopened.nextRunAt, at);
  assert.equal(reopened.board?.gmailCheck, paused.board?.gmailCheck);
  const [check] = await tick(at);
  assert.equal(check.text.includes("Gmail follow-up is due"), action === "same deadline");
});

test("a goal whose check never starts gets another one", async t => {
  const { row, read } = await fixture(t);
  for (let attempt = 1; attempt <= 5; attempt++) {
    assert.ok(attempt === 1 || !(await read()).nextRunAt);
    await pollDueReminders({ now: row.nextRunAt!, reminderIds: [row.id], dispatch() { throw new Error("chat_lookup_failed"); } });
  }
  assert.ok(+(await read()).nextRunAt! > Date.now());
});

test("withdrawing approval leaves the thread open and a later check scheduled", async t => {
  const { read, tick } = await fixture(t);
  const [job] = await tick();
  assert.equal((await read()).nextRunAt, null);
  await scheduled.events["turn.settled"]!({ data: { outcome: "cancelled" } } as never,
    { session: { auth: { current: job.auth } }, end: assert.fail } as never);
  assert.ok((await read()).nextRunAt);
});

for (const action of ["pause", "stop", "finish"] as const) test(action + " wins after claim and before the first model call", async t => {
  const { actor, row, tick } = await fixture(t);
  const [claimed] = await tick();
  await changeGoal(actor, row.id, action === "finish" ? { action, result: "Done" } : { action });
  const cancel = t.mock.fn();
  await credits.events["model.requested"]!({ data: {} } as never, { session: { auth: { current: claimed.auth } }, cancel } as never);
  assert.equal(cancel.mock.callCount(), 1);
  assert.deepEqual(await tick(), []);
});

test("marked-up model, tool, child and late charges share one cap and one notice, excluding interactive turns", async t => {
  const { ctx, f, actor, goal, row, read, tick } = await fixture(t, true);
  t.mock.timers.enable({ apis: ["Date"], now: row.nextRunAt!.getTime() });
  const posts = captureSlackDms(t);
  await grantManualCredits(f.orgId, BigInt(1_000_000));
  const [job] = await tick();
  const auth = { current: job.auth };
  const base = { auth, sessionId: ctx.session.id, turnId: "wake" };
  const model = { ...base, chargeId: "model:run", costMicrosUsd: 800 };
  await Promise.all([recordTurnCharge(model), recordTurnCharge(model)]);
  await recordTurnCharge({ ...model, auth: ctx.session.auth, turnId: "human" });
  await recordTurnCharge({ ...model, sessionId: "child", turnId: "child", costMicrosUsd: 400 });
  await recordAisaCallCharge({ ...base, callId: "lookup", billedMicros: 400 });
  const jobId = randomUUID();
  assert.ok(await registerAisaAsyncJob({ ...base, jobId, heldMicros: 400, readCall: null }));
  assert.equal(await goalSpend(f.orgId, row.id), BigInt(2000));
  assert.equal(await goalMayRun(auth), true);
  assert.equal(await settleAisaAsyncJob({ orgId: f.orgId, jobId, chargedMicros: 400, source: "background" }), "settled");
  assert.equal(await goalSpend(f.orgId, row.id), BigInt(2500));
  assert.deepEqual(await Promise.all([goalMayRun(auth), goalMayRun(auth)]), [false, false]);
  assert.equal((await read()).status, "paused");
  assert.equal(posts.length, 1);
  assert.equal(posts[0][1], "DCREATOR");
  assert.equal((await readOwnGoal(actor, row.id))?.spentMicros, BigInt(2500));
  await assert.rejects(goal.execute({ action: "resume" }, ctx), /cap above/);
  assert.equal((await read()).status, "paused");
  await changeVisibleGoal(actor, row.id, { action: "complete" });
  assert.equal(await goalMayRun(auth, true), false);
  assert.equal((await read()).board?.pausedFor, "complete");
  await assert.rejects(changeVisibleGoal(actor, row.id, { action: "reopen" }), /cap above/);
  await assert.rejects(changeVisibleGoal(actor, row.id, { action: "cap", capMicros: BigInt(2500) }));
  assert.equal((await changeVisibleGoal(actor, row.id, { action: "cap", capMicros: BigInt(5000) })).status, "active");
  await recordTurnCharge({ ...model, chargeId: "model:another", costMicrosUsd: 2000 });
  assert.equal(await goalMayRun(auth), false);
  const increase = approvalCard(goal, { action: "cap", capCredits: 3 }, ctx);
  await increase.approve();
  await increase.execute();
  assert.equal((await read()).status, "active");
  const [resumed] = await tick((await read()).nextRunAt!);
  assert.ok(resumed);
  assert.equal(await goalMayRun({ current: resumed.auth }), true);
});

test("a quiet or interrupted wake keeps its board and schedules a fallback, including on a time limit", async t => {
  const { actor, row, read, tick } = await fixture(t);
  t.mock.timers.enable({ apis: ["Date"], now: row.nextRunAt!.getTime() });
  await changeGoal(actor, row.id, { action: "update", plan: [{ step: "Review", done: true }], progress: "Two replies" });
  const [job] = await tick();
  await settleGoal({ current: job.auth });
  const [next] = await tick((await read()).nextRunAt!);
  const { emptySessionView, foldLine } = eve("#protocol/session-projection/fold.js");
  const { snapshotOf } = eve("#protocol/session-projection/session-view.js");
  const view = emptySessionView();
  const turnId = "limited";
  const paused = { type: "turn.paused", data: { turnId, awaiting: [{ interactionId: "limit" }] } } as const;
  for (const fact of [
    { type: "turn.started", data: { turnId, cause: { deliveryId: "limited" } } },
    { type: "interaction.opened", data: { interactionId: "limit", subject: { turnId }, request: { kind: "budget", prompt: "Continue?" } } }, paused,
  ]) foldLine(view, { facts: [fact] }, view.position, { retention: "operational" });
  const cancel = t.mock.fn();
  await scheduled.events["turn.paused"]!(paused, { session: { auth: { current: next.auth } }, view: snapshotOf(view), cancel } as never);
  assert.equal(cancel.mock.callCount(), 1);
  assert.ok((await read()).nextRunAt);
  assert.equal((await read()).board?.progress, "Two replies");
});

test("a wake that wraps up at its limit can still save progress, choose the next check and stay quiet", async t => {
  const { ctx, read, tick } = await fixture(t);
  const [job] = await tick();
  const session = { ...ctx.session, auth: { current: job.auth } };
  const { selectTools, request } = scheduledWrapUp.layers[0];
  const all = { goal: {}, no_reply: {}, send_file: {}, report_problem: {}, bash: {}, connector_run: {} };
  const namesFor = async (current: unknown) => Object.keys(await selectTools!({ session: { ...session, auth: { current } } } as never, async () => all as never));
  await contextStorage.run(new ContextContainer(), async () => {
    turnMark.update(() => ({ costUsd: 0, activeSinceMs: 0, unattended: true }));
    assert.deepEqual(await namesFor(job.auth), Object.keys(all));
    turnMark.update(mark => mark && { ...mark, wrapUpSinceMs: Date.now() });
    assert.deepEqual(await namesFor(job.auth), ["goal", "no_reply", "send_file", "report_problem"]);
    // An ordinary scheduled run in the same place has only its final reply left.
    assert.deepEqual(await namesFor({ ...job.auth, issuer: "waka" }), ["send_file", "report_problem"]);
    const notes: string[] = [];
    await request!({ purpose: "turn", session, turn: { id: "limited" }, announce: (note: { render(): string }) => notes.push(note.render()) } as never, async () => ({}) as never);
    assert.match(notes.join(), /First use goal to save the progress/);
  });
  const wake = await evaluate({ ...ctx, session });
  // Checks land on five-minute marks.
  const at = new Date(Math.ceil(Date.now() / 300_000) * 300_000 + 6 * 3_600_000);
  await wake.goal.execute({ action: "update", plan: [{ step: "Review", done: false }], progress: "Four replies" }, { ...ctx, session });
  await wake.goal.execute({ action: "check", at: at.toISOString() }, { ...ctx, session });
  await settleGoal({ current: job.auth });
  assert.equal((await read()).board?.progress, "Four replies");
  assert.equal((await read()).nextRunAt?.getTime(), at.getTime());
});

test("unlinked members cannot start or wake goals, and external rooms cannot create one", async t => {
  const { ctx, f, tick, row } = await fixture(t);
  f.room.external = true;
  assert.equal(await evaluate(f.makeContext("CEXTERNAL")), null);
  assert.equal(await evaluate({ ...ctx, session: { ...ctx.session, parent: {} } }), null);
  const posts = captureSlackDms(t);
  await db.delete(tables.member).where(eq(tables.member.id, f.memberId));
  assert.equal(await evaluate(f.makeContext("DCREATOR")), null);
  assert.deepEqual(await tick(), []);
  assert.equal((await db.query.reminder.findFirst({ where: { id: row.id } }))?.status, "paused");
  assert.equal(posts.length, 0);
  await db.update(tables.chat).set({ channelId: "CPUBLIC:123.456" }).where(eq(tables.chat.id, row.chatId!));
  await postGoalPaused(row.id, "access");
  assert.deepEqual(posts.map(([op, target]) => [op, target]), [["post", "CPUBLIC"]]);
  assert.match(posts[0][2], /Anyone else here can ask me in a new thread/);
  const warn = t.mock.method(console, "warn", () => {});
  const previous = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) =>
    String(input).endsWith("/chat.postMessage") ? Response.json({ ok: false, error: "not_in_channel" }) : previous(input, init));
  await postGoalPaused(row.id, "access");
  assert.equal(posts.length, 1, "a refused channel notice must not open a DM");
  assert.ok(warn.mock.calls.some(call => call.arguments[0] === "Goal pause notice delivery failed."));
});

test("shared-thread starts serialize across creators, peers can read, only admins can also set a cap and only the creator resumes", async t => {
  const f = await slackWorkspace(t);
  const actor = await goalActor(f.makeContext("CPUBLIC").session.auth);
  assert.ok(actor);
  const userId = await makeTestUser();
  await makeTestMember(f.orgId, userId);
  t.after(() => dropTestUsers([userId]));
  const peer = { ...actor, userId, memberId: `m-${f.orgId}-${userId}` };
  const input = { title: "Orders", instruction: "All shipped", plan: ["Review"], capMicros: BigInt(1000) };
  const attempts = await Promise.allSettled([startGoal(actor, input), startGoal(peer, input)]);
  assert.equal(attempts.filter(r => r.status === "fulfilled").length, 1);
  const [row] = await listGoals(actor);
  const [owner, other] = row.createdByUserId === userId ? [peer, actor] : [actor, peer];
  assert.equal((await listGoals(other))[0].id, row.id);
  assert.deepEqual(await listGoals({ ...other, threadId: "COTHER:123.456" }), []);
  await assert.rejects(listGoals({ ...other, organizationId: "other-org" }));
  const at = new Date(Date.now() + 86400_000);
  await assert.rejects(changeGoal(other, row.id, { action: "check", at }), /unavailable/);
  await assert.rejects(changeGoal(other, row.id, { action: "update", progress: "Sent", at }), /unavailable/);
  assert.deepEqual((await listGoals(owner))[0], row);
  const change = { action: "cap" as const, capMicros: BigInt(2000) };
  await assert.rejects(changeGoal(other, row.id, change));
  await changeGoal(owner, row.id, { action: "pause" });
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, other.memberId));
  assert.deepEqual(await listOwnGoals(other), []);
  assert.equal(await readOwnGoal(other, row.id), null);
  await assert.rejects(changeVisibleGoal(other, row.id, change));
  assert.equal((await changeGoal(other, row.id, change)).status, "paused");
  for (const action of ["resume", "stop", "finish"] as const) await assert.rejects(changeGoal(other, row.id, action === "finish" ? { action, result: "Done" } : { action }));
  assert.equal((await changeGoal(owner, row.id, { action: "resume" })).status, "active");
});

const segmentOf = (job: Job) => String((job.auth.attributes as Record<string, unknown>).scheduledSegmentId);

for (const status of [429, 503]) test(`a ${status} from Slack skips the wake and keeps the goal, before and after dispatch`, async t => {
  const { actor, row, read, tick } = await fixture(t);
  t.mock.timers.enable({ apis: ["Date"], now: row.nextRunAt!.getTime() });
  const posts = captureSlackDms(t);
  const [job] = await tick();
  let down = true;
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) =>
    down && String(input instanceof Request ? input.url : input).endsWith("/conversations.info")
      ? new Response("{}", { status, headers: { "retry-after": "1" } }) : fetch(input, init));
  const hour = Date.now() + 3600_000;
  await changeGoal(actor, row.id, { action: "check", at: new Date(hour + 5 * 86400_000) });
  assert.equal(await goalMayRun({ current: job.auth }), false);
  const retry = await read();
  assert.equal(retry.status, "active");
  assert.ok(Math.abs(retry.nextRunAt!.getTime() - hour) < 120_000, "a check planned for later moves up");
  assert.deepEqual(await tick(retry.nextRunAt!), []);
  const later = await read();
  assert.equal(later.status, "active");
  assert.ok(later.nextRunAt! > retry.nextRunAt!, "each failure in a row waits longer");
  down = false;
  assert.equal((await tick(later.nextRunAt!)).length, 1);
  assert.deepEqual(posts, []);
  assert.equal(row.id, later.id);
});

test("losing access pauses the goal and says so once, before and after dispatch", async t => {
  const { actor, f, row, read, tick } = await fixture(t);
  t.mock.timers.enable({ apis: ["Date"], now: row.nextRunAt!.getTime() });
  const posts = captureSlackDms(t);
  const status = async () => (await db.query.reminder.findFirst({ where: { id: row.id } }))?.status;
  const [job] = await tick();
  f.room.peer = "UOTHER";
  assert.deepEqual(await Promise.all([goalMayRun({ current: job.auth }), goalMayRun({ current: job.auth })]), [false, false]);
  assert.equal(await status(), "paused");
  assert.equal(posts.length, 1);
  assert.match(posts[0][2], /can no longer use it here/);
  // The notice speaks the goal's language, as its card does.
  await db.update(tables.reminder).set({ title: "核对首页标题" }).where(eq(tables.reminder.id, row.id));
  f.room.peer = "USENDER";
  await changeGoal(actor, row.id, { action: "resume" });
  f.room.peer = "UOTHER";
  assert.deepEqual(await tick((await read()).nextRunAt!), []);
  assert.equal(await status(), "paused");
  assert.equal(posts.length, 2);
  assert.match(posts[1][2], /已无法在这里使用/);
  // Only an access pause in a channel moves the notice to a private chat.
  assert.ok(posts.every(([, , text]) => !/new thread|新话题/.test(text)));
  await db.update(tables.chat).set({ channelId: "CPUBLIC:123.456" }).where(eq(tables.chat.id, row.chatId!));
  for (const reason of ["access", "asked"] as const) await postGoalPaused(row.id, reason);
  assert.deepEqual(posts.slice(2).map(([, target]) => target), ["USENDER", "DCREATOR", "CPUBLIC"]);
  assert.match(posts[3][2], /核对首页标题.*原话题/);
  assert.match(posts[4][2], /想继续时/);
});

test("a team without credits pauses the goal with one notice", async t => {
  const { row, read, tick } = await fixture(t, true);
  const posts = captureSlackDms(t);
  const [job] = await tick();
  const cancel = t.mock.fn();
  const ctx = { session: { id: "wake", auth: { current: job.auth } }, cancel } as never;
  await credits.events["model.requested"]!({ data: { owner: { turnId: "wake" } } } as never, ctx);
  assert.equal(cancel.mock.callCount(), 1);
  await scheduled.events["turn.settled"]!({ data: { outcome: "cancelled" } } as never, ctx);
  await failScheduledRun(segmentOf(job), "eve_turn_cancelled", assert.fail);
  assert.deepEqual([(await read()).status, (await read()).nextRunAt], ["paused", null]);
  assert.deepEqual(await tick(new Date(row.nextRunAt!.getTime() + 86400_000)), []);
  assert.equal(posts.length, 1);
  assert.match(posts[0][2], /out of credits/);
});

test("a failure that repeats is reported once and waits longer, until a wake succeeds", async t => {
  const { row, read, tick } = await fixture(t);
  t.mock.timers.enable({ apis: ["Date"], now: row.nextRunAt!.getTime() });
  const notices: string[] = [];
  const hours: number[] = [];
  async function wake(error?: string) {
    const at = (await read()).nextRunAt!;
    t.mock.timers.setTime(at.getTime());
    const [job] = await tick(at);
    const id = segmentOf(job);
    const before = Date.now();
    await settleGoal({ current: job.auth }, !!error);
    hours.push(Math.round(((await read()).nextRunAt!.getTime() - before) / 3600_000));
    if (error) await failScheduledRun(id, error, async text => { notices.push(text); });
    else await db.update(tables.message).set({ status: "done", finishedAt: new Date() }).where(eq(tables.message.id, id));
  }
  for (let i = 0; i < 4; i++) await wake("MODEL_FAILED");
  assert.equal(notices.length, 1);
  await wake("OTHER_FAILED");
  assert.equal(notices.length, 2);
  await wake();
  await wake("OTHER_FAILED");
  assert.equal(notices.length, 3);
  assert.deepEqual(hours, [1, 2, 4, 8, 16, 1, 1]);
});
