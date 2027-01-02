import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionReader } from "eve/sessions";
import { waitingWebInteraction } from "./web-pending-card";

const turnId = "turn", interactionId = "card";
const opened = (id: string, kind = "approval") => ({ type: "interaction.opened",
  data: { interactionId: id, subject: { turnId }, request: { kind, prompt: "Send to orders@example.test?" } } });
const paused = { type: "turn.paused", data: { turnId, awaiting: [{ interactionId }] } };
const read = (...facts: object[]) => {
  const session: Pick<SessionReader, "stream"> = {
    async *stream({ startIndex = 0 } = {}) {
      const events = facts.map((event, line) => ({
        ...event, scope: { turnId }, meta: { position: { line, index: 0 }, at: new Date(1000 * line).toISOString(), endOfLine: true },
      }));
      yield* events.slice(startIndex) as never[];
    },
  };
  return waitingWebInteraction(session);
};

test("only the request still awaited by Eve is returned, with its destination and original time", async () => {
  const card = await read(opened("earlier"), opened(interactionId), paused);
  assert.equal(card?.interactionId, interactionId);
  assert.equal(card?.request.prompt, "Send to orders@example.test?");
  assert.equal(card?.startedAt, new Date(1000).toISOString());
  assert.equal(await read(opened(interactionId)), undefined);
  for (const kind of ["sign-in", "budget"]) assert.equal(await read(opened(interactionId, kind), paused), undefined);
});

test("an older question survives more than one page of session events", async () => {
  const later = Array.from({ length: 40 }, (_, i) => ({ type: "delivery.admitted", data: { deliveryId: String(i) } }));
  const question = opened(interactionId, "question");
  const both = { type: "turn.paused", data: { turnId, awaiting: [{ interactionId }, { interactionId: "second" }] } };
  for (const events of [[question, paused, ...later], [question, ...later, paused], [question, ...later, opened("second"), both]]) {
    assert.equal((await read(...events))?.interactionId, interactionId);
  }
});

test("settlement, an answer in flight or a later turn invalidates a prior pause", async () => {
  for (const last of [
    ...["accepted", "declined", "withdrawn", "expired"].map(outcome => ({ type: "interaction.settled", data: { interactionId, outcome } })),
    { type: "response.submitted", data: { responseId: "r", deliveryId: "d", interactionId, value: { optionId: "approve" } } },
    { type: "turn.settled", data: { turnId, outcome: "cancelled" } },
    { type: "session.ended", data: { outcome: "ended" } },
    { type: "turn.started", data: { turnId: "next", follows: turnId } },
  ]) assert.equal(await read(opened(interactionId), paused, last), undefined, JSON.stringify(last));
});
