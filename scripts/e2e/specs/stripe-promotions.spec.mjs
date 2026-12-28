import { test } from "../harness.mjs";

test("billing: a shared code works for two teams but not twice for either team", async (t) => {
  const stripe = t.stack.stripe;
  const promo = {
    id: "promo_team", object: "promotion_code", code: "SHARED20", active: true, customer: null,
    metadata: { source: "openwaka_admin_subscription", once_per_customer: "true" },
    restrictions: { first_time_transaction: false },
    promotion: { type: "coupon", coupon: { duration: "once", valid: true, percent_off: 20, applies_to: { products: ["prod_plus", "prod_basic"] } } },
  };
  stripe.promotionCodes.push(promo);
  const admin = await t.user("Promotion admin");
  for (const hosted of [true, false]) {
    const team = await t.team(admin, hosted ? "Studio" : "Workshop");
    const preview = (user, body = { offer: promo.id }) => t.request(`/api/orgs/${team.id}/billing/promotion`, {
      method: "POST", cookie: user.cookie, body,
    });
    const member = await t.member(admin, team);
    t.assert.equal((await preview(member)).status, 403);
    t.assert.equal((await preview(admin, { offer: "promo_missing" })).json.error, "invalid");
    const quote = await preview(admin);
    t.assert.equal(quote.status, 200, quote.text);
    t.assert.deepEqual(quote.json.plans, [
      { name: "basic", priceCents: 2000, firstCents: 1600 }, { name: "plus", priceCents: 5000, firstCents: 4000 },
    ]);
    t.assert.deepEqual((await preview(admin, { code: " shared20 " })).json, quote.json);
    const start = (promotionCode) => t.request("/api/auth/subscription/upgrade", {
      method: "POST", cookie: admin.cookie,
      body: { plan: "basic", referenceId: team.id, customerType: "organization", disableRedirect: true, metadata: { promotionCode,
        ...(promotionCode && { promotionQuote: { id: promo.id, currency: "usd", priceCents: 2000, firstCents: 1600 } }),
      } },
    });
    const first = await start(hosted ? undefined : promo.code);
    t.assert.equal(first.status, 200, first.text);
    t.assert.equal((await preview(admin)).status, 200, "the previous Checkout stays payable after a preview");
    t.assert.equal(first.json.allow_promotion_codes, hosted);
    if (!hosted) t.assert.equal(first.json.discounts[0].promotion_code, promo.id);
    const checkout = stripe.completeCheckout(first.json.url, { promotionCode: hosted ? promo.id : undefined });
    await checkout.publishSubscription();
    await checkout.publishInvoice();
    t.assert.equal((await preview(admin)).json.error, "subscribed");
    checkout.subscription.status = "canceled";
    checkout.subscription.ended_at = Math.floor(Date.now() / 1000);
    await stripe.publishCancellation(checkout.subscription);

    t.assert.equal((await preview(admin)).json.error, "used");
    const repeat = await start("shared20");
    t.assert.equal(repeat.status, 409, repeat.text);
    t.assert.equal(repeat.json.code, "PROMOTION_ALREADY_USED");
    const withoutCode = await start();
    t.assert.equal(withoutCode.status, 200, withoutCode.text);
    t.assert.equal(withoutCode.json.allow_promotion_codes, false);
    t.assert.deepEqual(withoutCode.json.discounts, []);
  }
}, { billing: true, stripe: true });
