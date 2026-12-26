import type { ToolContext } from "eve/tools";
import type { ApprovalResponsePolicy } from "eve/tools/approval";

import { approveConnectorTarget, consumeConnectorTarget, rememberConnectorTarget, type ReviewedChange } from "../../lib/connector-approval-target";
import { sameMemberResponder } from "./approval-ux";
import type { Locale } from "../../lib/locale";
import { autonomousChat, checkOwnTool, withReason, type OwnCall } from "./connector-judge";
import { deniedApproval } from "./review-limit";
import { needsUserApproval } from "./tool-support";

type ReviewContext = Pick<ToolContext, "session" | "abortSignal" | "getSandbox">;
type Requester = { organizationId: string; userId: string };
/** `pin` is everything the card promises: the current state and the change. The change runs only while it is the same. */
export type Review = {
  actor: Requester; pin: string; prompt: string;
  /** Set only for a change that stays inside the company, buys nothing and can be changed back. What it does later may use credits, as a page watch's reports do. Autonomous then runs it when the person asked for it. */
  autonomous?: OwnCall & { locale: Locale };
};

const callKey = (session: { id: string }, callId: string) => JSON.stringify([session.id, callId]);

/** What the person changed on the card while approving it, from their answer. Undefined for nothing, null for a change the card did not offer. */
type Choice = (answer: Readonly<Record<string, unknown>>, toolInput: unknown) => string | null | undefined;

/** Pins are written on request, marked by the requester's own answer and claimed once by `claimReview`. */
export function reviewResponse(change: ReviewedChange | "connector-permissions-target", choice?: Choice): ApprovalResponsePolicy {
  return async ctx => {
    const member = sameMemberResponder(ctx);
    if (member.status !== "allowed") return member;
    const { principalId, attributes: { orgId } } = ctx.request.principal!;
    if (typeof orgId !== "string") return { status: "rejected", reason: "A linked member is required." };
    const key = callKey(ctx.session, ctx.request.callId);
    if (ctx.response.decision === "deny") {
      await consumeConnectorTarget(change, orgId, principalId, key);
      return member;
    }
    const selection = choice?.(ctx.response.principal.attributes, ctx.request.toolInput);
    if (selection === null || !await approveConnectorTarget(change, orgId, principalId, key, selection === undefined ? undefined : { selection })) {
      return { status: "rejected", reason: "Request a fresh review." };
    }
    return member;
  };
}

/** For a tool whose call may have nothing to pin. What was pinned is still marked, and the write refuses when a pin is missing. */
export function optionalReviewResponse(change: ReviewedChange, needsPin: (toolInput: unknown) => boolean): ApprovalResponsePolicy {
  const pinned = reviewResponse(change);
  return async ctx => {
    const member = sameMemberResponder(ctx);
    if (member.status !== "allowed") return member;
    const answer = await pinned(ctx);
    return needsPin(ctx.request.toolInput) ? answer : member;
  };
}

/** Pin what a card of a tool with its own approval policy promises. */
export function pinReview(change: ReviewedChange, { organizationId, userId }: Requester, session: { id: string }, callId: string, pin: string) {
  return rememberConnectorTarget(change, organizationId, userId, callKey(session, callId), pin);
}

/** Approval for a change planned by `review`. Null means this call needs none. A plan that throws is denied with its reason. */
export function reviewedApproval(
  change: ReviewedChange,
  review: (input: unknown, ctx: ReviewContext, key: string) => Promise<Review | null>,
  choice?: Choice,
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
        const { actor, pin, prompt, autonomous } = reviewed;
        const target = [change, actor.organizationId, actor.userId, callKey(session, callId)] as const;
        await rememberConnectorTarget(...target, pin);
        const check = autonomous ? await checkOwnTool({ session, callId, abortSignal }, autonomous) : {};
        if (check === "approved") {
          await approveConnectorTarget(...target);
          return check;
        }
        prompts.set(callId, autonomous ? withReason(prompt, check.reason, autonomous.locale) : prompt);
        return decision;
      } catch (error) {
        return deniedApproval(error, session.auth);
      }
    },
    response: reviewResponse(change, choice),
    prompt: ({ callId }: { callId: string }) => prompts.get(callId) ?? "Review unavailable. Request a fresh review.",
  };
}

/** Claim the approved plan once. Compare the result with the plan as it is now, inside the write's transaction where there is one. */
export async function claimReviewTarget(change: ReviewedChange, { organizationId, userId }: Requester, ctx: Pick<ToolContext, "session" | "callId" | "approval">) {
  // Without a card, only a pin that Autonomous marked runs, and only while the team is still in that mode.
  if (!ctx.approval && !await autonomousChat(ctx.session.auth)) throw new Error("This change requires approval.");
  const approved = await consumeConnectorTarget(change, organizationId, userId, callKey(ctx.session, ctx.callId));
  if (!approved?.startsWith("approved:")) throw new Error("Request fresh approval for this change.");
  return approved.slice("approved:".length);
}

/** Compare the plan as it is now with the approved one. With `choice`, this returns what the person changed on the card. */
export async function claimReview(...args: Parameters<typeof claimReviewTarget>) {
  const approved = await claimReviewTarget(...args);
  return (pin: string, choice = false) => {
    if (choice && approved.startsWith(pin + ":")) return approved.slice(pin.length + 1);
    if (approved !== pin) throw new Error("What was approved changed in the meantime. Nothing was changed. Request fresh approval.");
  };
}
