import { cancelReminder, createReminder, db, ensureChat, readParts, scheduledTriggerOf, tables, webThreadId } from "@waka/db";
import { and, eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire, registerHooks } from "node:module";
import { after, before, test } from "node:test";

import { sessions } from "eve/server";

import { GET } from "../../app/api/orgs/[orgId]/runs/[runId]/route";
import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { getReminderDetailForOrg } from "../../lib/api/reminders-api";
import { setActiveOrgResolverForTests, setSessionResolverForTests } from "../../lib/auth/session-user";
import { clearStoppedRuns, dropStopNotices, readStopNotice, readStoppedRun, saveStopNotice } from "../../lib/stopped-runs";
import scheduledHook from "../hooks/scheduled";
import reportProblem from "../tools/report_problem";
import { continueRun as sendContinued, continueRunInThread as sendInThread } from "./continued-run";
import { runSteps, stepRequested, stepSettled, stepsOf, stepsRecovered } from "./run-steps";
import { closeScheduledBudget, showScheduledBudget } from "./scheduled-budget";
import { dispatchDueReminders } from "./scheduled-run";
import { failScheduledRun, failureCopy, recordScheduledOutcome, unfinishedRunLine } from "./scheduled-result";
import { needsUserApproval } from "./tool-support";
import { turnMark } from "./turn-limits";
import { settleWebScheduledRun } from "./web-scheduled";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const { SessionKey } = requireEve("#context/keys.js");
const { createChannelOperations } = requireEve("#channel/channel-operations.js");
const { routeDeliverPayload } = requireEve("#subagents/hitl-proxy.js");
const { resolveHumanIntake } = requireEve("#harness/hitl/default-intake.js");
const { sessionView } = requireEve("#harness/session-machine/commit.js");
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
const { emptySessionView, foldLine } = requireEve("#protocol/session-projection/fold.js");
const { snapshotOf } = requireEve("#protocol/session-projection/session-view.js");

const [orgId, otherOrgId, userId, bobId, memberId] = Array.from({ length: 5 }, () => randomUUID());
const ada = { orgId, userId };
const PREFIX = "openwaka:stopped-run";
/** Continues the run with a message that is accepted, and gives its context. */
const continueRun = (member: typeof ada, runId: string, messageId: string) => sendContinued(member, runId, messageId, async (context) => context);

before(async () => {
  process.env.CHANNEL_SECRET_KEY = "stopped-run-tests-only";
  process.env.BETTER_AUTH_URL = "https://waka.example";
  for (const id of [orgId, otherOrgId]) await db.insert(tables.organization).values({ id, name: "Stopped runs", slug: id });
  for (const id of [userId, bobId]) await db.insert(tables.user).values({ id, name: "Member", email: `${id}@example.test`, emailVerified: true, timeZone: "UTC", locale: "en" });
  await db.insert(tables.member).values([
    { id: memberId, organizationId: orgId, userId, role: "member" },
    { id: randomUUID(), organizationId: orgId, userId: bobId, role: "admin" },
    // Ada is in both teams. The run belongs to the first.
    { id: randomUUID(), organizationId: otherOrgId, userId, role: "admin" },
  ]);
});
after(async () => {
  setSessionResolverForTests();
  await clearStoppedRuns({ orgId });
  for (const id of [orgId, otherOrgId]) await db.delete(tables.organization).where(eq(tables.organization.id, id));
  for (const id of [userId, bobId]) await db.delete(tables.user).where(eq(tables.user.id, id));
  await db.$client.end();
});

/** A real due run whose hook events can be played inside one Eve session. */
async function dueRun(visibility: "personal" | "org" = "personal", title = "Weekly sales report") {
  const chat = await ensureChat({ platform: "web", channelId: webThreadId(memberId), threadRootId: memberId, organizationId: orgId, chatType: "p2p" });
  const at = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 60_000);
  const task = await createReminder({ organizationId: orgId, createdByUserId: userId, chatId: chat.id, title, instruction: "Send the report.",
    visibility, timeZone: "UTC", schedule: { kind: "once", at: at.toISOString().slice(0, 16) }, now: new Date(at.getTime() - 60_000) });
  const jobs: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
  await dispatchDueReminders(async (job) => { jobs.push(job); }, undefined, { reminderIds: [task.id] });
  const auth = jobs[0]!.auth;
  const attrs = auth.attributes as Record<string, unknown>;
  const [segmentId, runId] = [String(attrs.scheduledSegmentId), String(attrs.scheduledOccurrenceId)];
  const session = { id: randomUUID(), auth: { current: auth, initiator: auth }, turn: { id: "turn" } };
  const view = emptySessionView();
  const context = new ContextContainer();
  context.set(SessionKey, session);
  const inside = <T>(work: () => T): Promise<Awaited<T>> => contextStorage.run(context, work);
  async function play(type: string, data: object) {
    foldLine(view, { facts: [{ type, data }] }, view.position, { retention: "operational" });
    const ctx = { session, view: snapshotOf(view), cancel() {}, end() {} };
    const handler = Reflect.get(scheduledHook.events, type);
    if (handler) await inside(() => handler({ type, data }, ctx));
  }
  await play("turn.started", { turnId: "turn", follows: null, cause: { deliveryId: "d" } });
  const call = async (callId: string, name: string, input: unknown, settled?: object) => {
    await play("call.requested", { callId, owner: { turnId: "turn" }, capability: { kind: "tool", name }, input });
    if (settled) await play("call.settled", { callId, ...settled });
  };
  const report = (outcome: string) => inside(() => dynamicEvaluate(reportProblem)({ session }).execute({ outcome, problem: "other", what: "The send needs approval" }, { session }));
  const record = async () => (await readStoppedRun(ada, runId))?.run ?? null;
  return { auth, taskId: task.id, segmentId, runId, play, call, report, inside, record,
    url: `https://waka.example/reminders/${task.id}?tab=runs&run=${runId}&org=${orgId}` };
}

const rows = async () => (await db.select().from(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, PREFIX)))
  .filter(({ value }) => value.includes(orgId));

async function open(user: string, org: string, runId: string) {
  setSessionResolverForTests(async () => user);
  const response = await GET(new Request("http://localhost"), { params: Promise.resolve({ orgId: org, runId }) });
  return { status: response.status, body: await response.json() };
}

test("a run refused an approval delivers its reply with the link and can be continued", async () => {
  const run = await dueRun();
  await run.call("read", "read_file", { path: "sales.csv" }, { outcome: "completed", output: { text: "…" } });
  const refusal = needsUserApproval({ current: run.auth } as never);
  assert.ok(typeof refusal === "object");
  // Refused by its policy before it starts, and by a tool that checks once it runs.
  await run.call("send", "send_email", { to: "team@example.test" }, { outcome: "rejected", cause: { policy: "approval" }, output: { message: refusal.reason } });
  await run.call("api", "call_api", { path: "/orders" }, { outcome: "failed", error: { message: refusal.reason } });
  // The run does not report the gap: the refusal alone leaves it unfinished.
  const sent: { text: string; link?: unknown }[] = [];
  await run.inside(() => settleWebScheduledRun(run.auth, null, "The report is ready but not sent.", async (message) => { sent.push(message); }));
  await run.play("turn.settled", { turnId: "turn", outcome: "completed" });

  assert.deepEqual(sent.map(({ text, link }) => ({ text, link })), [{ text: "The report is ready but not sent.",
    link: { organizationId: orgId, label: "View this run", path: `/reminders/${run.taskId}?tab=runs&run=${run.runId}`, stopped: true, hint: "You can continue it from the run page." } }]);
  const record = await run.record();
  assert.equal(record?.reason, "approval_required");
  assert.deepEqual(record?.steps?.map(({ name, outcome }) => [name, outcome]), [["read_file", "done"], ["send_email", "needs_approval"], ["call_api", "needs_approval"]]);
  const text = await continueRun(ada, run.runId, "m1");
  assert.match(text!, /- FINISHED: read_file \{"path":"sales\.csv"\}/);
  assert.match(text!, /- NOT DONE, NEEDED APPROVAL: send_email \{"to":"team@example\.test"\}/);
  assert.match(text!, /It already sent: "The report is ready but not sent\."/);
  assert.doesNotMatch(text!, /(FINISHED|UNCONFIRMED|ERROR): (send_email|call_api)/);
  // In a room others can read, what the run sent stays out.
  await saveStopNotice(run.runId, "slack:C1:" + run.runId);
  const shared = await continueRunInThread(ada, "slack:C1:" + run.runId, "m2", SHARED, idle);
  assert.match(shared!, /- FINISHED: read_file\n/);
  assert.doesNotMatch(shared!, /not sent|It already sent/);
});

test("a refused run that then resolves every gap is finished", async () => {
  const run = await dueRun();
  const refusal = needsUserApproval({ current: run.auth } as never);
  assert.ok(typeof refusal === "object");
  const refuse = (id: string) => run.call(id, "send_email", {}, { outcome: "rejected", cause: { policy: "approval" }, output: { message: refusal.reason } });
  await refuse("send");
  await run.report("completed");
  assert.deepEqual(await run.inside(() => unfinishedRunLine(run.segmentId)), { line: "", stopped: false });
  // Another refusal is a new gap, and does not soften a task reported as blocked.
  await refuse("again");
  assert.match((await run.inside(() => unfinishedRunLine(run.segmentId))).line, /View this run/);
  await run.report("blocked");
  await refuse("last");
  const segment = await db.query.message.findFirst({ where: { id: run.segmentId }, columns: {}, with: { turn: { columns: { parts: true } } } });
  assert.equal(scheduledTriggerOf(readParts(segment!.turn.parts))?.taskOutcome, "blocked");
});

test("a run refused once that gets there another way and ends silently is finished, and nobody hears of it", async () => {
  const run = await dueRun();
  const refusal = needsUserApproval({ current: run.auth } as never);
  assert.ok(typeof refusal === "object");
  assert.match(refusal.reason, /call report_problem with outcome completed/);
  await run.call("send", "call_api", { method: "POST", path: "/search" }, { outcome: "rejected", cause: { policy: "approval" }, output: { message: refusal.reason } });
  await run.call("read", "read_file", { path: "sales.csv" }, { outcome: "completed", output: { text: "…" } });
  await run.inside(() => settleWebScheduledRun(run.auth, null, "", async () => assert.fail("a silent run sends nothing")));
  await run.play("turn.settled", { turnId: "turn", outcome: "completed" });
  const [history] = (await getReminderDetailForOrg({ organizationId: orgId, userId, role: "member" }, run.taskId))!.runs;
  assert.deepEqual([history!.taskOutcome, history!.reason ?? null, history!.continuable ?? false], ["completed", null, false]);
  assert.equal(await run.record(), null);
});

test("a run is marked when it did some work, not when it only ended silently, reported a problem or remembered something", async () => {
  const used = async (...names: string[]) => {
    const run = await dueRun();
    for (const name of names) await run.call(name, name, {}, { outcome: "completed", output: {} });
    await run.play("turn.settled", { turnId: "turn", outcome: "completed" });
    const segment = await db.query.message.findFirst({ where: { id: run.segmentId }, columns: {}, with: { turn: { columns: { parts: true } } } });
    return scheduledTriggerOf(readParts(segment!.turn.parts))?.usedTool ?? false;
  };
  assert.deepEqual([await used(), await used("no_reply", "report_problem", "task__add", "organization__read"), await used("no_reply", "web_search")], [false, false, true]);
});

test("a result posted in a chat app is said to be there, without its text", async () => {
  for (const [platform, name] of [["slack", "Slack"], ["teams", "Microsoft Teams"]] as const) {
    const run = await dueRun("org");
    await run.report("partial");
    await run.inside(() => settleWebScheduledRun(run.auth, null, "Sales rose 4%.", async () => {}));
    await run.play("turn.settled", { turnId: "turn", outcome: "completed" });
    const chat = await ensureChat({ platform, channelId: randomUUID(), threadRootId: "", organizationId: orgId, chatType: "group" });
    await db.update(tables.reminder).set({ chatId: chat.id }).where(eq(tables.reminder.id, run.taskId));
    const occurrence = await db.query.reminderOccurrence.findFirst({ where: { id: run.runId } });
    await db.update(tables.message).set({ chatId: chat.id }).where(eq(tables.message.turnId, occurrence!.messageId!));
    const text = await continueRun(ada, run.runId, "m1");
    assert.match(text!, new RegExp(`already posted a message in this task's ${name} chat.*Do not post it there again\\.`));
    assert.doesNotMatch(text!, /Sales rose/);

    await db.update(tables.message).set({ status: "unknown", error: "teams_delivery_unknown", finishedAt: null }).where(and(eq(tables.message.turnId, occurrence!.messageId!), eq(tables.message.role, "assistant")));
    assert.match((await continueRun(ada, run.runId, "m1"))!, platform === "teams" ? /may have posted its result in this task's Microsoft Teams chat/ : /(may have|already) posted/);

    await db.update(tables.message).set({ parts: [], error: "whatsapp_awaiting_reply" }).where(and(eq(tables.message.turnId, occurrence!.messageId!), eq(tables.message.role, "assistant")));
    assert.match((await continueRun(ada, run.runId, "m1"))!, /has a result to send in this task's WhatsApp chat/);
  }
});

test("a cancelled run keeps its steps and marks the ones nothing confirmed", async () => {
  const run = await dueRun();
  await run.call("a", "send_email", { to: "one@example.test" }, { outcome: "completed", output: { id: "sent" } });
  await run.call("b", "send_email", { to: "two@example.test" }, { outcome: "interrupted", reason: "turn-cancelled" });
  await run.call("c", "slack_post", { text: "x".repeat(20_000) });
  await run.call("d", "update_sheet", {}, { outcome: "failed", error: { message: "timeout" } });
  await run.call("e", "write_doc", {}, { outcome: "completed", output: { ok: false } });
  await run.play("turn.settled", { turnId: "turn", outcome: "cancelled" });
  const record = await run.record();
  assert.equal(record?.reason, "eve_turn_cancelled");
  assert.deepEqual(record?.steps?.map((step) => step.outcome), ["done", "unsure", "unsure", "failed", "failed"]);
  assert.ok(record!.steps![2]!.input!.length <= 301, "a large input is shortened");
  const text = await continueRun(ada, run.runId, "m1");
  assert.match(text!, /- UNCONFIRMED: send_email \{"to":"two@example\.test"\}/);
  assert.match(text!, /UNCONFIRMED or ERROR step may have taken effect\..*ask the person first/);
});

test("a run that pauses for an approval keeps what it waited for; a failed run keeps its error", async () => {
  const paused = await dueRun("org");
  await paused.call("send", "send_email", { to: "team@example.test" });
  await paused.play("interaction.opened", { interactionId: "i", subject: { callId: "send" }, request: { kind: "approval", prompt: "Send this email?" } });
  await paused.play("turn.paused", { turnId: "turn", awaiting: [{ interactionId: "i" }] });
  await paused.play("call.settled", { callId: "send", outcome: "interrupted" });
  await paused.play("turn.settled", { turnId: "turn", outcome: "cancelled" });
  const record = await paused.record();
  assert.deepEqual([record?.reason, record?.waitingFor, record?.steps?.[0]?.outcome], ["approval_required", "Send this email?", "needs_approval"]);

  const failed = await dueRun();
  await failed.play("turn.settled", { turnId: "turn", outcome: "failed", error: { code: "server_error", message: "down" } });
  assert.deepEqual(await failed.record(), { reason: "server_error", steps: [], dropped: 0 });
  assert.match((await continueRun(ada, failed.runId, "m1"))!, /It took no steps\./);

  const done = await dueRun();
  await done.play("turn.settled", { turnId: "turn", outcome: "completed" });
  assert.equal(await done.record(), null, "a finished run is not kept");
});

test("calls of a step that was interrupted and run again stay in the list, in order", async () => {
  // The scheduled task's state goes back to a checkpoint while its view keeps every call.
  for (const ending of ["retried", "given up"]) {
    const run = await dueRun();
    const refusal = needsUserApproval({ current: run.auth } as never);
    assert.ok(typeof refusal === "object");
    await run.call("read", "read_file", { path: "sales.csv" }, { outcome: "completed", output: { text: "…" } });
    const checkpoint = await run.inside(() => structuredClone(runSteps.get()));
    await run.call("one", "send_email", { to: "one@example.test" }, { outcome: "completed", output: { id: "sent" } });
    await run.call("two", "send_email", { to: "two@example.test" });
    await run.call("bad", "update_sheet", {}, { outcome: "failed", error: { message: "timeout" } });
    await run.call("script", "bash", { command: "python send.py" }, { outcome: "completed", output: { status: "completed", exitCode: 1 } });
    await run.call("policy", "call_api", {}, { outcome: "rejected", output: { message: refusal.reason } });
    await run.call("other", "call_api", {}, { outcome: "rejected", output: { message: "Not allowed." } });
    await run.play("call.requested", { callId: "invalid", owner: { turnId: "turn" }, capability: { kind: "tool", name: "write_doc" }, inputError: { code: "INVALID_TOOL_INPUT", message: "x" } });
    await run.play("call.settled", { callId: "invalid", outcome: "failed", error: { code: "INVALID_TOOL_INPUT", message: "x" } });
    await run.play("call.requested", { callId: "skill", owner: { turnId: "turn" }, capability: { kind: "skill", name: "reports" }, input: {} });
    await run.call("ask", "publish_doc", {});
    await run.play("interaction.opened", { interactionId: "i", subject: { callId: "ask" }, request: { kind: "approval", prompt: "Publish?" } });
    await run.inside(() => runSteps.update(() => checkpoint));
    await run.play("interaction.settled", { interactionId: "i", outcome: "abandoned" });
    for (const callId of ["two", "ask"]) await run.play("call.settled", { callId, outcome: "abandoned", reason: "step-interrupted" });
    if (ending === "retried") {
      await run.play("model.requested", { runId: "again", owner: { turnId: "turn" } });
      assert.equal(await run.inside(() => stepsOf(run.segmentId)?.steps.length), 9, "a channel that saves first has them too");
      await run.call("last", "read_file", { path: "costs.csv" }, { outcome: "completed", output: {} });
    }
    await run.play("turn.settled", ending === "retried" ? { turnId: "turn", outcome: "cancelled" }
      : { turnId: "turn", outcome: "failed", error: { code: "STEP_INTERRUPTED", message: "x" } });
    const record = await run.record();
    assert.deepEqual(record?.steps?.map(({ name, outcome }) => [name, outcome]), [
      ["read_file", "done"], ["send_email", "done"], ["send_email", "unsure"], ["update_sheet", "failed"], ["bash", "failed"],
      ["call_api", "needs_approval"], ["call_api", "not_run"], ["write_doc", "not_run"], ["publish_doc", "needs_approval"],
      ...(ending === "retried" ? [["read_file", "done"]] : []),
    ]);
    assert.equal(record?.dropped, 0);
    assert.match((await continueRun(ada, run.runId, "m1"))!, /- UNCONFIRMED: send_email \{"to":"two@example\.test"\}/);
  }
});

test("a run whose first step was interrupted gets its list back, and no other turn gets one", async () => {
  const run = await dueRun();
  await run.call("one", "send_email", { to: "one@example.test" }, { outcome: "completed", output: { id: "sent" } });
  await run.inside(() => runSteps.update(() => null));
  await run.play("model.requested", { runId: "again", owner: { turnId: "turn" } });
  assert.deepEqual(await run.inside(() => stepsOf(run.segmentId)?.steps.map((step) => step.id)), ["one"]);
  // The list of an earlier turn is not this run's.
  await run.inside(() => runSteps.update(() => ({ segmentId: "earlier", steps: [], dropped: 0 })));
  await run.play("turn.settled", { turnId: "turn", outcome: "cancelled" });
  assert.deepEqual((await run.record())?.steps?.map(({ name, outcome }) => [name, outcome]), [["send_email", "done"]]);

  const attrs = run.auth.attributes as Record<string, string>;
  for (const change of [{ eventRunId: "event" }, { goalId: "goal" }, { scheduledOccurrenceId: "" }, { scheduledSegmentId: "" }]) {
    const other = await dueRun();
    Object.assign(other.auth.attributes, { ...attrs, ...change });
    await other.inside(() => runSteps.update(() => null));
    await other.play("model.requested", { runId: "again", owner: { turnId: "turn" } });
    assert.equal(await other.inside(() => runSteps.get()), null, JSON.stringify(change));
  }
});

test("a lost call is not confused with one left out of a full list", () => {
  const seen = Array.from({ length: 104 }, (_, i) => ({ id: "c" + i, name: "tool", input: { i }, invalid: false, outcome: "completed", output: "ok" }));
  let steps = { segmentId: "s", steps: [], dropped: 0 } as NonNullable<ReturnType<typeof runSteps.get>>;
  for (const { id, name, input } of seen) if (id !== "c102") steps = stepSettled(stepRequested(steps, id, name, input), id, "completed", "ok");
  assert.deepEqual([steps.dropped, steps.steps[0]!.id], [3, "c3"]);
  assert.equal(stepsRecovered(steps, seen.filter(({ id }) => id !== "c102")), steps, "nothing is lost");
  const recovered = stepsRecovered(steps, seen);
  assert.deepEqual([recovered.steps.length, recovered.dropped, recovered.steps[0]!.id], [100, 4, "c4"]);
  assert.deepEqual(recovered.steps.slice(-3).map((step) => step.id), ["c101", "c102", "c103"]);
  assert.equal(stepsRecovered(recovered, seen), recovered);
});

test("a command counts as finished only when it ended without an error", () => {
  const outcome = (name: string, output: unknown) => {
    const run = stepRequested({ segmentId: "s", steps: [], dropped: 0 }, "c", name, {});
    return stepSettled(run, "c", "completed", output).steps[0]!.outcome;
  };
  assert.equal(outcome("bash", { status: "completed", exitCode: 0, stdout: "" }), "done");
  assert.equal(outcome("bash", { status: "completed", exitCode: 1, stdout: "" }), "failed");
  assert.equal(outcome("bash", { status: "completed", exitCode: 124, stdout: "" }), "unsure");
  assert.equal(outcome("bash", { status: "running", pid: 7 }), "unsure");
  assert.equal(outcome("bash", undefined), "unsure", "an output too large to keep");
  assert.equal(outcome("create_post", { status: "running" }), "done", "other tools use these fields for other things");
});

test("steps that were not recorded or left out are said to be missing", async () => {
  const run = await dueRun();
  await failScheduledRun(run.segmentId, "server_error", async () => {});
  assert.equal((await run.record())?.steps, null);
  assert.match((await continueRun(ada, run.runId, "m1"))!, /list is incomplete: its steps were not recorded\. Before any action/);
  let steps = { segmentId: "s", steps: [], dropped: 0 } as NonNullable<ReturnType<typeof runSteps.get>>;
  for (let i = 0; i < 103; i++) steps = stepSettled(stepRequested(steps, "c" + i, "tool", { i }), "c" + i, "completed", "ok");
  assert.deepEqual([steps.steps.length, steps.dropped, steps.steps[0]!.id], [100, 3, "c3"]);
});

test("a hook without session state neither fails the run nor invents steps", async (t) => {
  const run = await dueRun();
  t.mock.method(console, "warn", () => {});
  t.mock.method(runSteps, "update", () => { throw new Error("no session state"); });
  await run.play("turn.started", { turnId: "turn", follows: null, cause: { deliveryId: "d" } });
  await run.play("call.requested", { callId: "c", owner: { turnId: "turn" }, capability: { kind: "tool", name: "tool" }, input: {} });
  assert.deepEqual(await run.inside(() => stepsOf(run.segmentId)?.steps), []);
});

test("the notice says why in each language, with a link; continuing is offered only where it works", async () => {
  const expected = {
    en: "“Weekly sales report” stopped because it needs your approval.",
    zh: "「Weekly sales report」已停止，因为有一步需要你批准。",
    "pt-BR": "A automação “Weekly sales report” parou porque precisa da sua aprovação.",
    de: "„Weekly sales report“ wurde angehalten, weil Ihre Freigabe nötig ist.",
  } as const;
  const expectedShared = {
    en: "“Weekly sales report” stopped because a step needs approval.",
    zh: "「Weekly sales report」已停止，因为有一步需要批准。",
    "pt-BR": "A automação “Weekly sales report” parou porque uma etapa precisa de aprovação.",
    de: "„Weekly sales report“ wurde angehalten, weil ein Schritt eine Freigabe braucht.",
  } as const;
  const notice = async (reason: string, visibility?: "org", way?: "thread" | "chat" | "mention") => {
    const run = await dueRun(visibility);
    const got: { text: string; markdown: string }[] = [];
    await failScheduledRun(run.segmentId, reason, async (text, { markdown }) => { got.push({ text, markdown }); }, undefined, way);
    assert.equal(got.length, 1);
    return { ...got[0]!, run };
  };
  for (const locale of ["zh", "pt-BR", "de", "en"] as const) {
    await db.update(tables.user).set({ locale }).where(eq(tables.user.id, userId));
    const copy = failureCopy[locale];
    const on = await notice("approval_required");
    assert.equal(on.text, `${expected[locale]}\n\n${copy.resume} ${copy.viewRun}: ${on.run.url}`);
    assert.equal(on.markdown, `${expected[locale]}\n\n${copy.resume} [${copy.viewRun}](${on.run.url})`);
    // Others in the team read a team task's notice too, and only its creator can continue it.
    const shared = await notice("approval_required", "org");
    assert.equal(shared.text, `${expectedShared[locale]}\n\n${copy.resumeShared} ${copy.viewRun}: ${shared.run.url}`);
    const inThread = await notice("approval_required", undefined, "thread");
    assert.equal(inThread.markdown, `${expected[locale]}\n\n${copy.reply} [${copy.viewRun}](${inThread.run.url})`);
    const sharedThread = await notice("approval_required", "org", "thread");
    assert.equal(sharedThread.markdown, `${expectedShared[locale]}\n\n${copy.replyShared} [${copy.viewRun}](${sharedThread.run.url})`);
  }
  for (const reason of ["credits_exhausted", "low_balance_busy", "web_send_failed"]) {
    for (const way of [undefined, "thread", "chat", "mention"] as const) {
      const { text } = await notice(reason, undefined, way);
      assert.doesNotMatch(text, /continue it|Reply|@Setall/, reason);
      assert.match(text, /View this run: https/);
    }
  }
  // Only Teams leaves topping up out.
  assert.match((await notice("low_balance_busy")).text, /Retry later or add credits\./);
  assert.match((await notice("credits_exhausted")).text, /out of credits\. Ask an admin \(Member\) to add credits\./);
  assert.match((await notice("turn_limit_reached")).text, /raise the limit\.\n\nYou can continue it/);
});

test("in Teams a run that stopped for credits never asks for payment or names admins", async (t) => {
  const contact = { en: "Please contact a team admin.", zh: "请联系团队管理员。", "pt-BR": "Fale com um administrador da equipe.", de: "Wenden Sie sich an einen Team-Admin." };
  t.after(() => db.update(tables.user).set({ locale: "en" }).where(eq(tables.user.id, userId)));
  for (const locale of ["zh", "pt-BR", "de", "en"] as const) {
    await db.update(tables.user).set({ locale }).where(eq(tables.user.id, userId));
    for (const reason of ["credits_exhausted", "low_balance_busy"]) {
      const { segmentId } = await dueRun();
      const inWeb = await db.query.message.findFirst({ where: { id: segmentId }, columns: { chatId: true } });
      const chat = eq(tables.chat.id, inWeb!.chatId);
      await db.update(tables.chat).set({ platform: "teams" }).where(chat);
      const texts: string[] = [];
      try {
        await failScheduledRun(segmentId, reason, async (text, { markdown, outside }) => { texts.push(text, markdown, outside); });
      } finally {
        await db.update(tables.chat).set({ platform: "web" }).where(chat);
      }
      assert.equal(texts.length, 3);
      for (const text of texts) {
        // The link carries a random id, which can spell "pay".
        assert.doesNotMatch(text.replace(/https?:\/\/[^\s)]+/g, ""), /top.?up|add credits|pay|billing|充值|补充积分|付款|账单|adicion|recarga|Cobrança|Faturamento|auflad|aufzuladen|Abrechnung|Member/i);
        if (reason === "credits_exhausted") assert.ok(text.includes(contact[locale]), text);
      }
    }
  }
});

test("a run that belongs to no scheduled task, such as a request in a file comment, is not kept or linked", async () => {
  const run = await dueRun();
  await run.report("partial");
  await db.delete(tables.reminderOccurrence).where(eq(tables.reminderOccurrence.id, run.runId));
  await run.play("turn.settled", { turnId: "turn", outcome: "completed" });
  assert.deepEqual(await run.inside(() => unfinishedRunLine(run.segmentId)), { line: "", stopped: false });
  assert.deepEqual((await rows()).filter((row) => row.cacheKey === run.runId), []);
});

test("only the creator can continue; anyone else gets the same answer as for a run that does not exist", async () => {
  const run = await dueRun("org");
  await run.call("a", "send_email", { to: "secret@example.test" }, { outcome: "completed", output: {} });
  await run.play("turn.settled", { turnId: "turn", outcome: "cancelled" });
  assert.deepEqual(await open(userId, orgId, run.runId), { status: 200, body: { title: "Weekly sales report", continuedAt: null } });
  const missing = await open(bobId, orgId, "no-such-run");
  assert.deepEqual(missing, { status: 404, body: { error: "not_found" } });
  assert.deepEqual(await open(bobId, orgId, run.runId), missing, "an admin of the team");
  assert.deepEqual(await open(userId, otherOrgId, run.runId), missing, "the creator in another team");
  assert.deepEqual(await open(bobId, otherOrgId, run.runId), missing, "someone outside the team");
  assert.equal(await continueRun({ orgId, userId: bobId }, run.runId, "m1"), null);
  assert.equal(await continueRun({ orgId: otherOrgId, userId }, run.runId, "m1"), null);
  const seen = await getReminderDetailForOrg({ organizationId: orgId, userId: bobId, role: "admin" }, run.taskId);
  assert.equal(seen?.runs.length, 1);
  assert.equal(seen.runs[0]!.continuable, undefined);
  assert.equal((await readStoppedRun(ada, run.runId))?.continued, undefined, "a refused attempt leaves no mark");
});

test("a second message is told that work may have gone on; the same message sent again is not", async () => {
  const run = await dueRun();
  await run.play("turn.settled", { turnId: "turn", outcome: "cancelled" });
  assert.doesNotMatch((await continueRun(ada, run.runId, "first"))!, /already continued/);
  assert.doesNotMatch((await continueRun(ada, run.runId, "first"))!, /already continued/);
  assert.match((await continueRun(ada, run.runId, "second"))!, /An earlier message already continued this run at 20/);
  assert.match((await open(userId, orgId, run.runId)).body.continuedAt, /^20/);
  // A late save must not forget it.
  await run.play("turn.settled", { turnId: "turn", outcome: "cancelled" });
  assert.match((await continueRun(ada, run.runId, "third"))!, /already continued/);
});

const SHARED = { channel: "slack", shared: true, person: "<@UADA>" } as const;
const DIRECT = { ...SHARED, shared: false };
const idle = async () => false;
/** Replies in the thread with a message that is accepted, and gives its context. */
const continueRunInThread = (member: typeof ada, thread: string, messageId: string, reply: Parameters<typeof sendInThread>[3], busy: () => Promise<boolean>) =>
  sendInThread(member, thread, messageId, reply, busy, async (context) => context);

test("a reply under the notice brings the steps: names and outcomes in a shared room, everything in a direct chat", async () => {
  const thread = "slack:C1:" + randomUUID();
  const run = await dueRun("org");
  await run.call("a", "send_email", { to: "secret@example.test" }, { outcome: "completed", output: {} });
  await run.call("b", "write_doc", { text: "private" });
  await run.play("interaction.opened", { interactionId: "i", subject: { callId: "b" }, request: { kind: "approval", prompt: "Publish the private numbers?" } });
  await run.play("turn.paused", { turnId: "turn", awaiting: [{ interactionId: "i" }] });
  await run.play("turn.settled", { turnId: "turn", outcome: "cancelled" });
  await saveStopNotice(run.runId, thread);

  assert.equal(await continueRunInThread({ orgId, userId: bobId }, thread, "m0", SHARED, idle), null, "an admin of the team");
  assert.equal(await continueRunInThread({ orgId: otherOrgId, userId }, thread, "m0", SHARED, idle), null, "the creator in another team");
  assert.equal(await continueRunInThread(ada, thread + "1", "m0", SHARED, idle), null, "another thread");
  assert.equal(await continueRunInThread(ada, thread, "m0", SHARED, async () => true), null, "an open request there comes first");
  assert.equal((await readStoppedRun(ada, run.runId))?.continued, undefined, "none of them used the notice");

  const shared = (await continueRunInThread(ada, thread, "m1", SHARED, idle))!;
  assert.match(shared, /a reply from <@UADA>.*their own scheduled task/);
  assert.match(shared, /Only <@UADA> can continue this run/);
  assert.match(shared, /Task: "Weekly sales report"/);
  assert.match(shared, /- FINISHED: send_email\n- NOT DONE, NEEDED APPROVAL: write_doc\n/);
  assert.doesNotMatch(shared, /secret@|private|Send the report|already continued/);
  assert.equal(await continueRunInThread(ada, thread, "m1", SHARED, idle), shared, "the same message delivered twice");
  assert.equal(await continueRunInThread(ada, thread, "m2", SHARED, idle), null, "later replies are ordinary: the conversation has the steps");

  // A notice elsewhere for a run that was already continued says so.
  await saveStopNotice(run.runId, "slack:D1:" + run.runId);
  const direct = (await continueRunInThread(ada, "slack:D1:" + run.runId, "m3", DIRECT, idle))!;
  assert.match(direct, /Task instruction: "Send the report\."/);
  assert.match(direct, /waiting for an answer to: "Publish the private numbers\?"/);
  assert.match(direct, /send_email \{"to":"secret@example\.test"\}/);
  assert.match(direct, /already continued this run at 20/);
  assert.doesNotMatch(direct, /Other people can read/);
});

test("a reply that is not accepted leaves the notice to the next one", async () => {
  const thread = "slack:C1:" + randomUUID();
  const run = await dueRun("org");
  await run.play("turn.settled", { turnId: "turn", outcome: "cancelled" });
  await saveStopNotice(run.runId, thread);
  await assert.rejects(sendInThread(ada, thread, "m1", SHARED, idle, async () => { throw new Error("Eve is down"); }), /Eve is down/);
  const next = await continueRunInThread(ada, thread, "m2", SHARED, idle);
  assert.match(next!, /Task: "Weekly sales report"/);
  assert.doesNotMatch(next!, /already continued/);
  assert.equal(await continueRunInThread(ada, thread, "m3", SHARED, idle), null);
});

test("the latest notice in a thread wins and names the creator's other stopped tasks", async () => {
  const thread = "slack:C1:" + randomUUID();
  const stop = async (title: string) => {
    const run = await dueRun("org", title);
    await run.play("turn.settled", { turnId: "turn", outcome: "cancelled" });
    await saveStopNotice(run.runId, thread);
    return run;
  };
  const first = await stop("Invoices");
  await stop("Ads check");
  const last = await stop("Payroll");
  await saveStopNotice(last.runId, thread);
  assert.deepEqual((await readStopNotice(ada, thread))?.earlier?.at(-1), first.runId);
  const text = (await continueRunInThread(ada, thread, "m1", SHARED, idle))!;
  assert.match(text, /Task: "Payroll"/);
  assert.match(text, /Other tasks of theirs also stopped in this conversation: .*ask which one/);
  assert.ok(text.includes('"Invoices"') && text.includes('"Ads check"'));
  // Once a reply used a notice, the next notice starts afresh.
  await stop("Refunds");
  const next = (await continueRunInThread(ada, thread, "m2", SHARED, idle))!;
  assert.match(next, /Task: "Refunds"/);
  assert.doesNotMatch(next, /Other tasks|Payroll/);
  for (let i = 0; i < 8; i++) await stop("Task " + i);
  assert.equal((await readStopNotice(ada, thread))?.earlier?.length, 5);
});

test("a shared room gets the title the task had when it ran, not a later one", async () => {
  const thread = "slack:C1:" + randomUUID();
  for (const title of ["Invoices", "Payroll"]) {
    const run = await dueRun("org", title);
    await run.play("turn.settled", { turnId: "turn", outcome: "cancelled" });
    await saveStopNotice(run.runId, thread);
    await db.update(tables.reminder).set({ title: "My raise", visibility: "personal" }).where(eq(tables.reminder.id, run.taskId));
  }
  const text = (await continueRunInThread(ada, thread, "m1", SHARED, idle))!;
  assert.match(text, /Task: "Payroll"/);
  assert.match(text, /Other tasks of theirs also stopped in this conversation: "Invoices"/);
  assert.doesNotMatch(text, /My raise/);
});

test("a finished run settles only its own task's unanswered notices in that thread", async () => {
  const thread = "slack:C1:" + randomUUID();
  const stop = async (title: string) => {
    const run = await dueRun("org", title);
    await run.play("turn.settled", { turnId: "turn", outcome: "cancelled" });
    await saveStopNotice(run.runId, thread);
    return run;
  };
  const invoices = await stop("Invoices");
  const payroll = await stop("Payroll");
  const later = await dueRun("org", "Payroll");
  await db.update(tables.reminderOccurrence).set({ reminderId: later.taskId, scheduledAt: new Date(0) }).where(eq(tables.reminderOccurrence.id, payroll.runId));
  await dropStopNotices(later.runId, thread);
  assert.equal((await readStopNotice(ada, thread))?.runId, payroll.runId, "a run that has not finished settles nothing");
  await recordScheduledOutcome(later.segmentId);
  await dropStopNotices(later.runId, thread + "1");
  assert.equal((await readStopNotice(ada, thread))?.runId, payroll.runId, "another thread");
  const finishedAt = (createdAt: Date) => db.update(tables.reminderOccurrence).set({ createdAt }).where(eq(tables.reminderOccurrence.id, later.runId));
  await finishedAt(new Date(0));
  await dropStopNotices(later.runId, thread);
  assert.equal((await readStopNotice(ada, thread))?.runId, payroll.runId, "the result of an older run, sent again");
  await finishedAt(new Date());
  await dropStopNotices(later.runId, thread);
  assert.deepEqual(await readStopNotice(ada, thread), { ...ada, runId: invoices.runId, earlier: [] });
  const text = (await continueRunInThread(ada, thread, "m1", SHARED, idle))!;
  assert.match(text, /Task: "Invoices"/);
  assert.doesNotMatch(text, /Payroll/);
});

test("a notice continues nothing once its task is deleted or it expires; a cancelled task still can", async () => {
  const stop = async () => {
    const run = await dueRun("org");
    await run.play("turn.settled", { turnId: "turn", outcome: "cancelled" });
    const thread = "slack:C1:" + run.runId;
    await saveStopNotice(run.runId, thread);
    return { ...run, reply: () => continueRunInThread(ada, thread, "m1", SHARED, idle), thread };
  };
  const deleted = await stop();
  await db.delete(tables.reminder).where(eq(tables.reminder.id, deleted.taskId));
  assert.equal(await deleted.reply(), null);

  const expired = await stop();
  await db.update(tables.chatStateCache).set({ expiresAt: new Date(Date.now() - 1_000) }).where(eq(tables.chatStateCache.cacheKey, expired.runId));
  assert.equal(await expired.reply(), null, "the run expired");
  await saveStopNotice(expired.runId, "slack:C2:1");
  assert.equal(await readStopNotice(ada, "slack:C2:1"), null, "a run that is not kept leaves no notice");

  const cancelled = await stop();
  assert.ok(await cancelReminder(cancelled.taskId, "org"));
  assert.match((await cancelled.reply())!, /Task: "Weekly sales report"/);

  const cleared = await stop();
  await clearStoppedRuns({ userId });
  assert.equal(await readStopNotice(ada, cleared.thread), null);
});

test("a message that is not accepted leaves no mark and no event, so a retry is not warned", async (t) => {
  const events = captureProductEvents(t);
  const repeated = async () => ownProperties(await events.next()).repeated;
  const run = await dueRun();
  await run.play("turn.settled", { turnId: "turn", outcome: "cancelled" });
  const fail = async () => { throw new Error("Eve is down"); };
  const mark = async () => (await readStoppedRun(ada, run.runId))?.continued?.messageId;
  await assert.rejects(sendContinued(ada, run.runId, "first", fail), /Eve is down/);
  assert.equal(await mark(), undefined);
  assert.doesNotMatch((await continueRun(ada, run.runId, "retry"))!, /already continued/);
  assert.equal(await repeated(), false);
  await events.none();
  // A later message that fails does not take back the mark of the one that was accepted.
  await assert.rejects(sendContinued(ada, run.runId, "later", fail), /Eve is down/);
  await assert.rejects(sendContinued(ada, run.runId, "retry", fail), /Eve is down/);
  assert.equal(await mark(), "retry");
  await events.none();
  // The mark is there while a message is on its way.
  const both = await dueRun();
  await both.play("turn.settled", { turnId: "turn", outcome: "cancelled" });
  await sendContinued(ada, both.runId, "a", async () => assert.match((await continueRun(ada, both.runId, "b"))!, /already continued/));
  assert.deepEqual([await repeated(), await repeated()].sort(), [false, true]);
});

test("the first message needs no second read, and a later one whose read fails leaves the mark alone", async (t) => {
  const run = await dueRun();
  await run.play("turn.settled", { turnId: "turn", outcome: "cancelled" });
  // Reads fail from the moment a message tries to leave its mark.
  let down = false;
  const { select, update } = db;
  t.mock.method(db, "select", (...args: unknown[]) => {
    if (down) throw new Error("database is down");
    return Reflect.apply(select, db, args);
  });
  t.mock.method(db, "update", (...args: unknown[]) => {
    down = true;
    return Reflect.apply(update, db, args);
  });
  assert.doesNotMatch((await continueRun(ada, run.runId, "first"))!, /already continued/);
  down = false;
  await assert.rejects(sendContinued(ada, run.runId, "second", async () => assert.fail("it must not be sent")), /database is down/);
  down = false;
  assert.equal((await readStoppedRun(ada, run.runId))?.continued?.messageId, "first");
});

test("a message that continues a run answers no request that is still open in the chat", async (t) => {
  // tsx loads the channel as CommonJS. Chat SDK exposes only its import condition.
  const hook = registerHooks({
    resolve(specifier, context, next) {
      try {
        return next(specifier, context);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error;
        return next(specifier, { ...context, conditions: [...context.conditions, "import"] });
      }
    },
  });
  t.after(() => hook.deregister());
  const { default: web } = await import("../channels/web");
  const adapter = Reflect.get(web, "adapter");
  setSessionResolverForTests(async () => userId);
  setActiveOrgResolverForTests(async () => orgId);
  t.after(() => setActiveOrgResolverForTests());
  // Nothing answers here, so the chat logs that each reply never came.
  t.mock.method(console, "error", () => {});
  const run = await dueRun();
  await run.play("turn.settled", { turnId: "turn", outcome: "cancelled" });

  /** What Eve gets from the page's request, through the real route and channel. */
  const post = async (text: string, metadata?: object) => {
    const sent: { auth: { attributes: Record<string, string> }; payload: { message?: string; context?: string[] } }[] = [];
    const { from } = createChannelOperations({ adapter, channelName: "web", turnPolicy: "steer", runtime: {
      dispatchContinuation: async ({ command }: { command: typeof sent[number] }) => {
        sent.push(structuredClone(command));
        return { status: "accepted", sessionId: "session" };
      },
      getEventStream: async () => new ReadableStream({ start(controller) { controller.close(); } }),
    } });
    const work: Promise<unknown>[] = [];
    const route = web.routes.find((candidate) => candidate.method === "POST")!;
    const response = await Reflect.get(route, "handler")(new Request("https://waka.example/eve/v1/web", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "chat", messages: [{ id: randomUUID(), role: "user", parts: [{ type: "text", text }], ...(metadata && { metadata }) }] }),
    }), { from, waitUntil: (task: Promise<unknown>) => { work.push(task); } } as never);
    assert.equal(response.status, 200, await response.clone().text());
    await response.text();
    await Promise.allSettled(work);
    assert.equal(sent.length, 1);
    return sent[0]!;
  };
  const opened = (request: object) => {
    const view = emptySessionView();
    for (const [type, data] of [
      ["turn.started", { turnId: "turn", follows: null, cause: { deliveryId: "d" } }],
      ["call.requested", { callId: "ask", owner: { turnId: "turn" }, capability: { kind: "tool", name: "tool" }, input: {} }],
      ["interaction.opened", { interactionId: "i", subject: { callId: "ask" }, request }],
    ] as const) foldLine(view, { facts: [{ type, data }] }, view.position, { retention: "operational" });
    return { counters: {}, view };
  };
  const { SESSION_STATE_KEYS } = requireEve("#kernel/session-state.js");
  const { SESSION_PROJECTION_STATE_KEY } = requireEve("#kernel/projection.js");

  // A question waits in a workflow tool, and Eve routes a typed answer there before the channel sees it.
  const question = { kind: "question", prompt: "Which format?", allowFreeform: true, options: [{ id: "PDF", label: "PDF" }, { id: "CSV", label: "CSV" }] };
  const asked = (payload: object) => routeDeliverPayload({ payload, resolveMessage: true, state: {
    [SESSION_PROJECTION_STATE_KEY]: opened(question),
    [SESSION_STATE_KEYS.hitlRequests]: { relays: { i: { childContinuationToken: "child", callId: "ask" } } },
  } });
  const ASK = "Go ahead and update the page now";
  const ordinary = asked((await post(ASK)).payload);
  assert.deepEqual(ordinary.forChildren[0]?.payload, { answers: [{ interactionId: "i", text: ASK }] }, "an ordinary message still answers");
  assert.equal(ordinary.forSelf?.message, undefined);
  const command = await post(ASK, { run: run.runId });
  const kept = asked(command.payload);
  assert.deepEqual(kept.forChildren, []);
  assert.equal(kept.forSelf.message, ASK);
  assert.match(kept.forSelf.context[0], /continues a run of their own scheduled task/);

  // An approval is matched by this channel first and by Eve after it. Even the word of its button approves nothing here.
  const approval = { kind: "approval", prompt: "Publish?", allowFreeform: false, options: [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }] };
  const decide = async ({ auth, payload }: Awaited<ReturnType<typeof post>>) => {
    const state = { wakaPendingApprovals: { i: { interactionId: "i", kind: "approval", locale: "en", prompt: "Publish?", options: approval.options } }, wakaPromptOrder: ["i"],
      wakaShown: { sessionId: "session", interactionId: "i", member: "m", locale: "en" } };
    const input = await adapter.deliver({ ...payload, auth }, { state, session: { id: "session", auth: { current: auth } } });
    const batch = { key: { turnId: "turn", sequence: 0, stepIndex: 0 }, work: { ask: { call: { input: {}, toolName: "tool" }, phase: { kind: "awaiting_approval", approval: { interactionId: "i", request: approval } } } } };
    const view = sessionView(opened(approval), { [SESSION_STATE_KEYS.turnState]: { batches: [batch], remembered: {} } });
    const { input: result } = resolveHumanIntake({ hasOpenLimit: false, input: { ...input, deliveries: [{ deliveryId: "d2" }] }, typedAnswersAllowed: true, view });
    return { answers: result.answers?.map((answer: { interactionId: string; optionId: string }) => [answer.interactionId, answer.optionId]), message: result.message, context: result.context, state };
  };
  assert.deepEqual((await decide(await post("Approve"))).answers, [["i", "approve"]]);
  assert.deepEqual((await decide(await post("1"))).answers, [["i", "approve"]], "Eve accepts a plain position");
  assert.equal((await decide(await post("1."))).answers, undefined, "a punctuated number is not an approval");
  for (const text of [ASK, "Approve", "1", "1."]) {
    const result = await decide(await post(text, { run: run.runId }));
    assert.deepEqual([result.answers, result.message, result.context?.length], [undefined, text, 1], text);
    assert.equal("wakaReply" in result.state, false, "nor may it approve the same request when Setall asks again");
  }
  // Nor does it answer the time-limit card of another task in this chat, whose buttons can be typed in any language.
  const respond = t.mock.method(sessions, "respond", async () => ({ sessionId: "other", deliveryId: "answer" }));
  t.mock.method(turnMark, "get", () => ({ unattended: true, activeSinceMs: 0, costUsd: 0, checkpoint: { steps: 1, progress: "One step is done." } }));
  const { auth } = await dueRun();
  const interactionId = randomUUID();
  t.after(() => closeScheduledBudget(interactionId));
  await showScheduledBudget({ id: randomUUID(), auth: { current: { ...auth, attributes: { ...auth.attributes, scheduledContextMode: "conversation" } } } }, interactionId, async () => {});
  for (const text of ["Continue.", "继续。"]) {
    respond.mock.resetCalls();
    const { payload } = await post(text, { run: run.runId });
    assert.deepEqual([payload.message, payload.context?.length], [text, 1]);
    assert.deepEqual(respond.mock.calls.map((call) => (call.arguments as unknown as [string, { text: string }[]])[1][0]!.text), ["stop"], "the other task ends its wait, as for any message");
  }

  // A run this member cannot continue, or a claim in the message's own data, changes nothing.
  for (const metadata of [{ run: "unknown" }, { continuesRun: "true" }]) {
    assert.deepEqual((await decide(await post("Approve", metadata))).answers, [["i", "approve"]]);
  }
});

test("the record is sealed, expires after seven days and goes with the account or the team", async () => {
  const stop = async () => {
    const run = await dueRun();
    await run.call("a", "send_email", { to: "secret@example.test" }, { outcome: "completed", output: {} });
    await run.play("turn.settled", { turnId: "turn", outcome: "cancelled" });
    return run;
  };
  const old = await stop();
  const mine = and(eq(tables.chatStateCache.keyPrefix, PREFIX), eq(tables.chatStateCache.cacheKey, old.runId));
  const [row] = await db.select().from(tables.chatStateCache).where(mine);
  assert.doesNotMatch(row!.value, /secret|send_email|sales/);
  const days = (row!.expiresAt!.getTime() - Date.now()) / 86_400_000;
  assert.ok(days > 6.9 && days <= 7);
  await db.update(tables.chatStateCache).set({ expiresAt: new Date(Date.now() - 1_000) }).where(mine);
  assert.equal((await open(userId, orgId, old.runId)).status, 404);
  assert.equal(await continueRun(ada, old.runId, "m1"), null);
  await stop();
  assert.equal((await rows()).some((item) => item.cacheKey === old.runId), false, "the next save removes expired records");
  // Rows of other features need not hold JSON.
  await db.insert(tables.chatStateCache).values({ keyPrefix: "stopped-run-test", cacheKey: orgId, value: "not json" });
  await clearStoppedRuns({ userId: bobId });
  assert.notEqual((await rows()).length, 0);
  await clearStoppedRuns({ userId });
  assert.equal((await rows()).length, 0);
  await stop();
  await clearStoppedRuns({ orgId });
  assert.equal((await rows()).length, 0);
  await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "stopped-run-test"));
});
