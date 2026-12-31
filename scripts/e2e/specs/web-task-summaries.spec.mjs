import { test } from "../harness.mjs";

test("weekly automation summaries can be disabled on desktop and restored on a phone", async t => {
  const user = await t.user("Kai");
  const team = await t.team(user, "Operations");
  const pref = "/api/me/task-summary";
  const web = await t.stack.startWeb("weekly-automation-summaries", { WAKA_FLAG_TASK_SUMMARIES: team.id });
  try {
    const outside = await t.user("Taylor");
    await t.team(outside, "Disabled team");
    const other = await t.page(outside);
    const outsidePref = other.waitForResponse(res => res.url().endsWith(pref));
    await other.goto(web.url + "/account#task-summaries");
    t.assert.deepEqual(await (await outsidePref).json(), { available: false });
    t.assert.equal(await other.locator("#task-summaries").count(), 0);
    t.assert.equal((await other.request.patch(web.url + pref, { data: { enabled: false } })).status(), 404);
    await other.close();

    const included = await t.page(user);
    await included.goto(web.url + "/account#task-summaries");
    await included.locator("#task-summaries").getByRole("switch").waitFor();
    await included.close();
  } finally {
    await web.stop();
  }

  // No feature override on the primary server. The setting is on for everyone by default.
  for (const [locale, width, enabled] of [["en", 1280, true], ["zh", 375, false], ["en", 375, true]]) {
    await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', [locale, user.userId]);
    const page = await t.page(user, { locale, viewport: { width, height: 850 } });
    await page.goto("/account#task-summaries");
    const section = page.locator("#task-summaries");
    const toggle = section.getByRole("switch", { disabled: false });
    await toggle.waitFor({ timeout: 60_000 });
    t.assert.equal(await toggle.isChecked(), enabled);
    t.assert.match(await section.innerText(), locale === "en" ? /16 team credits/ : /16 积分/);
    const hint = await section.innerText();
    t.assert.match(hint, locale === "en" ? /five consecutive delivery failures/ : /连续 5 次送不到/);
    t.assert.doesNotMatch(hint, /无人互动|no response|15,000|\{limit\}/);
    // A section inside the viewport can still be hidden behind the sticky phone header.
    const waitForSummary = () => page.waitForFunction(phone => {
      const section = document.getElementById("task-summaries");
      const header = document.querySelector('main[data-slot="sidebar-inset"] > header')?.getBoundingClientRect();
      if (phone && !header?.height) return false;
      const top = phone ? header.bottom : -1; // Allow subpixel scroll rounding on desktop.
      return [section, section?.querySelector("label"), section?.querySelector('[role="switch"]')].every(element => {
        const box = element?.getBoundingClientRect();
        return box && box.height > 0 && box.top >= top && box.bottom <= innerHeight;
      });
    }, width === 375);
    await waitForSummary();
    t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await t.screenshot(page, `summary-${locale}-${width}`, { caption: width === 375
      ? "The summary title, price and switch appear below the phone header without manual scrolling."
      : "Account settings explain when a weekly summary arrives and the maximum cost." });
    if (locale === "en" && width === 1280) {
      // What was not saved is said beside the switch, which goes back to what is stored.
      await page.route("**" + pref, route => route.request().method() === "PATCH" ? route.fulfill({ status: 503, json: { error: "request_failed" } }) : route.continue());
      await toggle.click();
      await section.getByRole("button", { name: "Retry" }).waitFor();
      t.assert.equal(await toggle.isChecked(), enabled);
      await t.screenshot(page, "summary-not-saved", { caption: "A summary setting that was not saved says so beside its switch and offers Retry." });
      await page.unroute("**" + pref);
    }
    const saved = page.waitForResponse(response => response.url().endsWith(pref) && response.request().method() === "PATCH");
    await toggle.click();
    t.assert.equal((await saved).status(), 200);
    t.assert.equal((await (await page.request.get(new URL(pref, page.url()).href)).json()).enabled, !enabled);
    await page.reload();
    await toggle.waitFor();
    await waitForSummary();
    t.assert.equal(await toggle.isChecked(), !enabled);
    await page.close();
  }
}, { timeout: 300_000 });
