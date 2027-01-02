import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { context as otelContext, trace, type Attributes } from "@opentelemetry/api";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { db, tables } from "@waka/db";
import { emptySessionView, type CallObservation } from "eve/events";

import { integrationTools } from "../tools/integrations";
import { agentTraceProcessor, traceExclusion } from "./agent-trace";
import { excludedServices, markCalls, markTurnStart, serviceMention, serviceUse, sessionExcluded } from "./trace-exclusion";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/context"));
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
after(() => db.$client.end());
const SECRET = "Acme owes 4210";

/** One function instance: its own processor and memory. Sessions outlive it. */
function instance(t: TestContext) {
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({ spanProcessors: [agentTraceProcessor(new SimpleSpanProcessor(exporter))] });
  t.after(() => provider.shutdown());
  const tracer = provider.getTracer("eve.agent");
  function span(name: string, attributes: Attributes = {}, root?: ReturnType<typeof tracer.startSpan>) {
    return tracer.startSpan(name, { attributes: { "gen_ai.conversation.id": "session", ...attributes } },
      root ? trace.setSpan(otelContext.active(), root) : otelContext.active());
  }
  return { exporter, span, provider, wire: () => JSON.stringify(exporter.getFinishedSpans().map(({ name, attributes, status, events }) => ({ name, attributes, status, events }))) };
}

function env(t: TestContext, services = "ledger_app", content = "full") {
  t.mock.property(process, "env", { ...process.env, WAKA_TRACE_CONTENT: content, WAKA_TRACE_EXCLUDED_SERVICES: services });
}

const session = (orgId?: string) => ({ auth: { current: { attributes: { ...(orgId && { orgId }) } } } }) as never;
const callOf = (value: Partial<CallObservation>) => ({ callId: "call", kind: "tool", name: "integration_execute", label: "", state: "completed", ...value }) as CallObservation;
const used = callOf({ input: { actionId: "ledger_app.list_invoices" } });
const inSession = <T>(state: unknown, run: () => T): T => contextStorage.run(state, run);
const flag = () => Object.fromEntries(Object.entries(traceExclusion() ?? {}).map(([key, value]) => ["ai.settings.context." + key, value]));

test("reads the list and recognizes a service's IDs, JSON fields and written name", () => {
  assert.deepEqual(excludedServices({}), []);
  assert.deepEqual(excludedServices({ WAKA_TRACE_EXCLUDED_SERVICES: " Ledger-App, crm ,,crm, bad.name" }), ["ledger_app", "crm"]);
  const uses = serviceUse(["ledger_app", "crm"]);
  for (const text of ['{"actionId":"ledger_app.list"}', '{\\"service\\":\\"ledger_app\\"}', '"platform": "CRM"', "crm.get_deal"]) assert.ok(uses(text), text);
  for (const text of ["Active integrations: Ledger App (team)", "my_crm.get", "scrm.get", '"service":"crmx"', "I like my crm."]) assert.ok(!uses(text), text);
  const names = serviceUse(["gmail", "github", "linear"]);
  for (const text of ["bob@gmail.com", "bob@mail.gmail.com", "gmail.com", "see https://github.com/acme/app.", "https://eu.linear.app/x", "https://api.gmail.example/x"]) assert.ok(!names(text), text);
  for (const text of ["gmail.send_email", "https://x.example/gmail.send_email", "bob@gmail.com asked for gmail.list_messages"]) assert.ok(names(text), text);
  const mentions = serviceMention(["ledger_app"]);
  for (const text of ["Ledger App", "ledgerapp", "LEDGER-APP invoices"]) assert.ok(mentions(text), text);
  assert.ok(!mentions("ledger applied"));
  assert.ok(!serviceUse([])("crm.get") && !serviceMention([])("crm"));
});

test("once a session uses an excluded service, no later span of it carries content, on any instance", async t => {
  env(t);
  const state = new ContextContainer();
  const first = instance(t);
  await inSession(state, async () => {
    const root = first.span("invoke_agent waka", { "agent.session.title": SECRET });
    first.span("chat model", { ...flag(), "gen_ai.input.messages": "hello before" }, root).end();
    assert.match(first.wire(), /hello before/);
    // The model asks for the call before any hook has seen it.
    first.span("chat model", { ...flag(), "gen_ai.output.messages": JSON.stringify([{ arguments: { actionId: "ledger_app.find", input: { name: SECRET } } }]) }, root).end();
    await markCalls([used], session());
    first.span("execute_tool integration_execute", { "gen_ai.tool.name": "integration_execute", "gen_ai.tool.call.result": SECRET, "gen_ai.execute_tool.duration": 2 }, root).end();
    first.span("agent.channel.deliver", { "agent.turn.id": "turn", "agent.channel.delivery.input": SECRET }, root).end();
    root.setAttribute("gen_ai.output.messages", SECRET).end();
  });
  assert.ok(!first.wire().includes(SECRET));
  const tool = first.exporter.getFinishedSpans().find(span => span.name === "execute_tool integration_execute")!;
  assert.deepEqual(tool.attributes, { "gen_ai.conversation.id": "session", "session.id": "session",
    "gen_ai.tool.name": "integration_execute", "gen_ai.operation.name": "execute_tool", "gen_ai.execute_tool.duration": 2, "waka.content_excluded": "true" });

  // A later turn on another instance. Nothing in these spans names the service.
  const later = instance(t);
  inSession(state, () => {
    const root = later.span("invoke_agent waka", { "agent.channel.delivery.input": SECRET, "agent.session.title": SECRET });
    for (const [name, attributes] of Object.entries({
      "search_memory personal": { "gen_ai.memory.records": SECRET }, "upsert_memory personal": { "gen_ai.memory.records": SECRET },
      "chat model": { ...flag(), "gen_ai.input.messages": SECRET, "ai.response.tool_results": JSON.stringify([{ toolName: "web_search", input: { query: SECRET }, output: { sources: [] } }]) },
      "chat summary": { "ai.settings.context.eve.compaction.request": "summary", "gen_ai.output.messages": SECRET },
      "execute_tool bash": { "gen_ai.tool.name": "bash", "gen_ai.tool.call.arguments": "cat connectors/result.json", "gen_ai.tool.call.result": SECRET },
      "execute_tool read_file": { "gen_ai.tool.name": "read_file", "gen_ai.tool.call.result": SECRET },
      "execute_tool web_search": { "gen_ai.tool.name": "web_search", "gen_ai.tool.call.arguments": JSON.stringify({ query: SECRET }), "gen_ai.tool.call.result": "{}" },
    })) {
      const child = later.span(name, attributes, root);
      child.recordException(new Error(SECRET));
      child.setStatus({ code: 2, message: SECRET }).end();
    }
    root.end();
  });
  assert.equal(later.exporter.getFinishedSpans().length, 8);
  assert.ok(!later.wire().includes(SECRET));
});

test("a model call reports the mark where the exporter cannot read the session", async t => {
  env(t);
  const state = new ContextContainer();
  await inSession(state, () => markCalls([used], session()));
  const { span, wire } = instance(t);
  const attributes = inSession(state, flag);
  const root = span("invoke_agent waka", { "gen_ai.input.messages": SECRET });
  span("chat model", { ...attributes, "gen_ai.input.messages": SECRET }, root).end();
  root.end();
  assert.ok(!wire().includes(SECRET));
});

test("sessions without the service stay full, and a trace of unknown origin is withheld", t => {
  env(t);
  const clean = instance(t);
  inSession(new ContextContainer(), () => {
    const root = clean.span("invoke_agent waka", { "agent.channel.delivery.input": "question about Ledger App" });
    clean.span("agent.channel.deliver", { "agent.turn.id": "turn", "agent.channel.delivery.input": "reply" }, root).end();
    clean.span("chat model", { ...flag(), "ai.settings.context.waka.channel": "web", "gen_ai.input.messages": "Active integrations: Ledger App (team)" }, root).end();
    clean.span("execute_tool bash", { "gen_ai.tool.call.result": "listing" }, root).end();
    root.end();
  });
  for (const text of ["question about", "reply", "Active integrations", "listing"]) assert.ok(clean.wire().includes(text), text);
  assert.ok(!clean.wire().includes('"waka.content_excluded":"true"'));

  const unknown = instance(t);
  unknown.span("execute_tool bash", { "gen_ai.tool.call.result": SECRET }).end();
  assert.equal(unknown.exporter.getFinishedSpans().length, 1);
  assert.ok(!unknown.wire().includes(SECRET));
});

test("a tool description or an address that names the service does not withhold a chat, and a real call does", async t => {
  env(t, "gmail");
  const { description } = integrationTools(process.env, undefined, { entries: { any: {} as never } })!.integration_execute;
  assert.match(description, /gmail\.send_email/);
  const prompt = { "gen_ai.tool.definitions": JSON.stringify([{ type: "function", name: "integration_execute", description }]),
    "gen_ai.system_instructions": JSON.stringify([{ type: "text", content: "For mail use gmail.send_email." }]) };
  const chat = instance(t);
  inSession(new ContextContainer(), () => {
    const root = chat.span("invoke_agent waka");
    chat.span("chat model", { ...flag(), ...prompt, "gen_ai.input.messages": "write to bob@gmail.com about https://github.com/acme" }, root).end();
    root.end();
  });
  assert.match(chat.wire(), /write to bob@gmail\.com/);
  assert.ok(!chat.wire().includes('"waka.content_excluded":"true"'));

  const mail = instance(t);
  await inSession(new ContextContainer(), async () => {
    const root = mail.span("invoke_agent waka");
    mail.span("chat model", { ...flag(), ...prompt, "gen_ai.output.messages": JSON.stringify([{ arguments: { actionId: "gmail.send_email", input: { body: SECRET } } }]) }, root).end();
    await markCalls([callOf({ input: { actionId: "gmail.send_email", input: { body: SECRET } } })], session());
    mail.span("chat model", { ...flag(), ...prompt, "gen_ai.input.messages": SECRET }, root).end();
    root.end();
  });
  assert.equal(mail.exporter.getFinishedSpans().length, 3);
  assert.ok(!mail.wire().includes(SECRET));
});

test("a recalled memory that names the service is withheld in a new session", t => {
  env(t);
  const { span, wire } = instance(t);
  inSession(new ContextContainer(), () => {
    const root = span("invoke_agent waka");
    span("search_memory organization", { "gen_ai.memory.records": `Ledger App: ${SECRET}` }, root).end();
    span("chat model", { ...flag(), "gen_ai.input.messages": SECRET }, root).end();
    root.end();
  });
  assert.ok(!wire().includes(SECRET));
});

test("calls mark the session by what they send or return", async t => {
  env(t);
  const cases: [Partial<CallObservation>, boolean][] = [
    [{ input: { service: "ledger_app", items: [{ actionId: "ledger_app.send" }] } }, true],
    [{ name: "integration_search", input: {}, output: { accounts: [{ service: "ledger_app", label: "Acme" }] } }, true],
    [{ name: "integration_describe", input: { actionIds: ["mail.send", "ledger_app.list"] } }, true],
    [{ name: "read_file", input: { filePath: "notes.md" }, output: "From Ledger App: 10" }, true],
    [{ name: "manual", output: { body: "Connect Ledger App" } }, false],
    [{ name: "bash", input: { command: "ls" }, output: "notes.md" }, false],
  ];
  for (const [value, expected] of cases) await inSession(new ContextContainer(), async () => {
    await markCalls([callOf(value)], session());
    assert.equal(sessionExcluded(), expected, JSON.stringify(value));
  });
  await inSession(new ContextContainer(), async () => {
    process.env.WAKA_TRACE_EXCLUDED_SERVICES = "";
    await markCalls([used], session());
    assert.equal(sessionExcluded(), false);
    assert.equal(traceExclusion(), undefined);
  });
  assert.equal(sessionExcluded(), undefined);
});

test("every turn, subagent and other chat counts for a team that has the service connected", async t => {
  env(t);
  const [connected, other] = [randomUUID(), randomUUID()];
  for (const id of [connected, other]) await db.insert(tables.organization).values({ id, name: "Team", slug: id });
  await db.insert(tables.connection).values({ organizationId: connected, provider: "ledger_app", accountLabel: "Books", status: "active", remoteUserId: "remote" });
  for (const [orgId, expected] of [[connected, true], [other, false], [undefined, true]] as const) {
    for (const value of [{ kind: "agent", name: "agent" }, { name: "use_browser" }, { name: "read_other_chat" }, { name: "read_doc", outputRef: {} }] as Partial<CallObservation>[]) {
      await inSession(new ContextContainer(), async () => {
        await markCalls([callOf(value)], session(orgId));
        assert.equal(sessionExcluded(), expected, `${value.name} ${expected}`);
      });
    }
    await inSession(new ContextContainer(), async () => {
      await markTurnStart(emptySessionView(), session(orgId), "turn");
      assert.equal(sessionExcluded(), expected);
    });
  }
});

for (const [services, content] of [["", "full"], ["ledger_app", ""]] as const) {
  test(`nothing changes with the list "${services}" and content "${content}"`, t => {
    env(t, services, content);
    const { span, exporter } = instance(t);
    const query = JSON.stringify({ query: "ledger_app.list" });
    span("execute_tool web_search", { "gen_ai.tool.name": "web_search", "gen_ai.tool.call.arguments": query, "gen_ai.tool.call.result": "{}" }).end();
    const [{ attributes }] = exporter.getFinishedSpans();
    assert.equal(attributes["gen_ai.tool.call.arguments"], query);
    assert.equal(attributes["waka.content_excluded"], undefined);
  });
}

test("a voice delivery withholds transcripts and later tool arguments even without a service list", async t => {
  env(t, "");
  const hook = (await import("../hooks/trace-exclusion")).default;
  const state = new ContextContainer();
  const { span, wire } = instance(t);
  await inSession(state, async () => {
    await hook.events["delivery.consumed"]!({ data: { parts: [{ kind: "file", mediaType: "audio/mp4" }] } } as never,
      { session: { auth: { current: { authenticator: "waka-slack" } } } } as never);
    assert.equal(sessionExcluded(), true);
  });
  const root = span("invoke_agent waka");
  span("chat model", { ...inSession(state, flag), "gen_ai.input.messages": SECRET }, root).end();
  span("execute_tool bash", { "gen_ai.tool.call.arguments": SECRET }, root).end();
  root.end();
  assert.ok(!wire().includes(SECRET));
  assert.match(wire(), /content_excluded/);
});
