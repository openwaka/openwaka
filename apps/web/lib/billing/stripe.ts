import { db as database, type Database, type Where } from "@waka/db";

import { decimalRatio, MICROS_PER_CENT, MICROS_PER_USD, positiveDecimal, roundRatio } from "@waka/db/credits";
import Stripe from "stripe";

const PLAN_PREFIX = "waka_plan_";
const PACK_PREFIX = "waka_topup_";
const CATALOG_CACHE_MS = 5 * 60_000;
export const stripeRequest = { timeout: 5_000, maxNetworkRetries: 0 };

export function stripeId(value: string | { id: string } | null | undefined) {
  return typeof value === "string" ? value : value?.id;
}

export type BillingCurrency = "usd" | "brl";

export function isBillingCurrency(value: string): value is BillingCurrency {
  return value === "usd" || value === "brl";
}

export function requestCurrency(headers?: Headers): BillingCurrency {
  return headers?.get("x-vercel-ip-country")?.toUpperCase() === "BR" ? "brl" : "usd";
}

export function priceAmount(price: Stripe.Price, currency: BillingCurrency): number | null {
  const primary = price.currency === currency ? price.unit_amount : null;
  return primary ?? price.currency_options?.[currency]?.unit_amount ?? null;
}

export function planValueMicros(price: Stripe.Price): bigint | null {
  const value = price.metadata?.waka_value_usd;
  if (value === undefined) {
    const usd = priceAmount(price, "usd");
    return price.type === "recurring" && usd != null && usd > 0 ? BigInt(usd) * MICROS_PER_CENT : null;
  }
  try {
    const { numerator, denominator } = decimalRatio(positiveDecimal(value, "waka_value_usd"));
    const micros = roundRatio(numerator * MICROS_PER_USD, denominator);
    return micros > BigInt(0) && micros <= BigInt("9223372036854775807") ? micros : null;
  } catch {
    return null;
  }
}

function catalogPrices(prices: readonly Stripe.Price[], currency: BillingCurrency, type: "recurring" | "one_time", prefix: string) {
  return prices.flatMap((price) => {
    const name = price.lookup_key?.startsWith(prefix) ? price.lookup_key.slice(prefix.length) : "";
    const priceCents = priceAmount(price, currency);
    if (!name || !price.active || price.type !== type
      || price.billing_scheme === "tiered" || !priceCents || priceCents < 0) return [];
    if (type === "recurring" && (price.recurring?.interval !== "month" || price.recurring.interval_count !== 1
      || price.recurring.usage_type === "metered")) return [];
    const valueMicros = planValueMicros(price);
    return valueMicros === null ? [] : [{ name, priceId: price.id, priceCents, valueMicros }];
  }).sort((a, b) => a.priceCents - b.priceCents || a.name.localeCompare(b.name));
}

export function plansFromPrices(prices: readonly Stripe.Price[], currency: BillingCurrency) {
  return catalogPrices(prices, currency, "recurring", PLAN_PREFIX).map(({ valueMicros, ...plan }) => ({
    ...plan, valueMicros: valueMicros.toString(), prorationBehavior: "always_invoice" as const,
  }));
}

export function packsFromPrices(prices: readonly Stripe.Price[], currency: BillingCurrency) {
  const catalog = catalogPrices(prices, currency, "one_time", PACK_PREFIX);
  // Amount is the saved selection, so each value identifies a single pack.
  const seen = new Set<bigint>();
  return catalog.flatMap(({ name, priceId, priceCents, valueMicros }) => {
    if (seen.has(valueMicros)) return [];
    seen.add(valueMicros);
    return [{ name, priceId, priceCents, amountMicros: valueMicros.toString() }];
  });
}

export type TopUpPack = ReturnType<typeof packsFromPrices>[number];

function stripeConnection() {
  const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!secretKey || !webhookSecret) return null;

  const apiUrl = process.env.STRIPE_API_URL;
  let options: Stripe.StripeConfig = {};
  if (apiUrl) {
    const url = new URL(apiUrl);
    const protocol = url.protocol.slice(0, -1);
    if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || (protocol !== "http" && protocol !== "https")) {
      throw new Error("STRIPE_API_URL must be a local HTTP origin");
    }
    options = { host: url.hostname, port: url.port || undefined, protocol };
  }
  return { stripe: new Stripe(secretKey, options), webhookSecret };
}

let connection: ReturnType<typeof stripeConnection> | undefined;
const catalogCache = new Map<string, { expires: number; promise: Promise<Stripe.Price[]> }>();

export function getStripeConnection() {
  if (connection === undefined) connection = stripeConnection();
  return connection;
}

export const currentSubscriptionWhere = {
  stripeSubscriptionId: { isNotNull: true },
  status: { notIn: ["canceled", "incomplete", "incomplete_expired"] },
} satisfies Where<"subscription">;

export function findCurrentSubscription(referenceId: string, db: Database = database) {
  return db.query.subscription
    .findFirst({
      where: { referenceId, ...currentSubscriptionWhere },
      orderBy: { createdAt: "desc" },
    })
    .then((row) => row ?? null);
}

export function resetStripeForTests() {
  connection = undefined;
  catalogCache.clear();
}

async function catalog(type: "recurring" | "one_time", refresh = false) {
  const connection = getStripeConnection();
  if (!connection) return [];
  const cached = catalogCache.get(type);
  if (!refresh && cached && cached.expires > Date.now()) return cached.promise;
  const promise = (async () => {
    const prices: Stripe.Price[] = [];
    for await (const price of connection.stripe.prices.list({ active: true, type, limit: 100, expand: ["data.currency_options"] }, stripeRequest)) prices.push(price);
    return prices;
  })();
  catalogCache.set(type, { expires: Date.now() + CATALOG_CACHE_MS, promise });
  try {
    return await promise;
  } catch (error) {
    if (catalogCache.get(type)?.promise === promise) catalogCache.delete(type);
    throw error;
  }
}

export async function getStripePlans(currency: BillingCurrency) {
  return plansFromPrices(await catalog("recurring"), currency);
}

/** Better Auth maps one price ID per plan for every subscription and webhook. */
export async function getStripePluginPlans() {
  const prices = await catalog("recurring");
  const plans = [...plansFromPrices(prices, "usd"), ...plansFromPrices(prices, "brl")];
  return [...new Map(plans.map(({ name, priceId, prorationBehavior }) =>
    [priceId, { name, priceId, prorationBehavior }],
  )).values()];
}

export async function getStripePacks(currency: BillingCurrency, refresh = false) {
  return packsFromPrices(await catalog("one_time", refresh), currency);
}

/** Automatic top-up offers every pack but the largest; one-time purchases offer them all. */
export async function getAutoTopUpPacks(currency: BillingCurrency) {
  return (await getStripePacks(currency)).slice(0, -1);
}

/** The subscription's default payment method, with the card's brand and last digits for display. */
export async function subscriptionPaymentDetails(stripe: Stripe, sub: Stripe.Subscription) {
  const method = typeof sub.default_payment_method === "string"
    ? await stripe.paymentMethods.retrieve(sub.default_payment_method, {}, stripeRequest)
    : sub.default_payment_method;
  if (method?.type === "card") {
    const card = method.card?.last4 ? { brand: method.card.brand, last4: method.card.last4 } : null;
    return { type: "card" as const, card };
  }
  return { type: sub.currency === "brl" && method?.type === "pix" ? "pix" as const : null, card: null };
}

export function pixInvoiceSettings(): Stripe.InvoiceCreateParams.PaymentSettings {
  return { payment_method_types: ["pix"], payment_method_options: { pix: { amount_includes_iof: "always" } } };
}

const adminSource = "openwaka_admin_subscription";
const couponDetails = ["promotion.coupon.applies_to", "promotion.coupon.currency_options"];
export type PromotionInput = { offer: string } | { code: string };

async function findPromotion(stripe: Stripe, customer: string | null, input: PromotionInput) {
  const matches = (promo: Stripe.PromotionCode) => !promo.customer_account && (!promo.customer || stripeId(promo.customer) === customer);
  if ("offer" in input) {
    if (!/^promo_[a-zA-Z0-9_]{1,120}$/.test(input.offer)) return;
    try {
      const promo = await stripe.promotionCodes.retrieve(input.offer, { expand: couponDetails }, stripeRequest);
      if (promo.metadata?.source === adminSource && matches(promo)) return promo;
    } catch (error) {
      if (!(error instanceof Stripe.errors.StripeInvalidRequestError && error.code === "resource_missing")) throw error;
    }
    return;
  }
  const code = input.code.trim().toUpperCase();
  if (!/^[A-Z0-9-]{1,500}$/.test(code)) return;
  for await (const promo of stripe.promotionCodes.list({
    code, active: true, limit: 100, expand: couponDetails.map(field => `data.${field}`),
  }, stripeRequest)) {
    if (matches(promo)) return promo;
  }
}

async function checkPromotion(stripe: Stripe, customer: string | null, input: PromotionInput) {
  const promo = await findPromotion(stripe, customer, input);
  if (!promo) return "invalid";
  const coupon = promo.promotion.coupon;
  if (!coupon || typeof coupon === "string") return "unavailable";
  const now = Date.now() / 1000;
  if ((promo.expires_at && promo.expires_at <= now) || (coupon.redeem_by && coupon.redeem_by <= now)) return "expired";
  if (!promo.active || !coupon.valid || (promo.max_redemptions && promo.times_redeemed >= promo.max_redemptions)
    || (coupon.max_redemptions && coupon.times_redeemed >= coupon.max_redemptions)) return "invalid";
  if (customer && promo.metadata?.source === adminSource && promo.metadata.once_per_customer === "true") {
    for await (const session of stripe.checkout.sessions.list({ customer, status: "complete", limit: 100 }, stripeRequest)) {
      if (session.discounts?.some((discount) => stripeId(discount.promotion_code) === promo.id)) return "used";
      if (!session.discounts?.length && session.total_details?.amount_discount) {
        const full = await stripe.checkout.sessions.retrieve(session.id, { expand: ["total_details.breakdown"] }, stripeRequest);
        const applied = full.total_details?.breakdown?.discounts;
        if (!applied?.length) return "unavailable";
        if (applied.some(({ discount }) => stripeId(discount.promotion_code) === promo.id)) return "used";
      }
    }
  }
  return { promo, coupon };
}

/** Quote the whole monthly catalog in one read. A preview never opens, expires or reserves a Checkout. */
export async function quotePromotion(stripe: Stripe, customer: string | null, input: PromotionInput, currency: BillingCurrency) {
  const checked = await checkPromotion(stripe, customer, input);
  if (typeof checked === "string") return checked;
  const { promo, coupon } = checked;
  const amount = coupon.currency === currency ? coupon.amount_off : coupon.currency_options?.[currency]?.amount_off;
  if (coupon.percent_off == null && !amount) return "currency";
  const minimum = promo.restrictions.minimum_amount_currency === currency ? promo.restrictions.minimum_amount
    : promo.restrictions.currency_options?.[currency]?.minimum_amount;
  if (promo.restrictions.minimum_amount && minimum == null) return "currency";
  const prices = await catalog("recurring");
  const plans = plansFromPrices(prices, currency).flatMap(({ name, priceId, priceCents }) => {
    const product = stripeId(prices.find(price => price.id === priceId)?.product);
    if (coupon.applies_to && (!product || !coupon.applies_to.products.includes(product))) return [];
    if (minimum && priceCents < minimum) return [];
    const discount = coupon.percent_off != null ? Math.round(priceCents * coupon.percent_off / 100) : amount!;
    return discount > 0 ? [{ name, priceCents, firstCents: Math.max(0, priceCents - discount) }] : [];
  });
  if (!plans.length) return "ineligible";
  return { id: promo.id, code: promo.code, currency, plans, once: coupon.duration === "once", shareable: promo.metadata?.source === adminSource };
}

export type PromotionQuote = Exclude<Awaited<ReturnType<typeof quotePromotion>>, string>;

/** Called under the team billing lock, after older Checkout links have been expired. */
export async function checkoutPromotion(stripe: Stripe, customer: string, code: string,
  expected?: { plan: string; currency: BillingCurrency; id: string; firstCents: number; priceCents: number }) {
  if (!code) {
    // Stripe's input has no per-customer validation hook. Only offer it before the first completion.
    for await (const session of stripe.checkout.sessions.list({ customer, status: "complete", limit: 1 }, stripeRequest)) {
      if (session) return {};
    }
    return { allow_promotion_codes: true };
  }
  if (expected) {
    const quote = await quotePromotion(stripe, customer, { code }, expected.currency);
    if (typeof quote === "string") return quote;
    const plan = quote.plans.find(item => item.name === expected.plan);
    if (quote.id !== expected.id || plan?.priceCents !== expected.priceCents || plan.firstCents !== expected.firstCents) return "invalid";
    return { discounts: [{ promotion_code: quote.id }] };
  }
  const checked = await checkPromotion(stripe, customer, { code });
  return typeof checked === "string" ? checked : { discounts: [{ promotion_code: checked.promo.id }] };
}

export async function stripeCheckoutParams(
  currency: BillingCurrency, plans?: Awaited<ReturnType<typeof getStripePlans>>,
): Promise<Partial<Stripe.Checkout.SessionCreateParams>> {
  // Waka sets the payment methods and Pix options itself, so Managed Payments stays off even where it is on by default.
  const checkout = { managed_payments: { enabled: false }, adaptive_pricing: { enabled: false }, currency };
  if (currency === "usd") return { ...checkout, allowed_payment_method_types: ["card"] };
  const amount = (plans ?? await getStripePlans(currency)).at(-1)?.priceCents;
  if (!amount) throw new Error("No BRL subscription plans configured");
  return {
    ...checkout, allowed_payment_method_types: ["pix", "card"],
    // A paid Pix upgrade changes the price without proration; classic billing credits that price on the next change.
    subscription_data: { billing_mode: { type: "classic" } },
    payment_method_options: { pix: {
      mandate_options: { amount, payment_schedule: "monthly", amount_includes_iof: "always" },
    } },
  };
}
