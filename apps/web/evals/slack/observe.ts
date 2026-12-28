import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { record, type Fields } from "./assertions";

export async function bounded<T>(work: Promise<T>, stage: string, signal: AbortSignal, ms = 30_000) {
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(ms)]);
  timeout.throwIfAborted();
  let abort: () => void;
  const end = new Promise<never>((_, reject) => {
    abort = () => reject(signal.aborted ? signal.reason : new Error("Timed out or cancelled at " + stage));
    timeout.addEventListener("abort", abort, { once: true });
  });
  try { return await Promise.race([work, end]); }
  finally { timeout.removeEventListener("abort", abort!); }
}

export async function until<T>(stage: string, check: () => T | Promise<T>, signal: AbortSignal, ms = 30_000) {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(ms)]);
  while (!limit.aborted) {
    const value = await check();
    if (value) return value;
    await delay(25, undefined, { signal: limit }).catch(() => {});
  }
  throw new Error("Missing evidence at " + stage);
}

export function barrier() {
  const arrival = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  return {
    entered: arrival.promise, release: () => release.resolve(),
    async hold(signal: AbortSignal) {
      arrival.resolve();
      await bounded(release.promise, "fixture release", signal);
    },
  };
}

export type Active = { sessionId: string; turnId: string; userId: string };
export type Trace = Active & { event: string; outcome: string; tool?: string; costUsd?: number; inputTokens?: number; outputTokens?: number };
export type Tool = { toolName: string; input: Fields };
export type Model = { modelId?: string | null; input: string; latest: string; tools: string[]; output: Fields[]; active: Active; ms: number; live: boolean };
export type Script = (call: Model, index: number) => string | Tool[];
export function scripted(result: string | Tool[]) {
  const parts: Fields[] = result === "" ? [] : typeof result === "string" ? [
    { type: "text-start", id: "answer" }, { type: "text-delta", id: "answer", delta: result }, { type: "text-end", id: "answer" },
  ] : result.map(({ toolName, input }) => ({ type: "tool-call", toolCallId: randomUUID(), toolName, input: JSON.stringify(input) }));
  parts.push({ type: "finish", finishReason: { unified: typeof result === "string" ? "stop" : "tool-calls" },
    usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } } });
  return new Response(parts.map(part => "data: " + JSON.stringify(part) + "\n\n").join(""), { headers: { "content-type": "text/event-stream" } });
}

export async function observeResponse(response: Response, call: Model, start: number) {
  const body = await response.clone().text();
  for (const line of body.split("\n")) {
    if (!line.startsWith("data:") || line.includes("[DONE]")) continue;
    call.output.push(record(JSON.parse(line.slice(5))));
  }
  call.ms = Date.now() - start;
}

/** The model that the live calls asked for, not the configured one. Several are joined, so that a mix is never taken for one model. */
export function usedModel(calls: Model[]) {
  return [...new Set(calls.filter(call => call.live).map(call => call.modelId))].sort().join(" + ") || null;
}

export function usage(calls: Model[]) {
  return calls.map(call => {
    const end = call.output.find(part => part.type === "finish");
    const usage = record(end?.usage);
    return { ...call.active, ms: call.ms, live: call.live,
      input: record(usage.inputTokens).total, output: record(usage.outputTokens).total,
      usd: call.live ? record(record(end?.providerMetadata).gateway).cost : undefined,
      calls: call.output.filter(p => p.type === "tool-call").map(p => [p.toolName, p.toolCallId]) };
  });
}
