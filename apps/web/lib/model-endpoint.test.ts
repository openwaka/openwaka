import assert from "node:assert/strict";
import { test } from "node:test";

import { modelEndpoint, validateModelEndpoint } from "./model-endpoint";

const endpoint = {
  WAKA_MODEL_BASE_URL: " https://models.example.com/v1/ ",
  WAKA_MODEL_API_KEY: " key ",
  WAKA_MODEL: " acme-large ",
  WAKA_MODEL_CONTEXT_TOKENS: "128000",
};

test("uses AI Gateway when no base URL is set", () => {
  assert.equal(modelEndpoint({}), null);
  assert.equal(modelEndpoint({ ...endpoint, WAKA_MODEL_BASE_URL: "  " }), null);
  assert.doesNotThrow(() => validateModelEndpoint({ WAKA_BILLING: "1" }));
});

test("reads the endpoint, with an optional key", () => {
  assert.deepEqual(modelEndpoint(endpoint), {
    baseURL: "https://models.example.com/v1", apiKey: "key", model: "acme-large", contextWindowTokens: 128_000,
  });
  assert.equal(modelEndpoint({ ...endpoint, WAKA_MODEL_API_KEY: " " })?.apiKey, undefined);
});

test("refuses an incomplete or malformed endpoint, naming the variable and not its value", () => {
  for (const [name, value] of [
    ["WAKA_MODEL", ""], ["WAKA_MODEL_CONTEXT_TOKENS", undefined], ["WAKA_MODEL_CONTEXT_TOKENS", "128k"],
    ["WAKA_MODEL_BASE_URL", "models.example.com/v1"], ["WAKA_MODEL_BASE_URL", "ftp://models.example.com"],
    ["WAKA_MODEL_BASE_URL", "https://user:hunter2@models.example.com/v1"],
    ["WAKA_MODEL_BASE_URL", "https://models.example.com/v1?api_key=hunter2"],
    ["WAKA_MODEL_BASE_URL", "https://models.example.com/v1#hunter2"], ["WAKA_MODEL_BASE_URL", "https://models.example.com/v1?"],
  ] as const) {
    assert.throws(() => modelEndpoint({ ...endpoint, [name]: value }), (error: Error) => {
      assert.match(error.message, new RegExp(name + "\\b"));
      assert.doesNotMatch(error.message, /hunter2/);
      return true;
    }, `${name}=${value}`);
  }
});

test("refuses billing, which charges the cost only AI Gateway reports", () => {
  assert.throws(() => validateModelEndpoint({ ...endpoint, WAKA_BILLING: "1" }), /WAKA_BILLING/);
  assert.doesNotThrow(() => validateModelEndpoint({ ...endpoint, WAKA_BILLING: "0" }));
});
