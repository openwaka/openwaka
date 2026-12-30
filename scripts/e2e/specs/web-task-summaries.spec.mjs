import { test } from "../harness.mjs";

test("weekly automation summaries can be disabled on desktop and restored on a phone", async t => {
  const user = await t.user("Kai");
  const team = await t.team(user, "Operations");
  const pref = "/api/me/task-summary";
  const off = await t.page(user);
  const availability = off.waitForResponse(res => res.url().endsWith(pref));
  await off.goto("/account");
  t.assert.deepEqual(await (await availability).json(), { available: false });
  t.assert.equal(await off.locator("#task-summaries").count(), 0);
  t.assert.equal((await off.request.patch(new URL(pref, off.url()).href, { data: { enabled: false } })).status(), 404);
  await off.close();

  const web = await t.stack.startWeb("weekly-automation-summaries", { WAKA_FLAG_TASK_SUMMARIES: team.id });
  try {
    const outside = await t.user("Taylor");
    await t.team(outside, "Outside pilot");
    const other = await t.page(outside);
    const outsidePref = other.waitForResponse(res => res.url().endsWith(pref));
    await other.goto(web.url + "/account#task-summaries");
    t.assert.deepEqual(await (await outsidePref).json(), { available: false });
    t.assert.equal(await other.locator("#task-summaries").count(), 0);
    t.assert.equal((await other.request.patch(web.url + pref, { data: { enabled: false } })).status(), 404);
    await other.close();

    for (const [locale, width, enabled] of [["en", 1280, true], ["zh", 375, false]]) {
      await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', [locale, user.userId]);
      const page = await t.page(user, { locale, viewport: { width, height: 850 } });
      await page.goto(web.url + "/account#task-summaries");
      const section = page.locator("#task-summaries");
      const toggle = section.getByRole("switch", { disabled: false });
      await toggle.waitFor({ timeout: 60_000 });
      t.assert.equal(await toggle.isChecked(), enabled);
      t.assert.match(await section.innerText(), locale === "en" ? /16 team credits/ : /16 积分/);
      t.assert.match(await section.innerText(), locale === "en" ? /15,000 credits in seven days/ : /近 7 天消耗满 15,000 积分/);
      // The hash target appears after the preference request. The user should not need to scroll.
      await page.waitForFunction(() => {
        const box = document.getElementById("task-summaries")?.getBoundingClientRect();
        return box && box.top >= -1 && box.bottom <= innerHeight;
      });
      t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await t.screenshot(page, "summary-" + locale, { caption: enabled
        ? "Account settings explain when a weekly summary arrives and the maximum cost."
        : "The same account stays opted out on a phone. The price and control fit in Chinese." });
      const saved = page.waitForResponse(response => response.url().endsWith(pref) && response.request().method() === "PATCH");
      await toggle.click();
      t.assert.equal((await saved).status(), 200);
      t.assert.equal((await (await page.request.get(web.url + pref)).json()).enabled, !enabled);
      await page.reload();
      await toggle.waitFor();
      t.assert.equal(await toggle.isChecked(), !enabled);
      await page.close();
    }
  } finally {
    await web.stop();
  }
}, { timeout: 300_000 });
