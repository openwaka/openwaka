import { test } from "../harness.mjs";

test("weekly automation summaries can be disabled on desktop and restored on a phone", async t => {
  const user = await t.user("Kai");
  await t.team(user, "Operations");
  const pref = "/api/me/task-summary";
  for (const [locale, width, enabled] of [["en", 1280, true], ["zh", 375, false]]) {
    await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', [locale, user.userId]);
    const page = await t.page(user, { viewport: { width, height: 850 } });
    await page.goto("/account#task-summaries");
    const section = page.locator("#task-summaries");
    const toggle = section.getByRole("switch");
    await section.locator('[role="switch"]:enabled').waitFor({ timeout: 60_000 });
    t.assert.equal(await toggle.isChecked(), enabled);
    t.assert.match(await section.innerText(), locale === "en" ? /16 team credits/ : /16 积分/);
    t.assert.match(await section.innerText(), locale === "en" ? /15,000 credits in seven days/ : /近 7 天消耗满 15,000 积分/);
    await section.scrollIntoViewIfNeeded();
    t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await t.screenshot(page, "summary-" + locale, { caption: enabled
      ? "Account settings explain when a weekly summary arrives and the maximum cost."
      : "The same account stays opted out on a phone. The price and control fit in Chinese." });
    const saved = page.waitForResponse(response => response.url().endsWith(pref) && response.request().method() === "PATCH");
    await toggle.click();
    t.assert.equal((await saved).status(), 200);
    t.assert.equal((await t.api(user, pref)).enabled, !enabled);
    await page.reload();
    await section.locator('[role="switch"]:enabled').waitFor();
    t.assert.equal(await toggle.isChecked(), !enabled);
    await page.close();
  }
}, { timeout: 180_000 });
