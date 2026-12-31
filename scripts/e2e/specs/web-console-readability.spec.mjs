import { test } from "../harness.mjs";

async function textContrast(locator, pseudo = null) {
  return locator.evaluate((element, pseudo) => {
    const linear = (value) => {
      const s = value / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (color) => {
      const [r, g, b] = color.match(/[\d.]+/g).slice(0, 3).map(Number).map(linear);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    let surface = element;
    while (surface.parentElement && getComputedStyle(surface).backgroundColor === "rgba(0, 0, 0, 0)") {
      surface = surface.parentElement;
    }
    const text = luminance(getComputedStyle(element, pseudo).color);
    const background = luminance(getComputedStyle(surface).backgroundColor);
    return (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05);
  }, pseudo);
}

test("Console readability: composer hints and hovered sign-in meet 4.5:1", async (t) => {
  const owner = await t.user("Readability");
  await t.team(owner, "Studio");
  const page = await t.page(owner, { viewport: { width: 1440, height: 1000 } });
  const measured = [];

  for (const [path, hint, label] of [
    ["/chat", "Message Setall", "chat hint"],
    ["/goals/new", "Say what counts as done, and by when.", "goal hint"],
  ]) {
    await page.goto(path);
    const entry = page.getByPlaceholder(hint, { exact: true });
    await entry.waitFor({ timeout: 60_000 });
    measured.push([label, await textContrast(entry, "::placeholder")]);
    await t.screenshot(page, label.replaceAll(" ", "-"));
  }

  const visitor = await t.page(null, { viewport: { width: 1440, height: 1000 } });
  await visitor.context().addCookies([{ name: "waka_appearance", value: "theme=dark", url: t.stack.webUrl }]);
  await visitor.goto("/login");
  await visitor.locator('input[type="email"]').fill("reader@example.test");
  const button = visitor.getByRole("button", { name: "Continue with email", exact: true });
  await button.hover();
  await button.evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished.catch(() => null)));
  });
  measured.push(["dark sign-in hover", await textContrast(button)]);
  await t.screenshot(visitor, "dark-hover");
  const unreadable = measured.filter(([, contrast]) => contrast < 4.5);
  t.assert.deepEqual(unreadable, [], "normal-sized control text must meet 4.5:1");
}, { timeout: 150_000 });

test("Console readability: localized Billing and Members tabs fit at phone and desktop widths", async (t) => {
  const owner = await t.user("Layout Owner");
  const team = await t.team(owner, "Studio");
  await t.member(owner, team, "Colleague");
  const overflow = [];

  for (const locale of ["en", "zh", "pt-BR", "de"]) {
    await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', [locale, owner.userId]);
    for (const width of [390, 1440]) {
      const page = await t.page(owner, { locale, touch: width === 390, viewport: { width, height: 844 } });
      for (const theme of ["light", "dark"]) {
        await page.context().addCookies([{ name: "waka_appearance", value: `theme=${theme}`, url: t.stack.webUrl }]);
        for (const [path, name, tabCount] of [["/billing?tab=usage", "billing", 4], ["/members", "members", 3]]) {
          await page.goto(path);
          const list = page.getByRole("tablist").last();
          await list.getByRole("tab").nth(tabCount - 1).waitFor({ timeout: 60_000 });
          await page.evaluate(() => document.fonts.ready);
          const appearance = await page.evaluate(() => ({
            language: document.documentElement.lang,
            dark: document.documentElement.classList.contains("dark"),
          }));
          t.assert.equal(appearance.language, locale === "zh" ? "zh-Hans" : locale);
          t.assert.equal(appearance.dark, theme === "dark");
          const bounds = await list.evaluate((element) => {
            const right = Math.max(...[...element.querySelectorAll('[role="tab"]')].map((tab) => tab.getBoundingClientRect().right));
            return { right, document: document.documentElement.scrollWidth };
          });
          if (bounds.right > width + 1 || bounds.document > width + 1) {
            overflow.push({ locale, theme, width, name, ...bounds });
          }
          // The bar of a phone names the page, so the title is not there twice and the first tabs start at the left.
          if (width === 390) {
            t.assert.ok((await page.locator("main h1").boundingBox()).width <= 1, `${name} has its title in the bar only`);
            t.assert.equal(Math.round((await page.getByRole("tablist").first().boundingBox()).x), 16, `${name} tabs start at the left`);
          }
          if (width === 390 && (locale === "de" || locale === "pt-BR")) {
            await t.screenshot(page, `${name}-${locale}-${theme}-390`);
          }
        }
      }
    }
  }
  t.assert.deepEqual(overflow, [], "translated tabs must stay visible without widening the page");
}, { billing: true, timeout: 240_000 });
