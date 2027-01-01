import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { emailSenderFromEnv } from "./email";
import { awaitingProcessor, eventAttributes, eventLogsEnabled, logEvent, setEventSink, withWebhookEvent, type EventSink } from "./event-log";

type Record = Parameters<EventSink["emit"]>[0];
let records: Record[];
const saved = { ...process.env };

beforeEach(() => {
  records = [];
  setEventSink({ emit: (record) => records.push(record), flush: async () => {} });
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://collector.test";
  delete process.env.VERCEL;
});

afterEach(() => {
  setEventSink(undefined);
  process.env = { ...saved };
});

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("event logs need an OTLP logs destination and can be switched off", () => {
  assert.equal(eventLogsEnabled({}), false);
  assert.equal(eventLogsEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: " " }), false);
  assert.equal(eventLogsEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://c" }), true);
  assert.equal(eventLogsEnabled({ OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: "http://c/v1/logs" }), true);
  // Trace-only destinations carry no logs.
  assert.equal(eventLogsEnabled({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "http://c/v1/traces" }), false);
  assert.equal(eventLogsEnabled({ VERCEL_OTEL_ENDPOINTS: "[]" }), false);
  assert.equal(eventLogsEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://c", OTEL_LOGS_EXPORTER: " None " }), false);
  assert.equal(eventLogsEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://c", OTEL_SDK_DISABLED: "TRUE" }), false);
});

test("attributes keep only allowlisted, short, scalar values", () => {
  const attributes = { org_id: " org_1 ", reason: "x".repeat(200), duration_ms: Number.NaN, platform: "", text: "hello", email: "a@b.c" };
  assert.deepEqual(eventAttributes("turn.failed", attributes as never), { event: "turn.failed", org_id: "org_1", reason: "x".repeat(64) });
  assert.deepEqual(eventAttributes("turn.completed", { duration_ms: 1200, trigger: null }), { event: "turn.completed", duration_ms: 1200 });
});

test("only upstream failures retain bounded HTTP statuses and provider codes", () => {
  const code = "A.b_9".repeat(16);
  for (const http_status of [100, 599]) {
    assert.deepEqual(eventAttributes("upstream.failed", { code, http_status }), { event: "upstream.failed", code, http_status });
  }
  for (const http_status of [99, 600, 403.5, "403"]) {
    assert.deepEqual(eventAttributes("upstream.failed", { http_status }), { event: "upstream.failed" });
  }
  for (const invalid of ["", code + "x", " bad", "bad-code", 403]) {
    assert.deepEqual(eventAttributes("upstream.failed", { code: invalid }), { event: "upstream.failed" });
  }
  for (const event of ["model.failed", "turn.failed"] as const) {
    assert.deepEqual(eventAttributes(event, { code, http_status: 403 }), { event });
  }
});

test("health and HTTP failure attributes keep booleans and longer detail and route values", () => {
  assert.deepEqual(eventAttributes("channel.health", { platform: "telegram", ok: false, reason: "webhook_error", detail: "d".repeat(150) }), {
    event: "channel.health", platform: "telegram", ok: false, reason: "webhook_error", detail: "d".repeat(100),
  });
  assert.deepEqual(eventAttributes("http.failed", { route_type: "route", route_path: `/app/${"x".repeat(200)}`, method: "POST" }), {
    event: "http.failed", route_type: "route", route_path: `/app/${"x".repeat(123)}`, method: "POST",
  });
});

test("logEvent is a no-op without a destination", async () => {
  delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  logEvent("turn.failed", { reason: "model_error" }, "ERROR");
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://c";
  process.env.OTEL_LOGS_EXPORTER = "none";
  logEvent("turn.failed", { reason: "model_error" }, "ERROR");
  await settle();
  assert.deepEqual(records, []);
});

test("logEvent emits a log record named after the event", async () => {
  logEvent("channel.send_failed", { platform: "telegram", reason: "429" }, "ERROR");
  await settle();
  assert.deepEqual(records, [{
    eventName: "channel.send_failed", body: "channel.send_failed", severityNumber: 17, severityText: "ERROR",
    attributes: { event: "channel.send_failed", platform: "telegram", reason: "429" },
  }]);
});

test("logEvent survives a failing sink", async () => {
  setEventSink({ emit: () => { throw new Error("collector down"); }, flush: async () => {} });
  assert.doesNotThrow(() => logEvent("turn.completed"));
  await settle();
});

test("webhook failures are reported and passed through unchanged", async () => {
  const ok = withWebhookEvent("slack", async () => new Response("ok"));
  assert.equal((await ok(new Request("http://x"))).status, 200);
  const unavailable = withWebhookEvent("whatsapp", async () => new Response("down", { status: 503 }));
  assert.equal((await unavailable(new Request("http://x"))).status, 503);
  const error = new Error("boom");
  const thrown = withWebhookEvent("telegram", async () => { throw error; });
  await assert.rejects(thrown(new Request("http://x")), (caught) => caught === error);
  await settle();
  assert.deepEqual(records.map((record) => record.attributes), [
    { event: "webhook.failed", platform: "whatsapp", reason: "http_503" },
    { event: "webhook.failed", platform: "telegram", reason: "exception" },
  ]);
});

test("awaitingProcessor's flush waits for every export still in flight, including one started mid-export", async () => {
  const done: string[] = [];
  const exporter = {
    export(records: unknown[], callback: (result: { code: number }) => void) {
      const name = String((records[0] as { body: string }).body);
      setTimeout(() => { done.push(name); callback({ code: 0 }); }, name === "first" ? 30 : 10);
    },
    shutdown: async () => {},
  };
  const processor = awaitingProcessor(exporter as never);
  processor.onEmit({ body: "first" } as never);
  const flushing = processor.forceFlush();
  processor.onEmit({ body: "second" } as never);
  await flushing;
  await processor.forceFlush();
  assert.deepEqual(done.sort(), ["first", "second"]);
});

test("failure events drop unexpected dimensions, provider strings and error text", () => {
  assert.deepEqual(eventAttributes("model.failed", { platform: "teams", trigger: "scheduled", reason: "timeout", detail: "private" }),
    { event: "model.failed", platform: "teams", trigger: "scheduled", reason: "timeout" });
  assert.deepEqual(eventAttributes("upstream.failed", { provider: "aisa", source: "private" }), { event: "upstream.failed", provider: "aisa" });
  assert.deepEqual(eventAttributes("upstream.failed", { provider: "oomol", source: "social" }), { event: "upstream.failed", provider: "oomol" });
  const secret = "sk_test_private person@example.test";
  const fields = { org_id: secret, reason: secret, detail: secret, provider: secret, platform: secret, trigger: secret, route_path: secret };
  for (const event of ["upstream.failed", "billing.failed", "model.failed", "sandbox.failed", "storage.failed", "email.send_failed", "trace.export_failed"] as const) {
    assert.deepEqual(eventAttributes(event, fields), { event });
  }
  assert.deepEqual(eventAttributes("email.send_failed", { reason: "http_503", org_id: "org1", provider: "aisa" }),
    { event: "email.send_failed", reason: "http_503" });
  assert.deepEqual(eventAttributes("trace.export_failed", { reason: "http_400", org_id: "org1", detail: "echo body" }),
    { event: "trace.export_failed", reason: "http_400" });
  assert.deepEqual(eventAttributes("trace.export_failed", { reason: "timeout" }),
    { event: "trace.export_failed", reason: "timeout" });
  assert.deepEqual(eventAttributes("trace.export_failed", { reason: "network" }),
    { event: "trace.export_failed", reason: "network" });
});

test("Resend HTTP, network and timeout errors emit only a reason and keep failing the send", async () => {
  const env = { RESEND_API_KEY: "re_secret", RESEND_EMAIL_DOMAIN: "example.test" };
  const message = { to: "private@example.test", subject: "042917", text: "private", html: "private" };
  for (const result of [new Response("secret"), new Response(message.to, { status: 503 }), new Error(message.text), new DOMException(message.to, "TimeoutError")]) {
    const send = await emailSenderFromEnv(env, async () => {
      if (result instanceof Response) return result;
      throw result;
    });
    if (result instanceof Response && result.ok) await send!(message);
    else await assert.rejects(send!(message), /email_send_failed/);
  }
  await settle();
  assert.deepEqual(records.map(r => [r.severityText, r.attributes]), ["http_503", "network", "timeout"].map(reason =>
    ["ERROR", { event: "email.send_failed", reason }]));
});

test("a synchronous OTLP export error settles the Vercel flush", async () => {
  const processor = awaitingProcessor({ export() { throw new Error("collector unavailable"); } } as never);
  processor.onEmit({} as never);
  await processor.forceFlush();
});

test("awaitingProcessor coalesces bursts into sequential batches and delivers every record before flush settles", async () => {
  const batches: number[] = [];
  const delivered: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const exporter = {
    export(batch: { body: string }[], callback: (result: { code: number }) => void) {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      batches.push(batch.length);
      setTimeout(() => {
        inFlight--;
        for (const record of batch) delivered.push(record.body);
        callback({ code: 0 });
      }, 15);
    },
    shutdown: async () => {},
  };
  const processor = awaitingProcessor(exporter as never);
  for (let i = 0; i < 120; i++) processor.onEmit({ body: `rec_${i}` } as never);
  await processor.forceFlush();
  assert.equal(maxInFlight, 1);
  assert.ok(batches.length <= 2, `expected at most 2 batched exports for 120 records, got ${batches.length}: ${batches.join(",")}`);
  assert.equal(delivered.length, 120);
});
