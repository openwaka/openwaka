import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { boundRow } from "@waka/db";
import { runOf, summarizeTurn, type TurnRow } from "@waka/db/turn-outcome";

import { orderReminderRunsByRecency, turnSentContent } from "./reminders-api";

describe("reminder run recency", () => {
  it("puts a later-executed earlier slot ahead of an older delivery", () => {
    const ordered = orderReminderRunsByRecency([
      {
        id: "slot-later",
        status: "delivered",
        executedAt: "2026-10-15T13:53:14.512Z",
        finishedAt: "2026-10-15T13:53:14.512Z",
        createdAt: "2026-10-15T13:53:14.100Z",
        scheduledAt: "2026-10-15T15:53:00.000Z",
      },
      {
        id: "slot-earlier",
        status: "failed",
        reason: "whatsapp_not_linked",
        executedAt: "2026-10-15T13:53:14.533Z",
        finishedAt: "2026-10-15T13:53:14.533Z",
        createdAt: "2026-10-15T13:53:14.200Z",
        scheduledAt: "2026-10-15T09:00:00.000Z",
      },
    ]);
    assert.equal(ordered[0]?.id, "slot-earlier");
    assert.equal(ordered[0]?.status, "failed");
    assert.equal(ordered[0]?.reason, "whatsapp_not_linked");
  });

  it("uses finishedAt, then createdAt, and breaks equal times by id", () => {
    const ordered = orderReminderRunsByRecency([
      { id: "a", executedAt: null, finishedAt: null, createdAt: "2026-10-15T10:00:00.000Z" },
      { id: "b", executedAt: null, finishedAt: "2026-10-15T11:00:00.000Z", createdAt: "2026-10-15T09:00:00.000Z" },
      { id: "c", executedAt: null, finishedAt: "2026-10-15T11:00:00.000Z", createdAt: "2026-10-15T08:00:00.000Z" },
    ]);
    assert.deepEqual(
      ordered.map((run) => run.id),
      ["c", "b", "a"],
    );
  });

  it("reads a run's result from its turn the same way the overview does", () => {
    const sent = { type: "tool-post_message", toolCallId: "a", state: "output-available", input: { message: "hi" } } as const;
    const refused = { type: "tool-post_message", toolCallId: "b", state: "output-error", input: { message: "x" }, errorText: "whatsapp_send_failed" } as const;
    const user: TurnRow = { role: "user", status: null, error: null, parts: [] };
    const run = (segment: TurnRow) => runOf({ status: "executed", error: null }, summarizeTurn([user, segment]));
    assert.equal(run({ role: "assistant", status: "running", error: null, parts: [] }).status, "running");
    assert.deepEqual(run({ role: "assistant", status: "done", error: null, parts: [sent] }), { status: "delivered", reason: null });
    const replied: TurnRow = { role: "assistant", status: "done", error: null, parts: [sent] };
    assert.deepEqual(turnSentContent([user, replied]), { messages: ["hi"], files: [] });
    const webSent = { type: "tool-post_message", toolCallId: "w", state: "output-available", input: { text: "库存盘点完成" }, output: { ok: true } } as const;
    assert.deepEqual(turnSentContent([user, { role: "assistant", parts: [webSent] }]), { messages: ["库存盘点完成"], files: [] });
    const bounded = boundRow([{ type: "tool-post_message", toolCallId: "w2", state: "output-available", input: { text: "x".repeat(5000) }, output: { ok: true } }]);
    const boundedInput = (bounded[0] as { input?: Record<string, unknown> }).input;
    assert.equal(typeof boundedInput?.text, "string");
    assert.equal((boundedInput?.text as string).length, 4000);
    assert.equal("message" in (boundedInput ?? {}), false);
    assert.equal(run({ role: "assistant", status: "done", error: null, parts: [refused] }).reason, "whatsapp_send_failed");
    assert.equal(run({ role: "assistant", status: "failed", error: "model_failed", parts: [] }).reason, "model_failed");
    // Count messages sent before the interruption as delivered.
    assert.equal(run({ role: "assistant", status: "unknown", error: "worker_lost_mid_run", parts: [sent] }).status, "delivered");
    assert.equal(run({ role: "assistant", status: "unknown", error: "worker_lost_mid_run", parts: [] }).status, "unknown");
  });
});
