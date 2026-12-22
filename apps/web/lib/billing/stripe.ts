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

/** Called under the team billing lock, after older Checkout links have been expired. */
export async function checkoutPromotion(stripe: Stripe, customer: string, code: string) {
  let promo: Stripe.PromotionCode | undefined;
  if (code) {
    for await (const candidate of stripe.promotionCodes.list({ code, active: true, limit: 100 }, stripeRequest)) {
      if (candidate.customer_account || (candidate.customer && stripeId(candidate.customer) !== customer)) continue;
      promo = candidate;
      break;
    }
    if (!promo) return "invalid";
  }
  if (!promo || (promo.metadata?.source === "openwaka_admin_subscription" && promo.metadata.once_per_customer === "true")) {
    for await (const session of stripe.checkout.sessions.list({ customer, status: "complete", limit: promo ? 100 : 1 }, stripeRequest)) {
      // Stripe's input has no per-customer validation hook. Only offer it before the first completion.
      if (!promo) return {};
      if (session.discounts?.some((discount) => stripeId(discount.promotion_code) === promo.id)) return "used";
      if (!session.discounts?.length && session.total_details?.amount_discount) {
        const full = await stripe.checkout.sessions.retrieve(session.id, { expand: ["total_details.breakdown"] }, stripeRequest);
        const applied = full.total_details?.breakdown?.discounts;
        if (!applied?.length) return "unavailable";
        if (applied.some(({ discount }) => stripeId(discount.promotion_code) === promo.id)) return "used";
      }
    }
  }
  return promo ? { discounts: [{ promotion_code: promo.id }] } : { allow_promotion_codes: true };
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
