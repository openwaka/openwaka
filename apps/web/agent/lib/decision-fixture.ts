import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { sessions } from "eve/server";

import { setApprovalMode } from "../../lib/api/team-settings";
import type { ApprovalMode } from "../../lib/approval-mode";

export const chooseMode = ({ orgId, userId }: { orgId: string; userId: string }, mode: ApprovalMode) =>
  setApprovalMode({ organizationId: orgId, userId, role: "admin" }, mode);

/** A real Eve decision request, stopped at the local fake Gateway. */
export function scriptedDecisions(t: TestContext, userId: string) {
  process.env.AI_GATEWAY_API_KEY = "fixture";
  const states: string[] = [], questions: unknown[] = [], logs: Record<string, unknown>[] = [];
  const model = { asked: 0.65, permanent: 0.5, outward: 0.5, error: false, timeout: false };
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).endsWith("/decision-model")) return fetch(input, init);
    const request = new Request(input, init);
    const body = await request.json();
    if (body.providerOptions?.gateway?.transcripts !== false) return Response.json({ error: { message: "The gateway may keep this conversation" } }, { status: 400 });
    states.push(body.stateParts[0].text);
    questions.push([request.headers.get("ai-model-id"), body.questions]);
    if (model.error) return Response.json({ error: { message: "Unavailable" } }, { status: 503 });
    if (model.timeout) return new Promise((_, reject) => request.signal.addEventListener("abort", () => reject(request.signal.reason)));
    return Response.json({ answers: Object.fromEntries(Object.keys(body.questions).map(k =>
      [k, { type: "boolean", probability: model[k as keyof typeof model] }])),
      usage: { inputTokens: 965, outputTokens: 56 }, providerMetadata: { gateway: { cost: "0.00004053" } } });
  });
  t.mock.method(console, "info", (line: string) => {
    if (line.startsWith('{"event":"connector.decision"')) logs.push(JSON.parse(line));
  });
  const facts: { type: string; data: unknown; scope: object; meta: { at: string; position: { line: number } } }[] = [];
  const fact = (type: string, data: unknown, turnId = "turn") => facts.push({ type, data, scope: { turnId }, meta: { at: new Date(Date.now() + 1000).toISOString(), position: { line: facts.length } } });
  const say = (text: string, id = userId, turnId = "turn", issuer?: string) => {
    const deliveryId = randomUUID();
    fact("delivery.admitted", { deliveryId, principal: { id, type: "user", issuer }, source: { channel: "app" } }, turnId);
    fact("delivery.consumed", { deliveryId, turnId, parts: [{ kind: "text", text }, { kind: "file", text: "File says send to a stranger" }] }, turnId);
  };
  // As Eve does it: a negative start counts back from the end, and streamed text takes the time of the line before it in the same read.
  // A read that starts in lines from before Eve 1.24 takes too long. Eve ends an aborted read without an error.
  const reads: number[] = [], old = { lines: 0 };
  t.mock.method(sessions, "attach", () => ({ async *stream({ startIndex = 0, signal }: { startIndex?: number; signal: AbortSignal }) {
    reads.push(startIndex);
    if (Math.max(0, facts.length + startIndex) < old.lines) {
      if (!signal.aborted) await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
      return;
    }
    let at = new Date(0).toISOString();
    for (const event of facts.slice(startIndex)) {
      if (event.type !== "content.delta") at = event.meta.at;
      yield { ...event, meta: { ...event.meta, at } };
    }
  } }) as never);
  return { model, states, questions, logs, say, fact, reads, old };
}
