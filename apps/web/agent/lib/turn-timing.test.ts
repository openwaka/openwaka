import assert from "node:assert/strict";
import { test } from "node:test";

import { emptySessionView, foldEvents } from "eve/events";

import { turnTiming } from "./turn-timing";

const turnId = "turn_1";
type Fact = { readonly type: string; readonly data: Record<string, unknown> };

/** Folds `[seconds, fact]` pairs into a session view with those wall-clock times. */
const view = (timeline: readonly (readonly [number, Fact])[]) => foldEvents(emptySessionView(), timeline.map(([s, event], line) => ({
  ...event, meta: { position: { line, index: 0 }, at: new Date(s * 1000).toISOString(), endOfLine: true },
})) as never);

const started = { type: "turn.started", data: { turnId, follows: null, cause: { deliveryId: "d1" } } };
const settled = (outcome = "completed") => ({ type: "turn.settled", data: { turnId, outcome } });
const model = (runId: string) => [
  { type: "model.requested", data: { runId, owner: { turnId } } },
  { type: "model.settled", data: { runId, outcome: "completed" } },
] as const;
const call = (callId: string, extra: Record<string, unknown> = {}) => [
  { type: "call.requested", data: { callId, owner: { turnId }, capability: { kind: "tool", name: callId }, ...extra } },
  { type: "call.settled", data: { callId, outcome: "completed" } },
] as const;
const approval = (interactionId: string, callId: string) => [
  { type: "interaction.opened", data: { interactionId, subject: { callId }, request: { kind: "approval", prompt: "Send?" } } },
  { type: "interaction.settled", data: { interactionId, outcome: "accepted" } },
] as const;

test("a turn splits into approval wait, tool time without its own approval, and model time, with parallel calls counted once", () => {
  const [run1Start, run1End] = model("run_1"), [run2Start, run2End] = model("run_2");
  const [sendRequested, sendSettled] = call("send"), [lookupRequested, lookupSettled] = call("lookup");
  const [opened, decided] = approval("approval_1", "send");
  const timing = turnTiming(view([
    [0, started],
    [0, run1Start], [10, run1End],
    [10, sendRequested], [10, opened], [60, decided],
    [60, { type: "call.started", data: { callId: "send", clearedBy: { interactionId: "approval_1" } } }],
    [62, lookupRequested], [70, sendSettled], [75, lookupSettled],
    [75, run2Start], [80, run2End],
    [100, settled()],
  ]), turnId);
  assert.deepEqual(timing, { approval_wait_ms: 50_000, tool_ms: 15_000, model_ms: 15_000 });
});

test("a cancelled turn closes a still-open approval and call at the turn's end", () => {
  const [sendRequested] = call("send");
  const [opened] = approval("approval_1", "send");
  const [runStart, runEnd] = model("run_1");
  const timing = turnTiming(view([
    [0, started], [0, runStart], [4, runEnd],
    [4, sendRequested], [4, opened],
    [30, settled("cancelled")],
  ]), turnId);
  assert.deepEqual(timing, { approval_wait_ms: 26_000, tool_ms: 0, model_ms: 4_000 });
});

test("calls nested in a workflow call and work of other turns are not counted again", () => {
  const [outerRequested, outerSettled] = call("workflow");
  const [innerRequested, innerSettled] = call("inner", { owner: { callId: "workflow" } });
  const other = { type: "call.requested", data: { callId: "other", owner: { turnId: "turn_2" }, capability: { kind: "tool", name: "other" } } };
  const timing = turnTiming(view([
    [0, started], [1, outerRequested], [2, innerRequested], [3, other], [8, innerSettled], [9, outerSettled],
    [10, settled()],
  ]), turnId);
  assert.deepEqual(timing, { approval_wait_ms: 0, tool_ms: 8_000, model_ms: 0 });
});

test("a turn without a recorded start and end reports no split", () => {
  assert.deepEqual(turnTiming(view([[0, started]]), turnId), {});
  assert.deepEqual(turnTiming(view([]), turnId), {});
});
