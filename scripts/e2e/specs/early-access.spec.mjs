import { test } from "../harness.mjs";

for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
  test(`early access: each Setall homepage opens the localized application at ${viewport.width}px`, async t => {
    const page = await t.page(null, { viewport });
    for (const locale of ["en", "zh", "pt-br", "de"]) {
      const prefix = locale === "en" ? "" : `/${locale}`;
      const target = `${prefix}/apply?from=home`;
      await page.goto(prefix || "/");
      const apply = page.locator(`a[href="${target}"]:visible`).first();
      await apply.waitFor();
      await page.evaluate(() => document.fonts.ready);
      await t.screenshot(page, `${locale} homepage`, { fullPage: false });
      await apply.click();
      await page.waitForURL(url => url.pathname + url.search === target);
      await page.getByRole("textbox").first().waitFor();
      const url = new URL(page.url());
      t.assert.equal(url.origin, new URL(t.base).origin);
      const copy = await page.locator("body").innerText();
      t.assert.match(copy, /Setall/, locale);
      t.assert.doesNotMatch(copy, /\b(?:Open)?Waka\b/, locale);
      await t.screenshot(page, `${locale} application`, { caption: url.pathname + url.search });
    }
  }, { earlyAccess: true, billing: true });

  test(`early access: application to credited team and blocked sign-in at ${viewport.width}px`, async t => {
    const email = `${t.uid("applicant-")}@example.test`;
    const page = await t.page(null, { viewport });
    await page.goto("/apply");
    await page.getByLabel("Work email").fill(email);
    await page.getByLabel("Company or product").fill("Example Company");
    await page.getByLabel("Operations", { exact: true }).check();
    await t.screenshot(page, "Application identity");
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByLabel("11–50", { exact: true }).check();
    await page.getByLabel("Agency", { exact: true }).check();
    await page.getByLabel("Slack", { exact: true }).check();
    await page.getByLabel("Notion", { exact: true }).check();
    await page.getByLabel("What would you give Setall first?").fill("Prepare our weekly report");
    await t.screenshot(page, "Application team answers");
    await page.getByRole("button", { name: "Send application", exact: true }).click();
    await page.getByText("Watch your inbox.", { exact: true }).waitFor();
    await t.screenshot(page, "Application sent");
    const [application] = await t.query('select id, region, "targetMarkets" from early_access_application where email = $1', [email]);
    t.assert.deepEqual([application.region, application.targetMarkets], [null, []], "the customer question can be skipped");
    if (viewport.width === 390) {
      const declined = await fetch(`${t.base}/api/platform/early-access/${application.id}`, {
        method: "POST", headers: { authorization: `Bearer ${t.stack.env.WAKA_PLATFORM_API_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ action: "decline", expectedStatus: "pending" }),
      });
      t.assert.equal(declined.status, 200);
      t.assert.equal((await declined.json()).emailSent, false);
    }
    const approval = await fetch(`${t.base}/api/platform/early-access/${application.id}`, {
      method: "POST", headers: { authorization: `Bearer ${t.stack.env.WAKA_PLATFORM_API_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ action: "approve", expectedStatus: viewport.width === 390 ? "declined" : "pending" }),
    });
    t.assert.equal(approval.status, 200);
    t.assert.equal((await approval.json()).emailSent, true);
    const mail = t.mail.messages.find(message => message.text?.includes("/welcome/") && message.to.includes(email));
    t.assert.ok(mail);
    const link = mail.text.match(/http[^\s]+\/welcome\/[A-Za-z0-9_-]+/)[0];
    const blocked = await t.page(null, { viewport });
    const blockedEmail = `${t.uid("waiting-")}@example.test`;
    await blocked.goto("/login");
    await blocked.getByLabel("Work email").fill(blockedEmail);
    let after = t.mailCursor();
    await blocked.getByRole("button", { name: "Continue with email" }).click();
    await blocked.getByLabel("Code from your email", { exact: true }).fill(await t.latestSignInCode(blockedEmail, { after }));
    await blocked.getByRole("heading", { name: "Your team isn’t on Setall yet." }).waitFor();
    await t.screenshot(blocked, "Sign-in without access");
    // The applicant has not claimed this approval. Forwarding still gives another account nothing.
    await blocked.goto(link);
    t.assert.ok(!blocked.url().includes(encodeURIComponent(email)));
    await blocked.goto("/onboarding/org");
    await blocked.getByRole("heading", { name: "Your team isn’t on Setall yet." }).waitFor();
    await t.screenshot(blocked, "Forwarded approval stays blocked");
    t.assert.equal((await t.query(`select m.id from member m join "user" u on u.id = m."userId" where u.email = $1`, [blockedEmail])).length, 0);
    t.assert.equal((await t.query('select "claimedAt" from early_access_application where id = $1', [application.id]))[0].claimedAt, null);
    await page.goto(link);
    t.assert.equal(new URL(page.url()).search, "");
    t.assert.match(await page.getByLabel("Work email").inputValue(), /^[^@]•••@example\.test$/);
    await page.keyboard.press("Escape");
    await page.locator('[data-celebration="end"]').waitFor();
    await t.screenshot(page, "Approval ready after keyboard skip");
    await page.reload();
    await page.locator('[data-celebration="end"]').waitFor();
    t.assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
    after = t.mailCursor();
    await page.getByRole("button", { name: "Continue with email" }).click();
    await page.getByLabel("Code from your email", { exact: true }).fill(await t.latestSignInCode(email, { after }));
    await page.waitForURL(url => url.pathname === "/chat");
    const [grant] = await t.query(`select g.source, g."amountMicros"::text, a."claimedAt" from credit_grant g
      join early_access_application a on a."organizationId" = g."organizationId" where a.id = $1`, [application.id]);
    t.assert.equal(grant.source, "early_access");
    t.assert.equal(grant.amountMicros, "200000000");
    t.assert.ok(grant.claimedAt);
    await page.getByText("Your team received 80,000 credits. Everyone on the team can use them.", { exact: true }).waitFor();
    await page.getByText("Prepare our weekly report", { exact: true }).waitFor();
    await page.getByText("Hi, I’m Setall, your AI coworker.", { exact: true }).waitFor();
    t.assert.equal(new URL(page.url()).pathname, "/chat", "approval teams skip required setup");
    t.assert.equal((await t.query(`select o.name from organization o join early_access_application a on a."organizationId"=o.id where a.id=$1`, [application.id]))[0].name, "Example Company");
    await t.screenshot(page, "Approved team chat with first task");
    await page.goto(link);
    await page.waitForURL(url => url.pathname === "/chat");
    await page.getByText("Prepare our weekly report", { exact: true }).first().waitFor();
    t.assert.equal(await page.getByText("Prepare our weekly report", { exact: true }).count(), 1);
  }, { earlyAccess: true, billing: true, timeout: 180_000 });

  test(`early access: where the customers are at ${viewport.width}px`, async t => {
    const email = `${t.uid("markets-")}@example.test`;
    const page = await t.page(null, { viewport, headers: { "x-vercel-ip-country": "BR" } });
    await page.goto("/apply");
    await page.getByLabel("Work email").fill(email);
    await page.getByLabel("Company or product").fill("Example Company");
    await page.getByLabel("Operations", { exact: true }).check();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    for (const answer of ["11–50", "Agency", "Slack", "Notion"]) await page.getByLabel(answer, { exact: true }).check();
    await page.getByLabel("What would you give Setall first?").fill("Prepare our weekly report");
    const stored = async () => (await t.query('select region, "targetMarkets" from early_access_application where email = $1', [email]))[0];
    const remove = name => page.getByRole("button", { name, exact: true });
    const search = page.getByRole("combobox", { name: "Which countries or regions are most of your customers in?" });
    await search.click();
    t.assert.equal(await page.getByRole("option").count(), 250);
    t.assert.equal(await page.getByRole("option").first().innerText(), "Global market");
    await t.screenshot(page, "Customer question opened", { fullPage: false });
    // The keyboard alone: type, choose the first match with Enter, and Enter on no match sends nothing.
    for (const [query, name] of [["germ", "Germany"], ["uk", "United Kingdom"], ["cote", "Côte d’Ivoire"], ["usa", "United States"]]) {
      await search.fill(query);
      await page.getByRole("option", { name, exact: true }).waitFor();
      while (await page.locator("[role=option][data-highlighted]").innerText() !== name) await search.press("ArrowDown");
      await search.press("Enter");
      await remove(`Remove ${name}`).waitFor();
    }
    await search.fill("zzz");
    await page.getByText("No matching country or region", { exact: true }).waitFor();
    await t.screenshot(page, "Customer question without a match", { fullPage: false });
    await search.press("Enter");
    await search.press("Escape");
    await search.press("Escape");
    t.assert.equal(await page.getByRole("button", { name: /^Remove / }).count(), 4);
    t.assert.equal(await stored(), undefined);
    await remove("Remove Côte d’Ivoire").click();
    await remove("Remove United States").focus();
    await page.keyboard.press("Enter");
    await search.press("Backspace");
    t.assert.equal(await page.getByRole("button", { name: /^Remove / }).count(), 1);
    await search.fill("france");
    await page.getByRole("option", { name: "France", exact: true }).click();
    await t.screenshot(page, "Several countries chosen");
    // Another language names the same choices in its own words.
    await page.getByRole("link", { name: "简体中文" }).click();
    await page.waitForURL(url => url.pathname === "/zh/apply");
    await remove("移除德国").waitFor();
    await remove("移除法国").waitFor();
    await page.getByRole("combobox").fill("香港");
    t.assert.match(await page.getByRole("option").innerText(), /香港/);
    await page.getByRole("combobox").press("Escape");
    await t.screenshot(page, "Several countries chosen in Chinese");
    await page.getByRole("button", { name: "发送申请", exact: true }).click();
    await page.getByText("请留意邮箱。", { exact: true }).waitFor();
    t.assert.deepEqual(await stored(), { region: "BR", targetMarkets: ["DE", "FR"] });

    // Global replaces single countries, and a country replaces it.
    await page.getByRole("button", { name: "邮箱填错了？修改", exact: true }).click();
    await page.getByRole("link", { name: "English" }).click();
    await page.waitForURL(url => url.pathname === "/apply");
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    const choose = async (query, name) => {
      await search.fill(query);
      await page.getByRole("option", { name, exact: true }).click();
      await remove(`Remove ${name}`).waitFor();
      t.assert.equal(await page.getByRole("button", { name: /^Remove / }).count(), 1);
    };
    await choose("global", "Global market");
    await choose("japan", "Japan");
    await choose("global", "Global market");
    await t.screenshot(page, "Global market chosen");
    await page.getByRole("button", { name: "Send application", exact: true }).click();
    await page.getByText("Watch your inbox.", { exact: true }).waitFor();
    t.assert.deepEqual(await stored(), { region: "BR", targetMarkets: ["global"] });
  }, { earlyAccess: true, billing: true });
}

test("an expired approval becomes an unavailable link after reapplication and sign-in shows review", async t => {
  const email = `${t.uid("reapply-")}@example.test`;
  const answers = { email, company: "Example", role: "operations", companySize: "11-50", companyKind: "agency",
    chatApps: ["Slack"], tools: ["Notion"], firstTask: "Prepare a report", locale: "en", sourcePage: "direct" };
  const apply = () => fetch(`${t.base}/api/early-access/apply`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(answers),
  });
  t.assert.equal((await apply()).status, 200);
  const [application] = await t.query("select id from early_access_application where email=$1", [email]);
  const approved = await fetch(`${t.base}/api/platform/early-access/${application.id}`, {
    method: "POST", headers: { authorization: `Bearer ${t.stack.env.WAKA_PLATFORM_API_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ action: "approve", expectedStatus: "pending" }),
  });
  t.assert.equal(approved.status, 200);
  const mail = t.mail.messages.find(message => message.text?.includes("/welcome/") && message.to.includes(email));
  const link = mail.text.match(/http[^\s]+\/welcome\/[A-Za-z0-9_-]+/)[0];
  await t.query('update early_access_application set "reviewedAt"=now()-interval \'366 days\' where id=$1', [application.id]);
  const page = await t.page();
  await page.goto(link);
  await page.getByRole("heading", { name: "Your approval has expired." }).waitFor();
  t.assert.equal((await apply()).status, 200);
  await page.reload();
  await page.getByRole("heading", { name: "This link doesn’t work." }).waitFor();
  await page.goto("/login");
  await page.getByLabel("Work email").fill(email);
  const after = t.mailCursor();
  await page.getByRole("button", { name: "Continue with email" }).click();
  await page.getByLabel("Code from your email", { exact: true }).fill(await t.latestSignInCode(email, { after }));
  await page.getByText("Your application is in review. If approved, you’ll receive an email.", { exact: true }).waitFor();
  await t.screenshot(page, "New application in review after expired approval");
}, { earlyAccess: true, billing: true, timeout: 180_000 });
