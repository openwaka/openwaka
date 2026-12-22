import { captureProductEvent } from "./analytics/product-server";
import { authBaseURL } from "./auth/origin";
import type { OrgActor } from "./api/org-context";

export const inboundUrl = (id: string) => new URL("/api/webhooks/" + id, authBaseURL()).href;
export const setupUrl = (token: string) => new URL("/webhook-setup/" + token, authBaseURL()).href;
export function trackHandler(actor: OrgActor, origin: "agent" | "web", kind: "webhook" | "slack_channel", action: string, key?: string) {
  captureProductEvent("waka_event_handler_changed", {
    orgId: actor.organizationId, userId: actor.userId, source: origin, key,
  }, { kind, action });
}
