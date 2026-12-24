import type { ToolContext } from "eve/tools";
import type { ApprovalResponsePolicy } from "eve/tools/approval";

import { approveConnectorTarget, consumeConnectorTarget, rememberConnectorTarget, type ReviewedChange } from "../../lib/connector-approval-target";
import { sameMemberResponder } from "./approval-ux";
import { needsUserApproval } from "./tool-support";

type ReviewContext = Pick<ToolContext, "session" | "abortSignal" | "getSandbox">;
type Requester = { organizationId: string; userId: string };
/** `pin` is everything the card promises: the current state and the change. The change runs only while it is the same. */
export type Review = { actor: Requester; pin: string; prompt: string };

const callKey = (session: { id: string }, callId: string) => JSON.stringify([session.id, callId]);

/** Pins are written on request, marked by the requester's own answer and claimed once by `claimReview`. */
export function reviewResponse(change: ReviewedChange | "connector-permissions-target"): ApprovalResponsePolicy {
  return async ctx => {
    const member = sameMemberResponder(ctx);
    if (member.status !== "allowed") return member;
    const { principalId, attributes: { orgId } } = ctx.request.principal!;
    if (typeof orgId !== "string") return { status: "rejected", reason: "A linked member is required." };
    const key = callKey(ctx.session, ctx.request.callId);
    if (ctx.response.decision === "deny") await consumeConnectorTarget(change, orgId, principalId, key);
    else if (!await approveConnectorTarget(change, orgId, principalId, key)) {
      return { status: "rejected", reason: "Request a fresh review." };
    }
    return member;
  };
}

/** Approval for a change planned by `review`. Null means this call needs none. A plan that throws is denied with its reason. */
export function reviewedApproval(
  change: ReviewedChange,
  review: (input: unknown, ctx: ReviewContext, key: string) => Promise<Review | null>,
) {
  // Eve's prompt hook is synchronous. The request hook prepares the text first.
  const prompts = new Map<string, string>();
  return {
    async request({ toolInput, session, callId, abortSignal, getSandbox }: ReviewContext & { toolInput?: unknown; callId: string }) {
      try {
        const reviewed = await review(toolInput, { session, abortSignal, getSandbox }, callKey(session, callId));
        if (!reviewed) return "not-applicable" as const;
        const decision = needsUserApproval(session.auth);
        if (decision !== "user-approval") return decision;
        const { actor, pin, prompt } = reviewed;
        await rememberConnectorTarget(change, actor.organizationId, actor.userId, callKey(session, callId), pin);
        prompts.set(callId, prompt);
        return decision;
      } catch (error) {
        return { type: "denied" as const, reason: (error as Error).message };
      }
    },
    response: reviewResponse(change),
    prompt: ({ callId }: { callId: string }) => prompts.get(callId) ?? "Review unavailable. Request a fresh review.",
  };
}

/** Claim the approved plan once. Compare the result with the plan as it is now, inside the write's transaction where there is one. */
export async function claimReviewTarget(change: ReviewedChange, { organizationId, userId }: Requester, ctx: Pick<ToolContext, "session" | "callId" | "approval">) {
  if (!ctx.approval) throw new Error("This change requires approval.");
  const approved = await consumeConnectorTarget(change, organizationId, userId, callKey(ctx.session, ctx.callId));
  if (!approved?.startsWith("approved:")) throw new Error("Request fresh approval for this change.");
  return approved.slice("approved:".length);
}

export async function claimReview(...args: Parameters<typeof claimReviewTarget>) {
  const approved = await claimReviewTarget(...args);
  return (pin: string) => {
    if (approved !== pin) throw new Error("What was approved changed in the meantime. Nothing was changed. Request fresh approval.");
  };
}
