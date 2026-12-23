import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";
import type { ToolContext } from "eve/tools";

import { aisaTools } from "../tools/aisa";
import { pauseQuotes, quoteRetry, setQuoteRetryWaitsForTests, waitForQuotes } from "./aisa-quote-pause";
import { record } from "./tool-support";

after(() => db.$client.end());

const env = { NODE_ENV: "test", AISA_API_KEY: "fixture" } as const;
const lookups = (...cities: string[]) => ({ calls: cities.map(city => ({ tool: "forecast", arguments: { city } })) });

async function team() {
  const orgId = randomUUID();
  await db.insert(tables.organization).values({ id: orgId, name: "Quotes", slug: orgId });
  // Each call is a separate session, as a subagent has.
  return (signal = new AbortController().signal) => ({
    session: { id: randomUUID(), auth: { current: { authenticator: "waka-web", principalType: "user", principalId: "user", attributes: { orgId, userId: "user", memberId: "member" } } } },
    abortSignal: signal, callId: randomUUID(),
  }) as unknown as ToolContext;
}

type Reply = Record<string, unknown> | null;
/** Answers each quoted city with the next error queued for it, or a price. */
function quotes(t: { mock: typeof import("node:test").mock }, errors: Record<string, Reply[]>) {
  const sent: { at: number; cities: string[] }[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    const { calls } = JSON.parse(String(options.body)).params.arguments as { calls: { call_id: string; arguments: { city: string } }[] };
    sent.push({ at: performance.now(), cities: calls.map(call => call.arguments.city) });
    const results = calls.map(call => {
      const error = errors[call.arguments.city]?.shift();
      return error ? { call_id: call.call_id, successful: false, error }
        : { call_id: call.call_id, successful: true, data: { currency: "USD", estimated_cost_micros_usd: 100 } };
    });
    return Response.json({ id: 1, result: { structuredContent: { results } } });
  });
  return sent;
}

test("a rate-limited quote pauses, then quotes only the limited items again", async t => {
  setQuoteRetryWaitsForTests([300, 300]);
  t.after(() => setQuoteRetryWaitsForTests());
  const limit = { type: "rate_limit", status: 429 };
  const context = await team();
  const sent = quotes(t, { b: [limit, limit] });
  const output = record(await aisaTools(env)!.aisa_quote.execute(lookups("a", "b", "c"), context()));
  assert.deepEqual(sent.map(item => item.cities), [["a", "b", "c"], ["b"], ["b"]]);
  assert.equal((output?.calls as unknown[]).length, 3);
  assert.ok(sent[1].at - sent[0].at >= 290 && sent[2].at - sent[1].at >= 290);
});

test("the team's other sessions wait for the pause, and another team does not", async t => {
  setQuoteRetryWaitsForTests([600, 600]);
  t.after(() => setQuoteRetryWaitsForTests());
  const context = await team();
  const other = await team();
  const sent = quotes(t, { a: [{ type: "rate_limit" }] });
  const { aisa_quote } = aisaTools(env)!;
  const first = aisa_quote.execute(lookups("a"), context());
  await new Promise(resolve => setTimeout(resolve, 200));
  await Promise.all([first, aisa_quote.execute(lookups("sibling"), context()), aisa_quote.execute(lookups("stranger"), other())]);
  const at = (city: string) => sent.findLast(item => item.cities[0] === city)!.at - sent[0].at;
  assert.ok(at("sibling") >= 590, String(at("sibling")));
  assert.ok(at("stranger") < 590, String(at("stranger")));
});

test("a quote gives up after two retries, a long limit, another error or a stop", async t => {
  setQuoteRetryWaitsForTests([20, 20]);
  t.after(() => setQuoteRetryWaitsForTests());
  const limit = { type: "rate_limit" };
  const { aisa_quote } = aisaTools(env)!;
  const errors: Record<string, Reply[]> = {
    a: [limit, limit, limit, limit], long: [{ ...limit, retry_after_seconds: 31 }, limit],
    bad: [{ code: "invalid_arguments" }, limit], mixed: [limit, limit],
  };
  const sent = quotes(t, errors);
  const run = async (cities: string[], expected: RegExp, tries: number, signal?: AbortSignal) => {
    const context = await team();
    sent.length = 0;
    await assert.rejects(async () => aisa_quote.execute(lookups(...cities), context(signal)), expected);
    assert.equal(sent.length, tries);
  };
  await run(["a"], /rate_limited\)\. .*do not retry automatically/, 3);
  await run(["long"], /rate_limited/, 1);
  await run(["mixed", "bad"], /rate_limited|invalid_arguments/, 1);

  setQuoteRetryWaitsForTests([5_000]);
  errors.a = [limit];
  await run(["a"], /abort/i, 1, AbortSignal.timeout(300));
});

test("a shorter pause never cuts a longer one, and AIsa's own delay is used", async () => {
  const orgId = randomUUID();
  await pauseQuotes(orgId, 500);
  await pauseQuotes(orgId, 10);
  const started = performance.now();
  await waitForQuotes(orgId, new AbortController().signal);
  assert.ok(performance.now() - started >= 400);
  assert.deepEqual(quoteRetry(0, null), { pauseMs: 5_000, retry: true });
  assert.deepEqual(quoteRetry(1, 20), { pauseMs: 20_000, retry: true });
  assert.deepEqual(quoteRetry(0, 90), { pauseMs: 30_000, retry: false });
  assert.deepEqual(quoteRetry(2, null), { pauseMs: 15_000, retry: false });
});

// web-subagents.spec.mjs checks the behavior.
test("the Eve patch caps working agent tasks", () => {
  const eve = createRequire(import.meta.url).resolve("eve/package.json");
  const source = readFileSync(new URL("dist/src/hosts/workflow/tasks/start.js", "file://" + eve), "utf8");
  assert.match(source, /MAX_WORKING_AGENTS=5;/);
});
