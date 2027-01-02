import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { afterEach, beforeEach, test } from "node:test";

import { emptySessionView, foldEvents } from "eve/events";
import type { DynamicContext, ToolContext } from "eve/tools";

import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { setEventSink, type EventSink } from "../../lib/event-log";
import { goalWakeIssuerPrefix, MESSAGE_FIRST } from "./goal-auth";
import silentReply from "../tools/no_reply";
import reportProblem from "../tools/report_problem";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");

type Tool = { execute: (input: unknown, ctx: ToolContext) => Promise<unknown> };
let records: Parameters<EventSink["emit"]>[0][];
const saved = { ...process.env };
const settle = () => new Promise((resolve) => setImmediate(resolve));
const session = (attributes: Record<string, unknown>) =>
  ({ auth: { current: { authenticator: "waka-web", attributes: { orgId: "org_1", userId: "user_1", ...attributes } } } });
const offered = (attributes: Record<string, unknown>) =>
  dynamicEvaluate(reportProblem)({ session: session(attributes) } as unknown as DynamicContext) as Tool | null;

beforeEach(() => {
  records = [];
  setEventSink({ emit: (record) => records.push(record), flush: async () => {} });
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://collector.test";
});

afterEach(() => {
  setEventSink(undefined);
  process.env = { ...saved };
});

test("report_problem is offered only in a scheduled run", () => {
  assert.equal(offered({}), null);
  assert.equal(offered({ scheduledOccurrenceId: "" }), null);
  assert.ok(offered({ scheduledOccurrenceId: "occ_1" }));
});

test("a report logs agent.report with its category and never the model's description", async (t) => {
  const events = captureProductEvents(t);
  const tool = offered({ scheduledOccurrenceId: "occ_1" });
  assert.ok(tool);
  const ctx = { session: session({ scheduledOccurrenceId: "occ_1", scheduledPlatform: "web", scheduledTrigger: "manual", scheduledAt: "2026-12-01T09:00:00Z" }) } as unknown as ToolContext;
  assert.deepEqual(await tool.execute({ problem: "account_expired", outcome: "blocked", what: "private-canary Gmail sign-in expired" }, ctx),
    { recorded: true, note: "Recorded. Nobody will answer during this run." });
  const event = await events.next();
  assert.equal(event.event, "waka_scheduled_problem_reported");
  assert.equal(event.properties.problem_class, "account_expired");
  assert.equal(event.properties.trigger, "manual");
  assert.doesNotMatch(JSON.stringify(event), /private-canary/);
  await settle();
  assert.deepEqual(records.map((record) => [record.severityText, record.attributes]), [
    ["WARN", { event: "agent.report", org_id: "org_1", platform: "web", trigger: "scheduled", reason: "account_expired" }],
  ]);
  assert.doesNotMatch(JSON.stringify(records), /private-canary/);
});

test("only a verified recovery re-enables a silent result after a problem", async () => {
  const turn = { id: "turn" };
  const resolve = dynamicEvaluate(silentReply);
  let view = emptySessionView();
  const silent = async () => {
    const ctx = { session: session({ scheduledOccurrenceId: "occ" }), view, turn };
    await (resolve(ctx) as Tool).execute({}, ctx as unknown as ToolContext);
  };
  await silent();
  for (const [index, outcome] of ["blocked", "partial", "completed"].entries()) {
    const callId = String(index);
    const events = [
      { type: "call.requested", data: { callId, capability: { kind: "tool", name: "report_problem" }, owner: { turnId: turn.id }, input: { outcome } } },
      { type: "call.settled", data: { callId, outcome: "completed" } },
    ] as const;
    view = foldEvents(view, events.map((event, i) => ({ ...event,
      meta: { position: { line: index * 2 + i, index: 0 }, at: new Date().toISOString(), endOfLine: true },
    })));
    await (outcome === "completed" ? silent() : assert.rejects(silent, /not resolved/));
  }
});

test("a scheduled run stays silent only when nobody wrote to Setall during it", async () => {
  const run = async (...joined: Record<string, string>[]) => {
    const { auth } = session({ scheduledOccurrenceId: "occ" });
    const ctx = { session: { auth: { ...auth, steeredBy: joined.length ? joined.map(attributes => ({ attributes })) : undefined } } };
    const tool = dynamicEvaluate(silentReply)(ctx as unknown as DynamicContext) as Tool;
    return tool.execute({}, ctx as unknown as ToolContext);
  };
  await run();
  // Teammates talking to each other in a followed thread are not waiting for an answer.
  await run({ slackFollow: "true" });
  await assert.rejects(run({}), /final reply/);
  await assert.rejects(run({ slackFollow: "true" }, { slackThreadId: "CROOM:1.2" }), /final reply/);
});

test("a goal can yield to a new message without treating its own withdrawal as a human answer", async () => {
  const turn = { id: "turn" }, interactionId = "open-question";
  const webThreadId = "web:member:goal-" + "a".repeat(24);
  const owner = { orgId: "org", userId: "owner", memberId: "member", webThreadId };
  const attributes = { ...owner, threadId: webThreadId, scheduledOccurrenceId: "run", scheduledSegmentId: "segment", scheduledContextMode: "conversation", goalId: "goal" };
  const member = { principalId: owner.userId, principalType: "user", authenticator: "waka-web", attributes: owner };
  const current = { ...member, attributes, issuer: goalWakeIssuerPrefix(attributes) + "run" };
  const withdrawal = { ...member, attributes: { ...owner, goalWithdrawalId: interactionId } };
  const message = { ...member, attributes: { ...owner, webMessageId: "new" } };
  const silent = async (text: string, ...steeredBy: (typeof member & { attributes: Record<string, string> })[]) => {
    const events = [
      { type: "interaction.opened", data: { interactionId, subject: { turnId: turn.id }, request: { kind: "question", prompt: "Ready?" } } },
      { type: "interaction.settled", data: { interactionId, outcome: "accepted", response: { text } } },
    ] as const;
    const view = foldEvents(emptySessionView(), events.map((event, i) => ({ ...event, scope: { turnId: turn.id },
      meta: { position: { line: i, index: 0 }, at: new Date().toISOString(), endOfLine: true },
    })));
    const ctx = { session: { auth: { current, steeredBy } }, view, turn };
    const tool = dynamicEvaluate(silentReply)(ctx as unknown as DynamicContext) as Tool;
    return tool.execute({}, ctx as unknown as ToolContext);
  };
  await silent(MESSAGE_FIRST, withdrawal);
  await assert.rejects(silent(MESSAGE_FIRST, message), /final reply/);
  await assert.rejects(silent(MESSAGE_FIRST, withdrawal, message), /final reply/);
  await assert.rejects(silent(MESSAGE_FIRST, { ...withdrawal, principalId: "other" }), /final reply/);
  await assert.rejects(silent(MESSAGE_FIRST, { ...member, attributes: { ...owner, goalWithdrawalId: "different" } }), /final reply/);
  await assert.rejects(silent(MESSAGE_FIRST, { ...member, attributes: { ...withdrawal.attributes, webThreadId: "elsewhere" } }), /final reply/);
  await assert.rejects(silent(MESSAGE_FIRST, { ...member, attributes: { ...withdrawal.attributes, webMessageId: "new" } }), /final reply/);
  await assert.rejects(silent("Yes", withdrawal), /final reply/);
});
