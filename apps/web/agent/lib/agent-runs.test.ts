import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { context, trace, type Attributes } from "@opentelemetry/api";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { db, tables } from "@waka/db";
import { emptySessionView, type CallObservation } from "eve/events";

import { agentRunsProcessor, withoutContent } from "./agent-runs";
import { excludeSessionContent, markCalls, markTurnStart, sessionExcluded } from "./trace-exclusion";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/instrumentation/otel"));
const { contentFilteringProcessor } = requireEve("#instrumentation/tracing/eve/content-span-processor.js");
const { ContextContainer, contextStorage } = createRequire(createRequire(import.meta.url).resolve("eve/context"))("#context/container.js");
after(() => db.$client.end());
const SECRET = "Acme owes 4210";
const NAMES = ["invoke_agent waka", "agent.step", "chat model", "execute_tool aisa_run", "agent.channel.deliver"];

const CONTENT = Object.fromEntries([
  "agent.session.title", "agent.channel.delivery.input", "gen_ai.input.messages", "gen_ai.output.messages", "gen_ai.system_instructions",
  "gen_ai.tool.call.arguments", "gen_ai.tool.call.result", "gen_ai.memory.records", "ai.prompt", "ai.prompt.messages", "ai.response.text",
  "ai.response.reasoning", "ai.response.tool_results", "ai.documents", "ai.extraction.answers", "ai.settings.output", "exception.message",
].map(key => [key, SECRET]));

const session = (orgId: string) => ({ auth: { current: { attributes: { orgId } } } }) as never;
const inSession = <T>(state: unknown, run: () => T): T => contextStorage.run(state, run);
const callOf = (value: Partial<CallObservation>) => ({ callId: "call", kind: "tool", name: "integration_execute", label: "", state: "completed", ...value }) as CallObservation;
const used = callOf({ input: { actionId: "ledger_app.list_invoices" } });

async function team(connected: boolean) {
  const id = randomUUID();
  await db.insert(tables.organization).values({ id, name: "Team", slug: id });
  if (connected) await connect(id);
  return id;
}
const connect = (organizationId: string) =>
  db.insert(tables.connection).values({ organizationId, provider: "ledger_app", accountLabel: "Books", status: "active", remoteUserId: "remote" });

/** What Agent Runs receives, after Eve's own filter has applied each destination's policy. */
function agentRuns(t: TestContext) {
  t.mock.property(process, "env", { ...process.env, WAKA_TRACE_EXCLUDED_SERVICES: "ledger_app" });
  const exporter = new InMemorySpanExporter();
  const processor = agentRunsProcessor(new SimpleSpanProcessor(exporter), contentFilteringProcessor(new SimpleSpanProcessor(exporter), withoutContent));
  const provider = new BasicTracerProvider({ spanProcessors: [processor] });
  t.after(() => provider.shutdown());
  const tracer = provider.getTracer("eve.agent");
  const start = (name: string, root?: ReturnType<typeof tracer.startSpan>) =>
    tracer.startSpan(name, { attributes: { "agent.turn.id": "turn" } }, root ? trace.setSpan(context.active(), root) : context.active());
  /** Eve adds most content while a span runs. */
  function end(span: ReturnType<typeof start>, attributes: Attributes = CONTENT) {
    span.setAttributes({ ...attributes, "gen_ai.usage.input_tokens": 12, "gen_ai.tool.name": "aisa_run" });
    span.addEvent("gen_ai.choice", { content: SECRET });
    span.recordException(new Error(SECRET));
    span.setStatus({ code: 2, message: SECRET });
    span.end();
  }
  const seen = () => exporter.getFinishedSpans().map(span => ({
    name: span.name, attributes: { ...span.attributes }, wire: JSON.stringify([span.name, span.attributes, span.events, span.status]),
  }));
  return { start, end, seen };
}

test("a team without the excluded service keeps its content in Agent Runs from the first turn", async t => {
  const { start, end, seen } = agentRuns(t);
  const orgId = await team(false);
  const state = new ContextContainer();
  for (const turn of ["first", "second"]) await inSession(state, async () => {
    await markTurnStart(emptySessionView(), session(orgId), turn);
    for (const name of NAMES) end(start(name));
  });
  assert.equal(seen().length, 2 * NAMES.length);
  for (const { name, attributes, wire } of seen()) {
    for (const key of Object.keys(CONTENT)) assert.equal(attributes[key], SECRET, `${name} ${key}`);
    assert.equal(wire.split(SECRET).length - 1, Object.keys(CONTENT).length + 4, `${name}: events and status too`);
  }
});

test("a transcript or a mention of the service does not hide a team that has not connected it", async t => {
  const { start, end, seen } = agentRuns(t);
  const orgId = await team(false);
  for (const mark of [async () => excludeSessionContent(), () => markCalls([used], session(orgId))]) {
    await inSession(new ContextContainer(), async () => {
      await mark();
      assert.equal(sessionExcluded(), true, "the agent traces still withhold it");
      await markTurnStart(emptySessionView(), session(orgId), "next");
      end(start("chat model"));
    });
  }
  assert.equal(seen().length, 2);
  for (const { wire } of seen()) assert.ok(wire.includes(SECRET));
});

test("Agent Runs gets no content of a team that has the excluded service connected", async t => {
  const { start, end, seen } = agentRuns(t);
  const orgId = await team(true);
  await inSession(new ContextContainer(), async () => {
    await markTurnStart(emptySessionView(), session(orgId), "turn");
    for (const name of NAMES) end(start(name));
  });
  assert.equal(seen().length, NAMES.length);
  for (const { name, attributes, wire } of seen()) {
    assert.ok(!wire.includes(SECRET), `${name} leaks: ${wire}`);
    // What is needed to follow a run without its content.
    assert.equal(attributes["agent.turn.id"], "turn");
    assert.equal(attributes["gen_ai.usage.input_tokens"], 12);
    assert.equal(attributes["gen_ai.tool.name"], "aisa_run");
  }
});

test("a service connected while a turn runs is withheld from its first use, also on spans that are open", async t => {
  const { start, end, seen } = agentRuns(t);
  const orgId = await team(false);
  const state = new ContextContainer();
  await inSession(state, async () => {
    await markTurnStart(emptySessionView(), session(orgId), "turn");
    const root = start("invoke_agent waka");
    const tool = start("execute_tool integration_execute", root);
    await connect(orgId);
    await markCalls([used], session(orgId));
    end(tool);
    end(start("chat model", root));
    end(root);
  });
  assert.equal(seen().length, 3);
  for (const { name, wire } of seen()) assert.ok(!wire.includes(SECRET), `${name} leaks: ${wire}`);
});

test("a span that ends where the session cannot be read follows its trace, and is withheld when nothing is known", async t => {
  const { start, end, seen } = agentRuns(t);
  const [plain, connected] = [await team(false), await team(true)];
  for (const [orgId, visible] of [[plain, true], [connected, false]] as const) {
    const root = start("invoke_agent waka");
    await inSession(new ContextContainer(), async () => {
      await markTurnStart(emptySessionView(), session(orgId), "turn");
      end(start("chat model", root));
    });
    end(root);
    for (const { wire } of seen().slice(-2)) assert.equal(wire.includes(SECRET), visible);
  }
  end(start("invoke_agent waka"));
  assert.ok(!seen().at(-1)!.wire.includes(SECRET));
  for (const [reported, visible] of [["false", true], ["true", false]] as const) {
    end(start("chat model"), { ...CONTENT, "ai.settings.context.waka.content_excluded": reported });
    assert.equal(seen().at(-1)!.wire.includes(SECRET), visible, reported);
  }
});
