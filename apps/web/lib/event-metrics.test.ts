import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { ExportResultCode } from "@opentelemetry/core";
import { AggregationTemporality, InMemoryMetricExporter, MeterProvider, PeriodicExportingMetricReader, type PushMetricExporter } from "@opentelemetry/sdk-metrics";
import type { HookContext } from "eve/hooks";

import { alertHook } from "../agent/hooks/event-log";
import { observeReminderTick } from "../agent/lib/reminder-cron";
import { captureEvents } from "./event-log-fixture";
import { freshGauges, flushMetrics, recordChannelHealth, recordModelCost, recordStarterGrantedUsd, setMetricsSink } from "./event-metrics";

function collect(t: TestContext) {
  t.mock.property(process, "env", { ...process.env, OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: "http://collector.test/v1/metrics" });
  const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const provider = new MeterProvider({
    readers: [new PeriodicExportingMetricReader({ exporter: freshGauges(exporter), exportIntervalMillis: 3_600_000 })],
  });
  setMetricsSink({ meter: provider.getMeter("test"), flush: () => provider.forceFlush() });
  t.after(async () => { setMetricsSink(undefined); await provider.shutdown(); });
  return () => exporter.getMetrics().at(-1)?.scopeMetrics.flatMap(s => s.metrics.flatMap(m =>
    m.dataPoints.map(p => [m.descriptor.name, p.value, p.attributes]))) ?? [];
}

test("the alert hook registers only the handlers required for each signal", () => {
  assert.deepEqual(Object.keys(alertHook({}).events), []);
  assert.deepEqual(Object.keys(alertHook({ OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: "x" }).events).sort(),
    ["model.retried", "model.settled", "turn.settled", "turn.started"]);
  assert.deepEqual(Object.keys(alertHook({ OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: "x" }).events).sort(),
    ["model.retried", "model.settled", "usage.recorded"]);
});

test("model hooks count positive settled cost and failed attempts without exposing error text or identity labels", async t => {
  const points = collect(t);
  const events = captureEvents(t);
  const { events: hooks } = alertHook(process.env);
  const ctx = { session: { auth: { current: { authenticator: "waka-web", attributes: { orgId: "org1", userId: "private@example.test" } } } } } as unknown as HookContext;
  for (const costUsd of [0.25, 0.5, 0, -1, NaN, Infinity, undefined]) {
    hooks["usage.recorded"]!({ type: "usage.recorded", data: { kind: "model", owner: { runId: "run1" }, usage: {
      costUsd, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
    } } }, ctx);
  }
  const runId = "private@example.test";
  const error = { message: "private prompt with bearer secret", code: "private error" };
  hooks["model.retried"]!({ type: "model.retried", data: { runId, attempt: 0, error: { ...error, name: "GatewayRateLimitError" } } }, ctx);
  for (const outcome of ["completed", "abandoned", "interrupted", "failed"] as const) {
    hooks["model.settled"]!({ type: "model.settled", data: { outcome, runId, error } }, ctx);
  }
  await new Promise(resolve => setImmediate(resolve));
  await flushMetrics();
  assert.deepEqual(points(), [
    ["openwaka.model.cost_usd", 0.75, {}],
    ["openwaka.model.failed", 1, { reason: "rate_limit" }], ["openwaka.model.failed", 1, { reason: "error" }],
  ]);
  assert.deepEqual(events.map(e => e.attributes), ["rate_limit", "error"].map(reason =>
    ({ event: "model.failed", reason, org_id: "org1", platform: "web", trigger: "message" })));
});

test("a subagent's spend counts once when the parent records it again", async t => {
  const points = collect(t);
  const { events } = alertHook(process.env);
  const record = (kind: string, owner: { runId: string } | { callId: string } | undefined, costUsd: number) =>
    events["usage.recorded"]!({ type: "usage.recorded", data: { kind, ...(owner && { owner }), usage: {
      costUsd, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
    } } }, {} as HookContext);
  record("model", { runId: "child-run" }, 1.5);
  record("model", { callId: "parent-call" }, 1.5);
  record("delegated-late", undefined, 1.5);
  record("model", { runId: "parent-run" }, 0.25);
  await flushMetrics();
  assert.deepEqual(points(), [["openwaka.model.cost_usd", 1.75, {}]]);
});

test("reminder ticks flush fresh gauges and preserve the result of dispatch when measurement fails", async t => {
  const points = collect(t);
  const run = async () => {};
  await observeReminderTick(run, async () => 2);
  assert.deepEqual(points(), [["openwaka.reminder.cron_up", 1, {}], ["openwaka.reminder.overdue", 2, {}]]);
  await observeReminderTick(run, async () => 0);
  assert.deepEqual(points(), [["openwaka.reminder.cron_up", 1, {}], ["openwaka.reminder.overdue", 0, {}]]);
  const error = new Error("private");
  await observeReminderTick(run, async () => { throw error; });
  assert.deepEqual(points(), [["openwaka.reminder.cron_up", 1, {}]]);
  const count = t.mock.fn(async () => 3);
  await assert.rejects(observeReminderTick(async () => { throw error; }, count), caught => caught === error);
  assert.deepEqual(points(), [["openwaka.reminder.cron_up", 0, {}]]);
  // Keep a counter in the collection so the reader exports even when all gauges are absent.
  const { events } = alertHook(process.env);
  events["usage.recorded"]!({ type: "usage.recorded", data: { kind: "model", owner: { runId: "run1" }, usage: {
    costUsd: 1, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
  } } }, {} as HookContext);
  await flushMetrics();
  assert.deepEqual(points(), [["openwaka.model.cost_usd", 1, {}]]);
  process.env.OTEL_METRICS_EXPORTER = "none";
  await observeReminderTick(run, count);
  assert.equal(count.mock.callCount(), 0);
});

test("Vercel retains the model export until flush settles and a failed exporter cannot fail a call", async t => {
  const points = collect(t);
  process.env.VERCEL = "1";
  const pending: Promise<void>[] = [];
  const key = Symbol.for("@vercel/request-context");
  const globals = globalThis as Record<symbol, unknown>;
  const previous = globals[key];
  globals[key] = { get: () => ({ waitUntil: (work: Promise<void>) => pending.push(work) }) };
  t.after(() => {
    if (previous === undefined) delete globals[key];
    else globals[key] = previous;
  });
  recordModelCost(0.125);
  recordStarterGrantedUsd(1, "signup");
  recordStarterGrantedUsd(0, "slack");
  await Promise.all(pending);
  assert.deepEqual(points(), [
    ["openwaka.model.cost_usd", 0.125, {}],
    ["openwaka.starter.granted_usd", 1, { stage: "signup" }],
  ]);
  assert.equal(pending.length, 2);
  setMetricsSink({ meter: new MeterProvider().getMeter("broken"), flush: async () => { throw new Error("collector down"); } });
  recordModelCost(1);
  await Promise.all(pending);
  assert.equal(pending.length, 3);
  process.env.OTEL_METRICS_EXPORTER = "none";
  recordModelCost(1);
  assert.equal(pending.length, 3);
});

test("freshGauges retries a failed export once with the same delta gauge snapshot", async t => {
  t.mock.property(process, "env", { ...process.env, OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: "http://collector.test/v1/metrics" });
  const backing = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  let attempts = 0;
  const flaky: PushMetricExporter = {
    export(metrics, done) {
      attempts++;
      if (attempts === 1) return done({ code: ExportResultCode.FAILED, error: new Error("rate limited") });
      backing.export(metrics, done);
    },
    forceFlush: () => backing.forceFlush(),
    shutdown: () => backing.shutdown(),
    selectAggregationTemporality: (type) => backing.selectAggregationTemporality(type),
  };
  const provider = new MeterProvider({
    readers: [new PeriodicExportingMetricReader({ exporter: freshGauges(flaky, { retryDelayMs: 5 }), exportIntervalMillis: 3_600_000 })],
  });
  setMetricsSink({ meter: provider.getMeter("test"), flush: () => provider.forceFlush() });
  t.after(async () => { setMetricsSink(undefined); await provider.shutdown(); });

  await recordChannelHealth({ platform: "whatsapp", ok: true });
  await flushMetrics();

  assert.equal(attempts, 2);
  const exported = backing.getMetrics().at(-1)!.scopeMetrics.flatMap((scope) => scope.metrics);
  const points = (name: string) => exported.find((m) => m.descriptor.name === name)?.dataPoints.map((p) => [p.attributes, p.value]) ?? [];
  assert.deepEqual(points("openwaka.channel.up"), [[{ platform: "whatsapp" }, 1]]);
  assert.deepEqual(points("openwaka.channel.health_checks"), [[{ platform: "whatsapp", ok: true }, 1]]);
});
