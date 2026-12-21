import assert from "node:assert/strict";
import { test } from "node:test";

import { aiReadinessError } from "./ai-readiness";

const payment = { code: "gateway-billing-required", message: "Add a valid credit card." };
const unknownModel = { code: "model_not_found", message: "The model does not exist." };

test("classifies payment and model errors of the AI Gateway", () => {
  assert.equal(aiReadinessError(payment, {}), "payment_required");
  assert.equal(aiReadinessError(unknownModel, {}), "model_unavailable");
  assert.equal(aiReadinessError({ code: "x", message: "boom" }, {}), null);
  assert.equal(aiReadinessError(undefined, {}), null);
});

// Eve keeps only code and message of a failed model call. For a custom endpoint the code is always MODEL_CALL_FAILED
// and the message is the provider's own text, so the provider's error.code (model_not_found, recharge_required) is gone.
const endpoint = { WAKA_MODEL_BASE_URL: "https://llm.example.com/v1" };
const endpointUnknownModel = { code: "MODEL_CALL_FAILED", message: 'Model "not-a-real-model-xyz" was not found. See the list of models.' };
const endpointRecharge = { code: "MODEL_CALL_FAILED", message: "Insufficient balance, please recharge." };

test("does not blame the AI Gateway account for a payment error of a custom endpoint", () => {
  assert.equal(aiReadinessError(payment, endpoint), null);
  assert.equal(aiReadinessError(endpointRecharge, endpoint), null);
});

test("recognises a model the custom endpoint does not know from the message Eve passes on", () => {
  assert.equal(aiReadinessError(endpointUnknownModel, endpoint), "model_unavailable");
  assert.equal(aiReadinessError({ code: "MODEL_CALL_FAILED", message: "The model `gpt-9.1` does not exist" }, endpoint), "model_unavailable");
  assert.equal(aiReadinessError({ code: "MODEL_CALL_FAILED", message: "File not found" }, endpoint), null);
  assert.equal(aiReadinessError(endpointUnknownModel, {}), null);
});
