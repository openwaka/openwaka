import assert from "node:assert/strict";
import { test } from "node:test";

import { readTurnLimits, turnLimitReached } from "./turn-limits";

const limits = { usd: 1, minutes: 15 };
const minute = 60_000;
const at = (total: number, window = total) => ({ total: { costUsd: total }, window: { costUsd: window } });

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

test("reads the limits from the environment with $1 and 15 minutes as defaults", () => {
  assert.deepEqual(readTurnLimits({}), { usd: 1, minutes: 15 });
  assert.deepEqual(readTurnLimits({ WAKA_TURN_USD_LIMIT: "2.5", WAKA_TURN_MINUTES_LIMIT: "0" }), { usd: 2.5, minutes: 0 });
  assert.deepEqual(readTurnLimits({ WAKA_TURN_USD_LIMIT: "-1", WAKA_TURN_MINUTES_LIMIT: "soon" }), { usd: 1, minutes: 15 });
  assert.deepEqual(readTurnLimits({ WAKA_TURN_USD_LIMIT: " " }), { usd: 1, minutes: 15 });
});
