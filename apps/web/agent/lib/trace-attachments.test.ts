import assert from "node:assert/strict";
import test from "node:test";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { generateText, type ModelMessage } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { createRequire } from "node:module";
import { join } from "node:path";

import { agentTraceProcessor } from "./agent-trace";
import { stripTraceAttachments } from "./trace-attachments";

// Eve bundles the integration it uses to record model calls and does not export it.
const require = createRequire(import.meta.url);
const { OpenTelemetry } = require(join(require.resolve("eve/package.json"), "../dist/vendor/ai-sdk-otel.js"));
const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(3_000, 7)]);
const pdf = Buffer.from("%PDF-1.7 tiny");

test("model traces keep every message but no attachment bytes across 25 turns", async (t) => {
  t.mock.property(process, "env", { ...process.env, WAKA_TRACE_CONTENT: "full" });
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({ spanProcessors: [agentTraceProcessor(new SimpleSpanProcessor(exporter))] });
  t.after(() => provider.shutdown());
  const prompts: string[] = [];
  const model = new MockLanguageModelV4({
    supportedUrls: { "*/*": [/^https:/] },
    doGenerate: async ({ prompt }) => {
      prompts.push(JSON.stringify(prompt, (_key, value) => value instanceof Uint8Array ? "bytes:" + value.length : value));
      return { content: [{ type: "text", text: "ok" }], finishReason: { unified: "stop", raw: "stop" }, warnings: [],
        usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } } };
    },
  });
  const messages: ModelMessage[] = [
    { role: "user", content: [
      { type: "text", text: "question 0" }, { type: "file", mediaType: "image/png", data: new Uint8Array(png) },
      { type: "file", mediaType: "application/pdf", data: new Uint8Array(pdf) },
      { type: "file", mediaType: "application/pdf", data: new URL("https://files.example/brief.pdf") },
    ] },
    { role: "assistant", content: [{ type: "tool-call", toolCallId: "c1", toolName: "read_file", input: { path: "a.png" } }] },
    { role: "tool", content: [{ type: "tool-result", toolCallId: "c1", toolName: "read_file", output: { type: "content", value: [
      { type: "text", text: "tool text" }, { type: "file", mediaType: "image/png", data: { type: "data", data: new Uint8Array(png) } },
    ] } }] },
  ];
  for (let turn = 1; turn <= 25; turn++) {
    messages.push({ role: "user", content: "question " + turn });
    const integrations = [new OpenTelemetry({ tracer: provider.getTracer("eve.agent") })];
    await generateText({ model, messages, telemetry: { isEnabled: true, recordInputs: true, recordOutputs: true, integrations } });
    messages.push({ role: "assistant", content: "ok" });
  }
  const inputs = exporter.getFinishedSpans().filter(span => span.name.startsWith("chat ")).map(span => String(span.attributes["gen_ai.input.messages"]));
  assert.equal(inputs.length, 25);
  for (const [index, input] of inputs.entries()) {
    for (let turn = 0; turn <= index + 1; turn++) assert.ok(input.includes(`"question ${turn}"`), `call ${index} keeps question ${turn}`);
    assert.ok(input.includes("tool text") && input.includes("https://files.example/brief.pdf"));
    assert.equal(input.split(`[attachment, ${png.length} bytes]`).length, 3, "the message image and the tool image");
    assert.equal(input.split(`[attachment, ${pdf.length} bytes]`).length, 2);
    for (const bytes of [png, pdf]) assert.ok(!input.includes(bytes.toString("base64").slice(0, 16)));
  }
  assert.ok(prompts.every(prompt => prompt.includes("bytes:" + png.length)), "the model still receives the files");
});

test("attachment bytes are removed from data URLs, plain tool fields and text that is not JSON", () => {
  const base64 = png.toString("base64"), size = `[attachment, ${png.length} bytes]`;
  assert.equal(stripTraceAttachments(`![chart](data:image/png;base64,${pdf.toString("base64")}) end`), `![chart]([attachment, ${pdf.length} bytes]) end`);
  assert.equal(stripTraceAttachments(JSON.stringify({ image: base64, name: "a.png" })), JSON.stringify({ image: size, name: "a.png" }));
  const urlSafe = Buffer.alloc(3_000, "\u00fb\u00ff\u00bf", "latin1").toString("base64url");
  assert.match(urlSafe, /-.*_/);
  assert.equal(stripTraceAttachments(JSON.stringify({ data: urlSafe })), JSON.stringify({ data: "[attachment, 3000 bytes]" }));
  assert.equal(stripTraceAttachments(`{"type":"blob","content":"${base64}`), `{"type":"blob","content":"${size}`);
});

test("ordinary trace text is unchanged", () => {
  for (const text of [
    "plain text", "", JSON.stringify([{ role: "user", parts: [{ type: "text", content: "aGVsbG8=" }] }]),
    JSON.stringify({ type: "file", name: "report.pdf", data: "see page 2" }),
    JSON.stringify({ id: "a".repeat(64), url: "https://files.example/" + "path/".repeat(100) + "?x=1" }),
  ]) assert.equal(stripTraceAttachments(text), text);
});
