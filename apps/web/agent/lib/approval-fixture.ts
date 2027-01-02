import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import type { ToolContext } from "eve/tools";

const { ContextContainer, contextStorage } = createRequire(createRequire(import.meta.url).resolve("eve/tools"))("#context/container.js");

type Principal = NonNullable<ToolContext["session"]["auth"]["current"]>;

/** One tool call that waits for the requester: Eve's request, prompt, answer and execution, without a model. */
export function approvalCard(tool: { approval?: unknown; execute?: unknown }, toolInput: Record<string, unknown>, context: unknown, interactionId?: string) {
  const ctx = context as ToolContext;
  const policy = tool.approval as { request(ctx: unknown): Promise<unknown>; prompt(ctx: unknown): string; response(ctx: unknown): Promise<{ status: string }> };
  const execute = tool.execute as (input: unknown, ctx: unknown) => Promise<Record<string, unknown>>;
  const callId = randomUUID(), principal = ctx.session.auth.current!;
  // The check keeps what it found in Eve's context. A test that has none gets one for this call.
  const container = new ContextContainer();
  const inEve = <T>(run: () => T): T => contextStorage.getStore() ? run() : contextStorage.run(container, run);
  const card = {
    callId,
    request: () => inEve(() => policy.request({ ...ctx, callId, toolInput })),
    prompt: () => policy.prompt({ callId, input: toolInput }),
    answer: (decision: "approve" | "deny" = "approve", responder: Principal = principal) =>
      policy.response({ session: ctx.session, request: { principal, callId, toolInput, ...(interactionId && { interactionId }) }, response: { principal: responder, decision } }),
    execute: async (input = toolInput) => inEve(() => execute(input, { ...ctx, callId, approval: { responder: principal } })),
    unapproved: async () => inEve(() => execute(toolInput, { ...ctx, callId })),
    /** The reason the call is refused before any card is shown. */
    async denial() {
      const decision = await card.request() as { type?: string; reason?: string };
      if (decision?.type !== "denied") throw new Error(`Expected a denial, got ${JSON.stringify(decision)}`);
      return decision.reason!;
    },
    /** Show the card and approve it. Returns the card's text. */
    async approve() {
      const decision = await card.request();
      if (decision !== "user-approval") throw new Error(`Expected a card, got ${JSON.stringify(decision)}`);
      const text = card.prompt();
      const answer = await card.answer();
      if (answer.status !== "allowed") throw new Error(`Expected an accepted answer, got ${JSON.stringify(answer)}`);
      return text;
    },
  };
  return card;
}
