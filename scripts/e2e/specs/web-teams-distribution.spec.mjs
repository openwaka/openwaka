import { test } from "../harness.mjs";

test("Teams guide explains installation and links to the localized guide without sign-in", async t => {
  for (const [locale, prefix, width] of [["en", "", 1280], ["zh", "/zh", 390], ["pt-BR", "/pt-br", 1280], ["de", "/de", 375]]) {
    const page = await t.page(null, { locale, viewport: { width, height: 900 } });
    const path = prefix + "/teams";
    const response = await page.goto(path);
    t.assert.equal(response.status(), 200);
    t.assert.equal(page.url(), t.base + path);
    t.assert.equal(await page.locator('link[rel="canonical"]').getAttribute("href"), t.base + path);
    t.assert.equal(await page.locator('meta[property="og:image"]').getAttribute("content"), t.base + "/og/" + locale.toLowerCase() + "/teams.jpg");
    const main = page.getByRole("main");
    await main.getByRole("heading", { level: 1, name: /Teams/ }).waitFor();
    const warning = { en: /AI.*Check important/, zh: /AI.*核对/, "pt-BR": /IA.*Confira/, de: /KI.*Prüfe/ }[locale];
    t.assert.ok(await main.getByText(warning).filter({ hasText: /@/ }).first().isVisible());
    t.assert.ok(await main.locator("#teams-example").isVisible());
    t.assert.ok(await main.locator("#teams-permissions").isVisible());
    t.assert.equal(await main.locator("ol li").count(), 3);
    const guide = main.locator(`a[href="${prefix}/docs/channel-teams"]`).first();
    t.assert.ok(await guide.isVisible());
    t.assert.ok(await main.locator(`a[href="${prefix}/privacy"]`).first().isVisible());
    t.assert.ok(await main.locator(`a[href="${prefix}/support"]`).first().isVisible());
    await page.evaluate(() => document.fonts.ready);
    t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await t.screenshot(page, "teams-" + locale, { caption: `Microsoft Teams setup and permissions in ${locale} at ${width}px.` });
    await guide.click();
    await page.waitForURL(t.base + prefix + "/docs/channel-teams");
    await page.getByRole("heading", { level: 1, name: /Teams/ }).waitFor();
    t.assert.deepEqual(page.errors, []);
  }
}, { timeout: 120_000 });

test("Teams upload tickets still open the private upload flow", async t => {
  const page = await t.page(null);
  const path = "/teams/upload/example.ticket";
  await page.route("**/eve/v1/teams-upload?ticket=example.ticket", route => route.fulfill({ status: 401 }));
  await page.goto(path);
  await page.waitForURL(url => url.pathname === "/login" && url.searchParams.get("next") === path);
  t.assert.equal(await page.locator("#teams-title").count(), 0);
});

test("The privacy policy and terms cover Teams and have no pricing link, as the Teams Store requires", async t => {
  for (const [locale, prefix, width] of [["en", "", 1280], ["zh", "/zh", 390], ["pt-BR", "/pt-br", 1280], ["de", "/de", 375]]) {
    const page = await t.page(null, { locale, viewport: { width, height: 900 } });
    const pricing = page.locator('a[href*="/pricing"]');
    for (const name of ["privacy", "terms"]) {
      await page.goto(prefix + "/" + name);
      await page.getByRole("main").getByText(/Microsoft Teams/).first().waitFor();
      const start = { en: "Start free", zh: "免费使用", "pt-BR": "Começar grátis", de: "Kostenlos starten" }[locale];
      const signIn = { en: "Sign in", zh: "登录", "pt-BR": "Entrar", de: "Anmelden" }[locale];
      await page.locator("header").getByRole("link", { name: signIn, exact: true }).waitFor();
      t.assert.equal(await page.getByText(start, { exact: true }).count(), 0, `${locale} ${name} offers no free start`);
      if (width < 1024) {
        await page.locator('header button[aria-haspopup="dialog"]').click();
        await page.getByRole("dialog").locator('a[href$="/integrations"]').waitFor();
      }
      t.assert.equal(await pricing.count(), 0, `${locale} ${name}`);
      await t.screenshot(page, `legal-${name}-${locale}`, { fullPage: false, caption: `${name} in ${locale} at ${width}px: the header has no pricing link, and its button says Sign in.` });
    }
    await page.goto(prefix + "/privacy#other-channels");
    await page.locator("#other-channels").scrollIntoViewIfNeeded();
    await t.screenshot(page, "legal-teams-" + locale, { fullPage: false, caption: `What the privacy policy says about Microsoft Teams in ${locale}.` });
    await page.goto(prefix + "/support");
    t.assert.ok(await pricing.count() > 0, "other pages keep the link");
    t.assert.deepEqual(page.errors, []);
  }
}, { timeout: 120_000 });
