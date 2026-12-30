import { createHash, randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { emptySessionView, foldEvents } from "eve/events";
import type { DynamicContext } from "eve/instructions";

import { languageInstruction } from "../instructions/language";

/** Eve retains the original delivery and stages its file in the sandbox before resolving dynamic instructions. */
export function voiceFixture(t: TestContext, current: unknown, file = { filename: "clip.m4a", mediaType: "audio/mp4" }, caption = "", metadata: Record<string, boolean> = {}) {
  const bytes = Buffer.from("recording");
  const filename = "/workspace/.eve/attachments/" + createHash("sha256").update(bytes).digest("hex").slice(0, 16) + "/" + file.filename;
  const deliveryId = randomUUID(), turnId = randomUUID();
  const input = [...(caption ? [{ kind: "text", text: caption }] : []), ...(metadata.missingVoice ? [] : [{ kind: "file", ...file }])];
  const facts = [
    { type: "delivery.admitted", data: { deliveryId, metadata, source: { channel: "app" }, principal: { type: "user", id: (current as { principalId: string }).principalId } } },
    { type: "turn.started", data: { turnId, follows: null, cause: { deliveryId } } },
    { type: "delivery.consumed", data: { deliveryId, turnId, parts: input } },
  ];
  const view = foldEvents(emptySessionView(), facts.map((event, line) => ({
    ...event, meta: { position: { line, index: 0 }, at: new Date().toISOString(), endOfLine: true },
  })) as never);
  const gateway = { calls: 0, text: "What changed in the stock report?", failed: false };
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (request: string | URL | Request, init?: RequestInit) => {
    const url = new URL(request instanceof Request ? request.url : request);
    if (url.hostname !== "ai-gateway.vercel.sh") return fetch(request, init);
    gateway.calls++;
    return gateway.failed ? new Response("private error", { status: 400 }) :
      Response.json({ text: gateway.text, segments: [], warnings: [], providerMetadata: { gateway: { cost: "0.00125" } } });
  });
  const savedKey = process.env.AI_GATEWAY_API_KEY;
  process.env.AI_GATEWAY_API_KEY = "test-only";
  t.after(() => {
    if (savedKey === undefined) delete process.env.AI_GATEWAY_API_KEY;
    else process.env.AI_GATEWAY_API_KEY = savedKey;
  });
  const cache = new Map<string, unknown>();
  const ctx = {
    view, turn: { id: turnId, input }, session: { id: randomUUID(), auth: { current } },
    messages: async () => [{ role: "user", content: [...(caption ? [{ type: "text", text: caption }] : []), { type: "file", filename, mediaType: file.mediaType }] }],
    getSandbox: async () => ({ readFile: async ({ path }: { path: string }) => path === filename ? new Response(bytes).body : null }),
    memo: async (key: unknown, run: (occurrence: object) => unknown) => {
      const id = JSON.stringify(key);
      if (!cache.has(id)) cache.set(id, await run({ abortSignal: new AbortController().signal }));
      return cache.get(id);
    },
  };
  return { gateway, run: () => languageInstruction(ctx as unknown as DynamicContext), cache };
}
