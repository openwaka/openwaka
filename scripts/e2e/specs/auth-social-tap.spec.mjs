import { test } from "../harness.mjs";

test("auth: repeated taps on a provider button start one sign-in", async (t) => {
  const web = await t.stack.startWeb("social-tap", { GOOGLE_CLIENT_ID: "google-e2e", GOOGLE_CLIENT_SECRET: "google-e2e-secret" });
  try {
    const page = await t.page(null);
    let requests = 0;
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await page.route("**/api/auth/sign-in/social", async (route) => {
      requests += 1;
      await held;
      await route.fulfill({ status: 429, contentType: "text/plain", body: "Too Many Requests" });
    });
    await page.goto(web.url + "/login");
    const google = page.getByRole("button", { name: "Continue with Google" });
    await google.waitFor({ timeout: 60_000 });
    const box = await google.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { clickCount: 4, delay: 20 });
    await t.waitFor(() => requests > 0);
    t.assert.equal(await google.isDisabled(), true, "the button must stay disabled while the provider page opens");
    await t.screenshot(page, "provider-opening", { caption: "点一次后按钮置灰，等待跳转，重复点击不再发请求。" });
    release();
    await page.getByRole("alert").first().waitFor();
    t.assert.equal(requests, 1, "repeated taps must send one request");
    t.assert.equal(await google.isDisabled(), false, "a failed attempt can be retried");
  } finally {
    await web.stop();
  }
}, { timeout: 120_000 });
