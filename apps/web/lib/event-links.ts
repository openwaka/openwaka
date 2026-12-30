import { deleteObjectKeys } from "@waka/db";
import { hasMemoryStorage, workspaceBlobStore } from "./api/blob-runtime";
import { captureProductEvent } from "./analytics/product-server";
import { authBaseURL } from "./auth/origin";
import type { OrgActor } from "./api/org-context";

export const inboundUrl = (id: string) => new URL("/eve/v1/events/" + id, authBaseURL()).href;
export const setupUrl = (token: string) => new URL("/webhook-setup/" + token, authBaseURL()).href;
type Tracked = { source: { kind: "webhook" | "slack_channel" | "teams_channel" | "app" }; handlerType?: "agent" | "script"; deliveryChannel?: "web" | "slack_dm" | "chat" };
export function trackHandler(actor: OrgActor, origin: "agent" | "web", handler: Tracked, action: string, key?: string) {
  captureProductEvent("waka_event_handler_changed", {
    orgId: actor.organizationId, userId: actor.userId, source: origin, key,
  }, { kind: handler.source.kind, action, handler_type: handler.handlerType, delivery_channel: handler.deliveryChannel });
}

export async function removeWebhookMemory(keys: string[]) {
  if (hasMemoryStorage()) await deleteObjectKeys(workspaceBlobStore().objects(), keys);
}
