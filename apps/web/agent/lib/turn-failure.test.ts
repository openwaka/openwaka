import assert from "node:assert/strict";
import { test } from "node:test";

import { turnFailureNotice } from "./turn-failure";

const unknownModel = { outcome: "failed", error: { code: "model_not_found", message: "The model does not exist." } };
const payment = { outcome: "failed", error: { code: "gateway-billing-required", message: "Add a valid credit card." } };
// What Eve 1.16.0 reports for a custom endpoint's 404 (ends the session) and 402: its own code, the provider's message.
const endpointUnknownModel = { outcome: "failed", error: { code: "MODEL_CALL_FAILED", message: 'Model "not-a-real-model-xyz" was not found.' } };
const endpointRecharge = { outcome: "failed", error: { code: "MODEL_CALL_FAILED", message: "Insufficient balance, please recharge." } };

async function withEndpoint<T>(url: string | undefined, run: () => Promise<T>): Promise<T> {
  const before = process.env.WAKA_MODEL_BASE_URL;
  if (url === undefined) delete process.env.WAKA_MODEL_BASE_URL;
  else process.env.WAKA_MODEL_BASE_URL = url;
  try {
    return await run();
  } finally {
    if (before === undefined) delete process.env.WAKA_MODEL_BASE_URL;
    else process.env.WAKA_MODEL_BASE_URL = before;
  }
}

test("keeps the AI Gateway notices without a custom endpoint", async () => {
  await withEndpoint(undefined, async () => {
    assert.match((await turnFailureNotice(payment)) ?? "", /Vercel AI Gateway/);
    assert.match((await turnFailureNotice(unknownModel)) ?? "", /unavailable on this plan/);
    const teams = (await turnFailureNotice(payment, false, true)) ?? "";
    assert.match(teams, /check Vercel AI Gateway/);
    assert.doesNotMatch(teams, /pay|billing|credit/i);
    const teamsModel = (await turnFailureNotice(unknownModel, false, true)) ?? "";
    assert.match(teamsModel, /AI model is unavailable\. Ask your deployment admin/);
  });
});

test("names the model endpoint, not the AI Gateway plan, for a custom endpoint", async () => {
  await withEndpoint("https://llm.example.com/v1", async () => {
    const notice = (await turnFailureNotice(endpointUnknownModel, true)) ?? "";
    assert.match(notice, /model endpoint/);
    assert.doesNotMatch(notice, /plan|Gateway|could not recover/);
  });
});

test("keeps the generic notice for a payment error of a custom endpoint", async () => {
  await withEndpoint("https://llm.example.com/v1", async () => {
    assert.match((await turnFailureNotice(endpointRecharge)) ?? "", /^I hit an error/);
    assert.match((await turnFailureNotice(payment)) ?? "", /^I hit an error/);
  });
});

test("says that the model declined a request instead of asking to try again", async () => {
  // Every refusal the installed Eve can report, so an upgrade that words one differently fails here.
  const { MODEL_PROVIDER_RULES } = await import(new URL(
    "../../node_modules/eve/dist/src/execution/model-port/semantic-errors/rules/model-provider.js", import.meta.url,
  ).href) as { MODEL_PROVIDER_RULES: { tags: string[]; message: unknown; hint?: string }[] };
  const refusals = MODEL_PROVIDER_RULES.filter(({ tags }) => tags.includes("refused"));
  assert.ok(refusals.length >= 5);
  for (const { message, hint } of refusals) {
    const error = { code: "MODEL_CALL_FAILED", message: String(message), hint, id: "err_1" };
    for (const sessionEnded of [false, true]) {
      const notice = (await turnFailureNotice({ outcome: "failed", error }, sessionEnded)) ?? "";
      assert.match(notice, /^The AI model declined this request/, error.message);
      assert.match(notice, /rephrase it[^]*Error id: err_1$/);
      assert.doesNotMatch(notice, /try again|content policy/i);
    }
  }
  const other = { code: "MODEL_CALL_FAILED", message: "The model provider returned an error." };
  assert.match((await turnFailureNotice({ outcome: "failed", error: other })) ?? "", /^I hit an error/);
});
