import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test, type TestContext } from "node:test";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";
import { defaultMaxStepsHarness, isHarness } from "eve/experimental/harness";

import agent from "../agent";
import { canAskToContinue, scheduledWrapUp } from "./scheduled-wrap-up";
import { answerTurn, currentTurnMark, readTurnLimits, saveBeforeLimit, turnLimitReached, turnMark, turnMustStop, WRAP_UP_MINUTES, type TurnMark } from "./turn-limits";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { emptySessionView, foldLine } = requireEve("#protocol/session-projection/fold.js");
const { snapshotOf } = requireEve("#protocol/session-projection/session-view.js");
const { assembleCoreAgent } = requireEve("#embed/bare-core-agent.js");
const { runCoreStep } = requireEve("#execution/core/core-step.js");
const { defaultHitlHandlers } = requireEve("#execution/hitl/intake.js");
const { workflowToolContinuationDriver } = requireEve("#execution/tools/workflow/continuation-driver.js");

const limits = { usd: 1, minutes: 15 };
const minute = 60_000;
const at = (total: number, window = total) => ({ total: { costUsd: total }, window: { costUsd: window } });

test("turns retain the 200-step guard even when the SDK no longer installs it", () => {
  const harness = agent.experimental?.harness;
  assert.ok(isHarness(harness));
  for (const layer of defaultMaxStepsHarness.layers) {
    assert.equal(harness.layers.filter(candidate => candidate === layer).length, 1);
  }
});

test("asks once the turn itself has spent the limit, not the session", () => {
  // The session had spent $3.20 before this turn began.
  const mark = { costUsd: 3.2, activeSinceMs: 0 };
  assert.equal(turnLimitReached(limits, mark, at(4.19), minute), false);
  assert.equal(turnLimitReached(limits, mark, at(4.2), minute), true);
});

test("an approval inside the turn allows another full limit", () => {
  const mark = { costUsd: 0.5, activeSinceMs: 0 };
  // Approved at $1.60 in this turn: the window restarted there.
  assert.equal(turnLimitReached(limits, mark, at(2.59, 0.99), minute), false);
  assert.equal(turnLimitReached(limits, mark, at(2.6, 1), minute), true);
  // An approval from an earlier turn does not move this turn's start.
  assert.equal(turnLimitReached(limits, { costUsd: 6, activeSinceMs: 0 }, at(6.99, 1.79), minute), false);
  assert.equal(turnLimitReached(limits, { costUsd: 6, activeSinceMs: 0 }, at(7, 1.8), minute), true);
});

test("asks once the turn has worked the time limit since it started or a member answered", () => {
  const mark = { costUsd: 0, activeSinceMs: 10 * minute };
  assert.equal(turnLimitReached(limits, mark, at(0.2), 24 * minute), false);
  assert.equal(turnLimitReached(limits, mark, at(0.2), 25 * minute), true);
});

test("zero turns a rule off, and a session without a turn mark never pauses here", () => {
  assert.equal(turnLimitReached({ usd: 0, minutes: 0 }, { costUsd: 0, activeSinceMs: 0 }, at(50), 600 * minute), false);
  assert.equal(turnLimitReached(limits, null, at(50), 600 * minute), false);
  assert.equal(turnLimitReached(limits, { costUsd: 0, activeSinceMs: 0 }, { total: {}, window: {} }, minute), false);
});

test("defaults to a 25-minute check without a per-turn dollar pause", () => {
  const defaults = readTurnLimits({});
  assert.deepEqual(defaults, { usd: 0, minutes: 25 });
  const mark = { costUsd: 0, activeSinceMs: 0 };
  assert.equal(turnLimitReached(defaults, mark, at(3.4), 24 * minute), false);
  assert.equal(turnLimitReached(defaults, mark, at(3.4), 25 * minute), true);
  for (const value of ["-1", " ", "soon", "Infinity"]) {
    assert.deepEqual(readTurnLimits({ WAKA_TURN_USD_LIMIT: value, WAKA_TURN_MINUTES_LIMIT: value }), defaults);
  }
});

test("positive turn limits opt in and zero disables either rule", () => {
  const mark = { costUsd: 0, activeSinceMs: 0 };
  const custom = readTurnLimits({ WAKA_TURN_USD_LIMIT: "3", WAKA_TURN_MINUTES_LIMIT: "0" });
  assert.equal(turnLimitReached(custom, mark, at(2.99), 20 * minute), false);
  assert.equal(turnLimitReached(custom, mark, at(3), 20 * minute), true);
  assert.deepEqual(readTurnLimits({ WAKA_TURN_USD_LIMIT: "0", WAKA_TURN_MINUTES_LIMIT: "2.5" }), { usd: 0, minutes: 2.5 });
});

test("a scheduled turn without a safe prompt gets a bounded wrap-up", () => {
  const mark = { costUsd: 0, activeSinceMs: 0, unattended: true as const };
  // Well past the limit after one long tool call: the wrap-up still gets its full time.
  assert.equal(turnMustStop(limits, mark, at(0), 40 * minute), false);
  const wrapping = { ...mark, wrapUpSinceMs: 40 * minute };
  assert.equal(turnMustStop(limits, wrapping, at(0), 40 * minute + WRAP_UP_MINUTES * minute - 1), false);
  assert.equal(turnMustStop(limits, wrapping, at(0), 40 * minute + WRAP_UP_MINUTES * minute), true);
  // An attended turn pauses at the limit as before.
  assert.equal(turnMustStop(limits, { costUsd: 0, activeSinceMs: 0 }, at(0), 15 * minute), true);
});

test("a three-minute window warns with tools, asks again on renewal and gives stop or expiry a separate wrap-up", async t => {
  const short = readTurnLimits({ WAKA_TURN_MINUTES_LIMIT: "3" });
  const mark = { unattended: true as const, activeSinceMs: 0, costUsd: 0 };
  assert.equal(saveBeforeLimit(short.minutes, mark, 143_999), false);
  assert.equal(saveBeforeLimit(short.minutes, mark, 144_000), true);
  assert.equal(saveBeforeLimit(short.minutes, mark, 180_000), false);
  assert.equal(saveBeforeLimit(25, mark, 22 * minute), true);
  assert.equal(saveBeforeLimit(0, mark, 200 * minute), false);
  const checkpoint = { steps: 2, progress: "Saved sales. Expenses remain." };
  const paused = { ...mark, checkpoint };
  assert.equal(turnMustStop(short, paused, at(0), 180_000), true);
  for (const start of [7 * minute, 12 * minute]) {
    const renewed = answerTurn(paused, "continue", start, 3);
    assert.equal(turnLimitReached(short, renewed, at(3), start + 179_999), false);
    assert.equal(turnLimitReached(short, renewed, at(3), start + 180_000), true);
    assert.equal(turnLimitReached(limits, renewed, at(3.5), start + minute), false);
  }
  const layer = scheduledWrapUp.layers[0];
  const tools = { send_file: {}, report_problem: {}, append_rows: {} };
  const session = { auth: { current: null } };
  const select = () => layer.selectTools!({ session } as never, async () => tools as never);
  const now = Date.now();
  const state = t.mock.method(turnMark, "get", () => ({ ...mark, activeSinceMs: now - 23 * minute }));
  const notes: string[] = [];
  const request = () => layer.request!({ purpose: "turn", session, turn: { id: "turn" },
    announce: (note: { render(): string }) => notes.push(note.render()) } as never, async () => ({} as never));
  await request();
  assert.match(notes.pop()!, /Save finished work now.*requested destination.*append/);
  assert.deepEqual(await select(), tools);
  for (const text of ["stop", "expired", "unavailable"]) {
    const wrap = answerTurn(paused, text, now, 3);
    state.mock.mockImplementation(() => wrap);
    assert.equal(saveBeforeLimit(3, wrap, now + 150_000), false);
    assert.equal(turnMustStop(short, wrap, at(3), now + WRAP_UP_MINUTES * minute - 1), false);
    assert.equal(turnMustStop(short, wrap, at(3), now + WRAP_UP_MINUTES * minute), true);
    await request();
    assert.match(notes.pop()!, /Give the finished results first.*what was not done/);
    assert.deepEqual(await select(), { send_file: {}, report_problem: {} });
  }
});

test("a turn whose first step is repeated gets its own mark back, not the one of an earlier turn", async t => {
  const start = Date.now() - 5 * minute;
  const view = emptySessionView();
  foldLine(view, { at: new Date(start).toISOString(), facts: [{ type: "turn.started", data: { turnId: "turn", follows: null, cause: { deliveryId: "d" } } }] },
    view.position, { retention: "operational" });
  let mark: TurnMark | null = null;
  t.mock.method(turnMark, "get", () => mark);
  t.mock.method(turnMark, "update", (change: (current: TurnMark | null) => TurnMark | null) => { mark = change(mark); });
  const next = async (attributes: object) => {
    await scheduledWrapUp.layers[0].next!({ view: snapshotOf(view), calls: [], session: { auth: { current: { attributes } } } } as never, async () => ({ model: true }));
    return mark;
  };
  // Without its own mark a scheduled run would stop at once here, and never wrap up in a session's first turn.
  for (const lost of [{ costUsd: 0, activeSinceMs: start - 60 * minute, unattended: true as const, wrapUpSinceMs: start - 30 * minute }, null]) {
    mark = lost;
    assert.deepEqual(await next({ scheduledOccurrenceId: "run" }), { costUsd: 0, activeSinceMs: start, unattended: true });
    mark = lost;
    assert.deepEqual(await next({}), { costUsd: 0, activeSinceMs: start });
  }
  const answered = { costUsd: 1, activeSinceMs: start + minute, unattended: true as const };
  mark = answered;
  assert.equal(await next({ scheduledOccurrenceId: "run" }), answered);
});

/** One turn on Eve's own kernel in which use_browser takes `minutes`. Lists the tools each model call was offered. */
async function turnWithBrowser(t: TestContext, minutes: number, attributes: object) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-05T08:00:00Z") });
  const offered: string[][] = [];
  const model = new MockLanguageModelV4({ doStream: async ({ tools = [] }) => {
    const first = offered.push(tools.map(tool => tool.name).sort()) === 1;
    return { stream: simulateReadableStream({ chunks: [{ type: "stream-start", warnings: [] },
      ...(first ? [{ type: "tool-call" as const, toolCallId: "call", toolName: "use_browser", input: "{}" }]
        : [{ type: "text-start" as const, id: "t" }, { type: "text-delta" as const, id: "t", delta: "Done" }, { type: "text-end" as const, id: "t" }]),
      { type: "finish", finishReason: { unified: first ? "tool-calls" : "stop", raw: "end" },
        usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } } }] }) };
  } });
  const tool = { description: "A tool", inputSchema: { type: "object", properties: {} } };
  const runtime = assembleCoreAgent({
    name: "waka", model, modelContextWindowTokens: 100_000, harness: scheduledWrapUp,
    tools: { use_browser: tool, send_file: { ...tool, execute: () => null }, report_problem: { ...tool, execute: () => null } },
    limits: { sessionUsage: (usage: Parameters<typeof turnMustStop>[2]) => turnMustStop(readTurnLimits({}), currentTurnMark(), usage, Date.now()) },
  });
  runtime.tools.get("use_browser").workflowId = "workflow//use_browser";
  const workflowRuns = { start: async ({ hookToken }: { hookToken: string }) => ({ runId: "run", hookToken }), send: async () => true, interrupt: async () => {}, stop: async () => [] };
  let saved = { session: { sessionId: "session", history: [], compaction: {} }, serializedContext: undefined };
  const run = async (input?: object): Promise<string> => {
    const { session, serializedContext, outcome } = await runCoreStep({ ...runtime, ...structuredClone(saved), input, maxSteps: 1, hitl: defaultHitlHandlers,
      capabilities: { requestInput: true }, hostPorts: { host: { workflowRuns } }, continuations: [workflowToolContinuationDriver] });
    saved = { session, serializedContext };
    return outcome.kind === "continue" ? run() : outcome.kind;
  };
  await run({ message: "Check the shop", auth: { authenticator: "waka-web", principalId: "user", principalType: "user", attributes } });
  t.mock.timers.tick(minutes * minute);
  const outcome = await run({ continuationWakes: [{ callId: "call", payload: {
    kind: "outcome", from: { callId: "call", runId: "run", toolName: "use_browser" }, result: { status: "completed", output: "Two pages read" } } }] });
  t.mock.timers.reset();
  return { outcome, later: offered.slice(1) };
}

const all = ["report_problem", "send_file", "use_browser"];
for (const [name, attributes, atLimit] of [
  ["a scheduled run that can ask pauses", { scheduledOccurrenceId: "run", scheduledRecipientMemberId: "member", scheduledSegmentId: "segment" }, { outcome: "waiting", later: [] }],
  ["a scheduled run that cannot ask wraps up", { scheduledOccurrenceId: "run" }, { outcome: "settled", later: [["report_problem", "send_file"]] }],
  ["a turn with a person in it pauses", {}, { outcome: "waiting", later: [] }],
] as const) {
  test(`${name} as soon as a workflow tool ends past the time limit`, async t => {
    assert.deepEqual(await turnWithBrowser(t, 26, attributes), atLimit);
    assert.deepEqual(await turnWithBrowser(t, 24, attributes), { outcome: "settled", later: [all] });
  });
}

test("shared and external Slack rooms, unsupported channels and missing recipients go straight to wrap-up", () => {
  const attrs = { scheduledRecipientMemberId: "member", scheduledSegmentId: "segment" };
  assert.equal(canAskToContinue("waka-slack", { ...attrs, threadId: "D123:1.2" }), true);
  assert.equal(canAskToContinue("waka-slack", { ...attrs, threadId: "D123:1.2", goalId: "goal" }), false);
  for (const threadId of ["C123", "G123:1.2", "C123:1.2"]) {
    assert.equal(canAskToContinue("waka-slack", { ...attrs, threadId }), false);
  }
  assert.equal(canAskToContinue("waka-imessage", attrs), false);
  assert.equal(canAskToContinue("waka-web", {}), false);
  assert.equal(canAskToContinue("waka-web", attrs), true);
  assert.equal(canAskToContinue("waka-web", { ...attrs, googleCommentFileId: "file" }), false, "a comment gets what is ready");
  assert.equal(canAskToContinue("waka-teams", { ...attrs, teamsConversationType: "channel" }), false);
});
