import { randomUUID } from "node:crypto";
import type { ToolContext } from "eve/tools";

type Principal = NonNullable<ToolContext["session"]["auth"]["current"]>;

/** One tool call that waits for the requester: Eve's request, prompt, answer and execution, without a model. */
export function approvalCard(tool: { approval?: unknown; execute?: unknown }, toolInput: Record<string, unknown>, context: unknown) {
  const ctx = context as ToolContext;
  const policy = tool.approval as { request(ctx: unknown): Promise<unknown>; prompt(ctx: unknown): string; response(ctx: unknown): Promise<{ status: string }> };
  const execute = tool.execute as (input: unknown, ctx: unknown) => Promise<Record<string, unknown>>;
  const callId = randomUUID(), principal = ctx.session.auth.current!;
  const card = {
    callId,
    request: () => policy.request({ ...ctx, callId, toolInput }),
    prompt: () => policy.prompt({ callId, input: toolInput }),
    answer: (decision: "approve" | "deny" = "approve", responder: Principal = principal) =>
      policy.response({ session: ctx.session, request: { principal, callId, toolInput }, response: { principal: responder, decision } }),
    execute: async (input = toolInput) => execute(input, { ...ctx, callId, approval: { responder: principal } }),
    unapproved: async () => execute(toolInput, { ...ctx, callId }),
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
