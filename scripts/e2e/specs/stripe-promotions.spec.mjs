import { test } from "../harness.mjs";

test("billing: a shared code works for two teams but not twice for either team", async (t) => {
  const stripe = t.stack.stripe;
  const promo = {
    id: "promo_team", object: "promotion_code", code: "SHARED20", active: true, customer: null,
    metadata: { source: "openwaka_admin_subscription", once_per_customer: "true" },
  };
  stripe.promotionCodes.push(promo);
  const admin = await t.user("Promotion admin");
  for (const hosted of [true, false]) {
    const team = await t.team(admin, hosted ? "Studio" : "Workshop");
    const start = (promotionCode) => t.request("/api/auth/subscription/upgrade", {
      method: "POST", cookie: admin.cookie,
      body: { plan: "basic", referenceId: team.id, customerType: "organization", disableRedirect: true, metadata: { promotionCode } },
    });
    const first = await start(hosted ? undefined : promo.code);
    t.assert.equal(first.status, 200, first.text);
    t.assert.equal(first.json.allow_promotion_codes, hosted);
    if (!hosted) t.assert.equal(first.json.discounts[0].promotion_code, promo.id);
    const checkout = stripe.completeCheckout(first.json.url, { promotionCode: hosted ? promo.id : undefined });
    await checkout.publishSubscription();
    await checkout.publishInvoice();
    checkout.subscription.status = "canceled";
    checkout.subscription.ended_at = Math.floor(Date.now() / 1000);
    await stripe.publishCancellation(checkout.subscription);

    const repeat = await start("shared20");
    t.assert.equal(repeat.status, 409, repeat.text);
    t.assert.equal(repeat.json.code, "PROMOTION_ALREADY_USED");
    const withoutCode = await start();
    t.assert.equal(withoutCode.status, 200, withoutCode.text);
    t.assert.equal(withoutCode.json.allow_promotion_codes, false);
    t.assert.deepEqual(withoutCode.json.discounts, []);
  }
}, { billing: true, stripe: true });
