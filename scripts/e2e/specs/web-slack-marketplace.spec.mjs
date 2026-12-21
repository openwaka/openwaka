import { startFakeSlack } from "../fake-slack.mjs";
import { test } from "../harness.mjs";

const target = "/channels?install=slack";
const login = "/login?next=" + encodeURIComponent(target);

test("Slack Marketplace serves the install page and disclosures in every language", async (t) => {
  for (const [locale, prefix, add, accuracy, plan] of [
    ["en", "", "Add to Slack", "AI answers can be inaccurate", "a paid Slack plan"],
    ["zh", "/zh", "添加到 Slack", "AI 生成的回答可能有误", "Slack 付费套餐"],
    ["pt-BR", "/pt-br", "Adicionar ao Slack", "respostas geradas por IA podem conter erros", "um plano pago do Slack"],
    ["de", "/de", "Zu Slack hinzufügen", "KI-Antworten können Fehler enthalten", "kostenpflichtiger Slack-Tarif"],
  ]) {
    const viewport = locale === "zh" || locale === "de" ? { width: 390, height: 844 } : { width: 1280, height: 900 };
    const page = await t.page(null, { locale, viewport });
    const moved = await page.request.get(t.base + prefix + "/integrations/slack?ref=install", { maxRedirects: 0 });
    t.assert.equal(moved.status(), 308);
    t.assert.equal(new URL(moved.headers().location, t.base).href, t.base + prefix + "/slack?ref=install");
    const response = await page.goto(prefix + "/slack");
    t.assert.equal(response.status(), 200);
    const main = page.getByRole("main");
    await main.getByRole("heading", { level: 1, name: /Slack/ }).waitFor();
    t.assert.equal(await page.locator('link[rel="canonical"]').getAttribute("href"), t.base + prefix + "/slack");
    t.assert.equal(await page.locator('meta[property="og:image"]').getAttribute("content"), `${t.base}/og/${locale.toLowerCase()}/slack.jpg`);
    t.assert.equal(await main.getByRole("link", { name: add, exact: true }).getAttribute("href"), login);
    t.assert.equal(await main.locator('[aria-labelledby="slack-setup"] li').count(), 3);
    for (const text of [accuracy, plan]) t.assert.ok(await main.getByText(text).isVisible(), text);
    for (const path of ["/privacy", "/support", "/docs/channel-slack"]) {
      t.assert.ok(await main.locator(`a[href="${prefix}${path}"]`).isVisible(), path);
    }
    t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await t.screenshot(page, "slack-" + locale, { caption: `Slack setup, AI accuracy and plan requirements in ${locale}.` });
    t.assert.deepEqual(page.errors, []);
  }
}, { timeout: 120_000 });

test("Slack Marketplace continues through sign-in, team selection and Slack consent", async (t) => {
  const fake = await startFakeSlack({ teamId: "TMARKETPLACE" });
  let web;
  try {
    web = await t.stack.startWeb("slack-marketplace", fake.env);
    const page = await t.page(null);
    await page.goto(web.url + "/slack");
    const add = { name: "Add to Slack", exact: true };
    await page.getByRole("link", add).click();
    await page.waitForURL(web.url + login);
    const email = t.uid("slack-") + "@example.test";
    const after = t.mailCursor();
    await page.getByLabel("Work email").fill(email);
    await page.getByRole("button", { name: "Continue with email", exact: true }).click();
    await page.getByLabel("Code").fill(await t.latestSignInCode(email, { after }));
    await page.getByLabel("Team name").fill("Launch team");
    await page.getByRole("button", { name: "Create and continue" }).click();
    await page.waitForURL(web.url + target);
    const card = page.getByRole("region", { name: "Slack", exact: true });
    await card.getByRole("link", add).click();
    await page.waitForURL(url => url.origin === fake.env.WAKA_E2E_SLACK_ORIGIN && url.pathname === "/oauth/v2/authorize");
    const cookie = (await page.context().cookies()).find(({ name }) => name === "waka_slack_oauth");
    t.assert.ok(cookie?.httpOnly);
    t.assert.equal(cookie.sameSite, "Lax");
    t.assert.equal(cookie.path, "/api/slack/oauth/callback");
    const invalid = await page.request.get(web.url + "/api/slack/oauth/callback?state=wrong&code=wrong", { maxRedirects: 0 });
    t.assert.equal(invalid.headers().location, web.url + "/channels?slack=invalid_state");
    t.assert.deepEqual(fake.operations, []);
    await page.goto(web.url + login);
    await card.getByRole("link", add).click();
    await page.getByRole("link", { name: "Allow", exact: true }).click();
    await page.getByRole("button", { name: "Skip for now" }).click();
    const notice = page.getByRole("status").filter({ hasText: "Next steps" });
    await notice.waitFor();
    await page.waitForURL(web.url + "/channels");
    t.assert.equal(await notice.getByRole("listitem").count(), 4);
    t.assert.equal(await notice.getByRole("link").getAttribute("href"), "/connector");
    await card.getByText("Connected to E2E Slack", { exact: true }).waitFor();
    await t.screenshot(page, "slack-next-steps", { caption: "The admin returns from Slack with four next steps and a link to Integrations." });
    await notice.getByRole("button", { name: "Close" }).click();
    await notice.waitFor({ state: "hidden" });
    await page.goto(web.url + login);
    await card.getByRole("link", { name: "Reconnect Slack" }).waitFor();

    const admin = await t.user("Workspace admin");
    const team = await t.team(admin, "Design team");
    const member = await t.member(admin, team);
    const visitor = await t.page(member);
    await visitor.goto(web.url + login);
    await visitor.getByText("Ask a team admin to add Waka to Slack.", { exact: true }).waitFor();
    t.assert.equal(await visitor.getByRole("link", add).count(), 0);
    await t.team(admin, "Product team");
    const picker = await t.page(admin);
    await picker.goto(web.url + login);
    await picker.getByRole("button", { name: /Design team/ }).waitFor();
    await t.screenshot(picker, "slack-picker", { caption: "A visitor with multiple teams chooses which team will connect to Slack." });
    await picker.getByRole("button", { name: /Design team/ }).click();
    await picker.waitForURL(web.url + target);
    const install = picker.getByRole("link", add);
    t.assert.equal(await install.getAttribute("href"), `/api/orgs/${team.id}/channels/slack/install`);
    await t.screenshot(picker, "slack-team", { caption: "Selecting a Waka team brings its Slack install action to the top of Chat apps." });
    // Close the dev server's live-reload sockets before stopping this test's private web process.
    for (const tab of [page, visitor, picker]) {
      await tab.close();
      t.assert.deepEqual(tab.errors, []);
    }
  } finally {
    await web?.stop();
    await fake.close();
  }
}, { timeout: 240_000 });
