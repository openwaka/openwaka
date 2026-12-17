import { transaction } from "@waka/db";
import Stripe from "stripe";

import { findCurrentSubscription, getStripePlans, isBillingCurrency, stripeId, stripeRequest, type BillingCurrency } from "./stripe";
import { lockTeamBilling, teamBillingTransaction } from "./top-ups";

/** Stripe's customer-facing codes use letters, digits and dashes. */
export const PROMO_CODE_PATTERN = /^[A-Za-z0-9-]{1,100}$/;

export type PromoCodeResult = { status: "applied" }
  | { error: "invalid_promo_code" | "promo_code_not_eligible" | "discount_active" | "active_subscription_required" };

/** The active promotion code with this code: one restricted to the customer wins over an unrestricted one. */
async function findPromotionCode(stripe: Stripe, code: string, customer: string) {
  let unrestricted: Stripe.PromotionCode | undefined;
  for await (const promo of stripe.promotionCodes.list({ code, active: true, limit: 100 }, stripeRequest)) {
    const owner = stripeId(promo.customer);
    if (owner === customer) return promo;
    if (!owner && !promo.customer_account) unrestricted ??= promo;
  }
  return unrestricted;
}

function redeemable(promo: Stripe.PromotionCode, coupon: Stripe.Coupon) {
  const now = Date.now() / 1_000;
  return promo.active && coupon.valid && (promo.expires_at === null || promo.expires_at > now)
    && (promo.max_redemptions === null || promo.times_redeemed < promo.max_redemptions);
}

async function eligible(promo: Stripe.PromotionCode, coupon: Stripe.Coupon, subscription: Stripe.Subscription, currency: BillingCurrency) {
  const { first_time_transaction, minimum_amount, minimum_amount_currency, currency_options } = promo.restrictions;
  // A team with a plan has already been invoiced.
  if (first_time_transaction) return false;
  if (coupon.amount_off !== null && coupon.currency !== currency && !coupon.currency_options?.[currency]) return false;
  const products = coupon.applies_to?.products;
  if (products?.length && !subscription.items.data.some((item) => products.includes(stripeId(item.price.product) ?? ""))) return false;
  if (minimum_amount === null) return true;
  const minimum = minimum_amount_currency === currency ? minimum_amount : currency_options?.[currency]?.minimum_amount;
  const [item] = subscription.items.data;
  const plan = (await getStripePlans(currency)).find(({ priceId }) => priceId === item?.price.id);
  return minimum !== undefined && plan !== undefined && plan.priceCents >= minimum;
}

/**
 * Applies a Stripe promotion code to the team's active subscription as its discount on the next invoices. Stripe
 * records the redemption and enforces its limits again when the subscription is updated.
 */
export async function redeemPromotionCode(stripe: Stripe, organizationId: string, code: string): Promise<PromoCodeResult> {
  return transaction(async (db) => {
    await lockTeamBilling(db, organizationId);
    const org = await db.query.organization.findFirst({ where: { id: organizationId }, columns: { stripeCustomerId: true } });
    const current = await findCurrentSubscription(organizationId, db);
    const customer = org?.stripeCustomerId;
    if (!customer || current?.status !== "active" || !current.stripeSubscriptionId) return { error: "active_subscription_required" };
    const subscription = await stripe.subscriptions.retrieve(current.stripeSubscriptionId, { expand: ["discounts"] }, stripeRequest);
    const { currency } = subscription;
    if (subscription.status !== "active" || stripeId(subscription.customer) !== customer || !isBillingCurrency(currency)) {
      return { error: "active_subscription_required" };
    }
    const promo = await findPromotionCode(stripe, code, customer);
    const discounts = subscription.discounts ?? [];
    if (promo && discounts.some((discount) => typeof discount !== "string" && stripeId(discount.promotion_code) === promo.id)) {
      return { status: "applied" };
    }
    const couponId = stripeId(promo?.promotion.coupon);
    const coupon = couponId ? await stripe.coupons.retrieve(couponId, { expand: ["applies_to", "currency_options"] }, stripeRequest) : null;
    if (!promo || !coupon || !redeemable(promo, coupon)) return { error: "invalid_promo_code" };
    if (discounts.length) return { error: "discount_active" };
    // A pending plan change or cancellation already decides the next invoices, and schedule phases drop subscription discounts.
    if (subscription.schedule || subscription.cancel_at || subscription.cancel_at_period_end || subscription.pending_update
      || !await eligible(promo, coupon, subscription, currency)) return { error: "promo_code_not_eligible" };
    try {
      await stripe.subscriptions.update(subscription.id, { discounts: [{ promotion_code: promo.id }] }, stripeRequest);
    } catch (error) {
      if (!(error instanceof Stripe.errors.StripeInvalidRequestError)) throw error;
      console.warn("[billing] Stripe declined a promotion code", organizationId, error.code);
      return { error: "promo_code_not_eligible" };
    }
    return { status: "applied" };
  }, teamBillingTransaction);
}
