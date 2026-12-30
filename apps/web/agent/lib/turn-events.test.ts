import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { emptySessionView, foldEvents } from "eve/events";
import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { alertHook } from "../hooks/event-log";
import { privateTranscript } from "./private-chats";
import productHook from "../hooks/product-events";
import { setEventSink, type EventSink } from "../../lib/event-log";
import { consentSection } from "./scheduled-consent-copy";
import { turnSettled, turnStarted } from "./turn-events";
import { APPROVAL_UNATTENDED, STEP_ANSWERS } from "./step-answers";

let records: Parameters<EventSink["emit"]>[0][];
const saved = { ...process.env };
const caller = { authenticator: "waka-whatsapp", attributes: { orgId: "org_1", userId: "user_1", memberId: "member_1" } };
const settle = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  records = [];
  setEventSink({ emit: (record) => records.push(record), flush: async () => {} });
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://collector.test";
});

afterEach(() => {
  setEventSink(undefined);
  process.env = { ...saved };
});

test("a failed turn logs turn.failed with its error code and caller dimensions", async () => {
  turnStarted("turn_1", 1_000);
  turnSettled({ turnId: "turn_1", outcome: "failed", error: { code: "model_error", message: "provider said: secret prompt" } }, caller);
  await settle();
  assert.deepEqual(records, [{
    eventName: "turn.failed", body: "turn.failed", severityNumber: 17, severityText: "ERROR",
    attributes: { event: "turn.failed", org_id: "org_1", platform: "whatsapp", trigger: "message", reason: "model_error" },
  }]);
});

test("a completed turn logs its duration; a cancelled turn logs nothing", async () => {
  turnStarted("turn_2", 1_000);
  turnSettled({ turnId: "turn_2", outcome: "completed", reply: ["ok"] }, caller, 3_500);
  turnSettled({ turnId: "turn_3", outcome: "completed", reply: ["ok"] }, { authenticator: "waka-web", attributes: { orgId: "org_2", scheduledOccurrenceId: "occ" } });
  turnSettled({ turnId: "turn_4", outcome: "cancelled" }, caller);
  await settle();
  assert.deepEqual(records.map((record) => record.attributes), [
    { event: "turn.completed", org_id: "org_1", platform: "whatsapp", trigger: "message", duration_ms: 2_500 },
    { event: "turn.completed", org_id: "org_2", platform: "web", trigger: "scheduled" },
  ]);
});

test("a completed turn without reply text is tagged empty_reply, or no_reply when the model chose silence", async () => {
  turnSettled({ turnId: "turn_6", outcome: "completed", reply: ["Done."] }, caller);
  turnSettled({ turnId: "turn_7", outcome: "completed", reply: [" ", "\n"] }, caller);
  turnSettled({ turnId: "turn_8", outcome: "completed", reply: [] }, caller);
  turnSettled({ turnId: "turn_9", outcome: "completed", noReply: true }, caller);
  await settle();
  const dims = { event: "turn.completed", org_id: "org_1", platform: "whatsapp", trigger: "message" };
  assert.deepEqual(records.map((record) => record.attributes), [
    dims, { ...dims, reason: "empty_reply" }, { ...dims, reason: "empty_reply" }, { ...dims, reason: "no_reply" },
  ]);
});

test("turn events are a no-op when event logs are off", async () => {
  delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  turnSettled({ turnId: "turn_5", outcome: "failed", error: { code: "model_error", message: "x" } }, caller);
  await settle();
  assert.deepEqual(records, []);
});

const toolReplies: [string, string, Record<string, boolean>][] = [
  ["send_slack_chart", "takeaway", { sent: true, final: true }],
  ["goal", "result", { resultPosted: true }],
];
for (const [name, field, output] of toolReplies) test("only a confirmed post by " + name + " is a reply in private chat history and turn metrics", async t => {
  const events = captureProductEvents(t);
  const turnId = "turn_chart", takeaway = "**June led.**";
  const settled = { type: "turn.settled", data: { turnId, outcome: "completed", reply: [] } } as const;
  const request = (callId: string, text: string) => ({ type: "call.requested", scope: { turnId },
    data: { callId, owner: { turnId }, capability: { kind: "tool", name }, input: { [field]: text } } } as const);
  const facts = [
    { type: "turn.started", data: { turnId, follows: null, cause: { deliveryId: "d" } } },
    request("bad", "Unsent"),
    { type: "call.settled", scope: { turnId }, data: { callId: "bad", outcome: "failed" } },
    request("good", takeaway),
    { type: "call.settled", scope: { turnId }, data: { callId: "good", outcome: "completed", output } },
    settled,
  ] as const;
  const stream = facts.map((event, line) => ({
    ...event, meta: { position: { line, index: 0 }, at: new Date(1000 * (line + 1)).toISOString(), endOfLine: true },
  }));
  assert.deepEqual(privateTranscript(stream, { principalId: "user_1" }), [{ from: "waka", text: takeaway }]);
  const view = foldEvents(emptySessionView(), stream);
  const current = { ...caller, authenticator: "waka-slack" };
  const ctx = { view, session: { id: "session", auth: { current } } } as never;
  await productHook.events["turn.settled"]!(settled, ctx);
  await alertHook(process.env).events["turn.settled"]!(settled, ctx);
  const event = await events.next();
  await settle();
  assert.equal(event.properties.reply_kind, "text");
  const logged = records.find(r => r.eventName === "turn.completed");
  assert.ok(logged);
  assert.equal(logged.attributes?.reason, undefined);
  assert.doesNotMatch(JSON.stringify([event, records]), /June led|Unsent/);
});

test("product settlement uses the persisted turn and reply when traces and alert logs are disabled", async t => {
  delete process.env.WAKA_AGENT_TRACES_ENDPOINT;
  delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  const events = captureProductEvents(t);
  const turnId = "turn_silent";
  const settled = { type: "turn.settled", data: { turnId, outcome: "completed", reply: [] } } as const;
  const facts = [
    { type: "turn.started", data: { turnId, follows: null, cause: { deliveryId: "delivery_1" } } },
    { type: "call.requested", data: { callId: "silence", owner: { turnId }, capability: { kind: "tool", name: "no_reply" }, input: { secret: "never disclose" } } },
    { type: "call.settled", data: { callId: "silence", outcome: "completed" } },
    settled,
  ] as const;
  const view = foldEvents(emptySessionView(), facts.map((event, line) => ({
    ...event, meta: { position: { line, index: 0 }, at: new Date(1000 * (line + 1)).toISOString(), endOfLine: true },
  })));
  const current = { ...caller, attributes: { ...caller.attributes, scheduledOccurrenceId: "schedule-id", scheduledTrigger: "manual", scheduledKind: "weekly" } };
  await productHook.events["turn.settled"]!(settled, { view, session: { id: "session", auth: { current } } } as never);
  const event = await events.next();
  assert.equal(event.event, "waka_turn_finished");
  assert.equal(event.distinct_id, "user_1");
  assert.equal(event.properties.org_id, "org_1");
  assert.equal(event.properties.channel, "whatsapp");
  assert.equal(event.properties.chat_type, "p2p");
  assert.equal(event.properties.trigger, "scheduled");
  assert.equal(event.properties.schedule_trigger, "manual");
  assert.equal(event.properties.schedule_kind, "weekly");
  assert.equal(event.properties.has_problem, false);
  assert.equal(event.properties.outcome, "completed");
  assert.equal(event.properties.reply_kind, "no_reply");
  assert.equal(event.properties.duration_ms, 3000);
  assert.equal(event.properties.tool_ms, 1000);
  assert.equal(event.properties.approval_wait_ms, 0);
  assert.equal(event.properties.model_ms, 0);
  assert.doesNotMatch(JSON.stringify(event), /never disclose|schedule-id/);
  await events.none();
});

test("an approval is resolved by its decision and resumed only when the cleared call starts", async t => {
  const events = captureProductEvents(t);
  const interactionId = "approval_1";
  const callId = "send_1";
  const turnId = "turn_1";
  const opened = { type: "interaction.opened", data: {
    interactionId, subject: { callId }, request: { kind: "approval", prompt: "Send private payload?" },
  } } as const;
  const decision = { type: "interaction.settled", data: { interactionId, outcome: "accepted" } } as const;
  const started = { type: "call.started", data: { callId, clearedBy: { interactionId } } } as const;
  const facts = [
    { type: "turn.started", data: { turnId, follows: null, cause: { deliveryId: "d1" } } },
    { type: "call.requested", data: { callId, owner: { turnId }, capability: { kind: "tool", name: "send" } } },
    opened, decision, started,
  ] as const;
  const ctx = (line: number) => ({
    session: { id: "session", auth: { current: caller } }, now: new Date(line * 1000),
    view: foldEvents(emptySessionView(), facts.slice(0, line + 1).map((event, n) => ({
      ...event, meta: { position: { line: n, index: 0 }, at: new Date(n * 1000).toISOString(), endOfLine: true },
    }))),
  }) as never;
  await productHook.events["interaction.opened"]!(opened, ctx(2));
  const requested = await events.next();
  assert.equal(requested.event, "waka_approval_requested");
  assert.equal(requested.properties.approval_kind, "action");
  await productHook.events["interaction.settled"]!(decision, ctx(3));
  const resolved = await events.next();
  assert.equal(resolved.event, "waka_approval_resolved");
  assert.equal(resolved.properties.decision, "accepted");
  assert.equal(resolved.properties.wait_ms, 1000);
  assert.equal(resolved.properties.approval_kind, "action");
  await events.none();
  await productHook.events["call.started"]!(started, ctx(4));
  const resumed = await events.next();
  assert.equal(resumed.event, "waka_action_resumed");
  assert.equal(resumed.properties.resume_reason, "approval");
  assert.doesNotMatch(JSON.stringify([resumed, resolved]), /private payload/);
  await events.none();
});

test("a task card that approves actions is told apart, and a run's refused step is counted without its content", async t => {
  const events = captureProductEvents(t);
  const view = (facts: readonly object[]) => foldEvents(emptySessionView(), facts.map((event, line) => ({
    ...event, meta: { position: { line, index: 0 }, at: new Date(line * 1000).toISOString(), endOfLine: true },
  })) as never);
  const card = consentSection([{ action: {}, actionId: "gmail.send_email", fixed: { to: "private@example.test" }, variable: ["body"],
    account: { provider: "gmail", label: "private account", scope: "personal", sharedBy: null } }], "de", "waka-web").join("\n");
  for (const [tool, prompt, kind] of [
    ["schedule_task", "Private task\n" + card, "task_actions"], ["update_scheduled_task", "Private task\n" + card, "task_actions"],
    ["schedule_task", "Private task", "action"], ["connector_execute_action", card, "action"],
  ] as const) {
    for (const outcome of ["accepted", "declined"] as const) {
      const facts = [
        { type: "turn.started", data: { turnId: "turn", follows: null, cause: { deliveryId: "d" } } },
        { type: "call.requested", data: { callId: "call", owner: { turnId: "turn" }, capability: { kind: "tool", name: tool } } },
        { type: "interaction.opened", data: { interactionId: "ask", subject: { callId: "call" }, request: { kind: "approval", prompt } } },
        { type: "interaction.settled", data: { interactionId: "ask", outcome } },
      ] as const;
      await productHook.events["interaction.settled"]!(facts[3], { session: { id: "session", auth: { current: caller } }, now: new Date(3000), view: view(facts) } as never);
      const sent = await events.next();
      assert.deepEqual([sent.event, sent.properties.approval_kind, sent.properties.decision], ["waka_approval_resolved", kind, outcome]);
      assert.doesNotMatch(JSON.stringify(sent), /private/i);
    }
  }
  const run = { ...caller, attributes: { ...caller.attributes, scheduledOccurrenceId: "private-run" } };
  for (const [name, output, expected] of [
    ["connector_execute_action", { message: APPROVAL_UNATTENDED + " private@example.test" }, { rule_class: "needs_approval", connector_action: true }],
    ["publish_doc", { message: APPROVAL_UNATTENDED }, { rule_class: "needs_approval", connector_action: false }],
    ["connector_execute_action", { message: "Tool private is turned off" }, { rule_class: "tool_policy" }],
  ] as const) {
    const facts = [
      { type: "turn.started", data: { turnId: "turn", follows: null, cause: { deliveryId: "d" } } },
      { type: "call.requested", data: { callId: "call", owner: { turnId: "turn" }, capability: { kind: "tool", name } } },
      { type: "call.settled", data: { callId: "call", outcome: "rejected", output, cause: { policy: "approval" } } },
    ] as const;
    await productHook.events["call.settled"]!(facts[2] as never, { session: { id: "session", auth: { current: run } }, now: new Date(3000), view: view(facts) } as never);
    const sent = await events.next();
    assert.equal(sent.event, "waka_policy_blocked");
    const { rule_class, connector_action, trigger } = sent.properties;
    assert.deepEqual({ rule_class, ...(connector_action !== undefined && { connector_action }), trigger }, { ...expected, trigger: "scheduled" });
    assert.doesNotMatch(JSON.stringify(sent), /private/i);
  }
  await events.none();
});

test("an approval decided on another instance takes its wait from the persisted open time", async t => {
  const events = captureProductEvents(t);
  const facts = [
    { type: "turn.started", data: { turnId: "turn_1", follows: null, cause: { deliveryId: "d1" } } },
    { type: "call.requested", data: { callId: "goal_2", owner: { turnId: "turn_1" }, capability: { kind: "tool", name: "goal" } } },
    { type: "interaction.opened", data: { interactionId: "approval_2", subject: { callId: "goal_2" }, request: { kind: "approval", prompt: "Private goal?" } } },
    { type: "interaction.settled", data: { interactionId: "approval_2", outcome: "declined" } },
  ] as const;
  const view = foldEvents(emptySessionView(), facts.map((event, n) => ({
    ...event, meta: { position: { line: n, index: 0 }, at: new Date(n * 60_000).toISOString(), endOfLine: true },
  })));
  // No interaction.opened ran in this process, so only the session view knows when the prompt opened.
  await productHook.events["interaction.settled"]!(facts[3], { session: { id: "session", auth: { current: caller } }, now: new Date(3 * 60_000), view } as never);
  const resolved = await events.next();
  assert.equal(resolved.event, "waka_approval_resolved");
  assert.equal(resolved.properties.wait_ms, 60_000);
  assert.equal(resolved.properties.approval_kind, "goal", "goal starts can be counted per channel");
  assert.doesNotMatch(JSON.stringify(resolved), /Private goal/);
  await events.none();
});

test("scheduled budget analytics distinguish continuing, stopping, timeout and undeliverable cards", async t => {
  const events = captureProductEvents(t);
  const current = { ...caller, attributes: { ...caller.attributes, scheduledOccurrenceId: "private-run" } };
  for (const [text, expected] of [["continue", "accepted"], ["stop", "declined"], ["expired", "expired"], ["unavailable", "failed"]] as const) {
    const interactionId = "ask_" + text;
    const facts = [
      { type: "turn.started", data: { turnId: "turn", follows: null, cause: { deliveryId: "d" } } },
      { type: "interaction.opened", data: { interactionId, subject: { turnId: "turn" }, request: { kind: "budget", prompt: "Private progress" } } },
      { type: "interaction.settled", data: { interactionId, outcome: "accepted", response: { optionId: "approve", text } } },
    ] as const;
    const view = foldEvents(emptySessionView(), facts.map((event, line) => ({
      ...event, meta: { position: { line, index: 0 }, at: new Date(line * 1000).toISOString(), endOfLine: true },
    })));
    const ctx = { session: { id: "session", auth: { current } }, now: new Date(2000), view } as never;
    await productHook.events["interaction.settled"]!(facts[2], ctx);
    const resolved = await events.next();
    assert.equal(resolved.properties.decision, expected);
    assert.equal(resolved.properties.trigger, "scheduled");
    assert.doesNotMatch(JSON.stringify(resolved), /Private progress|private-run/);
  }
  await events.none();
});

test("a step that a run asks about is its own kind, and Always for this task is counted apart from once", async t => {
  const events = captureProductEvents(t);
  const current = { ...caller, attributes: { ...caller.attributes, scheduledOccurrenceId: "private-run", scheduledSegmentId: "private-segment" } };
  for (const [text, decision, everyRun] of [["once", "accepted", false], ["always", "accepted", true], [STEP_ANSWERS["dont-allow"], "declined", undefined], [STEP_ANSWERS.message, "declined", undefined],
    [STEP_ANSWERS.expired, "expired", undefined], [STEP_ANSWERS.unavailable, "failed", undefined]] as const) {
    const accepted = decision === "accepted";
    const facts = [
      { type: "turn.started", data: { turnId: "turn", follows: null, cause: { deliveryId: "d" } } },
      { type: "call.requested", data: { callId: "call", owner: { turnId: "turn" }, capability: { kind: "tool", name: "connector_execute_action" } } },
      { type: "interaction.opened", data: { interactionId: "ask", subject: { callId: "call" }, request: { kind: "approval", prompt: "private@example.test" } } },
      { type: "interaction.settled", data: { interactionId: "ask", outcome: accepted ? "accepted" : "declined", response: { optionId: accepted ? "approve" : "deny", text } } },
    ] as const;
    const view = foldEvents(emptySessionView(), facts.map((event, line) => ({ ...event, meta: { position: { line, index: 0 }, at: new Date(line * 1000).toISOString(), endOfLine: true } })) as never);
    const ctx = { session: { id: "session", auth: { current } }, now: new Date(3000), view } as never;
    await productHook.events["interaction.opened"]!(facts[2] as never, ctx);
    assert.equal((await events.next()).properties.approval_kind, "task_step");
    await productHook.events["interaction.settled"]!(facts[3] as never, ctx);
    const { properties } = await events.next();
    assert.deepEqual([properties.approval_kind, properties.decision, properties.for_every_run], ["task_step", decision, everyRun]);
    assert.doesNotMatch(JSON.stringify(properties), /private|needs approval/i);
  }
  await events.none();
});
