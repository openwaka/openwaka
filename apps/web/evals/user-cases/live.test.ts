import assert from "node:assert/strict";
import { test } from "node:test";
import { MockLanguageModelV4, MockProviderV4 } from "ai/test";
import { JUDGE_MODEL } from "../shared/judge";
import { usedModel, type Model } from "../slack/observe";
import { Live } from "./live";

test("the judge stays the same when WAKA_MODEL names another model", async t => {
  const before = { model: process.env.WAKA_MODEL, provider: globalThis.AI_SDK_DEFAULT_PROVIDER };
  t.after(() => {
    if (before.model === undefined) delete process.env.WAKA_MODEL; else process.env.WAKA_MODEL = before.model;
    globalThis.AI_SDK_DEFAULT_PROVIDER = before.provider;
  });
  process.env.WAKA_MODEL = "test/model";
  const judge = new MockLanguageModelV4({ doGenerate: async () => ({
    warnings: [], finishReason: { unified: "stop", raw: "stop" },
    usage: { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } },
    content: [{ type: "text", text: JSON.stringify({ clear: { reason: "It is.", probability: 0.95 } }) }],
  }) });
  // Any other model ID fails here.
  globalThis.AI_SDK_DEFAULT_PROVIDER = new MockProviderV4({ languageModels: { [JUDGE_MODEL]: judge } });
  const checks: unknown[] = [];
  const context = { abortSignal: t.signal, log() {}, check(value: unknown) {
    checks.push(value);
    return { label: () => ({ gate() {} }) };
  } } as unknown as ConstructorParameters<typeof Live>[0];
  const setup = { slack: { cases: new Map() }, userCases: { counters: { tracked: 0 } } } as unknown as ConstructorParameters<typeof Live>[1];
  const f = new Live(context, setup);
  f.grade("The reply is short.", "Done.", { clear: "Is it clear?" });
  await f.judge();
  assert.equal(judge.doGenerateCalls.length, 1);
  assert.deepEqual(checks, [true]);
});

test("a live case records the models it really asked for", () => {
  const calls = (...ids: string[]) => ids.map(modelId => ({ modelId, live: true }) as Model);
  assert.equal(usedModel(calls("test/a", "test/a")), "test/a");
  assert.equal(usedModel(calls("test/b", "test/a", "test/b")), "test/a + test/b");
  assert.equal(usedModel([{ modelId: "test/scripted", live: false } as Model]), null);
});
