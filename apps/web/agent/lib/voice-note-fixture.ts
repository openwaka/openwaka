import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import type { TestContext } from "node:test";
import { emptySessionView, foldEvents } from "eve/events";
import type { DynamicContext } from "eve/instructions";

import { languageInstruction } from "../instructions/language";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
const { coalesceTurnInputs, createUserMessage, anchorToTurn } = requireEve("#harness/messages.js");

type Delivery = {
  files?: { filename: string; mediaType: string; stagedType?: string; rejected?: boolean }[];
  caption?: string;
  metadata?: Record<string, unknown>;
  sender?: string;
};

export function voiceFixture(t: TestContext, current: unknown, file = { filename: "clip.m4a", mediaType: "audio/mp4" }, caption = "", metadata: Record<string, unknown> = {}) {
  return mergedVoiceFixture(t, current, [{ files: metadata.missingVoice ? [] : [file], caption, metadata }]);
}

/** Use Eve's real queue merge and turn anchor. Each incoming delivery still gets its own event. */
export function mergedVoiceFixture(t: TestContext, current: unknown, entries: Delivery[]) {
  const turnId = randomUUID();
  const facts: { type: string; data: object }[] = [];
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const reads: string[] = [];
  let position = 0;
  const inputs = entries.map(({ files: attachments = [], caption, metadata, sender }, index) => {
    const deliveryId = randomUUID();
    const parts = [...(caption ? [{ kind: "text", text: caption }] : []), ...attachments.map(({ filename, mediaType }) => ({ kind: "file", filename, mediaType }))];
    const principal = { type: "user", id: sender ?? (current as { principalId: string }).principalId };
    facts.push({ type: "delivery.admitted", data: { deliveryId, metadata, source: { channel: "app" }, principal } });
    if (!index) facts.push({ type: "turn.started", data: { turnId, follows: null, cause: { deliveryId } } });
    facts.push({ type: "delivery.consumed", data: { deliveryId, turnId, parts } });
    if (!attachments.length) return { message: caption };
    const staged = attachments.map(file => {
      const bytes = Buffer.from("recording-" + position++);
      if (file.rejected) return { type: "text", text: "Attachment unavailable" };
      const filename = "/workspace/.eve/attachments/" + createHash("sha256").update(bytes).digest("hex").slice(0, 16) + "/" + file.filename;
      files.set(filename, bytes);
      return { type: "file", filename, mediaType: file.stagedType ?? file.mediaType, data: bytes };
    });
    return { message: [...(caption ? [{ type: "text", text: caption }] : []), ...staged] };
  });
  const merged = inputs.reduce(coalesceTurnInputs);
  const history = [anchorToTurn(createUserMessage("user", merged.message), turnId)];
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
      Response.json({ text: entries.length > 1 ? reads.at(-1) : gateway.text, segments: [], warnings: [], providerMetadata: { gateway: { cost: "0.00125" } } });
  });
  const savedKey = process.env.AI_GATEWAY_API_KEY;
  process.env.AI_GATEWAY_API_KEY = "test-only";
  t.after(() => {
    if (savedKey === undefined) delete process.env.AI_GATEWAY_API_KEY;
    else process.env.AI_GATEWAY_API_KEY = savedKey;
  });
  const cache = new Map<string, unknown>();
  const ctx = {
    view, turn: { id: turnId }, session: { id: randomUUID(), auth: { current } },
    messages: async () => history,
    getSandbox: async () => ({ readFile: async ({ path }: { path: string }) => {
      const bytes = files.get(path);
      if (!bytes) return null;
      reads.push(Buffer.from(bytes).toString());
      return new Response(bytes).body;
    } }),
    memo: async (key: unknown, run: (occurrence: object) => unknown) => {
      const id = JSON.stringify(key);
      if (!cache.has(id)) cache.set(id, await run({ abortSignal: new AbortController().signal }));
      return cache.get(id);
    },
  };
  return { reads, gateway, run: () => languageInstruction(ctx as unknown as DynamicContext), cache };
}
