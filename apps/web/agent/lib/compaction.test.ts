import assert from "node:assert/strict";
import { test } from "node:test";

import { compactionThreshold } from "./compaction";

test("converts a token budget to a fraction of the assumed one-million-token window", () => {
  assert.equal(compactionThreshold(" 80000 "), 0.08);
  assert.equal(compactionThreshold("1000000"), 1);
});

test("divides by the window WAKA_MODEL_CONTEXT_TOKENS states, so the budget applies as written", () => {
  assert.equal(compactionThreshold("150000", 200_000), 0.75);
  assert.equal(compactionThreshold("200000", 200_000), 1);
  assert.equal(compactionThreshold("200001", 200_000), undefined);
  assert.equal(compactionThreshold("80000", undefined), 0.08);
});

test("keeps Eve's default when unset, empty, malformed or out of range", () => {
  for (const value of [undefined, "", "  ", "abc", "12k", "0", "-1", "60000.5", "Infinity", "1000001"]) {
    assert.equal(compactionThreshold(value), undefined, JSON.stringify(value));
  }
});
