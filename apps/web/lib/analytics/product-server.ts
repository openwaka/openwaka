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

/** Destructive account actions carry no stable user, team or session identifier. */
export function captureAggregateEvent(event: "waka_deletion_flow_started", fields: ProductFields = {}) {
  const props = productProperties(event, fields);
  if (props) sendAnalytics(event, randomUUID(), { ...props, source: "web", $process_person_profile: false });
}
