// Check user.locale and email language. Each message uses a single language appropriate to its delivery context.
// Sign-in codes use the requesting page's language. Invitations use the inviter's account locale.
import { test } from "../harness.mjs";

const hasChinese = (value) => /[一-鿿]/.test(value);

async function accountLocale(t, email) {
  const [row] = await t.query(`select locale from "user" where email = $1`, [email]);
  return row?.locale ?? null;
}

test("locale: switching to Chinese is saved on the account; the invite email follows it", async (t) => {
  const admin = await t.user("Lin Admin");
  const team = await t.team(admin, "Lin Team");
  const member = await t.member(admin, team, "Bo Member");
  t.assert.equal(await accountLocale(t, member.email), null, "API sign-in does not set a language");

  // On the first workbench visit, save the page language if the account has none.
  const page = await t.page(admin);
  await page.goto("/account");
  await page.getByRole("heading", { name: "Profile" }).first().waitFor({ timeout: 60_000 });
  await t.waitFor(async () => (await accountLocale(t, admin.email)) === "en", { message: "page language reported to the account" });

  // Choosing Chinese in the account page's language picker updates both the UI and the account.
  await page.getByRole("combobox", { name: "Language" }).click();
  await page.getByRole("option", { name: "简体中文" }).click();
  await page.getByRole("heading", { name: "个人资料" }).first().waitFor();
  await t.waitFor(async () => (await accountLocale(t, admin.email)) === "zh", { message: "account language saved as zh" });
  await t.screenshot(page, "account-zh");

  // This invitation API request has no language cookie. Use the inviter's saved Chinese locale for the email.
  const invitee = `${t.uid("e2e-")}@example.test`;
  let since = t.mail.cursor();
  await t.api(admin, "/api/auth/organization/invite-member", { method: "POST", body: { email: invitee, role: "member", organizationId: team.id } });
  const invite = await t.mail.waitFor((m) => m.to === invitee, { since, message: "invitation email" });
  t.assert.equal(invite.subject, `Lin Admin (${admin.email}) 邀请你加入 Setall 上的团队「Lin Team」`);
  t.assert.match(invite.text, /以成员身份加入/);
  t.assert.doesNotMatch(`${invite.subject}\n${invite.text}`, /invited|Sign in/);

  // Switching to English in the sidebar account menu updates the account and subsequent invitation emails.
  await page.getByRole("button", { name: "账号菜单" }).click();
  await page.getByRole("menuitem", { name: "English" }).click();
  await page.getByRole("heading", { name: "Profile" }).first().waitFor();
  await t.waitFor(async () => (await accountLocale(t, admin.email)) === "en", { message: "account language saved as en" });
  const second = `${t.uid("e2e-")}@example.test`;
  since = t.mail.cursor();
  await t.api(admin, "/api/auth/organization/invite-member", { method: "POST", body: { email: second, role: "admin", organizationId: team.id } });
  const english = await t.mail.waitFor((m) => m.to === second, { since, message: "second invitation email" });
  t.assert.equal(english.subject, `Lin Admin (${admin.email}) invited you to join Lin Team on Setall`);
  t.assert.ok(!hasChinese(english.text));
  t.assert.deepEqual(page.errors, []);
}, { timeout: 150_000 });

test("locale: a sign-in code asked for on a Chinese page is in Chinese, and the new account keeps that language", async (t) => {
  const page = await t.page(null, { locale: "zh" });
  const email = `${t.uid("e2e-")}@example.test`;
  await page.goto("/login");
  const since = t.mail.cursor();
  await page.getByLabel("工作邮箱").fill(email);
  await page.getByRole("button", { name: "继续" }).click();
  await page.getByLabel("邮件里的验证码").waitFor({ timeout: 60_000 });
  const mail = await t.mail.waitFor((m) => m.to === email, { since, message: "sign-in code email" });
  const code = /^(\d{6}) 是你的 Setall 验证码$/.exec(mail.subject)?.[1];
  t.assert.ok(code, `Chinese subject with the code first: ${mail.subject}`);
  t.assert.match(mail.text, new RegExp(`验证码是 ${code}，10 分钟内有效`));
  t.assert.doesNotMatch(mail.text, /sign-in code|expires/);

  await page.getByLabel("验证码").fill(code);
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 60_000 });
  t.assert.equal(await accountLocale(t, email), "zh", "sign-up stores the page language");

  // A code request for the same account from an English page produces an English email regardless of the account locale.
  const englishSince = t.mail.cursor();
  const sent = await t.request("/api/auth/email-otp/send-verification-otp", {
    method: "POST",
    body: { email, type: "sign-in" },
    headers: { cookie: "waka_locale=en" },
  });
  t.assert.equal(sent.status, 200);
  const english = await t.mail.waitFor((m) => m.to === email, { since: englishSince, message: "English sign-in code email" });
  t.assert.match(english.subject, /^\d{6} is your Setall sign-in code$/);
  t.assert.ok(!hasChinese(english.text));
  t.assert.deepEqual(page.errors.filter((e) => !/\/api\/me\/context/.test(e)), []);

  // Sign in from another browser with an English cookie. Apply the account's Chinese locale and preserve it on the account.
  const user = await t.signIn(email);
  await t.team(user, "Zh Team");
  const other = await t.page(user, { locale: "en" });
  await other.goto("/account");
  await other.getByRole("heading", { name: "个人资料" }).first().waitFor({ timeout: 60_000 });
  t.assert.equal(await accountLocale(t, email), "zh");
  t.assert.deepEqual(other.errors.filter((e) => !/\/api\/me\/context/.test(e)), []);
}, { timeout: 150_000 });
