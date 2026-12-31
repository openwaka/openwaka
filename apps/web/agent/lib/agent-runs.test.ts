import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { context, type Attributes } from "@opentelemetry/api";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";

import { agentRunsPolicy } from "./agent-runs";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/instrumentation/otel"));
const { contentFilteringProcessor } = requireEve("#instrumentation/tracing/eve/content-span-processor.js");
const SECRET = "Acme owes 4210";

/** What one span looks like after Eve applies the policy, as Agent Runs would receive it. */
async function exported(services: string | undefined, name: string, attributes: Attributes) {
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({
    spanProcessors: [contentFilteringProcessor(new SimpleSpanProcessor(exporter), agentRunsPolicy({ WAKA_TRACE_EXCLUDED_SERVICES: services }))],
  });
  const span = provider.getTracer("eve.agent").startSpan(name, { attributes: { "agent.turn.id": "turn" } }, context.active());
  // Eve adds most content while the span runs, after the policy has decided about it.
  span.setAttributes(attributes);
  span.recordException(new Error(SECRET));
  span.setStatus({ code: 2, message: SECRET });
  span.end();
  const [seen] = exporter.getFinishedSpans();
  const result = { attributes: { ...seen.attributes }, wire: JSON.stringify([seen.name, seen.attributes, seen.events, seen.status]) };
  await provider.shutdown();
  return result;
}

const CONTENT = Object.fromEntries([
  "agent.session.title", "agent.channel.delivery.input", "gen_ai.input.messages", "gen_ai.output.messages", "gen_ai.system_instructions",
  "gen_ai.tool.call.arguments", "gen_ai.tool.call.result", "gen_ai.memory.records", "ai.prompt", "ai.prompt.messages", "ai.response.text",
  "ai.response.reasoning", "ai.response.tool_results", "ai.documents", "ai.extraction.answers", "ai.settings.output", "exception.message",
].map(key => [key, SECRET]));

test("Agent Runs gets no conversation content while a service is excluded", async () => {
  for (const name of ["invoke_agent waka", "chat model", "execute_tool aisa_run", "agent.channel.deliver"]) {
    const { attributes, wire } = await exported("quickbooks", name, { ...CONTENT, "gen_ai.usage.input_tokens": 12, "gen_ai.tool.name": "aisa_run" });
    assert.ok(!wire.includes(SECRET), `${name} leaks: ${wire}`);
    // What is needed to follow a run without its content.
    assert.equal(attributes["agent.turn.id"], "turn");
    assert.equal(attributes["gen_ai.usage.input_tokens"], 12);
    assert.equal(attributes["gen_ai.tool.name"], "aisa_run");
  }
});

test("Agent Runs keeps Eve's default without an excluded service", async () => {
  for (const services of [undefined, "", " , "]) {
    assert.equal(agentRunsPolicy({ WAKA_TRACE_EXCLUDED_SERVICES: services }), undefined);
    assert.match((await exported(services, "chat model", CONTENT)).wire, new RegExp(SECRET));
  }
});
