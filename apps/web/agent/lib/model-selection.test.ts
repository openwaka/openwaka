import assert from "node:assert/strict";
import { test } from "node:test";

import { modelSelection, statedContextWindow } from "./model-selection";

test("selects WAKA_MODEL, or the default model, by ID when no context window is given", () => {
  assert.equal(modelSelection({}), "anthropic/claude-sonnet-5.5");
  assert.equal(modelSelection({ WAKA_MODEL: "  " }), "anthropic/claude-sonnet-5.5");
  assert.equal(modelSelection({ WAKA_MODEL: " openai/gpt-5.5 " }), "openai/gpt-5.5");
});

test("states the context window for a model the build catalog does not list", () => {
  assert.deepEqual(modelSelection({ WAKA_MODEL: "acme/new-model", WAKA_MODEL_CONTEXT_TOKENS: " 200000 " }), {
    model: "acme/new-model",
    modelContextWindowTokens: 200_000,
  });
  assert.deepEqual(modelSelection({ WAKA_MODEL_CONTEXT_TOKENS: "1000000" }), {
    model: "anthropic/claude-sonnet-5.5",
    modelContextWindowTokens: 1_000_000,
  });
});

test("keeps the catalog lookup when the context window is unset or malformed", () => {
  for (const value of [undefined, "", "  ", "abc", "200k", "0", "-1", "200000.5", "Infinity", "99999999999999999999"]) {
    assert.equal(modelSelection({ WAKA_MODEL: "acme/new-model", WAKA_MODEL_CONTEXT_TOKENS: value }), "acme/new-model", JSON.stringify(value));
    assert.equal(statedContextWindow({ WAKA_MODEL_CONTEXT_TOKENS: value }), undefined, JSON.stringify(value));
  }
  assert.equal(statedContextWindow({ WAKA_MODEL_CONTEXT_TOKENS: " 200000 " }), 200_000);
});
