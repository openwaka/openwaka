import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { generateText, jsonSchema, stepCountIs, streamText, tool } from "ai";

import { modelSelection, statedContextWindow } from "./model-selection";

test("selects WAKA_MODEL, or the default model, by ID when no context window is given", () => {
  assert.equal(modelSelection({}), "anthropic/claude-sonnet-5.5");
  assert.equal(modelSelection({ WAKA_MODEL: "  " }), "anthropic/claude-sonnet-5.5");
  assert.equal(modelSelection({ WAKA_MODEL: " openai/gpt-5.5 " }), "openai/gpt-5.5");
});

test("states the context window for a model the build catalog does not list", () => {
  assert.deepEqual(modelSelection({ WAKA_MODEL: "acme/new-model", WAKA_MODEL_CONTEXT_TOKENS: " 200000 " }), {
    model: "acme/new-model",
    modelContextWindowTokens: 200_000,
  });
  assert.deepEqual(modelSelection({ WAKA_MODEL_CONTEXT_TOKENS: "1000000" }), {
    model: "anthropic/claude-sonnet-5.5",
    modelContextWindowTokens: 1_000_000,
  });
});

test("keeps the catalog lookup when the context window is unset or malformed", () => {
  for (const value of [undefined, "", "  ", "abc", "200k", "0", "-1", "200000.5", "Infinity", "99999999999999999999"]) {
    assert.equal(modelSelection({ WAKA_MODEL: "acme/new-model", WAKA_MODEL_CONTEXT_TOKENS: value }), "acme/new-model", JSON.stringify(value));
    assert.equal(statedContextWindow({ WAKA_MODEL_CONTEXT_TOKENS: value }), undefined, JSON.stringify(value));
  }
  assert.equal(statedContextWindow({ WAKA_MODEL_CONTEXT_TOKENS: " 200000 " }), 200_000);
});

test("calls the configured endpoint with its model ID and key", async (t) => {
  const requests: { url: string; authorization: string | null; body: Record<string, unknown> }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), authorization: new Headers(init?.headers).get("authorization"), body: JSON.parse(String(init?.body)) });
    return Response.json({
      id: "1", object: "chat.completion", created: 0, model: "acme-large",
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "hello" } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
  });
  const selection = modelSelection({
    WAKA_MODEL_BASE_URL: "https://models.example.com/v1", WAKA_MODEL_API_KEY: "key",
    WAKA_MODEL: "acme-large", WAKA_MODEL_CONTEXT_TOKENS: "128000",
  });
  assert.ok(typeof selection === "object" && typeof selection.model === "object");
  assert.equal(selection.modelContextWindowTokens, 128_000);
  const { text } = await generateText({ model: selection.model, prompt: "hi" });
  assert.equal(text, "hello");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://models.example.com/v1/chat/completions");
  assert.equal(requests[0].authorization, "Bearer key");
  assert.equal(requests[0].body.model, "acme-large");
});

test("streams text, runs a tool call and returns its result to an endpoint, without the AI Gateway", async (t) => {
  const bodies: { messages: { role: string; content?: unknown }[] }[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const body = JSON.parse(raw);
      bodies.push(body);
      const last = body.messages.at(-1);
      const delta = last.role === "tool"
        ? { content: `The answer is ${last.content}.` }
        : { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "add", arguments: '{"a":17,"b":25}' } }] };
      const chunks = [
        { choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: last.role === "tool" ? "stop" : "tool_calls" }], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } },
      ];
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(`${chunks.map((chunk) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "acme-large", ...chunk })}\n\n`).join("")}data: [DONE]\n\n`);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const hosts: string[] = [];
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (url: string | URL | Request, init?: RequestInit) => {
    hosts.push(new URL(String(url)).host);
    return realFetch(url, init);
  });
  const { port } = server.address() as AddressInfo;
  const selection = modelSelection({ WAKA_MODEL_BASE_URL: `http://127.0.0.1:${port}/v1`, WAKA_MODEL: "acme-large", WAKA_MODEL_CONTEXT_TOKENS: "128000" });
  assert.ok(typeof selection === "object");
  const add = tool({
    inputSchema: jsonSchema<{ a: number; b: number }>({ type: "object", properties: { a: { type: "number" }, b: { type: "number" } }, required: ["a", "b"] }),
    execute: ({ a, b }) => String(a + b),
  });
  const result = streamText({ model: selection.model, prompt: "17 plus 25?", tools: { add }, stopWhen: stepCountIs(3) });
  assert.equal(await result.text, "The answer is 42.");
  assert.equal((await result.steps).length, 2);
  assert.deepEqual(hosts, [`127.0.0.1:${port}`, `127.0.0.1:${port}`]);
  assert.equal(bodies[1].messages.at(-1)?.role, "tool");
});
