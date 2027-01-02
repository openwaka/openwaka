import assert from "node:assert/strict";
import { test } from "node:test";

import { turnFailureNotice, type TurnFailure } from "../agent/lib/turn-failure";
import { failedReply } from "./failed-reply";

const failed = (code: string, message: string, id?: string): TurnFailure => ({ outcome: "failed", error: { code, message, ...(id && { id }) } });

test("a reply that Setall could not finish is told from an answer, whatever the notice", async () => {
  const general = failed("MODEL_CALL_FAILED", "Boom", "evt_01_ab"), refused = failed("MODEL_CALL_FAILED", "The model provider refused this request.");
  const notices = [
    [await turnFailureNotice(general), { body: "", reason: "error", errorId: "evt_01_ab" }],
    [await turnFailureNotice(general, true), { body: "", reason: "error", errorId: "evt_01_ab" }],
    [await turnFailureNotice(refused), { body: "", reason: "refused" }],
  ] as const;
  for (const [notice, expected] of notices) {
    assert.ok(notice);
    assert.deepEqual(failedReply(notice), expected);
    assert.deepEqual(failedReply(`Here is **what I found** so far.\n\n${notice}\n`), { ...expected, body: "Here is **what I found** so far." });
  }
  assert.equal(failedReply(notices[0][0]!.replaceAll("_", "\\_"))?.errorId, "evt_01_ab", "as the history writes it");
});

test("the notices about the deployment are known too", () => {
  for (const [reason, notice] of [
    ["payment", "Setall’s AI needs a payment method before it can reply. Ask your deployment admin to add one in Vercel AI Gateway."],
    ["model", "Setall’s current AI model is unavailable on this plan. Ask your deployment admin to choose an available model."],
    ["model", "Setall’s current AI model is unavailable at the configured model endpoint. Ask your deployment admin to choose an available model."],
  ] as const) {
    assert.equal(failedReply(notice)?.reason, reason);
    assert.equal(failedReply(notice.replace("Setall", "Waka"))?.reason, reason);
  }
});

test("an answer about such words is an answer", () => {
  for (const text of [
    "The log says: I hit an error while handling your request. Please try again.",
    "I hit an error while handling your request. Please try again.\n\nThat is what the page shows.",
    "Error id: abc", "",
  ]) assert.equal(failedReply(text), null, text);
});
