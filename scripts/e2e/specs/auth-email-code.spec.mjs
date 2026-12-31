// Test single-screen sign-in and registration by email code, wrong codes, resend cooldowns, automatic team creation on first sign-in, landing on the overview and removal of password auth endpoints.
import { test } from "../harness.mjs";

/** Six digits different from the real code. */
function wrongCode(code) {
  return code === "000000" ? "111111" : "000000";
}

test("auth: an unknown email signs up by code on one screen, names the team and lands on setup", async (t) => {
  const page = await t.page(null);
  const email = `${t.uid("e2e-")}@example.test`;
  await page.goto("/login");
  await page.getByLabel("Work email").waitFor();
  t.assert.equal(await page.getByRole("button", { name: /WhatsApp/i }).count(), 0);
  await t.screenshot(page, "登录页-空表单", { caption: "Email sign-in with the WhatsApp chat channel configured." });
  const sentAt = t.mailCursor();
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("button", { name: "Continue with email" }).click();

  // Show the code field beneath the read-only email with a Change action, all on one screen.
  const code = page.getByLabel("Code from your email");
  await code.waitFor({ timeout: 60_000 });
  t.assert.equal(await page.getByLabel("Work email").inputValue(), email);
  t.assert.equal(await page.getByLabel("Work email").getAttribute("readonly"), "", "email is read-only while entering the code");
  await page.getByRole("button", { name: "Change" }).waitFor();
  t.assert.equal(await code.getAttribute("autocomplete"), "one-time-code");
  t.assert.equal(await code.getAttribute("inputmode"), "numeric");

  // Immediately after sending, disable Resend and show the cooldown countdown.
  const resend = page.getByRole("button", { name: /^Resend in \d+s$/ });
  await resend.waitFor();
  t.assert.equal(await resend.isDisabled(), true, "resend is disabled during the cooldown");
  await t.screenshot(page, "登录页-发码后同屏出现6格验证码，邮箱只读带「Change」，重发在倒计时");

  // Check visible keyboard focus: Tab from the code field to Continue and look for a solid focus outline.
  await code.focus();
  await page.keyboard.press("Tab");
  t.assert.equal(
    await page.evaluate(() => [document.activeElement?.textContent, getComputedStyle(document.activeElement).outlineStyle].join("|")),
    "Continue|solid",
  );

  const otp = await t.latestSignInCode(email, { after: sentAt });

  // Change and return to the same address during cooldown. Reopen the code field with the previous code still valid and send no new email.
  await page.getByRole("button", { name: "Change" }).click();
  await page.getByRole("button", { name: "Continue with email" }).click();
  await code.waitFor();
  await page.getByRole("button", { name: /^Resend in \d+s$/ }).waitFor();
  t.assert.equal(t.mail.messages.slice(sentAt).filter((m) => m.to === email).length, 1, "no second code within the cooldown");

  // Switch A to B and back to A. Cooldowns are per address, so A receives no second email within 30 seconds.
  const other = `${t.uid("e2e-")}@example.test`;
  await page.getByRole("button", { name: "Change" }).click();
  await page.getByLabel("Work email").fill(other);
  await page.getByRole("button", { name: "Continue with email" }).click();
  await code.waitFor();
  await t.latestSignInCode(other, { after: sentAt });
  await page.getByRole("button", { name: "Change" }).click();
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("button", { name: "Continue with email" }).click();
  await code.waitFor();
  await page.getByRole("button", { name: /^Resend in \d+s$/ }).waitFor();
  t.assert.equal(t.mail.messages.slice(sentAt).filter((m) => m.to === email).length, 1, "A -> B -> A does not resend to A");
  await t.screenshot(page, "登录页-换成别的邮箱再换回来，30秒内不重发，仍在倒计时");

  // The hidden caret stays at the end. Arrow keys cannot move it, and new digits append.
  await code.fill("13");
  await code.press("ArrowLeft");
  await code.press("Home");
  await code.pressSequentially("4");
  t.assert.equal(await code.inputValue(), "134");

  // Clicking Continue with an incomplete code shows an inline error without sending a request.
  await code.fill(otp.slice(0, 2));
  await t.screenshot(page, "登录页-验证码填了两位");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "Enter the 6-digit code." }).waitFor();
  await t.screenshot(page, "登录页-没填满就点继续，就地提示填满6位");

  // Six digits submit automatically. A wrong code shows an error and clears the field without creating an account or leaving sign-in.
  await code.fill(wrongCode(otp));
  await page.getByRole("alert").filter({ hasText: "That code is not right. Try again." }).waitFor();
  t.assert.equal(await code.inputValue(), "");
  t.assert.ok(new URL(page.url()).pathname.startsWith("/login"));
  t.assert.deepEqual(await t.query(`select id from "user" where email = $1`, [email]), []);
  await t.screenshot(page, "登录页-错码自动提交后提示不对并清空");

  // After the cooldown, resend to invalidate the old code. Entering it prompts for the latest email.
  const resendAfter = t.mailCursor();
  await page.getByRole("button", { name: "Resend", exact: true }).click({ timeout: 45_000 });
  await page.getByText("Code sent again").waitFor();
  await t.screenshot(page, "登录页-冷却过后重新发送，提示已重发");
  const latest = await t.latestSignInCode(email, { after: resendAfter });
  if (latest !== otp) {
    await code.fill(otp);
    await page.getByRole("alert").filter({ hasText: "That code is not right. Use the code from the latest email." }).waitFor();
    await t.screenshot(page, "登录页-填了旧码，提示用最新一封邮件里的码");
  }

  // A valid code (including pasted spaces) signs in and registers a verified email. With no team, the account names one.
  await code.fill(`${latest.slice(0, 3)} ${latest.slice(3)}`);
  await page.waitForURL((url) => url.pathname === "/onboarding/org", { timeout: 60_000 });
  const [user] = await t.query(`select id, "emailVerified" from "user" where email = $1`, [email]);
  t.assert.ok(user, "account created on first sign-in");
  t.assert.equal(user.emailVerified, true);
  t.assert.equal((await t.query(`select id from member where "userId" = $1`, [user.id])).length, 0, "no team before it is named");
  await page.getByLabel("Team name").fill("Acme Ops");
  await t.screenshot(page, "create-team", { caption: "A new account names its team before entering Setall." });
  await page.getByRole("button", { name: "Create and continue" }).click();
  await page.waitForURL((url) => url.pathname === "/setup", { timeout: 60_000 });
  const teams = await t.query(
    `select o.id, o.name, m.role from member m join organization o on o.id = m."organizationId" where m."userId" = $1`,
    [user.id],
  );
  t.assert.deepEqual(teams.map(({ name, role }) => ({ name, role })), [{ name: "Acme Ops", role: "admin" }]);
  await page.getByRole("heading", { name: "Get Setall working for your team", exact: true }).waitFor({ timeout: 60_000 });
  await page.getByText("Acme Ops", { exact: true }).first().waitFor();
  // Signing in again does not create another team.
  await page.context().clearCookies({ name: /session/ });
  await t.signInInBrowser(page, email);
  await page.waitForURL((url) => url.pathname === "/chat", { timeout: 60_000 });
  t.assert.equal((await t.query(`select id from member where "userId" = $1`, [user.id])).length, 1, "no second team on the next sign-in");
  t.assert.deepEqual(page.errors.filter((e) => !/\/api\/me\/context/.test(e)), []);
}, { timeout: 240_000 });

test("auth: after too many wrong codes the page asks for a new code until it is resent", async (t) => {
  const page = await t.page(null);
  const email = `${t.uid("e2e-")}@example.test`;
  await page.goto("/login");
  const sentAt = t.mailCursor();
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("button", { name: "Continue with email" }).click();
  const code = page.getByLabel("Code from your email");
  await code.waitFor({ timeout: 60_000 });
  const otp = await t.latestSignInCode(email, { after: sentAt });

  // Keep entering wrong codes until the server deletes the code and returns 403 TOO_MANY_ATTEMPTS.
  const tooMany = page.getByRole("alert").filter({ hasText: "Too many wrong codes. Send a new one." });
  for (let attempt = 0; attempt < 5 && !(await tooMany.isVisible()); attempt += 1) {
    await code.fill(wrongCode(otp));
    await page.getByRole("alert").waitFor();
    await t.waitFor(async () => !(await page.getByRole("button", { name: "Verifying…" }).isVisible()));
  }
  await tooMany.waitFor();

  // Even the correct code no longer submits. Keep the same message, disable Continue and enable Resend immediately.
  const requests = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/auth/sign-in/email-otp")) requests.push(request.url());
  });
  await code.fill(otp);
  await page.waitForTimeout(800);
  t.assert.deepEqual(requests, [], "no sign-in request after too many attempts");
  await tooMany.waitFor();
  t.assert.equal(await page.getByRole("button", { name: "Continue", exact: true }).isDisabled(), true);
  const resend = page.getByRole("button", { name: "Resend", exact: true });
  t.assert.equal(await resend.isDisabled(), false);
  t.assert.ok(new URL(page.url()).pathname.startsWith("/login"));
  await t.screenshot(page, "登录页-试错太多后填对的码也不提交，一直提示重新发送");

  // Sign in with the new code after resending.
  const resendAfter = t.mailCursor();
  await resend.click();
  await page.getByText("Code sent again").waitFor();
  const latest = await t.latestSignInCode(email, { after: resendAfter });
  await code.fill(latest);
  await page.waitForURL((url) => url.pathname === "/onboarding/org", { timeout: 60_000 });
  t.assert.deepEqual(page.errors.filter((e) => !/\/api\/me\/context|HTTP 403|HTTP 400/.test(e)), []);
}, { timeout: 150_000 });

test("auth: zh copy at phone width (screenshots for the change demo)", async (t) => {
  // Capture the Chinese sign-up-to-Chat-apps flow at 390px for the change demo. This case takes screenshots only.
  const page = await t.page(null, { locale: "zh", viewport: { width: 390, height: 844 } });
  const email = `${t.uid("e2e-")}@example.test`;
  await page.goto("/login");
  await page.locator('input[name="email"]').waitFor({ timeout: 60_000 });
  await t.screenshot(page, "中文 手机宽度-登录页");
  const after = t.mailCursor();
  await page.locator('input[name="email"]').fill(email);
  await page.locator('button[type="submit"]').click();
  const code = page.locator('input[name="code"]');
  await code.waitFor({ timeout: 60_000 });
  await t.screenshot(page, "中文 手机宽度-发码后同屏填验证码");
  const otp = await t.latestSignInCode(email, { after });
  await code.fill(wrongCode(otp));
  await page.getByRole("alert").waitFor();
  await t.screenshot(page, "中文 手机宽度-错码提示");
  await code.fill(otp);
  await page.waitForURL((url) => url.pathname === "/onboarding/org", { timeout: 60_000 });
  await page.getByLabel("团队名称").waitFor({ timeout: 60_000 });
  await t.screenshot(page, "中文 手机宽度-给团队起名");
}, { timeout: 150_000 });

test("auth: a new visitor signs in by email and returns to Chat apps to link WhatsApp", async (t) => {
  const page = await t.page(null);
  const email = `${t.uid("e2e-")}@example.test`;
  const visited = [];
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) visited.push(new URL(frame.url()).pathname);
  });
  const connectPath = "/channels?connect=whatsapp";
  await page.goto(connectPath);
  await page.waitForURL((url) => url.pathname === "/login" && url.searchParams.get("next") === connectPath, { timeout: 60_000 });
  const after = t.mailCursor();
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("button", { name: "Continue with email", exact: true }).click();
  const otp = await t.latestSignInCode(email, { after });
  await page.getByLabel("Code").fill(otp);
  await page.waitForURL((url) => url.pathname === "/channels", { timeout: 60_000 });
  const dialog = page.getByRole("dialog", { name: "WhatsApp" });
  const send = dialog.getByRole("link", { name: "Open WhatsApp and send" });
  await send.waitFor({ timeout: 60_000 });
  const code = new URL(await send.getAttribute("href")).searchParams.get("text");
  t.assert.match(code, /^WAKA(?:-[A-Z0-9]{4}){4}$/);
  await t.screenshot(page, "link-whatsapp", { caption: "After email sign-in, the member can send the one-time code to link WhatsApp." });
  const teams = await t.query(
    `select o.name, m.role from member m join organization o on o.id = m."organizationId" join "user" u on u.id = m."userId" where u.email = $1`,
    [email],
  );
  t.assert.deepEqual(teams, [{ name: "Default", role: "admin" }]);
  t.assert.ok(!visited.includes("/onboarding/org"), `never went through /onboarding/org: ${visited.join(" → ")}`);
  t.assert.deepEqual(page.errors.filter((e) => !/\/api\/me\/context/.test(e)), []);
}, { timeout: 150_000 });

test("auth: password sign-in and sign-up endpoints are gone; only sign-in codes are sent", async (t) => {
  const existing = await t.user("Pat");
  const fresh = `${t.uid("e2e-")}@example.test`;
  const attempts = [
    ["/api/auth/sign-up/email", fresh],
    ["/api/auth/sign-in/email", existing.email],
  ];
  for (const [path, email] of attempts) {
    const res = await t.request(path, { method: "POST", body: { email, password: "correct horse battery staple", name: "Pat" } });
    // Password endpoints are in disabledPaths. Return 404 without a session.
    t.assert.equal(res.status, 404, `${path} -> ${res.status} ${res.text.slice(0, 200)}`);
    t.assert.equal(res.headers.getSetCookie().length, 0, `${path} sets no cookie`);
  }
  t.assert.deepEqual(await t.query(`select id from "user" where email = $1`, [fresh]), [], "password sign-up created no account");
  t.assert.deepEqual(await t.query(`select a.id from account a join "user" u on u.id = a."userId" where u.email = $1 and a.password is not null`, [existing.email]), []);
  // Send only sign-in codes. Reject types for password reset or email verification.
  const reset = await t.request("/api/auth/email-otp/send-verification-otp", {
    method: "POST",
    body: { email: existing.email, type: "forget-password" },
  });
  t.assert.equal(reset.status, 400, `forget-password code -> ${reset.status} ${reset.text.slice(0, 200)}`);
  // The API also rejects a wrong code without creating a session.
  const sentAt = t.mailCursor();
  const sent = await t.request("/api/auth/email-otp/send-verification-otp", { method: "POST", body: { email: existing.email, type: "sign-in" } });
  t.assert.equal(sent.status, 200);
  const otp = await t.latestSignInCode(existing.email, { after: sentAt });
  const bad = await t.request("/api/auth/sign-in/email-otp", { method: "POST", body: { email: existing.email, otp: wrongCode(otp) } });
  t.assert.notEqual(bad.status, 200);
  t.assert.equal(bad.headers.getSetCookie().filter((c) => /session_token=[^;]/.test(c)).length, 0, "no session cookie for a wrong code");
});

test("auth: 429s from the per-email cap and from the Vercel WAF show their own messages", async (t) => {
  // Vercel handles rate limiting. Its WAF returns a plain-text 429 Too Many Requests per IP. For the per-email limit, the app queries the WAF and returns
  // 429 SIGN_IN_CODE_EMAIL_LIMIT. Neither runs under next dev, so intercept both responses in the browser to check the UI.
  const emailCap = (route) =>
    route.fulfill({
      status: 429,
      contentType: "application/json",
      body: JSON.stringify({ code: "SIGN_IN_CODE_EMAIL_LIMIT", message: "Too many sign-in codes for this email" }),
    });
  const waf = (route) => route.fulfill({ status: 429, contentType: "text/plain; charset=utf-8", body: "Too Many Requests\n" });
  const email = `${t.uid("e2e-")}@example.test`;
  const sentAt = t.mailCursor();

  // At the hourly limit for an address, show an inline message and stay on the email step without sending mail.
  const page = await t.page(null);
  await page.route("**/api/auth/email-otp/send-verification-otp", emailCap);
  await page.goto("/login");
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("button", { name: "Continue with email" }).click();
  await page.getByRole("alert").filter({ hasText: "Too many codes sent to this email. Try again in an hour." }).waitFor();
  t.assert.equal(await page.getByLabel("Code from your email").count(), 0, "stays on the email step");
  await t.screenshot(page, "per-email-limit-en", { caption: "同一个邮箱一小时内已收 5 封验证码（模拟的 429 SIGN_IN_CODE_EMAIL_LIMIT）：就地提示一小时后再试，停在填邮箱这一步" });

  const zh = await t.page(null, { locale: "zh" });
  await zh.route("**/api/auth/email-otp/send-verification-otp", emailCap);
  await zh.goto("/login");
  await zh.locator('input[name="email"]').fill(email);
  await zh.locator('button[type="submit"]').click();
  await zh.getByRole("alert").filter({ hasText: "这个邮箱收到的验证码太多了，请一小时后再试。" }).waitFor();
  await t.screenshot(zh, "per-email-limit-zh", { caption: "中文界面的同一提示" });

  // The WAF's per-IP limit returns a plain-text 429 without a code. Use the status to prompt the user to retry later.
  await page.unroute("**/api/auth/email-otp/send-verification-otp");
  await page.route("**/api/auth/email-otp/send-verification-otp", waf);
  await page.getByRole("button", { name: "Continue with email" }).click();
  await page.getByRole("alert").filter({ hasText: "Too many attempts. Wait a few minutes and try again." }).waitFor();
  t.assert.equal(await page.getByLabel("Code from your email").count(), 0, "stays on the email step");
  await t.screenshot(page, "waf-send-en", { caption: "同一 IP 发码超过 WAF 的限额（模拟的纯文本 429）：提示稍后再试" });

  await zh.unroute("**/api/auth/email-otp/send-verification-otp");
  await zh.route("**/api/auth/email-otp/send-verification-otp", waf);
  await zh.locator('button[type="submit"]').click();
  await zh.getByRole("alert").filter({ hasText: "操作太频繁了，请稍等几分钟再试。" }).waitFor();
  await t.screenshot(zh, "waf-send-zh", { caption: "中文界面的同一提示" });
  t.assert.equal(t.mail.messages.slice(sentAt).filter((m) => m.to === email).length, 0, "no code email");

  // If the WAF blocks code submission, show the same message and keep the code step open. Retry with the same code once unblocked.
  await page.unroute("**/api/auth/email-otp/send-verification-otp");
  await page.route("**/api/auth/sign-in/email-otp", waf);
  await page.goto("/login");
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("button", { name: "Continue with email" }).click();
  const code = await t.latestSignInCode(email, { after: sentAt });
  await page.getByLabel("Code from your email").fill(code);
  await page.getByRole("alert").filter({ hasText: "Too many attempts. Wait a few minutes and try again." }).waitFor();
  await t.screenshot(page, "waf-verify-en", { caption: "填验证码时同一 IP 超过 WAF 的限额（模拟的纯文本 429）：留在验证码这一步，提示稍后再试" });
  await page.unroute("**/api/auth/sign-in/email-otp");
  // Clear the code field on error. The blocked request never reached the server or counted as a guess, so the same code still works.
  await page.getByLabel("Code from your email").fill(code);
  await page.waitForURL((url) => url.pathname === "/onboarding/org", { timeout: 60_000 });
  t.assert.deepEqual(page.errors.filter((e) => !/\/api\/me\/context|HTTP 429|status of 429/.test(e)), []);
}, { timeout: 150_000 });

test("auth: a send rejected by the bot check (BotID 403) shows a plain message", async (t) => {
  // BotID returns a human verdict under next dev. To cover the Vercel-only check, intercept the send-code response in the browser
  // and return the captcha plugin's 403 VERIFICATION_FAILED to verify the message.
  const verificationFailed = (route) =>
    route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({ code: "VERIFICATION_FAILED", message: "Captcha verification failed" }),
    });
  const email = `${t.uid("e2e-")}@example.test`;
  const sentAt = t.mailCursor();

  const page = await t.page(null);
  await page.route("**/api/auth/email-otp/send-verification-otp", verificationFailed);
  await page.goto("/login");
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("button", { name: "Continue with email" }).click();
  await page.getByRole("alert").filter({ hasText: "We could not verify this request. Refresh the page and try again." }).waitFor();
  t.assert.equal(await page.getByLabel("Code from your email").count(), 0, "stays on the email step");
  await t.screenshot(page, "bot-check-en", { caption: "BotID 判成机器人（模拟的 403 VERIFICATION_FAILED）：就地提示刷新后重试" });

  const zh = await t.page(null, { locale: "zh" });
  await zh.route("**/api/auth/email-otp/send-verification-otp", verificationFailed);
  await zh.goto("/login");
  await zh.locator('input[name="email"]').fill(email);
  await zh.locator('button[type="submit"]').click();
  await zh.getByRole("alert").filter({ hasText: "没能确认是你本人在操作。请刷新页面后重试。" }).waitFor();
  await t.screenshot(zh, "bot-check-zh", { caption: "中文界面的同一提示" });
  t.assert.equal(t.mail.messages.slice(sentAt).filter((m) => m.to === email).length, 0);

  // Once unblocked, the same address can receive a code and sign in under next dev.
  await page.unroute("**/api/auth/email-otp/send-verification-otp");
  await t.signInInBrowser(page, email);
  await page.waitForURL((url) => url.pathname === "/onboarding/org", { timeout: 60_000 });
}, { timeout: 150_000 });
