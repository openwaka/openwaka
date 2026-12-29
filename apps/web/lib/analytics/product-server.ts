import { randomUUID } from "node:crypto";
import { productProperties, teamId, type ProductEvent, type ProductFields } from "./product-events";
import { conversionId, sendAnalytics } from "./server";

type Actor = {
  userId?: string | null;
  orgId?: string | null;
  source?: "agent" | "web" | "stripe" | "slack" | "system";
  key?: string;
  at?: Date;
};

export function captureProductEvent(event: Exclude<ProductEvent, "waka_deletion_flow_started">, actor: Actor, fields: ProductFields = {}) {
  const props = productProperties(event, fields);
  const orgId = teamId(actor.orgId);
  const userId = teamId(actor.userId);
  if (!props || (!userId && !orgId)) return;
  const once = actor.key ? {
    uuid: conversionId(event, JSON.stringify([orgId, userId, actor.key])),
    timestamp: actor.at ?? new Date(),
  } : undefined;
  sendAnalytics(event, userId ?? "org:" + orgId, {
    ...props, source: actor.source ?? "web", ...(orgId && { org_id: orgId }),
    ...(!userId && { $process_person_profile: false }),
  }, once);
}

/** Anonymous OAuth events share only a one-way, per-attempt ID. Never send the state or create a profile. */
export function captureAnonymousConnection(
  event: "waka_connection_started" | "waka_connection_failed", fields: ProductFields, state?: string, at?: Date,
) {
  const props = productProperties(event, fields);
  const id = state ? conversionId("waka_connection_started", state) : randomUUID();
  const once = at ? { uuid: conversionId(event, id), timestamp: at } : undefined;
  if (props) sendAnalytics(event, id, { ...props, source: "web", $process_person_profile: false }, once);
}

/** Actions without an identified actor carry no stable user, team or session identifier. */
export function captureAggregateEvent(event: "waka_deletion_flow_started" | "waka_early_access_applied" | "waka_early_access_reviewed" | "waka_early_access_email" | "waka_early_access_blocked" | "waka_approval_opened", fields: ProductFields = {}) {
  const props = productProperties(event, fields);
  if (props) sendAnalytics(event, randomUUID(), { ...props, source: "web", $process_person_profile: false });
}
