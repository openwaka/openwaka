import { captureProductEvent } from "../../lib/analytics/product-server";
import { traceDimensions } from "./agent-trace";

type Caller = Parameters<typeof traceDimensions>[0];

export function agentActor(caller: Caller, key?: string, at?: Date) {
  const attrs = caller?.attributes;
  return {
    userId: typeof attrs?.userId === "string" ? attrs.userId : undefined,
    orgId: typeof attrs?.orgId === "string" ? attrs.orgId : undefined,
    source: "agent" as const, key, at,
  };
}

export function agentDimensions(caller: Caller) {
  const dimensions = traceDimensions(caller);
  return {
    channel: dimensions?.["waka.channel"],
    chat_type: dimensions?.["waka.chat_type"],
    trigger: caller?.attributes?.webIntroduction === "true" ? "introduction" : dimensions?.["waka.trigger"],
  };
}

export function creditBlocked(caller: Caller, turnId: string | undefined, reason: "exhausted" | "low_balance_busy" | "quote_exceeds_balance" | "held_by_pending_jobs") {
  captureProductEvent("waka_credit_blocked", agentActor(caller, turnId), { ...agentDimensions(caller), reason });
}

export function approvalPresentation(attributes: Readonly<Record<string, unknown>> | undefined, channel: string, interactionId: string) {
  captureProductEvent("waka_approval_presented", agentActor({ authenticator: channel, attributes }, interactionId), {
    channel, delivery_evidence: "provider_accepted",
  });
}

export function rejectedApproval(caller: Caller, reason: "wrong_requester" | "stale_card" | "invalid_selection" | "details_undelivered") {
  captureProductEvent("waka_approval_action_failed", agentActor(caller), { ...agentDimensions(caller), reason });
}
