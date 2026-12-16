import assert from "node:assert/strict";
import { test } from "node:test";

import { aisaTurnLimitMicros } from "./aisa-limit";

test("the automatic AIsa limit is $0.30 unless WAKA_AISA_TURN_USD_LIMIT states a valid amount", () => {
  for (const [value, micros] of [
    [undefined, 300_000], ["", 300_000], ["  ", 300_000], ["-1", 300_000], ["$1", 300_000], ["1e3", 300_000], ["Infinity", 300_000],
    ["0", 0], ["0.5", 500_000], [" 1 ", 1_000_000], ["0.07", 70_000],
  ] as const) {
    assert.equal(aisaTurnLimitMicros({ WAKA_AISA_TURN_USD_LIMIT: value }), micros, String(value));
  }
});
