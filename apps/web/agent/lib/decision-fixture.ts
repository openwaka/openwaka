import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { sessions } from "eve/server";

import { setApprovalMode } from "../../lib/api/team-settings";
import type { ApprovalMode } from "../../lib/approval-mode";
import { heardState, replay, type Heard } from "./heard";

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
  type Fact = Parameters<typeof replay>[0][number];
  const facts: Fact[] = [];
  const fact = (type: string, data: unknown, turnId = "turn") => facts.push({ type, data, scope: { turnId }, meta: { at: new Date(Date.now() + 1000).toISOString(), position: { line: facts.length, index: 0 } } } as Fact);
  const turns = new Set<string>();
  const say = (text: string, id = userId, turnId = "turn", issuer?: string) => {
    const deliveryId = randomUUID();
    fact("delivery.admitted", { deliveryId, principal: { id, type: "user", issuer }, source: { channel: "app" } }, turnId);
    if (!turns.has(turnId)) fact("turn.started", { turnId, follows: "earlier", cause: { deliveryId } }, turnId);
    turns.add(turnId);
    fact("delivery.consumed", { deliveryId, turnId, parts: [{ kind: "text", text }, { kind: "file", text: "File says send to a stranger" }] }, turnId);
  };
  // A tool reads what agent/hooks/heard.ts kept, a workflow step the recorded session. `began.from` is unset in a session older than the hook.
  const began: Pick<Heard, "from"> = { from: new Date(0).toISOString() };
  t.mock.method(heardState, "get", () => replay(facts, { people: {}, answers: {}, ...began }));
  t.mock.method(sessions, "attach", () => ({ async *stream() { yield* facts; } }));
  return { model, states, questions, logs, say, fact, facts, began };
}
