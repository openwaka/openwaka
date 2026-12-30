import { test } from "../harness.mjs";
import { runSchedules } from "../top-up.mjs";

test("billing: Pix free state, mandate, prorated upgrade, unpaid renewal, Pix top-ups and the top-up reminder", async (t) => {
  const admin = await t.user("Ada Pix");
  const team = await t.team(admin, "Pix billing team");
  const member = await t.member(admin, team, "Ben Pix");
  const headers = { "x-vercel-ip-country": "BR" };
  const web = await t.stack.startWeb("pix", { WAKA_ONE_TIME_TOP_UPS: "1" });
  const stripe = t.stack.stripe;
  const api = `/api/orgs/${team.id}/billing`;
  const request = async (user, path, body, method = "POST") => {
    const response = await fetch(web.url + path, {
      method: body === undefined ? "GET" : method,
      headers: { ...headers, cookie: user.cookie, origin: web.url, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  };
  const billing = async (user = admin, filter = "") => {
    const { status, data } = await request(user, api + filter);
    t.assert.equal(status, 200, JSON.stringify(data));
    return data;
  };
  const upgrade = (plan) => request(admin, "/api/auth/subscription/upgrade", {
    customerType: "organization", referenceId: team.id, plan, disableRedirect: true,
  });
  const setLocale = (user, locale) => t.query(`UPDATE "user" SET locale = $2 WHERE id = $1`, [user.userId, locale]);
  const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  try {
    const page = await t.page(admin, { headers, viewport: { width: 1440, height: 900 } });
    const plan = page.getByRole("region", { name: "Plan", exact: true });
    const credits = page.getByRole("region", { name: "Credits", exact: true });
    const dialog = page.getByRole("dialog");
    const choose = async (combobox, option) => {
      await combobox.click();
      await page.getByRole("option", { name: option, exact: true }).click();
    };

    // Free, in BRL: plan sizes priced in reais in the Plan card grid and the locked top-up reminder.
    await page.goto(web.url + "/billing");
    const sizeGroup = plan.getByRole("radiogroup", { name: "Team plan size" });
    await sizeGroup.waitFor();
    const freeOptions = sizeGroup.getByRole("radio");
    t.assert.equal(await freeOptions.count(), 4);
    t.assert.deepEqual(await freeOptions.allTextContents(), [
      "R$99/mo10,000 credits", "R$199/mo20,000 credits", "R$399/mo40,000 credits", "R$799/mo80,000 credits",
    ]);
    t.assert.equal(await credits.getByRole("button", { name: /Upgrade to Team/ }).count(), 0);
    await plan.getByRole("button", { name: "Pay R$99.00 with Pix" }).waitFor();
    await page.getByText("Top-up reminders come with Team. On Free, Setall pauses when the free credits run out.").waitFor();
    await plan.getByText("Free gives up to 10,000 credits one time, unlocked as your team sets up Setall. They never expire. Team adds credits every month that roll over for one month, and top-ups.").waitFor();
    await sizeGroup.getByRole("radio", { name: /40,000 credits/ }).click();
    await plan.getByRole("textbox", { name: "Promotion code (optional)" }).waitFor();
    t.assert.equal(await dialog.count(), 0);
    // The mandate Waka creates covers the most expensive plan, so a later upgrade needs no new approval.
    await plan.getByText("Your bank also asks you to approve Pix Automático for up to R$799 a month. Your 5,000 free credits stay. Setall uses them after plan and top-up credits.").waitFor();
    await plan.getByRole("button", { name: "Pay R$399.00 with Pix" }).waitFor();
    await t.screenshot(page, "Start Team with Pix", { caption: "The plan card shows the code field, amount due and Pix mandate before leaving for Stripe." });
    await sizeGroup.getByRole("radio", { name: /80,000 credits/ }).click();
    await plan.getByText("R$799.00", { exact: true }).waitFor();
    await plan.getByRole("button", { name: "Pay R$799.00 with Pix" }).waitFor();
    await sizeGroup.getByRole("radio", { name: /40,000 credits/ }).click();
    await plan.getByRole("button", { name: "Pay R$399.00 with Pix" }).waitFor();
    await setLocale(admin, "zh");
    const mobile = await t.page(admin, { headers, locale: "zh", viewport: { width: 390, height: 844 } });
    await mobile.goto(web.url + "/billing");
    await mobile.getByRole("radiogroup", { name: "Team 套餐规格" }).waitFor();
    await mobile.getByRole("button", { name: "用 Pix 支付 R$99.00" }).waitFor();
    await mobile.getByText("充值提醒随 Team 提供。免费版的积分用完后，Setall 会暂停。").waitFor();
    t.assert.ok(await noSideScroll(mobile));
    // The Slack credit reminder links straight to these sections, which appear only after the balance loads.
    const linked = await t.page(admin, { headers, locale: "zh", viewport: { width: 390, height: 844 } });
    for (const id of ["billing-auto", "billing-credits"]) {
      await linked.goto(`${web.url}/billing?from=${id}#${id}`);
      // The phone layout keeps a 48px bar at the top.
      await linked.waitForFunction((section) => {
        const top = document.getElementById(section)?.getBoundingClientRect().top;
        return top >= 48 && top < innerHeight;
      }, id, { timeout: 10_000 });
    }
    await linked.close();
    await t.screenshot(mobile, "Phone-width free plan in Chinese", { caption: "手机宽度的中文免费版：积分卡、方正套餐档位网格、升级主按钮和锁着的充值提醒。" });
    await setLocale(admin, "en");

    const start = await upgrade("basic");
    t.assert.equal(start.status, 200, JSON.stringify(start.data));
    const periodStart = Math.floor(Date.now() / 1000) - 29 * 86400;
    const checkout = stripe.completeCheckout(start.data.url, { method: "pix", webhookUrl: web.url, periodStart });
    t.assert.deepEqual(checkout.subscription.billing_mode, { type: "classic" });
    await checkout.publishSubscription();
    await checkout.publishInvoice();
    const subscribed = await billing();
    t.assert.equal(subscribed.stripe.paymentMethod, "pix");
    t.assert.equal(subscribed.stripe.card, null);
    t.assert.deepEqual(subscribed.stripe.plans.map(({ priceCents }) => priceCents), [9900, 19900, 39900, 79900]);
    t.assert.deepEqual(subscribed.stripe.topUpPacks.map(({ priceCents }) => priceCents), [9900, 24900, 49900, 99900]);

    // Team paying by Pix.
    await page.reload();
    await plan.getByText("R$99 a month", { exact: true }).waitFor();
    await plan.getByText("10,000 credits each month", { exact: true }).waitFor();
    await plan.getByRole("button", { name: "Change plan", exact: true }).waitFor();
    await plan.getByText(/^Renews .+ · Pix Automático$/).waitFor();
    await plan.getByText(/^Your bank notifies you on .+ and charges R\$99 on .+\. Setall adds the new credits on .+\.$/).waitFor();
    await page.getByRole("switch", { name: "Top-up reminder" }).waitFor();
    await page.getByText("Pix allows one automatic charge a month, and the plan uses it.", { exact: false }).waitFor();
    await t.screenshot(page, "Team paying by Pix", { caption: "Pix 付费的 Team：套餐卡展示月价、每月积分与 Change plan 按钮，并写明 Pix Automático 与续费日；自动充值换成充值提醒。" });
    await setLocale(admin, "zh");
    await mobile.reload();
    await mobile.getByRole("region", { name: "套餐", exact: true }).getByRole("button", { name: "更换套餐", exact: true }).waitFor();
    await mobile.getByRole("region", { name: "套餐", exact: true }).getByText(/· Pix Automático$/).waitFor();
    t.assert.ok(await noSideScroll(mobile));
    await t.screenshot(mobile, "Phone-width Team by Pix in Chinese", { caption: "手机宽度的中文账单页（Pix 付费的 Team）。" });
    await setLocale(admin, "pt-BR");
    const portuguese = await t.page(admin, { headers, locale: "pt-BR", viewport: { width: 1440, height: 900 } });
    await portuguese.goto(web.url + "/billing");
    await portuguese.getByRole("heading", { name: "Cobrança", exact: true }).waitFor();
    await portuguese.getByText(/^R\$\s99 por mês$/).waitFor();
    await portuguese.getByText("10.000 créditos por mês", { exact: true }).waitFor();
    await portuguese.getByRole("button", { name: "Mudar plano", exact: true }).waitFor();
    await portuguese.getByRole("switch", { name: "Lembrete de recarga" }).waitFor();
    await t.screenshot(portuguese, "Team by Pix in Portuguese", { caption: "葡萄牙语的账单页：价格写成 R$ 99，Pix 和充值提醒的说明都已翻译。" });
    await portuguese.close();
    await setLocale(admin, "en");

    // A Pix upgrade pays the prorated difference on a hosted invoice; the plan changes once it is paid.
    // 15 hours into the 30-day cycle, Stripe credits R$96.94 for basic and charges R$194.85 for plus (one rounding of
    // the R$100 difference would say R$97.92); their credits are worth US$50 × 194.85 / 199 less US$25 × 96.94 / 99.
    await page.clock.setFixedTime(new Date((periodStart + 15 * 3600) * 1000));
    await page.reload();
    await plan.getByRole("button", { name: "Change plan", exact: true }).click();
    await dialog.getByRole("radio", { name: /10,000 credits/ }).getByText("Current", { exact: true }).waitFor();
    await dialog.getByRole("heading", { name: "Switch to 20,000 credits a month?" }).waitFor();
    await dialog.getByText("Prorated for the 30 days left in this cycle. The larger size starts now.").waitFor();
    await dialog.getByText("9,790", { exact: true }).waitFor();
    t.assert.equal(await dialog.getByText(/approve Pix Automático/).count(), 0);
    // Switch tiers live inside Change plan: larger tier recalculates proration, current tier disables confirmation.
    await dialog.getByRole("radio", { name: /40,000 credits/ }).click();
    await dialog.getByRole("heading", { name: "Switch to 40,000 credits a month?" }).waitFor();
    await dialog.getByRole("button", { name: "Pay R$293.75 with Pix" }).waitFor();
    await dialog.getByRole("radio", { name: /10,000 credits/ }).click();
    await dialog.getByRole("heading", { name: "Change Team plan" }).waitFor();
    await dialog.getByText("This is your current plan. Choose another size above to switch.").waitFor();
    t.assert.ok(await dialog.getByRole("button", { name: "Current", exact: true }).isDisabled());
    await dialog.getByRole("radio", { name: /20,000 credits/ }).click();
    await dialog.getByRole("heading", { name: "Switch to 20,000 credits a month?" }).waitFor();
    await dialog.getByText("9,790", { exact: true }).waitFor();
    await t.screenshot(page, "Confirm Pix upgrade", { caption: "Pix 升级确认框（本周期过了 15 小时）：弹窗内标记当前档位并支持实时切档；切换到 20,000 积分时现在支付 R$97.91，立即到账 9,790 积分。" });
    await page.clock.setSystemTime(new Date());
    await dialog.getByRole("button", { name: "Pay R$97.91 with Pix" }).click();
    await page.getByRole("heading", { name: "Fake Stripe invoice" }).waitFor();
    const changeUrl = page.url();
    t.assert.equal((await upgrade("plus")).data.url, changeUrl);
    t.assert.equal((await billing()).subscription.plan, "basic");
    await t.screenshot(page, "Hosted Pix upgrade invoice", { caption: "升级差价通过独立的托管发票支付（Pix 码在 Stripe 页面上），付款前套餐不会改变。" });
    const paidUpgrade = await stripe.completeHostedInvoice(changeUrl);
    await stripe.publishTopUp(paidUpgrade);
    const upgraded = await t.waitFor(async () => {
      const report = await billing();
      return report.subscription.plan === "plus" && report;
    }, { message: "the Pix upgrade is applied" });
    t.assert.equal(upgraded.periodMicros, "37500000");
    t.assert.equal(upgraded.stripe.invoices.filter(({ kind }) => kind === "plan_change").length, 1);

    // A downgrade while another upgrade invoice is still open: the latest change wins, the open invoice is voided.
    const pending = await upgrade("pro");
    t.assert.equal(pending.status, 200, JSON.stringify(pending.data));
    const pendingInvoice = stripe.invoices.get(new URL(pending.data.url).pathname.split("/").at(-1));
    t.assert.equal(pendingInvoice.status, "open");
    const downgradePlan = {
      customerType: "organization", referenceId: team.id, plan: "basic", scheduleAtPeriodEnd: true, disableRedirect: true, returnUrl: "/billing",
    };
    stripe.blockedVoids.add(pendingInvoice.id);
    const blocked = await request(admin, "/api/auth/subscription/upgrade", downgradePlan);
    t.assert.equal(blocked.status, 409, JSON.stringify(blocked.data));
    t.assert.equal(blocked.data.message, "A plan change is already pending");
    t.assert.equal(pendingInvoice.status, "open");
    t.assert.equal((await billing()).stripe.scheduledPlan, null);
    stripe.blockedVoids.delete(pendingInvoice.id);
    const downgrade = await request(admin, "/api/auth/subscription/upgrade", downgradePlan);
    t.assert.equal(downgrade.status, 200, JSON.stringify(downgrade.data));
    t.assert.equal(pendingInvoice.status, "void");
    t.assert.equal((await billing()).stripe.scheduledPlan, "basic");
    t.assert.equal((await request(admin, "/api/auth/subscription/restore", { customerType: "organization", referenceId: team.id })).status, 200);
    t.assert.equal((await billing()).stripe.scheduledPlan, null);

    // A $50 renewal grants $5 of temporary credit. Spend $1.30 before Pix Automático fails.
    const failureTime = Math.floor(Date.now() / 1000) - 2 * 86400;
    const renewal = await stripe.finalizeRenewal(checkout.subscription, { periodStart: failureTime });
    const finalized = await billing();
    t.assert.equal(finalized.periodMicros, "5000000");
    t.assert.equal(finalized.unpaid?.invoiceUrl, renewal.hosted_invoice_url);
    t.assert.equal(BigInt(finalized.balanceMicros) - BigInt(upgraded.balanceMicros), 5_000_000n);
    await t.query('UPDATE credit_grant SET "remainingMicros" = 3700000 WHERE "stripeInvoiceId" = $1', [renewal.id]);
    await stripe.failRenewal(renewal, failureTime);
    const deadline = new Date((failureTime + 7 * 86400) * 1000).toISOString();
    const failed = await billing();
    t.assert.deepEqual(failed.unpaid, { deadline, amountMinor: 19900, currency: "brl", invoiceUrl: renewal.hosted_invoice_url });
    const memberReport = await billing(member);
    t.assert.deepEqual(memberReport.unpaid, { deadline, amountMinor: 19900, currency: "brl" });
    t.assert.equal(memberReport.stripe, undefined);
    t.assert.equal(BigInt(failed.balanceMicros) - BigInt(upgraded.balanceMicros), 3_700_000n);
    await page.goto(web.url + "/billing");
    const unpaid = page.getByRole("alert").filter({ hasText: "This month's plan is not paid" });
    await unpaid.getByText(/^Pix Automático could not charge R\$199 on .+\. Pay by .+ to keep this month's plan credits\. After that, Setall removes the plan credits you have not used\.$/).waitFor();
    t.assert.equal(await unpaid.getByRole("link", { name: "Pay R$199 with Pix" }).getAttribute("href"), renewal.hosted_invoice_url);
    await page.getByRole("listitem").filter({ hasText: "Team plan · 2,000 credits" }).getByText("Unpaid").waitFor();
    await t.screenshot(page, "Unpaid renewal by Pix", { caption: "Pix Automático 续费扣款失败：红色横幅说明哪天没扣到、7 天内付款保留本月套餐积分，按钮直接打开 Stripe 发票上的 Pix 码。" });
    const memberPage = await t.page(member, { headers, viewport: { width: 1440, height: 900 } });
    await memberPage.goto(web.url + "/billing");
    await memberPage.getByRole("alert").getByText(/^Ask an admin to pay R\$199 by /).waitFor();
    await t.screenshot(memberPage, "Unpaid renewal for a member (Pix)", { caption: "成员看到请管理员在截止日前支付 R$199，没有付款按钮。" });
    await setLocale(admin, "zh");
    await mobile.reload();
    await mobile.getByRole("alert").getByText(/^Pix Automático 在 .+ 未能扣款 R\$199。/).waitFor();
    await mobile.getByRole("alert").getByRole("link", { name: "用 Pix 支付 R$199" }).waitFor();
    t.assert.ok(await noSideScroll(mobile));
    await t.screenshot(mobile, "Phone-width unpaid renewal by Pix in Chinese", { caption: "手机宽度的中文 Pix 续费失败横幅。" });
    await setLocale(admin, "en");
    await stripe.payRenewal(renewal);
    const settled = await billing();
    t.assert.equal(settled.unpaid, undefined);
    t.assert.equal(settled.periodMicros, "50000000");
    t.assert.equal(BigInt(settled.balanceMicros) - BigInt(upgraded.balanceMicros), 48_700_000n);

    // A one-time top-up pays with a Pix code on Stripe's hosted invoice.
    await page.reload();
    await credits.getByRole("button", { name: "Top up" }).click();
    await dialog.getByText("Top-ups cost about R$12.50 per 1,000 credits. Plan credits cost about R$10 per 1,000. Top-up credits never expire.").waitFor();
    await dialog.getByText("Pay with a QR code or a Pix code in your bank app.").waitFor();
    await dialog.getByRole("radio", { name: /^8,000/ }).click();
    await t.screenshot(page, "Top-up dialog with Pix", { caption: "Pix 充值对话框：四个雷亚尔积分包、充值约 R$12.50 / 1,000 积分、套餐约 R$10 / 1,000，付款方式是 Pix 码。" });
    const buy = dialog.getByRole("button", { name: "Pay R$99 with Pix" });
    const requests = [];
    await page.route("**/billing/top-up", async route => {
      requests.push(route.request().postDataJSON());
      if (requests.length === 1) return route.fulfill({ status: 409, json: { error: "price_changed" } });
      if (requests.length === 2) {
        const processed = await route.fetch();
        t.assert.equal(processed.status(), 200);
        return route.fulfill({ status: 502, json: {} });
      }
      await route.continue();
    });
    await buy.click();
    await page.getByText("The pack price changed. Review the updated price and confirm again.").waitFor();
    await credits.getByRole("button", { name: "Top up" }).click();
    await dialog.getByRole("radio", { name: /^8,000/ }).click();
    await buy.click();
    await dialog.getByRole("alert").filter({ hasText: "Could not buy credits. Try again." }).waitFor();
    await buy.click();
    await page.getByRole("heading", { name: "Fake Stripe invoice" }).waitFor();
    t.assert.notEqual(requests[0].idempotencyKey, requests[1].idempotencyKey);
    t.assert.deepEqual(requests[1], requests[2]);
    t.assert.ok(requests[2].priceId && requests[2].idempotencyKey);
    const topUpUrl = page.url();
    const openTopUp = (await billing()).stripe.invoices.find(({ kind }) => kind === "top_up");
    t.assert.equal(openTopUp.invoiceUrl, topUpUrl);
    t.assert.equal(openTopUp.credits, "8000");
    const paidTopUp = await stripe.completeHostedInvoice(topUpUrl);
    await stripe.publishTopUp(paidTopUp);
    const purchased = (await billing()).stripe.invoices.filter(({ kind }) => kind === "top_up");
    t.assert.equal(purchased.length, 1);
    t.assert.deepEqual([purchased[0].credits, purchased[0].amountMinor, purchased[0].currency], ["8000", 9900, "brl"]);

    // The top-up reminder: Pix teams get a code by email instead of an automatic card charge.
    const settings = { amountMicros: "20000000", thresholdMicros: "0", periodLimitMicros: "99000000" };
    t.assert.deepEqual(await request(admin, api + "/auto-top-up", settings, "PUT"), { status: 409, data: { error: "card_required" } });
    await t.query('UPDATE credit_grant SET "remainingMicros" = 0 WHERE "organizationId" = $1', [team.id]);
    await page.goto(web.url + "/billing");
    const since = t.mail.cursor();
    await page.getByRole("switch", { name: "Top-up reminder" }).click();
    await page.getByText("Admins get the code by email. Credits arrive a few seconds after one of them pays it.").waitFor();
    const reminderEmail = await t.mail.waitFor((mail) => mail.to === admin.email && mail.subject === "Setall top-up reminder", { since });
    const reminders = () => [...stripe.invoices.values()].filter(({ customer, metadata }) =>
      customer === checkout.subscription.customer && metadata?.waka_kind === "auto_top_up");
    t.assert.equal(reminders().length, 1);
    t.assert.ok(reminderEmail.text.includes(reminders()[0].hosted_invoice_url));
    const reminder = (await billing()).stripe.autoTopUp;
    t.assert.equal(reminder.mode, "reminder");
    t.assert.deepEqual(reminder.settings, { amountMicros: "50000000", thresholdMicros: "10000000", periodLimitMicros: "10000000000" });
    const switchControl = page.getByRole("switch", { name: "Top-up reminder" });
    await page.route("**/billing/auto-top-up", route => route.fulfill({ status: 503, json: {} }));
    await switchControl.click();
    await page.getByRole("alert").filter({ hasText: "Could not save automatic top-up settings" }).waitFor();
    t.assert.equal(await switchControl.isChecked(), true);
    t.assert.deepEqual((await billing()).stripe.autoTopUp.settings, reminder.settings);
    await t.screenshot(page, "Failed reminder change", { caption: "The saved reminder stays on when the server rejects a change." });
    await page.unroute("**/billing/auto-top-up");
    const threshold = page.getByRole("combobox", { name: "Credit threshold" });
    await choose(threshold, "20,000");
    await page.getByRole("alert").filter({ hasText: "Choose a threshold below" }).waitFor();
    t.assert.equal(await threshold.getAttribute("aria-invalid"), "true");
    t.assert.deepEqual((await billing()).stripe.autoTopUp.settings, reminder.settings);
    await t.screenshot(page, "Threshold equal to the pack", { caption: "The form explains why the threshold must be below 20,000 credits. The saved reminder still uses 4,000." });
    await page.reload();
    const paused = page.getByRole("alert").filter({ hasText: "Setall is paused: your team is out of credits" });
    await paused.getByText(/^The Pix code that Setall sent admins on .+ at .+ is not paid\. Until credits come back, Setall answers new requests with a link to this page and skips scheduled automations\./).waitFor();
    await credits.getByText("Top up or move to a larger plan to start Setall again.").waitFor();
    await page.getByRole("listitem").filter({ hasText: "Auto top-up" }).getByRole("link", { name: /^Pay invoice from / }).waitFor();
    await t.screenshot(page, "Paused with an unpaid Pix code", { caption: "Pix 团队积分用完：横幅说明 Setall 何时把 Pix 码发给管理员、还没人付款；充值提醒已开启，发票里这张 Pix 码可以直接去付。" });
    await setLocale(admin, "zh");
    await mobile.reload();
    await mobile.getByRole("alert").getByText(/^Setall 在 .+ 发给管理员的 Pix 码还没有支付。/).waitFor();
    t.assert.ok(await noSideScroll(mobile));
    await t.screenshot(mobile, "Phone-width paused Pix team in Chinese", { caption: "手机宽度的中文 Pix 暂停状态。" });
    await setLocale(admin, "en");
    t.assert.equal((await request(admin, api + "/auto-top-up", { ...settings, thresholdMicros: "1", mode: "reminder" }, "PUT")).status, 200);
    t.assert.equal(reminders().length, 1);
    // A request that stopped meanwhile waits on this page. After the return from the Pix code the page follows it by itself.
    await page.goto(web.url + "/chat");
    const replies = page.locator(".is-assistant");
    await replies.filter({ hasText: "Your team has no credits right now" }).waitFor({ timeout: 90_000 });
    await page.getByRole("textbox", { name: "Message Setall" }).fill("Compare our suppliers");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await replies.filter({ hasText: "I will start on my own if credits arrive within 24 hours." }).waitFor({ timeout: 60_000 });
    await page.goto(web.url + "/billing");
    const waits = page.getByRole("region", { name: "Stopped requests" }).getByText("Continues when credits arrive");
    await waits.waitFor();
    await page.goto(reminders()[0].hosted_invoice_url);
    await stripe.completeHostedInvoice(reminders()[0].hosted_invoice_url);
    t.assert.equal((await billing()).balanceMicros, "50000000");
    await page.goBack();
    await waits.waitFor();
    t.assert.equal(await paused.count(), 0);
    await runSchedules(t, web.url);
    await waits.waitFor({ state: "hidden", timeout: 60_000 });

    // A pending cancellation of a Pix team: the notice says Waka also ends the Pix Automático authorization.
    const cancelPlan = { customerType: "organization", referenceId: team.id, returnUrl: "/billing", disableRedirect: true };
    const cancelPath = "/api/auth/subscription/cancel";
    const untrusted = await request(admin, cancelPath, { ...cancelPlan, returnUrl: "https://untrusted.example.test" });
    t.assert.equal(untrusted.status, 403, JSON.stringify(untrusted.data));
    const blankLocale = await request(admin, cancelPath, { ...cancelPlan, subscriptionId: checkout.subscription.id, locale: "   " });
    t.assert.equal(blankLocale.status, 200, JSON.stringify(blankLocale.data));
    t.assert.equal(blankLocale.data.redirect, false);
    checkout.subscription.default_payment_method = "pm_subscription_fixture";
    const cardCancel = await request(admin, cancelPath, cancelPlan);
    t.assert.equal(cardCancel.status, 200, JSON.stringify(cardCancel.data));
    t.assert.match(cardCancel.data.url, /\/portal\/cancel\//);
    checkout.subscription.default_payment_method = "pm_pix_fixture";
    await page.reload();
    await plan.getByRole("button", { name: "Cancel plan" }).click();
    await page.getByRole("heading", { name: "Fake Stripe cancellation" }).waitFor();
    await t.screenshot(page, "Pix cancellation portal", { caption: "取消 Pix 套餐时打开 Stripe 的专用取消流程，使用关闭了套餐切换的 Pix 门户配置。" });
    await page.goto(await stripe.confirmCancel(page.url()));
    await plan.getByText(/^Team ends on .+\. Plan and rolled-over credits stop then\. Top-up credits stay\. Setall also ends the Pix Automático authorization\.$/).waitFor();
    await plan.getByText(/^Ends .+ · Pix Automático$/).waitFor();
    t.assert.ok(await plan.getByRole("button", { name: "Change plan", exact: true }).isDisabled());
    t.assert.equal(await plan.getByText(/^Your bank notifies you on/).count(), 0);
    t.assert.equal(await plan.getByRole("button", { name: "Cancel plan" }).count(), 0);
    await t.screenshot(page, "Pix team pending cancellation", { caption: "Pix 团队取消已提交：套餐卡写明 Team 的结束日期、哪些积分保留，以及 Setall 会同时结束 Pix Automático 授权；可以「Keep Team」恢复。" });
    await setLocale(admin, "zh");
    await mobile.reload();
    await mobile.getByRole("region", { name: "套餐", exact: true }).getByText(/Setall 也会同时结束 Pix Automático 授权。$/).waitFor();
    t.assert.ok(await noSideScroll(mobile));
    await t.screenshot(mobile, "Phone-width Pix pending cancellation in Chinese", { caption: "手机宽度的中文 Pix 团队取消待生效状态。" });
    await setLocale(admin, "en");
    await plan.getByRole("button", { name: "Keep Team", exact: true }).click();
    await page.getByText("Team continues", { exact: true }).waitFor();

    // Adding a card for automatic top-ups goes through the Stripe billing portal.
    await page.reload();
    await page.getByRole("button", { name: "add a card for auto top-up" }).click();
    await page.getByRole("heading", { name: "Fake Stripe billing portal" }).waitFor();
    // Only the two failures this test causes on purpose.
    t.assert.deepEqual(page.errors, [`HTTP 502 ${api}/top-up`, `HTTP 503 ${api}/auto-top-up`]);
    t.assert.deepEqual(mobile.errors, []);
    t.assert.deepEqual(memberPage.errors, []);
  } finally {
    await web.stop();
  }
}, { billing: true, stripe: true, oneTimeTopUps: true, timeout: 330_000 });

test("billing: the pricing selection follows a free team into its own catalog without starting checkout", async (t) => {
  const admin = await t.user("Pricing visitor");
  await t.team(admin, "Pricing example");
  const page = await t.page(admin, { headers: { "x-vercel-ip-country": "BR" } });
  const purchases = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/subscription/")) purchases.push(request.url());
  });
  await page.goto("/pricing");
  const team = page.locator(".team-plan");
  await team.locator("button[aria-expanded]").click();
  await team.getByRole("radio", { name: /80,000 credits/ }).click();
  const action = team.getByRole("link");
  await t.waitFor(async () => (await action.getAttribute("href")) === "/billing?tier=80k", { message: "signed-in tier link" });
  await action.click();
  await page.waitForURL("**/billing?tier=80k");
  const size = page.getByRole("radiogroup", { name: "Team plan size" });
  await size.getByRole("radio", { name: /80,000 credits/, checked: true }).waitFor();
  await page.getByRole("button", { name: "Pay R$799.00 with Pix" }).waitFor();
  t.assert.equal(await page.getByRole("dialog").count(), 0);
  await t.screenshot(page, "pricing-to-billing", { caption: "The chosen credit allowance is selected in Billing at the local price. The admin can still change it." });
  await size.getByRole("radio", { name: /20,000 credits/ }).click();
  await page.getByRole("button", { name: "Pay R$199.00 with Pix" }).waitFor();
  // The fake BRL catalog tops out at 80k. An unavailable tier falls back to the ordinary first choice.
  await page.goto("/billing?tier=400k");
  await size.getByRole("radio", { name: /10,000 credits/, checked: true }).waitFor();
  t.assert.deepEqual(purchases, []);
  t.assert.deepEqual(page.errors, []);
}, { billing: true, stripe: true, timeout: 120_000 });

test("billing: a Team trial shows its remaining credits and expiry without starting a subscription", async (t) => {
  const admin = await t.user("Trial admin");
  const team = await t.team(admin, "Trial team");
  const id = "trial-v1-" + team.id;
  await t.query(`INSERT INTO credit_grant
    (id, "organizationId", source, "amountMicros", "remainingMicros", "expiresAt")
    VALUES ($1, $2, 'manual', 25000000, 12500000, now() + interval '30 days')`, [id, team.id]);
  const page = await t.page(admin, { viewport: { width: 1440, height: 900 } });
  await page.goto("/billing");
  await page.getByText(/5,000 of 10,000 trial credits left\. Ends .+ at .+\. No automatic renewal\./).waitFor();
  await page.getByRole("button", { name: /^Continue to Stripe/ }).waitFor();
  await page.getByText(/Your 1,000 free credits stay\./).waitFor();
  t.assert.equal(await page.getByRole("dialog").count(), 0);
  await t.screenshot(page, "Trial upgrade", { caption: "The upgrade keeps the team's 1,000 free credits separate from its 5,000 remaining trial credits." });

  await t.query(`UPDATE credit_grant SET "expiresAt" = now() - interval '1 minute' WHERE id = $1`, [id]);
  await page.reload();
  await page.getByRole("button", { name: /^Continue to Stripe/ }).waitFor();
  t.assert.equal(await page.getByText(/trial credits left/).count(), 0);
  t.assert.deepEqual(page.errors, []);
}, { billing: true, stripe: true, timeout: 90_000 });
