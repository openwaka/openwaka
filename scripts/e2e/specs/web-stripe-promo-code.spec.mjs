import { test } from "../harness.mjs";

test("billing: promo codes at Checkout and on the plan card of a card team", async (t) => {
  const admin = await t.user("Pia Promo");
  const team = await t.team(admin, "Promo code team");
  const member = await t.member(admin, team, "Max Promo");
  const stripe = t.stack.stripe;
  const api = `/api/orgs/${team.id}/billing`;
  const redeem = (user, code) => t.request(api + "/promo-code", { method: "POST", body: { code }, cookie: user.cookie });
  const setLocale = (user, locale) => t.query(`UPDATE "user" SET locale = $2 WHERE id = $1`, [user.userId, locale]);

  // The fake Checkout refuses a session without Stripe's promo code field.
  const start = await t.api(admin, "/api/auth/subscription/upgrade", {
    method: "POST", body: { customerType: "organization", referenceId: team.id, plan: "basic", disableRedirect: true },
  });
  const checkout = stripe.completeCheckout(start.url);
  await checkout.publishSubscription();
  await checkout.publishInvoice();

  const page = await t.page(admin, { viewport: { width: 1440, height: 900 } });
  const plan = page.getByRole("region", { name: "Plan", exact: true });
  await page.goto("/billing");
  await plan.getByText("$20 a month", { exact: true }).waitFor();
  await t.screenshot(page, "Add promo code", { caption: "An admin of a paying team sees Add promo code on the plan card." });
  await plan.getByRole("button", { name: "Add promo code" }).click();
  const field = plan.getByRole("textbox", { name: "Promo code" });
  const apply = plan.getByRole("button", { name: "Apply", exact: true });
  await field.fill("NOPE");
  await apply.click();
  await plan.getByRole("alert").filter({ hasText: "This promo code is not valid." }).waitFor();
  await field.fill("WELCOME");
  await apply.click();
  await plan.getByRole("alert").filter({ hasText: "This promo code does not apply to this plan." }).waitFor();
  await t.screenshot(page, "Promo code refused", { caption: "A first-purchase code is refused on a team that already pays. The field stays open with the reason." });
  t.assert.deepEqual(checkout.subscription.discounts, []);

  await field.fill("spring20");
  await apply.click();
  await page.getByText("Promo code applied").waitFor();
  await plan.getByText(/^Promo code SPRING20 · 20% off · until .+$/).waitFor();
  t.assert.equal(await plan.getByRole("button", { name: "Add promo code" }).count(), 0);
  await t.screenshot(page, "Promo code applied", { caption: "After a valid code, the plan card shows the code, 20% off and the date the discount ends. The field is gone." });
  const [discount] = checkout.subscription.discounts;
  t.assert.equal(discount.promotion_code, "promo_spring");
  const report = (await t.api(admin, api)).stripe;
  t.assert.deepEqual(report.discount, { code: "SPRING20", percentOff: 20, amountOff: null, end: new Date(discount.end * 1_000).toISOString(), once: false });
  t.assert.equal((await redeem(admin, "spring20")).status, 200);
  const second = await redeem(admin, "WELCOME");
  t.assert.deepEqual([second.status, second.json], [409, { error: "discount_active" }]);
  t.assert.deepEqual(checkout.subscription.discounts, [discount]);

  const forbidden = await redeem(member, "SPRING20");
  t.assert.equal(forbidden.status, 403);
  t.assert.equal(forbidden.json.error, "forbidden_role");
  const memberPage = await t.page(member, { viewport: { width: 1440, height: 900 } });
  await memberPage.goto("/billing");
  await memberPage.getByText("$20 a month", { exact: true }).waitFor();
  t.assert.equal(await memberPage.getByRole("button", { name: "Add promo code" }).count(), 0);

  await setLocale(admin, "zh");
  const mobile = await t.page(admin, { locale: "zh", viewport: { width: 390, height: 844 } });
  await mobile.goto("/billing");
  await mobile.getByRole("region", { name: "套餐", exact: true }).getByText(/^优惠码 SPRING20 · 减 20% · 有效期至 .+$/).waitFor();
  t.assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
  await t.screenshot(mobile, "Phone-width discount in Chinese", { caption: "The same discount on a phone, in Chinese." });
  await setLocale(admin, "en");
  t.assert.deepEqual(page.errors, []);
  t.assert.deepEqual(memberPage.errors, []);
  t.assert.deepEqual(mobile.errors, []);
}, { billing: true, stripe: true, timeout: 150_000 });
