import { db } from "@waka/db";
import type Stripe from "stripe";
import { analyticsConfig } from "../analytics/config";
import { captureProductEvent } from "../analytics/product-server";
import { paymentKind } from "./payment-event";
import { stripeId } from "./stripe";

function subscriptionAction(event: Stripe.CustomerSubscriptionUpdatedEvent) {
  const sub = event.data.object;
  const before = event.data.previous_attributes;
  if (!before) return;
  if ("cancel_at_period_end" in before || "cancel_at" in before) {
    const scheduled = Boolean(sub.cancel_at_period_end || sub.cancel_at);
    const wasScheduled = Boolean(("cancel_at_period_end" in before ? before.cancel_at_period_end : sub.cancel_at_period_end)
      || ("cancel_at" in before ? before.cancel_at : sub.cancel_at));
    if (scheduled !== wasScheduled) return scheduled ? "cancel_scheduled" : "restored";
  }
  const prior = before.items?.data?.length === 1 ? before.items.data[0]?.price : undefined;
  const next = sub.items.data.length === 1 ? sub.items.data[0]?.price : undefined;
  if (prior?.id && next && prior.id !== next.id) {
    if (prior.currency === next.currency && prior.unit_amount != null && next.unit_amount != null) {
      if (next.unit_amount > prior.unit_amount) return "upgraded";
      if (next.unit_amount < prior.unit_amount) return "downgraded";
    }
    return "plan_changed";
  }
  if (before.status && before.status !== sub.status) return "status_changed";
}

/** The signed webhook supplies the change and its replay identity. Resolve the Stripe customer locally. */
export async function captureBillingLifecycle(event: Stripe.Event) {
  if (!analyticsConfig(process.env.POSTHOG_KEY, process.env.POSTHOG_HOST)) return;
  if (event.type === "invoice.paid" && (event.data.object.billing_reason !== "subscription_create"
    || !event.data.object.total_discount_amounts?.some(discount => discount.amount > 0))) return;
  if (event.type !== "invoice.paid" && event.type !== "invoice.payment_failed" && event.type !== "customer.subscription.created"
    && event.type !== "customer.subscription.deleted" && event.type !== "customer.subscription.updated") return;
  try {
    const customer = stripeId(event.data.object.customer);
    if (!customer) return;
    const team = await db.query.organization.findFirst({ where: { stripeCustomerId: customer }, columns: { id: true } });
    if (!team) return;
    const actor = { orgId: team.id, source: "stripe" as const, key: event.id, at: new Date(event.created * 1_000) };
    if (event.type === "invoice.paid") {
      const invoice = event.data.object;
      captureProductEvent("waka_discount_redeemed", { ...actor, key: invoice.id }, { fully_discounted: invoice.total === 0 });
      return;
    }
    if (event.type === "invoice.payment_failed") {
      const invoice = event.data.object;
      const kind = paymentKind(invoice);
      if (kind) captureProductEvent("waka_payment_failed", actor, {
        kind, attempt_band: invoice.attempt_count > 1 ? "repeat" : invoice.attempt_count === 1 ? "first" : "unknown",
      });
      return;
    }
    const action = event.type === "customer.subscription.deleted" ? "ended" : event.type === "customer.subscription.created"
      ? "created" : subscriptionAction(event);
    if (action) captureProductEvent("waka_subscription_changed", actor, { action, status: event.data.object.status });
  } catch {
    console.warn("Billing lifecycle analytics unavailable");
  }
}
