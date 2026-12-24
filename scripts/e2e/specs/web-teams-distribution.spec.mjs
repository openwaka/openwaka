import { test } from "../harness.mjs";

test("Teams pilot explains installation and links to the localized guide without sign-in", async t => {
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
    t.assert.ok(await main.locator(`a[href="${prefix}/support"]`).first().isVisible());
    await page.evaluate(() => document.fonts.ready);
    t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await t.screenshot(page, "teams-" + locale, { caption: `Microsoft Teams pilot, setup and permissions in ${locale} at ${width}px.` });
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
