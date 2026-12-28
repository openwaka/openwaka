import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "../harness.mjs";

const sharp = createRequire(new URL("../../../apps/web/package.json", import.meta.url))("sharp");

for (const [locale, width] of [["en", 1440], ["zh", 375]]) {
  test(`member pictures: upload, replace and remove in Profile and a teammate's Members page (${locale})`, async t => {
    const owner = await t.user("Photo Owner");
    const team = await t.team(owner, "Picture Studio");
    const peer = await t.member(owner, team, "Photo Teammate");
    const page = await t.page(owner, { locale, viewport: { width, height: 900 } });
    const teammate = await t.page(peer, { locale, viewport: { width, height: 900 } });
    const selector = `img[src^="/api/members/${owner.userId}/photo?v="]`;
    const original = await sharp({ create: { width: 320, height: 180, channels: 3, background: "#df7136" } }).png().toBuffer();
    const replacement = await sharp(original).negate().png().toBuffer();
    await page.goto("/account");
    await page.locator("#account-name").waitFor();
    const baseline = await page.locator("#account-name").boundingBox();
    await t.screenshot(page, `profile-initial-${locale}`, { caption: "Without an uploaded picture, the existing colored initial stays." });
    for (const [name, buffer] of [["uploaded", original], ["replaced", replacement]]) {
      const previous = await page.locator(`main ${selector}`).count() ? await page.locator(`main ${selector}`).getAttribute("src") : null;
      const saved = page.waitForResponse(response => response.url().endsWith("/api/me/photo") && response.request().method() === "PUT");
      await page.getByTestId("member-avatar-input").setInputFiles({ name: "picture.png", mimeType: "image/png", buffer });
      t.assert.equal((await saved).status(), 200);
      await page.locator(`main ${selector}`).waitFor();
      await t.waitFor(() => page.locator(`main ${selector}`).getAttribute("src").then(value => value !== previous), { message: "new picture version" });
      await t.waitFor(() => page.locator(`main ${selector}`).evaluate(img => img.complete && img.naturalWidth === 128), { message: "profile picture decoded" });
      const source = await page.locator(`main ${selector}`).getAttribute("src");
      await teammate.goto("/members");
      await teammate.locator(`${selector}:visible`).waitFor();
      await t.waitFor(() => teammate.locator(selector).first().getAttribute("src").then(value => value === source), { message: "teammate sees current version" });
      await t.screenshot(page, `profile-${name}-${locale}`, { caption: `Profile with the ${name} picture, ${locale === "zh" ? "Chinese at 375 px" : "desktop"}.` });
      await t.screenshot(teammate, `members-${name}-${locale}`, { caption: "Another member sees the same picture on Members." });
      if (width < 400) await page.getByRole("button", { name: "打开导航", exact: true }).click();
      await page.getByRole("button", { name: locale === "zh" ? "账号菜单" : "Account menu", exact: true }).click();
      await t.waitFor(() => page.locator(selector).count().then(count => count >= 3), { message: "picture in account menu" });
      await t.screenshot(page, `menu-${name}-${locale}`, { caption: "The account menu uses the saved member picture." });
      await page.keyboard.press("Escape");
      if (width < 400) await page.keyboard.press("Escape");
      t.assert.equal((await page.locator("#account-name").boundingBox()).y, baseline.y, "no layout shift");
    }
    // The hosting platform refuses request bodies over 4.5 MB, so the browser shrinks a larger picture first.
    const large = await sharp(randomBytes(1500 * 1500 * 3), { raw: { width: 1500, height: 1500, channels: 3 } }).png().toBuffer();
    t.assert.ok(large.length > 5_000_000 && large.length < 10_000_000, "a picture between the two limits");
    const before = await page.locator(`main ${selector}`).getAttribute("src");
    const shrunk = page.waitForResponse(response => response.url().endsWith("/api/me/photo") && response.request().method() === "PUT");
    await page.getByTestId("member-avatar-input").setInputFiles({ name: "large.png", mimeType: "image/png", buffer: large });
    const response = await shrunk;
    t.assert.equal(response.status(), 200);
    const sent = Number((await response.request().allHeaders())["content-length"]);
    t.assert.ok(sent > 0 && sent < 4 * 1024 * 1024, `sent ${sent} bytes`);
    await t.waitFor(() => page.locator(`main ${selector}`).getAttribute("src").then(value => value !== before), { message: "large picture saved" });
    // A failed image keeps the original initial and the exact same layout.
    await page.route("**/api/members/*/photo?*", route => route.fulfill({ status: 404, body: "" }));
    const failedImage = page.waitForResponse(response => response.url().includes(`/api/members/${owner.userId}/photo?`) && response.status() === 404);
    await page.reload();
    await failedImage;
    await page.getByTestId("member-avatar-input").waitFor({ state: "attached" });
    await t.waitFor(() => page.locator(`main ${selector}`).count().then(count => count === 0), { message: "failed image falls back" });
    await t.screenshot(page, `profile-fallback-${locale}`, { caption: "An unavailable image falls back to the same colored initial without moving the form." });
    await page.unroute("**/api/members/*/photo?*");
    await page.getByRole("button", { name: locale === "zh" ? "移除" : "Remove", exact: true }).click();
    await t.waitFor(() => page.locator(`main ${selector}`).count().then(count => count === 0), { message: "initial restored" });
    await teammate.reload();
    await teammate.getByText("Photo Owner", { exact: true }).first().waitFor({ state: "attached" });
    t.assert.equal(await teammate.locator(selector).count(), 0);
    await t.screenshot(page, `profile-removed-${locale}`, { caption: "Removing the picture restores the original initial." });
    await t.screenshot(teammate, `members-removed-${locale}`, { caption: "The teammate's Members page also returns to the initial." });
    t.assert.deepEqual(page.errors, []);
    t.assert.deepEqual(teammate.errors, []);
  }, { timeout: 240_000 });
}
