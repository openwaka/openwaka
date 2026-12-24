import { createReminder, db, ensureChat, readParts, scheduledTriggerOf, tables, webThreadId } from "@waka/db";
import { and, eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, beforeEach, test } from "node:test";

import { GET } from "../../app/api/orgs/[orgId]/runs/[runId]/route";
import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { getReminderDetailForOrg } from "../../lib/api/reminders-api";
import { setSessionResolverForTests } from "../../lib/auth/session-user";
import { clearStoppedRuns, readStoppedRun } from "../../lib/stopped-runs";
import scheduledHook from "../hooks/scheduled";
import reportProblem from "../tools/report_problem";
import { continueRun as sendContinued } from "./continued-run";
import { runSteps, stepRequested, stepSettled, stepsOf, stepsRecovered } from "./run-steps";
import { dispatchDueReminders } from "./scheduled-run";
import { failScheduledRun, failureCopy, unfinishedRunLine } from "./scheduled-result";
import { needsUserApproval } from "./tool-support";
import { settleWebScheduledRun } from "./web-scheduled";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const { SessionKey } = requireEve("#context/keys.js");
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
beforeEach(() => { process.env.WAKA_FLAG_RESUME_RUNS = orgId; });
after(async () => {
  setSessionResolverForTests();
  await clearStoppedRuns({ orgId });
  for (const id of [orgId, otherOrgId]) await db.delete(tables.organization).where(eq(tables.organization.id, id));
  for (const id of [userId, bobId]) await db.delete(tables.user).where(eq(tables.user.id, id));
  await db.$client.end();
});

/** A real due run whose hook events can be played inside one Eve session. */
async function dueRun(visibility: "personal" | "org" = "personal") {
  const chat = await ensureChat({ platform: "web", channelId: webThreadId(memberId), threadRootId: memberId, organizationId: orgId, chatType: "p2p" });
  const at = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 60_000);
  const task = await createReminder({ organizationId: orgId, createdByUserId: userId, chatId: chat.id, title: "Weekly sales report", instruction: "Send the report.",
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
    url: `https://waka.example/reminders/${task.id}?tab=runs&run=${runId}` };
}

const rows = () => db.select().from(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, PREFIX));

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
    link: { label: "View this run", path: new URL(run.url).pathname + new URL(run.url).search, hint: "You can continue it from the run page." } }]);
  const record = await run.record();
  assert.equal(record?.reason, "approval_required");
  assert.deepEqual(record?.steps?.map(({ name, outcome }) => [name, outcome]), [["read_file", "done"], ["send_email", "needs_approval"], ["call_api", "needs_approval"]]);
  const text = await continueRun(ada, run.runId, "m1");
  assert.match(text!, /- FINISHED: read_file \{"path":"sales\.csv"\}/);
  assert.match(text!, /- NOT DONE, NEEDED APPROVAL: send_email \{"to":"team@example\.test"\}/);
  assert.match(text!, /It already sent: "The report is ready but not sent\."/);
  assert.doesNotMatch(text!, /(FINISHED|UNCONFIRMED|ERROR): (send_email|call_api)/);
});

test("a refused run that then resolves every gap is finished", async () => {
  const run = await dueRun();
  const refusal = needsUserApproval({ current: run.auth } as never);
  assert.ok(typeof refusal === "object");
  const refuse = (id: string) => run.call(id, "send_email", {}, { outcome: "rejected", cause: { policy: "approval" }, output: { message: refusal.reason } });
  await refuse("send");
  await run.report("completed");
  assert.equal(await run.inside(() => unfinishedRunLine(run.segmentId)), "");
  // Another refusal is a new gap, and does not soften a task reported as blocked.
  await refuse("again");
  assert.match(await run.inside(() => unfinishedRunLine(run.segmentId)), /View this run/);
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
    "pt-BR": "A tarefa “Weekly sales report” parou porque precisa da sua aprovação.",
    de: "„Weekly sales report“ wurde angehalten, weil Ihre Freigabe nötig ist.",
  } as const;
  const expectedShared = {
    en: "“Weekly sales report” stopped because a step needs approval.",
    zh: "「Weekly sales report」已停止，因为有一步需要批准。",
    "pt-BR": "A tarefa “Weekly sales report” parou porque uma etapa precisa de aprovação.",
    de: "„Weekly sales report“ wurde angehalten, weil ein Schritt eine Freigabe braucht.",
  } as const;
  const notice = async (reason: string, visibility?: "org") => {
    const run = await dueRun(visibility);
    const got: { text: string; markdown: string }[] = [];
    await failScheduledRun(run.segmentId, reason, async (text, { markdown }) => { got.push({ text, markdown }); });
    assert.equal(got.length, 1);
    return { ...got[0]!, run };
  };
  for (const locale of ["zh", "pt-BR", "de", "en"] as const) {
    await db.update(tables.user).set({ locale }).where(eq(tables.user.id, userId));
    const copy = failureCopy[locale];
    process.env.WAKA_FLAG_RESUME_RUNS = orgId;
    const on = await notice("approval_required");
    assert.equal(on.text, `${expected[locale]}\n\n${copy.resume} ${copy.viewRun}: ${on.run.url}`);
    assert.equal(on.markdown, `${expected[locale]}\n\n${copy.resume} [${copy.viewRun}](${on.run.url})`);
    // Others in the team read a team task's notice too, and only its creator can continue it.
    const shared = await notice("approval_required", "org");
    assert.equal(shared.text, `${expectedShared[locale]}\n\n${copy.resumeShared} ${copy.viewRun}: ${shared.run.url}`);
    process.env.WAKA_FLAG_RESUME_RUNS = "";
    const off = await notice("approval_required");
    assert.equal(off.text, `${expected[locale]}\n\n${copy.viewRun}: ${off.run.url}`);
    assert.equal(await off.run.record(), null);
  }
  process.env.WAKA_FLAG_RESUME_RUNS = orgId;
  for (const reason of ["credits_exhausted", "low_balance_busy", "web_send_failed"]) {
    const { text } = await notice(reason);
    assert.doesNotMatch(text, /continue it/, reason);
    assert.match(text, /View this run: https/);
  }
  assert.match((await notice("credits_exhausted")).text, /out of credits\. Ask an admin to add credits\./);
  assert.match((await notice("turn_limit_reached")).text, /raise the limit\.\n\nYou can continue it/);
});

test("a run that belongs to no scheduled task, such as a request in a file comment, is not kept or linked", async () => {
  const run = await dueRun();
  await run.report("partial");
  await db.delete(tables.reminderOccurrence).where(eq(tables.reminderOccurrence.id, run.runId));
  await run.play("turn.settled", { turnId: "turn", outcome: "completed" });
  assert.equal(await run.inside(() => unfinishedRunLine(run.segmentId)), "");
  assert.deepEqual((await rows()).filter((row) => row.cacheKey === run.runId), []);
});

test("with the flag off nothing is kept, the page offers no Continue and an old link opens nothing", async () => {
  process.env.WAKA_FLAG_RESUME_RUNS = "";
  const run = await dueRun();
  await run.report("blocked");
  assert.equal(await run.inside(() => unfinishedRunLine(run.segmentId)), `\n\nView this run: ${run.url}`);
  await run.play("turn.settled", { turnId: "turn", outcome: "cancelled" });
  assert.equal(await run.record(), null);
  process.env.WAKA_FLAG_RESUME_RUNS = orgId;
  const kept = await dueRun();
  await kept.play("turn.settled", { turnId: "turn", outcome: "cancelled" });
  const detail = async (user = userId) => (await getReminderDetailForOrg({ organizationId: orgId, userId: user, role: "member" }, kept.taskId))?.runs[0]?.continuable;
  assert.equal(await detail(), true);
  process.env.WAKA_FLAG_RESUME_RUNS = "";
  assert.equal(await detail(), undefined);
  assert.equal((await open(userId, orgId, kept.runId)).status, 404);
  assert.equal(await continueRun(ada, kept.runId, "m1"), null);
});

test("only the creator can continue; anyone else gets the same answer as for a run that does not exist", async () => {
  const run = await dueRun("org");
  await run.call("a", "send_email", { to: "secret@example.test" }, { outcome: "completed", output: {} });
  await run.play("turn.settled", { turnId: "turn", outcome: "cancelled" });
  assert.deepEqual(await open(userId, orgId, run.runId), { status: 200, body: { title: "Weekly sales report", continuedAt: null } });
  process.env.WAKA_FLAG_RESUME_RUNS = "1";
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
