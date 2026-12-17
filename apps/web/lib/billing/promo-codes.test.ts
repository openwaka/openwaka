import { db, tables } from "@waka/db";
import { inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, it, type TestContext } from "node:test";
import Stripe from "stripe";

import { POST as postPromoCode } from "../../app/api/orgs/[orgId]/billing/promo-code/route";
import { getOrgBilling, type BillingReport } from "../api/billing";
import { setSessionResolverForTests } from "../auth/session-user";
import { getStripeConnection, resetStripeForTests } from "./stripe";

const organizations: string[] = [];
const users: string[] = [];
const baseUrl = "http://localhost:3000";
const now = Math.floor(Date.now() / 1_000);
const discountEnd = now + 90 * 86_400;

type Coupon = Pick<Stripe.Coupon, "id" | "valid" | "percent_off" | "amount_off" | "currency" | "duration"> & Partial<Stripe.Coupon>;
type Promo = Pick<Stripe.PromotionCode, "id" | "code"> & Partial<Stripe.PromotionCode>;

const percentCoupon: Coupon = { id: "coupon_percent", valid: true, percent_off: 20, amount_off: null, currency: null, duration: "repeating" };

before(() => {
  process.env.BETTER_AUTH_SECRET = "local-test-secret-at-least-32-chars";
  process.env.BETTER_AUTH_URL = baseUrl;
  process.env.STRIPE_SECRET_KEY = "sk_test_fixture";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_promo_fixture";
  process.env.STRIPE_API_URL = "http://127.0.0.1:1";
  process.env.WAKA_BILLING = "1";
});

beforeEach(() => resetStripeForTests());

after(async () => {
  setSessionResolverForTests();
  await db.delete(tables.organization).where(inArray(tables.organization.id, organizations));
  await db.delete(tables.user).where(inArray(tables.user.id, users));
  await db.$client.end();
});

async function memberOf(organizationId: string, role: "admin" | "member") {
  const userId = randomUUID();
  users.push(userId);
  await db.insert(tables.user).values({ id: userId, name: role, email: userId + "@example.test" });
  await db.insert(tables.member).values({ id: randomUUID(), organizationId, userId, role });
  return userId;
}

async function team({ subscription = true } = {}) {
  const organizationId = randomUUID();
  const customer = "cus_" + organizationId;
  const subscriptionId = "sub_" + organizationId;
  organizations.push(organizationId);
  await db.insert(tables.organization).values({ id: organizationId, name: "Promo team", slug: organizationId, stripeCustomerId: customer });
  if (subscription) {
    await db.insert(tables.subscription).values({
      id: subscriptionId, stripeCustomerId: customer, stripeSubscriptionId: subscriptionId,
      referenceId: organizationId, plan: "basic", status: "active", periodStart: new Date((now - 86_400) * 1_000),
    });
  }
  const admin = await memberOf(organizationId, "admin");
  setSessionResolverForTests(async () => admin);
  return { organizationId, customer, subscriptionId, admin };
}

function promo(code: string, overrides: Partial<Stripe.PromotionCode> = {}): Promo {
  return {
    id: "promo_" + randomUUID(), code, active: true, customer: null, customer_account: null, expires_at: null,
    max_redemptions: null, times_redeemed: 0, promotion: { type: "coupon", coupon: percentCoupon.id },
    restrictions: { first_time_transaction: false, minimum_amount: null, minimum_amount_currency: null },
    ...overrides,
  };
}

/** Stripe for one team's USD subscription to the basic plan ($20). Discounts are expanded as the request asks. */
function stubStripe(t: TestContext, org: Awaited<ReturnType<typeof team>>, { promos = [], coupons = [percentCoupon], live = {} }: {
  promos?: Promo[]; coupons?: Coupon[]; live?: Record<string, unknown>;
} = {}) {
  const stripe = getStripeConnection()!.stripe;
  const subscription: Record<string, unknown> & { discounts: Record<string, unknown>[] } = {
    id: org.subscriptionId, object: "subscription", status: "active", currency: "usd", customer: org.customer, discounts: [],
    schedule: null, cancel_at: null, cancel_at_period_end: false, pending_update: null,
    default_payment_method: { id: "pm_card", type: "card", card: { brand: "visa", last4: "4242" } },
    items: { data: [{ id: "si_basic", price: { id: "price_basic", product: "prod_basic" }, quantity: 1 }] },
    ...live,
  };
  t.mock.method(stripe.prices, "list", async function* () {
    yield {
      id: "price_basic", active: true, lookup_key: "waka_plan_basic", type: "recurring", currency: "usd", unit_amount: 2_000,
      recurring: { interval: "month", interval_count: 1, usage_type: "licensed" }, metadata: { waka_value_usd: "25" },
    };
  });
  t.mock.method(stripe.invoices, "list", () => Object.assign(Promise.resolve({ data: [], has_more: false }), {
    async *[Symbol.asyncIterator]() {},
  }));
  const retrieve = t.mock.method(stripe.subscriptions, "retrieve", async (id: string, params?: Stripe.SubscriptionRetrieveParams) => {
    assert.equal(id, org.subscriptionId);
    const expand = params?.expand ?? [];
    const full = expand.includes("discounts.promotion_code") && expand.includes("discounts.source.coupon");
    return {
      ...subscription,
      discounts: subscription.discounts.map((discount) => full ? discount : expand.includes("discounts") ? {
        ...discount, promotion_code: (discount.promotion_code as { id: string } | null)?.id ?? null,
        source: { type: "coupon", coupon: (discount.source as { coupon: { id: string } }).coupon.id },
      } : discount.id),
    };
  });
  const lookups = t.mock.method(stripe.promotionCodes, "list", async function* (params: Stripe.PromotionCodeListParams) {
    assert.equal(params.active, true);
    yield* promos.filter((candidate) => candidate.active && candidate.code.toLowerCase() === params.code?.toLowerCase());
  });
  t.mock.method(stripe.coupons, "retrieve", async (id: string, params?: Stripe.CouponRetrieveParams) => {
    assert.deepEqual(params?.expand, ["applies_to", "currency_options"]);
    return coupons.find((coupon) => coupon.id === id);
  });
  const updates = t.mock.method(stripe.subscriptions, "update", async (id: string, params: Stripe.SubscriptionUpdateParams) => {
    const redeemed = promos.find((candidate) => params.discounts && candidate.id === params.discounts[0]?.promotion_code);
    assert.ok(redeemed);
    const coupon = coupons.find((candidate) => candidate.id === (redeemed.promotion as Stripe.PromotionCode.Promotion).coupon);
    subscription.discounts = [{
      id: "di_" + randomUUID(), object: "discount", promotion_code: { id: redeemed.id, code: redeemed.code },
      source: { type: "coupon", coupon }, end: coupon?.duration === "repeating" ? discountEnd : null,
    }];
    return subscription;
  });
  return { retrieve, lookups, updates };
}

function redeem(organizationId: string, code: unknown) {
  return postPromoCode(new Request(baseUrl + "/api/orgs/" + organizationId + "/billing/promo-code", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }),
  }), { params: Promise.resolve({ orgId: organizationId }) });
}

async function readDiscount(organizationId: string) {
  const response = await getOrgBilling(new Request(baseUrl + "/api/orgs/" + organizationId + "/billing"), organizationId);
  assert.equal(response.status, 200);
  return ((await response.json()) as BillingReport).stripe?.discount;
}

it("applies an active promotion code to the team's plan once and shows the discount on Billing", async (t) => {
  const org = await team();
  const save = promo("SAVE20");
  const { retrieve, updates } = stubStripe(t, org, { promos: [save] });
  assert.equal(await readDiscount(org.organizationId), null);

  const first = await redeem(org.organizationId, " save20 ");
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { status: "applied" });
  assert.equal(updates.mock.callCount(), 1);
  assert.deepEqual(updates.mock.calls[0].arguments.slice(0, 2), [org.subscriptionId, { discounts: [{ promotion_code: save.id }] }]);
  // Repeating the code answers as applied without another redemption.
  const again = await redeem(org.organizationId, "SAVE20");
  assert.deepEqual([again.status, await again.json()], [200, { status: "applied" }]);
  assert.equal(updates.mock.callCount(), 1);

  assert.deepEqual(await readDiscount(org.organizationId), {
    code: "SAVE20", percentOff: 20, amountOff: null, end: new Date(discountEnd * 1_000).toISOString(), once: false,
  });
  assert.ok(retrieve.mock.calls.at(-1)?.arguments[1]?.expand?.includes("default_payment_method"));
});

it("shows a fixed discount in the plan's currency and a one-time discount without an end", async (t) => {
  const org = await team();
  const fixed: Coupon = { id: "coupon_fixed", valid: true, percent_off: null, amount_off: 500, currency: "usd", duration: "once" };
  const code = promo("FIVE", { promotion: { type: "coupon", coupon: fixed.id } });
  stubStripe(t, org, { promos: [code], coupons: [fixed] });
  assert.equal((await redeem(org.organizationId, "five")).status, 200);
  assert.deepEqual(await readDiscount(org.organizationId), { code: "FIVE", percentOff: null, amountOff: 500, end: null, once: true });
});

it("lets only the team's admins redeem codes", async (t) => {
  const org = await team();
  const member = await memberOf(org.organizationId, "member");
  setSessionResolverForTests(async () => member);
  const { lookups, updates } = stubStripe(t, org, { promos: [promo("SAVE20")] });
  const response = await redeem(org.organizationId, "SAVE20");
  assert.deepEqual([response.status, await response.json()], [403, { error: "forbidden_role" }]);
  assert.equal(lookups.mock.callCount(), 0);
  assert.equal(updates.mock.callCount(), 0);
});

it("needs an active plan", async (t) => {
  for (const setup of [{ subscription: false, live: {} }, { subscription: true, live: { status: "past_due" } }]) {
    const org = await team(setup);
    const { lookups, updates } = stubStripe(t, org, { promos: [promo("SAVE20")], live: setup.live });
    const response = await redeem(org.organizationId, "SAVE20");
    assert.deepEqual([response.status, await response.json()], [409, { error: "active_subscription_required" }]);
    assert.equal(lookups.mock.callCount(), 0);
    assert.equal(updates.mock.callCount(), 0);
    t.mock.restoreAll();
  }
});

const otherProductCoupon: Coupon = { ...percentCoupon, id: "coupon_pro", applies_to: { products: ["prod_pro"] } };
const basicProductCoupon: Coupon = { ...percentCoupon, id: "coupon_basic", applies_to: { products: ["prod_basic"] } };
const brlCoupon: Coupon = { id: "coupon_brl", valid: true, percent_off: null, amount_off: 1_000, currency: "brl", duration: "forever" };
const brlUsdCoupon: Coupon = { ...brlCoupon, id: "coupon_brl_usd", currency_options: { usd: { amount_off: 200 } } };
const restrictions = (minimum: number, currency: string, options?: Stripe.PromotionCode.Restrictions["currency_options"]) => ({
  first_time_transaction: false, minimum_amount: minimum, minimum_amount_currency: currency, currency_options: options,
});
const couponCode = (coupon: Coupon) => ({ promotion: { type: "coupon" as const, coupon: coupon.id } });

const cases: [string, Partial<Stripe.PromotionCode> | null, number, string | null, Record<string, unknown>?][] = [
  ["an unknown code", null, 400, "invalid_promo_code"],
  ["an inactive code", { active: false }, 400, "invalid_promo_code"],
  ["an expired code", { expires_at: now - 60 }, 400, "invalid_promo_code"],
  ["a used-up code", { max_redemptions: 5, times_redeemed: 5 }, 400, "invalid_promo_code"],
  ["a code whose coupon is no longer valid", couponCode({ ...percentCoupon, id: "coupon_invalid" }), 400, "invalid_promo_code"],
  ["another customer's code", { customer: "cus_other" }, 400, "invalid_promo_code"],
  ["a first-purchase code", { restrictions: { first_time_transaction: true, minimum_amount: null, minimum_amount_currency: null } }, 409, "promo_code_not_eligible"],
  ["a minimum above the plan price", { restrictions: restrictions(5_000, "usd") }, 409, "promo_code_not_eligible"],
  ["a minimum in another currency only", { restrictions: restrictions(1_000, "brl") }, 409, "promo_code_not_eligible"],
  ["a minimum the plan price meets in its currency option", { restrictions: restrictions(10_000, "brl", { usd: { minimum_amount: 2_000 } }) }, 200, null],
  ["a fixed amount in another currency", couponCode(brlCoupon), 409, "promo_code_not_eligible"],
  ["a fixed amount with a currency option for the plan", couponCode(brlUsdCoupon), 200, null],
  ["a coupon for another product", couponCode(otherProductCoupon), 409, "promo_code_not_eligible"],
  ["a coupon for the plan's product", couponCode(basicProductCoupon), 200, null],
  ["a pending plan change", {}, 409, "promo_code_not_eligible", { schedule: "sub_sched_fixture" }],
  ["a pending cancellation", {}, 409, "promo_code_not_eligible", { cancel_at_period_end: true }],
  ["a plan that already has a discount", {}, 409, "discount_active", {
    discounts: [{ id: "di_existing", promotion_code: null, source: { type: "coupon", coupon: percentCoupon } }],
  }],
];

for (const [label, overrides, status, error, live] of cases) {
  it(`answers ${status} for ${label}`, async (t) => {
    const org = await team();
    const coupons = [percentCoupon, { ...percentCoupon, id: "coupon_invalid", valid: false }, otherProductCoupon, basicProductCoupon, brlCoupon, brlUsdCoupon];
    const { updates } = stubStripe(t, org, { promos: overrides ? [promo("SPRING", overrides)] : [], coupons, live });
    const response = await redeem(org.organizationId, "spring");
    assert.deepEqual([response.status, await response.json()], [status, error ? { error } : { status: "applied" }]);
    assert.equal(updates.mock.callCount(), error ? 0 : 1);
  });
}

it("uses the team's own code when other customers have one with the same text", async (t) => {
  const org = await team();
  const mine = promo("THANKS", { customer: org.customer });
  const { updates } = stubStripe(t, org, { promos: [promo("THANKS", { customer: "cus_other" }), promo("THANKS"), mine] });
  assert.equal((await redeem(org.organizationId, "thanks")).status, 200);
  assert.deepEqual(updates.mock.calls[0]?.arguments[1], { discounts: [{ promotion_code: mine.id }] });
});

it("reports a refusal from Stripe as not eligible and a Stripe outage as a failure", async (t) => {
  t.mock.method(console, "warn", () => {});
  t.mock.method(console, "error", () => {});
  for (const [failure, status, error] of [
    [new Stripe.errors.StripeInvalidRequestError({ type: "invalid_request_error", code: "promotion_code_invalid", message: "Refused" }), 409, "promo_code_not_eligible"],
    [new Error("socket hang up"), 502, "promo_code_failed"],
  ] as const) {
    const org = await team();
    const { updates } = stubStripe(t, org, { promos: [promo("SAVE20")] });
    updates.mock.mockImplementation(async () => { throw failure; });
    const response = await redeem(org.organizationId, "SAVE20");
    assert.deepEqual([response.status, await response.json()], [status, { error }]);
  }
});

it("allows ten codes per team an hour and ignores malformed input", async (t) => {
  const org = await team();
  const { lookups } = stubStripe(t, org);
  for (const code of ["", "not a code!", "x".repeat(101), 42]) {
    const response = await redeem(org.organizationId, code);
    assert.deepEqual([response.status, await response.json()], [400, { error: "invalid_promo_code" }]);
  }
  assert.equal(lookups.mock.callCount(), 0);
  const attempts = await Promise.all(Array.from({ length: 11 }, (_, index) => redeem(org.organizationId, "GUESS" + index)));
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [...Array(10).fill(400), 429]);
  assert.equal(lookups.mock.callCount(), 10);

  const other = await team();
  t.mock.restoreAll();
  stubStripe(t, other);
  assert.equal((await redeem(other.organizationId, "GUESS")).status, 400);
});
