import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { and, eq, like } from "drizzle-orm";
import { sessions } from "eve/server";
import { SessionStrandedError } from "eve/channels";
import type { ToolContext } from "eve/tools";
import { createReminder, db, tables } from "@waka/db";
import { makeTestMember, makeTestUser } from "@waka/db/testing";

import { listTaskApprovals, revokeTaskApproval } from "../../lib/api/task-approvals";
import { cancelTrackedReminder, editTrackedReminder } from "../../lib/reminder-analytics";
import { listWaitingApprovals } from "../../lib/waiting-approvals";
import scheduledHook from "../hooks/scheduled";
import { approvalCard } from "./approval-fixture";
import { WAIT_FOR_ANSWER } from "./scheduled-ask";
import { answerScheduledBudget, closeScheduledBudget, expireScheduledBudgets, messageScheduledBudget, scheduledBudgetId, showScheduledBudget } from "./scheduled-budget";
import { dispatchDueReminders } from "./scheduled-run";
import { add, append, call, catalog, ContextContainer, draft, inEve, send, setup, trash } from "./scheduled-run-fixture";
import { STEP_ANSWERS } from "./step-answers";

after(() => db.$client.end());

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
const { emptySessionView, foldLine } = requireEve("#protocol/session-projection/fold.js");
const { snapshotOf } = requireEve("#protocol/session-projection/session-view.js");
const cache = tables.chatStateCache;
type Principal = NonNullable<ToolContext["session"]["auth"]["current"]>;
type Answer = { sessionId: string; interactionId: string; optionId: string; text: string; auth: Principal };

async function world(t: TestContext, scope: "personal" | "team" = "personal") {
  const s = await setup(t);
  const connectionId = await s.account("work@example.test", scope);
  const answers: Answer[] = [];
  const respond = t.mock.method(sessions, "respond", async (sessionId: string, [item]: Omit<Answer, "sessionId" | "auth">[], { auth }: { auth: Principal }) => {
    answers.push({ sessionId, ...item!, auth });
    return {};
  });
  const sender = { channel: "waka-web", orgId: s.f.orgId, memberId: s.f.memberId, userId: s.f.userId };
  const tool = s.connectors.connector_execute_action;

  /** A session of Eve with one run in it: its state, its view and the hook that follows it. */
  function session(ctx: ToolContext) {
    const container = new ContextContainer(), view = emptySessionView(), turnId = ctx.session.turn.id, scope = { turnId };
    const fold = (...facts: object[]) => { for (const fact of facts) foldLine(view, { facts: [{ scope, ...fact }] }, view.position, { retention: "operational" }); };
    fold({ type: "turn.started", data: { turnId, follows: null, cause: { deliveryId: "delivery" } } });
    const cancel = t.mock.fn();
    const hook = (type: "interaction.opened" | "interaction.settled" | "call.settled" | "turn.paused", data: object) => {
      fold({ type, data });
      return inEve(async () => scheduledHook.events[type]!({ type, data } as never, { session: ctx.session, view: snapshotOf(view), cancel, end: () => {} } as never), container);
    };
    /** The model calls the action. A card opens when the policy asks. */
    async function step(input: Record<string, unknown> = call, { lost = false }: { lost?: boolean } = {}) {
      const card = approvalCard(tool, input, ctx), interactionId = randomUUID(), callId = card.callId;
      fold({ type: "call.requested", data: { callId, owner: { turnId }, capability: { kind: "tool", name: "connector_execute_action" }, input } });
      const decision = await inEve(() => card.request(), container);
      if (decision !== "user-approval") {
        await hook("call.settled", { callId, outcome: "rejected", output: { message: (decision as { reason?: string }).reason } });
        return { decision, card, reason: (decision as { reason?: string }).reason ?? "" } as never as ReturnType<typeof open>;
      }
      return open();
      async function open() {
        const prompt = card.prompt(), request = { kind: "approval", prompt }, id = scheduledBudgetId(interactionId);
        const shown: { prompt: string; options: readonly { id: string; label: string }[] }[] = [];
        await hook("interaction.opened", { interactionId, subject: { turnId, callId }, request });
        await showScheduledBudget(ctx.session, interactionId, async posted => { if (lost) throw new Error("refused"); shown.push(posted); }, { request, subject: { callId } });
        const before = answers.length;
        await hook("turn.paused", { turnId, awaiting: [{ interactionId }] });
        /** What Eve does with an answer: the policy decides, the hook records it, and an approved call is checked again and runs. */
        async function settle(answer = answers.at(-1)!) {
          assert.equal(answer.interactionId, interactionId);
          const response = await inEve(() => (tool.approval as unknown as { response(ctx: unknown): Promise<{ status: string }> }).response({ session: ctx.session,
            request: { interactionId, principal: ctx.session.auth.current, callId, toolInput: input }, response: { principal: answer.auth, decision: answer.optionId } }), container);
          assert.equal(response.status, "allowed");
          const approved = answer.optionId === "approve";
          await hook("interaction.settled", { interactionId, outcome: approved ? "accepted" : "declined", response: { optionId: answer.optionId, text: answer.text } });
          if (!approved) {
            await hook("call.settled", { callId, outcome: "rejected", output: { message: answer.text } });
            return { ok: false, sent: 0, error: answer.text };
          }
          const again = await inEve(() => card.request(), container), count = s.sent.length;
          const run = () => (tool.execute as (input: unknown, ctx: unknown) => Promise<{ ok: boolean }>)(input, { ...ctx, callId, approval: { responder: answer.auth } });
          const result = again === "user-approval" || again === "not-applicable" ? await run().catch((error: Error) => error) : new Error(JSON.stringify(again));
          await hook("call.settled", { callId, outcome: result instanceof Error ? "failed" : "completed", ...(result instanceof Error ? { error: { message: result.message } } : { output: {} }) });
          return { ok: !(result instanceof Error) && result.ok, sent: s.sent.length - count, error: result instanceof Error ? result.message : undefined, again: run };
        }
        const choose = (choice: string, who: Partial<Record<keyof typeof sender, string>> = {}) => answerScheduledBudget(id, choice, { ...sender, ...who });
        return { decision: "user-approval" as const, reason: "", id, interactionId, prompt, shown, options: shown[0]?.options.map(option => option.id), skipped: answers.length > before,
          choose, settle, answer: async (choice: string) => { await choose(choice); return settle(); }, card };
      }
    }
    return { ctx, step, container, cancel, unanswered: () => answers.length };
  }

  /** The next run of a recurring task that belongs to the member's private web chat. */
  async function recurring({ kind = "interval", visibility = "personal", contextMode = "task" }: { kind?: "interval" | "once"; visibility?: "personal" | "org"; contextMode?: "task" | "conversation" } = {}) {
    const chat = (await db.query.chat.findFirst({ where: { organizationId: s.f.orgId, platform: "web" } }))!;
    const past = new Date(Date.now() - 3 * 86_400_000);
    const task = await createReminder({ organizationId: s.f.orgId, createdByUserId: s.f.userId, chatId: chat.id, title: "Weekly report", instruction: "Send the weekly report to my boss.",
      visibility, contextMode, timeZone: "UTC", now: past, schedule: kind === "once" ? { kind, at: new Date(past.getTime() + 60_000).toISOString().slice(0, 16) } : { kind, everyMinutes: 1440, start: past.toISOString().slice(0, 16) } });
    let minute = Math.floor(Date.now() / 60_000) - 30;
    const next = async () => {
      const due = new Date(++minute * 60_000);
      await db.update(tables.reminder).set({ nextRunAt: due, localStart: due }).where(eq(tables.reminder.id, task.id));
      const jobs: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
      await dispatchDueReminders(async job => { jobs.push(job); }, undefined, { reminderIds: [task.id] });
      const { auth, text } = jobs[0]!, turn = { id: randomUUID() };
      return { trigger: text, ...session({ ...s.chat, session: { id: randomUUID(), auth: { current: auth, initiator: auth }, turn }, turn } as unknown as ToolContext) };
    };
    return { id: task.id, next };
  }
  const slots = () => db.$count(cache, and(eq(cache.keyPrefix, "scheduled-ask"), like(cache.value, "%" + connectionId + "%")));
  const cards = async () => (await db.select().from(cache).where(eq(cache.keyPrefix, "scheduled-budget"))).filter(row => row.value.includes(s.f.orgId));
  const to = (address: string) => ({ ...call, input: { ...call.input, to: address } });
  return { ...s, connectionId, answers, respond, sender, session, recurring, slots, cards, to };
}
const actor = (w: Awaited<ReturnType<typeof world>>) => ({ organizationId: w.f.orgId, userId: w.f.userId, role: "admin" });

test("a step that needs approval waits for the creator's answer and then runs once", async t => {
  const w = await world(t), task = await w.recurring(), run = await task.next();
  const step = await run.step();
  assert.equal(step.decision, "user-approval");
  assert.match(step.prompt, /^“Weekly report” has a step that needs your approval\n/);
  for (const line of [/work@example\.test/, /boss@example\.test/, /Weekly report/, /All good/, /within 24 hours/]) assert.match(step.prompt, line);
  assert.deepEqual(step.options, ["once", "always", "dont-allow"]);
  assert.deepEqual([w.sent.length, w.answers.length, run.cancel.mock.callCount()], [0, 0, 0], "it waits");
  assert.deepEqual((await listWaitingApprovals(w.f.orgId, w.f.userId)).map(row => [row.interactionId, row.run]),
    [[step.interactionId, run.ctx.session.auth.current!.attributes.scheduledOccurrenceId]], "Activity lists the card, and not the run as well");
  const done = await step.answer("once");
  assert.deepEqual([done.ok, done.sent], [true, 1]);
  assert.deepEqual(await w.held(task.id), [], "once saves nothing");
  assert.deepEqual([await w.slots(), (await w.cards()).length], [0, 0]);
  await assert.rejects(done.again!(), "the approval of one call is used up");
  assert.equal(w.sent.length, 1);
  const same = await run.step();
  assert.equal(same.decision, "user-approval", "the next call asks again");
});

test("in Autonomous a run still asks its creator, and no decision model stands in for them", async t => {
  const w = await world(t), run = await (await w.recurring()).next();
  await w.mode("autonomous");
  const decisions: string[] = [];
  t.mock.method(console, "info", (line: string) => { if (line.includes('"connector.decision"')) decisions.push(line); });
  const colleague = await run.step(w.to("test-" + w.f.userId + "@example.test"));
  assert.equal(colleague.decision, "user-approval");
  assert.match(colleague.prompt, /Gmail · /, "the card names the app and the action");
  assert.deepEqual([(await colleague.answer("once")).sent, w.sent.length], [1, 1]);
  const removal = await run.step({ actionId: trash, input: { id: "1" } });
  assert.equal(removal.decision, "user-approval", "also what a chat could delete without a card");
  assert.equal((await removal.answer("dont-allow")).sent, 0);
  assert.deepEqual(decisions, []);
});

test("Always for this task covers later runs, shows on the task page and can be taken away there", async t => {
  const w = await world(t), task = await w.recurring(), run = await task.next();
  const step = await run.step();
  assert.match(step.prompt, /“Always for this task” lets every later run do this without asking:\s+To: boss@example\.test\s+Waka fills in on each run: Subject, Message/);
  assert.equal((await step.answer("always")).sent, 1);
  assert.deepEqual(await w.held(task.id), [{ fixed: { to: "boss@example.test" }, variable: ["subject", "body"], connectionId: w.connectionId, connectedAccountId: "grant-" + w.connectionId, actionId: send, approvedByUserId: w.f.userId }]);
  const later = await task.next();
  assert.match(later.trigger, /already approved for this task/);
  await w.covered(later.ctx, "a later run", { ...call, input: { ...call.input, body: "Another week" } });
  const other = await later.step(w.to("someone@example.test"));
  assert.equal(other.decision, "user-approval", "another recipient still asks");
  await other.answer("dont-allow");
  const [row] = (await listTaskApprovals(actor(w), task.id, "en"))!;
  assert.equal(row!.state, "approved");
  assert.equal(await revokeTaskApproval(actor(w), task.id, row!.id), "revoked");
  assert.equal((await (await task.next()).step()).reason, "", "taken away, so it asks again");
});

test("Always is offered only for what a task's card could approve", async t => {
  const w = await world(t), task = await w.recurring();
  const options = async (input: Record<string, unknown>, from = task) => (await (await from.next()).step(input)).options;
  const clear = () => db.delete(cache).where(eq(cache.keyPrefix, "scheduled-ask"));
  const reply = { actionId: "gmail.reply_to_email", service: "gmail", operationType: "write", displayName: "Reply", inputSchema: { type: "object", properties: { message_id: {}, body: {} } } };
  catalog.push(reply as never);
  t.after(() => catalog.splice(catalog.indexOf(reply as never), 1));
  for (const [why, input] of Object.entries({
    "deleting": { actionId: trash, input: { id: "1" } }, "a stored draft": { actionId: draft, input: { id: "1" } }, "a reply": { actionId: reply.actionId, input: { message_id: "1", body: "Hi" } },
    "asked for by the run only": { actionId: add, input: { to: "boss@example.test", body: "x" }, askFirst: true },
  })) {
    assert.deepEqual(await options(input), ["once", "dont-allow"], why);
    await clear();
  }
  assert.deepEqual(await options(call, await w.recurring({ kind: "once" })), ["once", "dont-allow"], "a task that runs once");
  await clear();
  await w.hold(task.id, Array.from({ length: 10 }, (_, i) => ({ connectionId: w.connectionId, connectedAccountId: "grant-" + w.connectionId, actionId: send, approvedByUserId: w.f.userId, fixed: { to: `p${i}@example.test`, subject: "x" }, variable: ["body"] })));
  assert.deepEqual(await options(call), ["once", "dont-allow"], "the task holds as many as it may");
  await clear();
  await w.hold(task.id, []);
  await w.mode("manual");
  assert.deepEqual(await options(call), ["once", "dont-allow"], "Manual");
});

test("an action whose kind the service does not name costs no card and never runs", async t => {
  const w = await world(t), task = await w.recurring();
  const entry = catalog.find(item => item.actionId === add)! as { operationType?: string };
  const before = entry.operationType;
  t.after(() => { entry.operationType = before; });
  const input = { actionId: add, input: { to: "boss@example.test", body: "x" } };
  assert.equal((await (await task.next()).step(input)).decision, "not-applicable", "a draft runs without asking");
  await w.policy(w.connectionId, add, "ask");
  for (const missing of [undefined, "unknown"]) {
    entry.operationType = missing;
    const run = await task.next();
    assert.match((await run.step(input)).reason, /needs approval/, String(missing));
    assert.equal(await w.slots(), 0);
    await assert.rejects(async () => w.connectors.connector_execute_action.execute!(input as never, run.ctx), /did not identify the action's operation type/);
  }
});

test("Don't allow ends asking for that action on that account, and a later step may still ask", async t => {
  const w = await world(t), other = await w.account("Sales", "personal", undefined, "googlesheets"), task = await w.recurring(), run = await task.next();
  await w.policy(other, append, "ask");
  const first = await run.step(), declined = await first.answer("dont-allow");
  assert.equal(declined.error, STEP_ANSWERS["dont-allow"]);
  assert.match(declined.error!, /^This action needs approval\./, "counts as a step the run could not do");
  const again = await run.step(w.to("someone@example.test"));
  assert.match(again.reason, /needs approval/);
  const later = await run.step({ actionId: append, input: { spreadsheetId: "sales", range: "A1", values: [["Lamp", 40]] } });
  assert.equal(later.decision, "user-approval");
  assert.equal((await later.answer("once")).sent, 1);
  assert.equal((await (await task.next()).step()).decision, "user-approval", "the next run may ask");
});

test("silence, a lost card or another message ends all asking for the run", async t => {
  const w = await world(t), other = { actionId: trash, input: { id: "1" } };
  const expired = await (await w.recurring()).next(), step = await expired.step();
  await db.update(cache).set({ expiresAt: new Date(0) }).where(and(eq(cache.keyPrefix, "scheduled-budget"), eq(cache.cacheKey, step.id)));
  assert.equal(await step.choose("once"), undefined, "too late");
  await expireScheduledBudgets();
  assert.equal((await step.settle()).error, STEP_ANSWERS.expired);
  assert.match((await expired.step(other)).reason, /needs approval/);

  const lost = await (await w.recurring()).next(), unseen = await lost.step(call, { lost: true });
  assert.equal(unseen.skipped, true, "nobody waits for a card that was never shown");
  assert.equal((await unseen.settle()).error, STEP_ANSWERS.unavailable);
  assert.match((await lost.step(other)).reason, /needs approval/);

  const chat = await (await w.recurring({ contextMode: "conversation" })).next(), open = await chat.step();
  assert.match(open.prompt, /If you write something else first/);
  assert.equal(await messageScheduledBudget(chat.ctx.session.auth.current, "What is the weather?"), null);
  assert.equal((await open.settle()).error, STEP_ANSWERS.message);
  assert.match((await chat.step(other)).reason, /needs approval/);
  assert.equal(w.sent.length, 0);
});

test("typing a button's words or number answers the card", async t => {
  const w = await world(t);
  for (const [text, sent, held] of [["Only this time", 1, 0], ["2", 1, 1], ["Don’t allow".replace("’", "'"), 0, 0]] as const) {
    const task = await w.recurring({ contextMode: "conversation" }), run = await task.next(), step = await run.step();
    assert.ok(await messageScheduledBudget(run.ctx.session.auth.current, text), text);
    assert.deepEqual([(await step.settle()).sent, (await w.held(task.id)).length], [sent, held], text);
  }
});

test("a run asks one thing at a time and at most five times", async t => {
  const w = await world(t), task = await w.recurring(), run = await task.next();
  const first = await run.step();
  const parallel = await run.step(w.to("someone@example.test"));
  assert.equal(parallel.reason, WAIT_FOR_ANSWER);
  const overlap = await (await task.next()).step();
  assert.match(overlap.reason, /needs approval/, "another run of this task leaves the open card alone");
  assert.equal((await w.cards()).length, 1);
  await first.answer("once");
  for (let i = 2; i <= 5; i++) assert.equal((await (await run.step(w.to(`p${i}@example.test`))).answer("once")).sent, 1, String(i));
  assert.match((await run.step(w.to("p6@example.test"))).reason, /needs approval/);
  assert.equal(w.sent.length, 5);
});

test("only the creator's first answer counts", async t => {
  const w = await world(t), someone = await makeTestUser();
  t.after(() => db.delete(tables.user).where(eq(tables.user.id, someone)));
  await makeTestMember(w.f.orgId, someone);
  const task = await w.recurring(), run = await task.next(), step = await run.step();
  for (const who of [{ userId: someone, memberId: `m-${w.f.orgId}-${someone}` }, { orgId: randomUUID() }, { channel: "waka-telegram" }, { memberId: randomUUID() }]) {
    assert.equal(await step.choose("once", who), undefined);
  }
  assert.equal(await step.choose("continue"), undefined, "not a choice on this card");
  assert.equal(w.answers.length, 0);
  await Promise.all([step.choose("once"), step.choose("always"), step.choose("dont-allow"), step.choose("once")]);
  assert.equal(w.answers.length, 1, "four clicks at once answer once");
  await expireScheduledBudgets();
  assert.equal(w.answers.length, 1);
  await step.settle();
  assert.equal(await step.choose("once"), undefined);
  assert.equal(w.answers.length, 1);
});

test("an answer that Eve did not take can be given again", async t => {
  const w = await world(t), run = await (await w.recurring()).next(), step = await run.step();
  w.respond.mock.mockImplementationOnce(async () => { throw new Error("offline"); });
  await assert.rejects(step.choose("once"));
  assert.equal((await step.answer("once")).sent, 1);
});

test("another chat member's or a made-up answer never approves a step", async t => {
  const w = await world(t), run = await (await w.recurring()).next(), step = await run.step();
  await step.choose("once");
  const [answer] = w.answers, principal = run.ctx.session.auth.current!;
  const { response } = w.connectors.connector_execute_action.approval as unknown as { response(ctx: unknown): Promise<{ status: string }> };
  const decide = (auth: unknown) => inEve(async () => (await response({ session: run.ctx.session, request: { interactionId: step.interactionId, principal, callId: step.card.callId }, response: { principal: auth, decision: "approve" } })).status, run.container);
  const attributes = answer!.auth.attributes;
  assert.notEqual(await decide(principal), "allowed", "the run cannot approve for itself");
  assert.notEqual(await decide({ ...answer!.auth, attributes: { ...attributes, scheduledAnswer: randomUUID() } }), "allowed", "an answer to another card");
  assert.notEqual(await decide({ ...answer!.auth, principalId: randomUUID() }), "allowed");
  assert.notEqual(await decide({ ...answer!.auth, attributes: { ...attributes, scheduledOccurrenceId: randomUUID() } }), "allowed", "another run");
  assert.equal(await decide(answer!.auth), "allowed");
});

test("the account, its settings, the task and the person are checked again at the click and when the call runs", async t => {
  const w = await world(t);
  const connection = (values: Partial<typeof tables.connection.$inferInsert>) => db.update(tables.connection).set(values).where(eq(tables.connection.id, w.connectionId));
  const cases: [string, "click" | "call", (id: string) => Promise<unknown>, () => Promise<unknown>][] = [
    ["reconnected", "call", () => connection({ connectedAccountId: "other" }), () => connection({ connectedAccountId: "grant-" + w.connectionId })],
    ["turned off", "call", () => w.policy(w.connectionId, send, "off"), () => w.policy(w.connectionId, send, null)],
    ["paused", "click", id => editTrackedReminder({ organizationId: w.f.orgId, userId: w.f.userId }, "web", "web", id, { status: "paused" }), async () => {}],
    ["cancelled", "click", id => cancelTrackedReminder({ organizationId: w.f.orgId, userId: w.f.userId }, "web", "web", id, "personal"), async () => {}],
  ];
  for (const [why, when, change, back] of cases) {
    const task = await w.recurring(), step = await (await task.next()).step();
    await change(task.id);
    await step.choose("once");
    if (when === "click") assert.equal(w.answers.at(-1)!.optionId, "deny", why);
    const done = await step.settle();
    assert.deepEqual([done.ok, done.sent], [false, 0], why);
    await back();
  }
  const step = await (await (await w.recurring()).next()).step();
  await db.delete(tables.member).where(eq(tables.member.id, w.f.memberId));
  await step.choose("once").catch(() => {});
  assert.notEqual(w.answers.at(-1)?.interactionId === step.interactionId && w.answers.at(-1)?.optionId, "approve", "left the team");
  assert.equal(w.sent.length, 0);
});

test("Always counts once when the task or the team's rules changed while the card waited", async t => {
  const w = await world(t), who = { organizationId: w.f.orgId, userId: w.f.userId };
  for (const [why, change, back] of [
    ["another instruction", (id: string) => editTrackedReminder(who, "web", "web", id, { instruction: "Send it to someone else." }), async () => {}],
    ["Manual", () => w.mode("manual"), () => db.update(tables.organization).set({ metadata: null }).where(eq(tables.organization.id, w.f.orgId))],
  ] as const) {
    const task = await w.recurring(), step = await (await task.next()).step();
    assert.ok(step.options!.includes("always"), why);
    await change(task.id);
    const done = await step.answer("always");
    assert.deepEqual([done.ok, done.sent], [true, 1], why);
    assert.deepEqual(await w.held(task.id), [], why);
    await back();
  }
});

test("a team task that reports to its creator's private chat asks there too", async t => {
  const w = await world(t, "team");
  const task = await w.recurring({ visibility: "org" }), step = await (await task.next()).step();
  assert.equal((await step.answer("always")).sent, 1);
  assert.equal((await w.held(task.id)).length, 1);
  await w.covered((await task.next()).ctx, "a later run of the team task");
});

test("a call that cannot be shown safely or has wrong inputs costs no card", async t => {
  const w = await world(t), run = await (await w.recurring()).next();
  const wrong = await run.step({ actionId: send, input: { to: "boss@example.test", nonsense: 1 } });
  assert.match(wrong.reason, /Accepted fields: to, cc, subject, body/);
  assert.equal(await w.slots(), 0);

  // A Slack direct message shows the beginning and opens the rest. Without a way to open all of it, nothing is approved unseen.
  const { ctx } = await w.run([], w.connectionId, "personal", "DDM:123.456"), slack = w.session(ctx);
  const long = await slack.step({ ...call, input: { ...call.input, body: "All good. ".repeat(60_000) } });
  assert.match(long.reason, /needs approval/);
  assert.equal(await w.slots(), 0);
  const short = await slack.step();
  assert.deepEqual(short.options, ["once", "dont-allow"], "this task runs once");
  await short.choose("once", { channel: "waka-slack" });
  assert.equal((await short.settle()).sent, 1);
});

test("goals, event handlers, comments, subagents, rooms, iMessage and batches are refused exactly as before", async t => {
  const w = await world(t), run = await (await w.recurring()).next(), ctx = run.ctx, current = ctx.session.auth.current!;
  const refusal = (app: string) => ({ type: "denied", reason: `This action needs approval. Ask the person to request it in their ${app} chat. If you get everything the task needs another way, call report_problem with outcome completed.` });
  const { mayAsk } = await import("./scheduled-ask");
  const may = (extra: Record<string, unknown> = {}, authenticator = "waka-web", parent?: object) =>
    mayAsk({ parent, auth: { current: { ...current, authenticator, attributes: { ...current.attributes, ...extra } } } } as never);
  assert.equal(may(), true);
  assert.equal(may({ goalId: "goal" }), false, "a goal");
  assert.equal(may({ eventRunId: "event" }), false, "an event handler");
  assert.equal(may({ eventRunId: "event", googleCommentFileId: "file" }), false, "a comment in a file");
  assert.equal(may({}, "waka-web", { sessionId: "parent" }), false, "a subagent");
  assert.equal(may({}, "waka-imessage"), false, "iMessage");
  assert.equal(may({ threadId: "D1:1.1" }, "waka-slack"), true, "a Slack direct message");
  for (const threadId of ["C1:1.1", "G1:1.1"]) assert.equal(may({ threadId }, "waka-slack"), false, "a Slack channel");
  for (const teamsConversationType of ["channel", "groupChat"]) assert.equal(may({ teamsConversationType }, "waka-teams"), false, "a Teams room");
  assert.equal(may({ teamsConversationType: "personal" }, "waka-teams"), true);
  assert.equal(may({ scheduledRecipientMemberId: "" }), false, "nobody to ask");

  const batch = approvalCard(w.connectors.connector_execute_batch, { service: "gmail", items: [{ actionId: send, input: call.input }, { actionId: send, input: call.input }] }, ctx);
  assert.deepEqual(await inEve(() => batch.request(), run.container), refusal("Web chat"));
  const team = await w.account("team@example.test", "team");
  for (const external of [false, true]) {
    const room = await w.run([], team, "org", "CPUBLIC");
    w.f.room.external = external;
    const result = await w.attempt(room.ctx, { ...call, account: "team@example.test" });
    if (!external) assert.deepEqual(result.decision, refusal("Slack"));
    assert.match(JSON.stringify(result.decision), /denied/, "external " + external);
    assert.equal(result.sent, 0);
    w.f.room.external = false;
  }
  assert.equal(await w.slots(), 0);
});

test("only runs that can ask are told to call the action. The others read what they read before", async t => {
  const w = await world(t);
  const old = " If an action needs human approval, skip it on this run, report it with report_problem, and ask the owner to request it in chat.";
  const { trigger } = await (await w.recurring()).next();
  assert.match(trigger, /shows them a card here, and this run waits for the answer/);
  assert.match(trigger, /first do everything that does not depend on that step/);
  assert.match(trigger, /Never say that a step is done before its call succeeded/);
  assert.ok(!trigger.includes(old));
  const { scheduledTriggerText } = await import("./scheduled-run");
  const job = { title: "T", instruction: "I", scheduledAt: new Date(), timeZone: "UTC", target: { platform: "slack" }, aisaBudgetMicros: null, visibility: "org", contextMode: "task" } as never;
  assert.ok(scheduledTriggerText(job).includes("explain them in your reply." + old));
});

test("a card whose session is gone is closed instead of being tried for ever", async t => {
  const w = await world(t), run = await (await w.recurring()).next(), step = await run.step();
  assert.equal(await db.$count(cache, and(eq(cache.keyPrefix, "connector-action-target"), like(cache.value, "%" + w.connectionId + "%"))), 1);
  await db.update(cache).set({ expiresAt: new Date(0) }).where(eq(cache.cacheKey, step.id));
  w.respond.mock.mockImplementation(async () => { throw new SessionStrandedError({ sessionId: run.ctx.session.id, code: "stranded" } as never); });
  await expireScheduledBudgets();
  assert.deepEqual([(await w.cards()).length, await w.slots()], [0, 0]);
  assert.equal(await db.$count(cache, and(eq(cache.keyPrefix, "connector-action-target"), like(cache.value, "%" + w.connectionId + "%"))), 0, "the content of the step is gone too");
  await closeScheduledBudget(step.interactionId);
});
