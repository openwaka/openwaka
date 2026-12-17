import { readFile } from "node:fs/promises";
import { test } from "../harness.mjs";

test("web: partner estimates use real Team tiers and distinguish the payout threshold from accrued commission", async (t) => {
  const page = await t.page(null, { locale: "en", viewport: { width: 1440, height: 900 } });
  await page.goto("/experts");
  const result = page.locator("#commission-estimate");
  await result.waitFor({ timeout: 60_000 });
  t.assert.equal(await page.locator('meta[name="robots"][content*="noindex"]').count(), 0);
  t.assert.equal(await result.locator("output").innerText(), "$180");
  t.assert.match(await result.innerText(), /Month 4/);
  t.assert.match(await page.locator("#partner-example").innerText(), /\$75.*\$180/);
  await page.getByRole("link", { name: "Estimate commission" }).click();
  await page.locator("#partner-months").press("Home");
  t.assert.equal(await result.locator("output").innerText(), "$15");
  t.assert.match(await result.innerText(), /rolls over/);
  await page.locator("#partner-clients").fill("-1");
  await page.locator("#clients-error").waitFor();
  t.assert.equal(await result.locator("output").innerText(), "—");
  await page.locator("#partner-clients").fill("2");
  await page.locator("#partner-plan").selectOption("80k");
  await page.locator("#partner-topups").fill("25");
  t.assert.equal(await result.locator("output").innerText(), "$50");
  t.assert.match(await result.innerText(), /Month 1/);
  await page.locator("#partner-topups").fill("0");
  t.assert.equal(await result.locator("output").innerText(), "$40");
  await page.locator("#partner-topups").fill("75");
  t.assert.equal(await result.locator("output").innerText(), "$70", "a $25 pack and a $50 automatic top-up both count");
  for (const invalid of ["", "-25", "26"]) {
    await page.locator("#partner-topups").fill(invalid);
    await page.locator("#topups-error").waitFor();
    t.assert.equal(await result.locator("output").innerText(), "—");
  }
  await page.getByRole("button", { name: "Reset example" }).click();
  t.assert.equal(await result.locator("output").innerText(), "$180");
  t.assert.match(await result.innerText(), /\$75 × 20% × 12/);
  await t.screenshot(page, "partner-estimate", { caption: "Accrued commissions reach $50 in month four. Each commission has a 30-day hold.", fullPage: false });
  // Capture the hero after exercising the controls. Playwright temporarily changes input styles during screenshots.
  await page.evaluate(() => window.scrollTo(0, 0));
  await t.screenshot(page, "partner-page", { caption: "Partner program and the default commission example.", fullPage: false });
  const faq = page.locator("#faq");
  await faq.locator("summary").nth(1).click();
  t.assert.match(await faq.locator("details[open]").innerText(), /confirmation.*60 days/);
  await faq.locator("summary").nth(3).click();
  t.assert.match(await faq.locator("details[open]").innerText(), /full 12 months.*20%.*after June 30/);
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

test("web: the top-level partner link follows Pricing and keeps the active language", async (t) => {
  const page = await t.page(null, { locale: "en", viewport: { width: 1024, height: 800 } });
  for (const [prefix, label] of [
    ["", "Partner program"],
    ["/zh", "合作伙伴计划"],
    ["/pt-br", "Programa de parceiros"],
    ["/de", "Partnerprogramm"],
  ]) {
    await page.goto(prefix + "/pricing");
    const link = page.locator(`header nav > a[href="${prefix}/pricing"] + a[href="${prefix}/experts"]`);
    t.assert.equal(await link.innerText(), label);
    await link.click();
    await page.waitForURL("**" + prefix + "/experts");
    await page.locator("#commission-estimate").waitFor();
    t.assert.equal(await link.getAttribute("aria-current"), "page");
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const fits = await page.locator("header > div").evaluate((row) => {
      const [logo, nav, actions] = [...row.children].map((el) => el.getBoundingClientRect());
      return logo.left >= 0 && logo.right <= nav.left && nav.right <= actions.left && actions.right <= document.documentElement.clientWidth;
    });
    t.assert.ok(fits, `${label} fits between the logo and actions at 1024px`);
    if (prefix === "/zh") {
      await t.screenshot(page, "partner-navigation", { caption: "The active partner link follows Pricing in the localized header.", fullPage: false });
    }
  }
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

test("web: all application links lead to the OpenWaka channel in all four languages", async (t) => {
  const page = await t.page(null, { locale: "zh", viewport: { width: 390, height: 844 } });
  await page.goto("/zh");
  await page.locator('header button[aria-haspopup="dialog"]').click({ timeout: 60_000 });
  const drawer = page.getByRole("dialog");
  const partnerLink = drawer.getByRole("link", { name: "合作伙伴计划" });
  await partnerLink.waitFor();
  t.assert.equal(await partnerLink.evaluate((el) => el.previousElementSibling?.getAttribute("href")), "/zh/pricing");
  await partnerLink.click();
  await page.waitForURL("**/zh/experts");
  const channel = "https://partners.dub.co/openwaka/channel";
  // Exercise navigation without sending a request to the live partner program.
  await page.route(channel, route => route.fulfill({ contentType: "text/plain", body: "Dub" }));
  for (const prefix of ["/zh", "", "/pt-br", "/de"]) {
    if (prefix !== "/zh") await page.goto(prefix + "/experts");
    await page.locator("#commission-estimate").waitFor();
    const hero = page.locator('section[aria-labelledby="partner-title"]');
    const referrals = page.locator('section[aria-labelledby="referrals-title"]');
    t.assert.equal(await hero.locator("a[href^=https]").getAttribute("href"), channel);
    t.assert.equal(await referrals.locator("h3 a").getAttribute("href"), channel);
    t.assert.equal(await page.locator('section[aria-labelledby="partner-close"] a').getAttribute("href"), channel);
    t.assert.equal(await hero.locator("img").getAttribute("src"), "/editorial/experts.webp");
    t.assert.equal(await referrals.locator("img").getAttribute("src"), "/editorial/partner-kit.webp");
    const example = await page.locator("#partner-example").innerText();
    t.assert.ok(example.includes(await page.locator("#commission-estimate output").innerText()));
    t.assert.deepEqual(await page.locator('section[aria-labelledby="demos-title"] a').evaluateAll(links => links.map(a => a.getAttribute("href"))), [
      (prefix || "/") + "#demo-slack", prefix + "/solutions/b2b-lead-finder",
    ]);
    if (prefix === "/zh") {
      await t.screenshot(page, "partner-mobile", { caption: "The mobile application link opens the OpenWaka program on Dub.", fullPage: false });
    }
    t.assert.equal(await page.locator("footer a[href$='/experts']").first().getAttribute("href"), prefix + "/experts");
    t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), prefix);
  }
  await page.locator('section[aria-labelledby="partner-close"] a').click();
  await page.waitForURL(channel);
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

test("web: email referrals use a local blank template and confirmed pilot terms in all four languages", async (t) => {
  const page = await t.page(null, { locale: "zh", viewport: { width: 390, height: 844 } });
  for (const [prefix, company, email, contact, continuation] of [
    ["/zh", "[公司名称]", "[注册邮箱]", "[联系人姓名]", /完整计佣 12 个月/],
    ["/pt-br", "[Nome da empresa]", "[Endereço de e-mail]", "[Nome da pessoa]", /12 meses completos/],
    ["/de", "[Firmenname]", "[E-Mail-Adresse]", "[Name]", /vollen 12 Monate/],
    ["", "[Company name]", "[Email address]", "[Contact name]", /full 12 months/],
  ]) {
    await page.goto(prefix + "/experts");
    const template = page.locator("#referral-template");
    await template.locator("summary").press("Enter", { timeout: 60_000 });
    await template.locator("a[download]").waitFor();
    t.assert.equal(await template.locator("a[href^='mailto:'], a[href*='partners.dub.co']").count(), 0);
    t.assert.equal(await template.locator("input,textarea").count(), 0);
    t.assert.ok(await template.evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth));
    if (prefix === "/zh") {
      await template.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await t.screenshot(page, "partner-template", { caption: "A blank referral template, separate from the partner application.", fullPage: false });
    }
    const download = page.waitForEvent("download");
    await template.locator("a[download]").click();
    const file = await download;
    t.assert.equal(file.suggestedFilename(), "waka-referral.txt");
    const contents = await readFile(await file.path(), "utf8");
    for (const field of [company, email, contact]) t.assert.ok(contents.includes(field), prefix + field);
    const faq = JSON.parse(await page.locator("main script[type='application/ld+json']").textContent());
    const answer = faq.mainEntity[3].acceptedAnswer.text;
    t.assert.match(answer, continuation);
    t.assert.equal(await page.locator("#faq details").nth(3).locator("p").textContent(), answer);

    const payout = faq.mainEntity[4].acceptedAnswer.text;
    t.assert.equal(await page.locator("#faq details").nth(4).locator("p").textContent(), payout);
    const step = await page.locator('section[aria-labelledby="referrals-title"] li').nth(2).innerText();
    const estimate = await page.locator("#commission").innerText();
    for (const text of [estimate, step, payout]) {
      t.assert.match(text, /30-day|30 天|30 dias|30 Tagen/, prefix);
      t.assert.doesNotMatch(text, /15 days|15 天|15 dias|15 Tagen/, prefix);
    }
    for (const text of [step, payout]) {
      t.assert.match(text, /15th of each month|每月 15 日|dia 15 de cada mês|15\. jedes Monats/, prefix);
      t.assert.match(text, /\$50|US\$ 50|50 USD/, prefix);
    }
  }
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

test("web: disabling hosted intake hides the partner page and its links", async (t) => {
  const web = await t.stack.startWeb("web-experts", { WAKA_PARTNER_APPLICATION_URL: "" });
  try {
    const page = await t.page(null, { locale: "zh", viewport: { width: 390, height: 844 } });
    t.assert.equal((await page.goto(web.url + "/zh/experts")).status(), 404);
    // Referral attribution belongs to the hosted program and turns off with it.
    await page.goto(web.url + "/zh?dub_id=hiddenClick");
    await page.locator("footer").waitFor({ timeout: 60_000 });
    t.assert.equal(await page.locator("a[href$='/experts']").count(), 0);
    t.assert.equal(await page.locator('script[data-sdkn="@dub/analytics"]').count(), 0);
  } finally {
    await web.stop();
  }
}, { timeout: 120_000 });

test("web: Dub referral follows the creator from signup to Checkout after an admin handover", async (t) => {
  const page = await t.page(null, { locale: "en" });
  // Replace only the external browser script. The React wrapper, auth plugin and Node SDK run as shipped.
  await page.route("https://www.dubcdn.com/analytics/script.js", (route) => route.fulfill({
    contentType: "application/javascript",
    body: `const id = new URLSearchParams(location.search).get("dub_id");
      document.cookie = "dub_id=" + id + "; Path=/; SameSite=Lax";`,
  }));
  await page.goto("/zh/experts?dub_id=firstClick");
  await page.waitForFunction(() => document.cookie.includes("dub_id=firstClick"));
  // The product Docs are a separate root layout and record clicks too.
  await page.goto("/docs?dub_id=docsClick");
  await page.waitForFunction(() => document.cookie.includes("dub_id=docsClick"));
  await page.goto("/pricing?dub_id=lastClick");
  await page.waitForFunction(() => document.cookie.includes("dub_id=lastClick"));
  t.assert.equal(await page.locator('script[data-sdkn="@dub/analytics"]').count(), 1);
  t.assert.ok(!(await page.content()).includes("dub_test_local"));
  const email = await t.signInInBrowser(page);
  const [creator] = await t.query('SELECT u.id, m."organizationId" FROM member m JOIN "user" u ON u.id = m."userId" WHERE u.email = $1', [email]);
  // Sign-up stores the click on a deferred Dub customer; the first team turns it into the lead.
  await t.waitFor(() => t.dub.leads.filter((lead) => lead.customerExternalId === creator.id).length === 2);
  const leads = t.dub.leads.filter((lead) => lead.customerExternalId === creator.id);
  t.assert.deepEqual(leads.map(({ clickId, eventName, mode }) => ({ clickId, eventName, deferred: mode === "deferred" })), [
    { clickId: "lastClick", eventName: "Sign Up", deferred: true },
    { clickId: "", eventName: "Sign Up", deferred: false },
  ]);
  t.assert.ok(!JSON.stringify(leads).includes(email));
  t.assert.ok(!(await page.context().cookies()).some((cookie) => ["dub_id", "waka_dub_signup"].includes(cookie.name)));

  // The paying admin is distinct from the referred customer and cannot override that identity.
  const owner = await t.signIn(email);
  const organizationId = creator.organizationId;
  const payer = await t.member(owner, { id: organizationId }, "New admin", { role: "admin" });
  await t.api(owner, "/api/auth/organization/leave", { method: "POST", body: { organizationId } });
  const { url } = await t.api(payer, "/api/auth/subscription/upgrade", {
    method: "POST",
    body: {
      customerType: "organization", referenceId: organizationId, plan: "basic", disableRedirect: true,
      metadata: { dubCustomerExternalId: "forged" },
    },
  });
  const { checkout, subscription } = t.stack.stripe.completeCheckout(url);
  t.assert.equal(checkout.metadata.userId, payer.userId);
  t.assert.equal(checkout.metadata.dubCustomerExternalId, creator.id);
  t.assert.equal(subscription.metadata.dubCustomerExternalId, undefined);
}, { billing: true, stripe: true, timeout: 120_000 });
