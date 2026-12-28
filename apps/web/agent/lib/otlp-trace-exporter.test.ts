import assert from "node:assert/strict";
import test from "node:test";
import { ExportResultCode, type ExportResult } from "@opentelemetry/core";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor, type ReadableSpan } from "@opentelemetry/sdk-trace-base";
import { OtlpJsonTraceExporter } from "./otlp-trace-exporter";

async function spans(count: number, size = 10) {
  const memory = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(memory)] });
  for (let i = 0; i < count; i++) {
    provider.getTracer("eve.agent").startSpan("chat model", { attributes: { "gen_ai.conversation.id": "s", payload: "x".repeat(size) } }).end();
  }
  await provider.forceFlush();
  return memory.getFinishedSpans();
}

function exportWith(exporter: OtlpJsonTraceExporter, batch: ReadableSpan[]) {
  return new Promise<ExportResult>((resolve) => exporter.export(batch, resolve));
}

test("posts standard OTLP JSON with only the configured headers", async (t) => {
  t.mock.property(process, "env", { ...process.env, OTEL_EXPORTER_OTLP_HEADERS: "x-web-secret=private", OTEL_EXPORTER_OTLP_TRACES_HEADERS: "x-web-secret=private" });
  const requests: { url: string; init: RequestInit }[] = [];
  const exporter = new OtlpJsonTraceExporter({
    url: "https://traces.example/v1/traces", headers: { Authorization: "Bearer phc_test", "Content-Type": "application/x-protobuf" },
    fetch: async (url, init) => { requests.push({ url: String(url), init: init! }); return new Response(null, { status: 200 }); },
  });
  const result = await exportWith(exporter, await spans(2));
  assert.equal(result.code, ExportResultCode.SUCCESS);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.url, "https://traces.example/v1/traces");
  assert.deepEqual(requests[0]!.init.headers, { Authorization: "Bearer phc_test", "content-type": "application/json" });
  const body = JSON.parse(new TextDecoder().decode(requests[0]!.init.body as Uint8Array));
  const sent = body.resourceSpans[0].scopeSpans[0].spans;
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0].attributes.find((a: { key: string }) => a.key === "gen_ai.conversation.id"), { key: "gen_ai.conversation.id", value: { stringValue: "s" } });
});

test("splits a batch over the body limit and reports receiver errors without their body", async () => {
  const sizes: number[] = [];
  const exporter = new OtlpJsonTraceExporter({
    url: "https://traces.example/v1/traces", headers: {}, maxBodyBytes: 5_000,
    fetch: async (_url, init) => { sizes.push((init!.body as Uint8Array).byteLength); return new Response(null, { status: 200 }); },
  });
  assert.equal((await exportWith(exporter, await spans(8, 1_500))).code, ExportResultCode.SUCCESS);
  assert.ok(sizes.length > 1);
  assert.ok(sizes.every((size) => size <= 5_000));

  const reasons: string[] = [];
  const failing = new OtlpJsonTraceExporter({
    url: "https://traces.example/v1/traces", headers: {},
    fetch: async () => new Response("echo private-canary", { status: 413 }),
    onError: (reason) => reasons.push(reason),
  });
  const failed = await exportWith(failing, await spans(1));
  assert.equal(failed.code, ExportResultCode.FAILED);
  assert.equal(failed.error?.message, "OTLP export failed with HTTP 413");
  assert.deepEqual(reasons, ["http_413"]);
  await failing.shutdown();
  assert.equal((await exportWith(failing, await spans(1))).code, ExportResultCode.FAILED);
  // Shutting down is not a receiver error.
  assert.deepEqual(reasons, ["http_413"]);
});

test("classifies HTTP status, timeout, network and split-batch failures once per export", async () => {
  const seen: string[] = [];
  const run = async (outcome: () => Response | Error, batchSize = 1, maxBodyBytes?: number) => {
    const exporter = new OtlpJsonTraceExporter({
      url: "https://traces.example/v1/traces", headers: {}, maxBodyBytes,
      fetch: async () => {
        const result = outcome();
        if (result instanceof Response) return result;
        throw result;
      },
      onError: (reason) => seen.push(reason),
    });
    const res = await exportWith(exporter, await spans(batchSize, maxBodyBytes ? 1_500 : 10));
    assert.equal(res.code, ExportResultCode.FAILED);
  };
  await run(() => new Response("quota exceeded", { status: 400 }));
  await run(() => new DOMException("timed out", "TimeoutError"));
  await run(() => new Error("ECONNRESET"));
  await run(() => new Response("bad gateway", { status: 502 }), 6, 5_000);
  assert.deepEqual(seen, ["http_400", "timeout", "network", "http_502"]);
});
