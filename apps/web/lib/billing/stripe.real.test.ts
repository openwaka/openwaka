import { db, requireRow, tables } from "@waka/db";
import { and, eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { it } from "node:test";
import Stripe from "stripe";

import { checkoutPromotion, packsFromPrices, pixInvoiceSettings, plansFromPrices, stripeCheckoutParams } from "./stripe";
import { grantPaidSubscriptionInvoice } from "./stripe-invoices";
import { chargeTopUp, createPurchaseInvoice, grantPaidTopUpInvoice } from "./top-ups";

const enabled = process.env.WAKA_REAL_STRIPE === "1";
const key = process.env.STRIPE_SECRET_KEY?.trim();
if (enabled && key && !key.startsWith("sk_test_")) throw new Error("The real Stripe test requires a test-mode secret key");

it("grants Stripe test-mode subscription and top-up credits and opens an invoice for authentication", { skip: !enabled || !key }, async () => {
  const stripe = new Stripe(key!);
  const prices: Stripe.Price[] = [];
  for await (const price of stripe.prices.list({ active: true, expand: ["data.currency_options"], type: "recurring", limit: 100 })) prices.push(price);
  const [plan] = plansFromPrices(prices, "usd");
  assert.ok(plan, "Create a test-mode monthly USD price with a waka_plan_* lookup key");
  const available = await stripe.prices.list({ active: true, expand: ["data.currency_options"], type: "one_time", limit: 100 }).autoPagingToArray({ limit: 1000 });
  const [pack] = packsFromPrices(available, "usd");
  assert.ok(pack, "Create a test-mode USD pack with a waka_topup_* lookup key and waka_value_usd");
  const id = randomUUID();
  const customer = await stripe.customers.create({ name: "Setall Stripe integration test", metadata: { wakaTest: id } });
  let subscriptionId: string | undefined;
  try {
    const method = await stripe.paymentMethods.attach("pm_card_visa", { customer: customer.id });
    await db.insert(tables.organization).values({ id, slug: id, name: "Stripe test team", stripeCustomerId: customer.id });
    const subscription = await stripe.subscriptions.create({
      customer: customer.id,
      items: [{ price: plan.priceId }],
      currency: "usd",
      default_payment_method: method.id,
      payment_behavior: "error_if_incomplete",
    });
    subscriptionId = subscription.id;
    const invoiceId = typeof subscription.latest_invoice === "string" ? subscription.latest_invoice : subscription.latest_invoice?.id;
    assert.ok(invoiceId);
    const invoice = await stripe.invoices.retrieve(invoiceId);
    assert.equal(invoice.status, "paid");
    assert.equal(invoice.currency, "usd");
    assert.equal(invoice.subtotal, plan.priceCents);
    await grantPaidSubscriptionInvoice(stripe, invoice);
    const grant = await db.query.creditGrant.findFirst({ where: { stripeInvoiceId: invoice.id } }).then(requireRow);
    assert.equal(grant.organizationId, id);
    assert.equal(grant.source, "subscription");
    assert.equal(grant.amountMicros, BigInt(plan.valueMicros));
    assert.equal(grant.remainingMicros, grant.amountMicros);
    assert.ok(grant.expiresAt && grant.expiresAt.getTime() > subscription.items.data[0].current_period_end * 1_000);

    const topUp = { organizationId: id, subscriptionId: subscription.id, customerId: customer.id, pack, source: "top_up" } as const;
    assert.deepEqual(await chargeTopUp(stripe, topUp), { status: "paid" });
    const purchase = await db.query.creditGrant.findFirst({ where: { organizationId: id, source: "top_up" } }).then(requireRow);
    assert.equal(purchase.amountMicros.toString(), pack.amountMicros);
    assert.equal(purchase.expiresAt, null);
    assert.ok(purchase.stripeInvoiceId);
    await grantPaidTopUpInvoice(await stripe.invoices.retrieve(purchase.stripeInvoiceId));
    assert.equal(await db.$count(tables.creditGrant, and(eq(tables.creditGrant.organizationId, id), eq(tables.creditGrant.source, "top_up"))), 1);

    const authMethod = await stripe.paymentMethods.attach("pm_card_authenticationRequired", { customer: customer.id });
    await stripe.subscriptions.update(subscription.id, { default_payment_method: authMethod.id });
    const requiresAction = await chargeTopUp(stripe, topUp);
    assert.equal(requiresAction.status, "requires_action");
    assert.match(requiresAction.url, /^https:\/\//);
    assert.equal(await db.$count(tables.creditGrant, and(eq(tables.creditGrant.organizationId, id), eq(tables.creditGrant.source, "top_up"))), 1);
  } finally {
    try {
      if (subscriptionId) await stripe.subscriptions.cancel(subscriptionId);
    } finally {
      try {
        await stripe.customers.del(customer.id);
      } finally {
        await db.delete(tables.organization).where(eq(tables.organization.id, id));
        await db.$client.end();
      }
    }
  }
});

it("pre-applies a shared promotion to USD subscription Checkout in Stripe test mode", { skip: !enabled || !key }, async () => {
  const stripe = new Stripe(key!);
  const prices = await stripe.prices.list({ active: true, expand: ["data.currency_options"], type: "recurring", limit: 100 }).autoPagingToArray({ limit: 1000 });
  const [plan] = plansFromPrices(prices, "usd");
  assert.ok(plan, "Create a test-mode monthly USD price with a waka_plan_* lookup key");
  const customer = await stripe.customers.create({ name: "Setall card Checkout integration test" });
  let checkoutId: string | undefined;
  let couponId: string | undefined;
  try {
    const coupon = await stripe.coupons.create({ duration: "once", percent_off: 20, max_redemptions: 100 });
    couponId = coupon.id;
    const code = await stripe.promotionCodes.create({
      promotion: { type: "coupon", coupon: coupon.id }, max_redemptions: 100,
      metadata: { source: "openwaka_admin_subscription", once_per_customer: "true" },
    });
    const promotion = await checkoutPromotion(stripe, customer.id, code.code);
    assert.ok(typeof promotion === "object");
    const checkout = await stripe.checkout.sessions.create({
      ...await stripeCheckoutParams("usd"),
      ...promotion,
      mode: "subscription", customer: customer.id,
      line_items: [{ price: plan.priceId, quantity: 1 }],
      success_url: "https://example.test/checkout",
    });
    checkoutId = checkout.id;
    assert.equal(checkout.currency, "usd");
    assert.ok(!checkout.allow_promotion_codes);
    assert.equal(checkout.discounts?.[0]?.promotion_code, code.id);
    assert.deepEqual(checkout.payment_method_types, ["card"]);
    assert.match(checkout.url ?? "", /^https:\/\//);
  } finally {
    try {
      if (checkoutId) await stripe.checkout.sessions.expire(checkoutId);
    } finally {
      await Promise.all([stripe.customers.del(customer.id), couponId && stripe.coupons.del(couponId)]);
    }
  }
});

it("creates a BRL Checkout subscription mandate and a hosted Pix top-up invoice in Stripe test mode", { skip: !enabled || !key }, async () => {
  const stripe = new Stripe(key!);
  const [recurring, oneTime] = await Promise.all([
    stripe.prices.list({ active: true, expand: ["data.currency_options"], type: "recurring", limit: 100 }).autoPagingToArray({ limit: 1000 }),
    stripe.prices.list({ active: true, expand: ["data.currency_options"], type: "one_time", limit: 100 }).autoPagingToArray({ limit: 1000 }),
  ]);
  const plans = plansFromPrices(recurring, "brl");
  const [plan] = plans;
  const [pack] = packsFromPrices(oneTime, "brl");
  assert.ok(plan && pack, "Configure BRL test-mode plan and pack prices with waka_value_usd");
  // Checkout saves the payer's email on the customer; Stripe needs it for the send_invoice Pix invoices.
  const customer = await stripe.customers.create({ name: "Setall Pix integration test", email: "pix-integration@example.test" });
  let checkoutId: string | undefined;
  let invoiceId: string | undefined;
  try {
    const promotion = await checkoutPromotion(stripe, customer.id, "");
    assert.ok(typeof promotion === "object");
    const checkout = await stripe.checkout.sessions.create({
      ...await stripeCheckoutParams("brl", plans),
      ...promotion,
      mode: "subscription", customer: customer.id,
      line_items: [{ price: plan.priceId, quantity: 1 }],
      success_url: "https://example.test/checkout",
    });
    checkoutId = checkout.id;
    assert.equal(checkout.mode, "subscription");
    assert.equal(checkout.allow_promotion_codes, true);
    assert.equal(checkout.currency, "brl");
    assert.ok(checkout.payment_method_types.includes("pix"));
    assert.match(checkout.url ?? "", /^https:\/\//);

    const invoice = await createPurchaseInvoice(stripe, {
      customer: customer.id, currency: "brl", collection_method: "send_invoice", days_until_due: 7,
      payment_settings: pixInvoiceSettings(), metadata: { waka_kind: "top_up", amountMicros: pack.amountMicros },
    }, { pricing: { price: pack.priceId }, description: "Setall credits" });
    invoiceId = invoice.id;
    assert.equal(invoice.status, "open");
    assert.equal(invoice.currency, "brl");
    assert.equal(invoice.total, pack.priceCents);
    assert.deepEqual(invoice.payment_settings.payment_method_types, ["pix"]);
    assert.equal(invoice.payment_settings.payment_method_options?.pix?.amount_includes_iof, "always");
    assert.match(invoice.hosted_invoice_url ?? "", /^https:\/\//);
    // Stripe's hosted "Simulate scan" flow completes the payment and authorizes the mandate.
  } finally {
    try {
      if (invoiceId) await stripe.invoices.voidInvoice(invoiceId);
      if (checkoutId) await stripe.checkout.sessions.expire(checkoutId);
    } finally {
      await stripe.customers.del(customer.id);
    }
  }
});
