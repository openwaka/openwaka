import { record } from "./tool-support";

export const AISA_MCP_URL = "https://tools.aisa.one/mcp";

export class AisaResponseTooLarge extends Error {}

export async function boundedText(response: Response, limit: number) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > limit) throw new AisaResponseTooLarge("AIsa response exceeded its size limit.");
      chunks.push(chunk.value);
    }
    return Buffer.concat(chunks, bytes).toString("utf8");
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export function rpcResult(text: string, isSse: boolean) {
  const candidates = isSse
    ? text.split(/\r?\n\r?\n/).map((event) => event.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5)).join("\n"))
    : [text];
  for (const candidate of candidates) {
    let rpc;
    try {
      rpc = record(JSON.parse(candidate));
    } catch {
      continue;
    }
    if (rpc?.id === 1) return rpc;
  }
  return null;
}

export type AisaBatchCall = { call_id: string; tool: string; arguments: Record<string, unknown> };

/**
 * `rejected`: the upstream answered and refused the batch (a tool error, an invalid call, an oversized response), so
 * its calls may still work one at a time. `unavailable`: it did not answer usefully (timeout, network, server
 * error); asking again right away would only wait again.
 */
export type AisaBatchResult =
  | { status: "ok"; results: Map<string, Record<string, unknown>> }
  | { status: "rejected" | "unavailable" };

/**
 * Run one `batch_use` outside a member's turn, with the deployment's own key. Results come by call id, without any
 * call id the response repeats.
 */
export async function aisaBatchUse(calls: AisaBatchCall[], options: { timeoutMs: number; env?: NodeJS.ProcessEnv }): Promise<AisaBatchResult> {
  const env = options.env ?? process.env;
  const apiKey = env.AISA_API_KEY?.trim();
  const rejected = { status: "rejected" } as const;
  const unavailable = { status: "unavailable" } as const;
  if (!apiKey || !calls.length || options.timeoutMs <= 0) return unavailable;
  try {
    const response = await fetch(env.AISA_MCP_URL?.trim() || AISA_MCP_URL, {
      method: "POST",
      redirect: "error",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "batch_use", arguments: { calls } } }),
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return response.status === 400 || response.status === 413 || response.status === 422 ? rejected : unavailable;
    }
    const text = await boundedText(response, 16 * 1024 * 1024);
    const result = record(rpcResult(text, response.headers.get("content-type")?.includes("text/event-stream") === true)?.result);
    if (!result || result.isError === true) return rejected;
    let body = record(result.structuredContent);
    if (!body && Array.isArray(result.content)) {
      const content = record(result.content[0])?.text;
      try {
        if (typeof content === "string") body = record(JSON.parse(content));
      } catch {
        return rejected;
      }
    }
    if (!Array.isArray(body?.results)) return rejected;
    const results = new Map<string, Record<string, unknown>>();
    const repeated = new Set<string>();
    for (const item of body.results) {
      const entry = record(item);
      if (typeof entry?.call_id !== "string") continue;
      if (results.has(entry.call_id)) repeated.add(entry.call_id);
      results.set(entry.call_id, entry);
    }
    for (const id of repeated) results.delete(id);
    return { status: "ok", results };
  } catch (error) {
    return error instanceof AisaResponseTooLarge ? rejected : unavailable;
  }
}
