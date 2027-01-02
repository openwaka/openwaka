// Team creation, email invitations and reusable links lead to the overview. Signing in with a code on an invite or join page automatically joins the team.
import { test } from "../harness.mjs";

test("invite: a signed-out invitee signs in inline and joins without another click", async (t) => {
  const admin = await t.user("Iris Admin");
  const team = await t.team(admin, "Iris Team");
  const inviteeEmail = `${t.uid("e2e-")}@example.test`;

  // The admin invites from Members. Results show the email and Copy link. Read the invitation ID from the table to build /invite/<id>.
  const adminPage = await t.page(admin);
  await adminPage.goto("/members");
  await adminPage.getByRole("button", { name: "Invite people" }).first().click({ timeout: 60_000 });
  const inviteDialog = adminPage.getByRole("dialog");
  await inviteDialog.getByLabel("Emails").fill(inviteeEmail);
  await inviteDialog.getByRole("button", { name: "Send invitation" }).click();
  const result = inviteDialog.getByRole("list", { name: "Invitations" }).getByRole("listitem").filter({ hasText: inviteeEmail });
  await result.getByRole("button", { name: "Copy link" }).waitFor({ timeout: 30_000 });
  await t.screenshot(adminPage, "成员页-管理员发出邀请，结果里有「Copy link」");
  const [invitation] = await t.query(`select id from invitation where email = $1 and "organizationId" = $2 and status = 'pending'`, [
    inviteeEmail,
    team.id,
  ]);
  t.assert.ok(invitation, "pending invitation row");

  const page = await t.page(null);
  await page.goto(`/invite/${invitation.id}`);
  await page.getByText("Join Iris Team on Setall").first().waitFor({ timeout: 60_000 });
  await page.getByText(`Iris Admin invited ${inviteeEmail} as Member`).waitFor();
  t.assert.equal(await page.getByLabel("Work email").inputValue(), inviteeEmail, "invited email is prefilled");
  t.assert.equal(await page.getByLabel("Work email").getAttribute("readonly"), "", "invited email is read-only");
  await t.screenshot(page, "邀请页-未登录：团队、邀请人，邮箱已填好且只读");
  // Capture the same invitation in Chinese at mobile width for the change demo.
  const zhInvite = await t.page(null, { locale: "zh", viewport: { width: 390, height: 844 } });
  await zhInvite.goto(`/invite/${invitation.id}`);
  await zhInvite.getByText(/Iris Team/).first().waitFor({ timeout: 60_000 });
  await t.screenshot(zhInvite, "邀请页-未登录，中文 手机宽度");

  // Code sign-in automatically accepts the invitation, activates the team and opens the overview.
  const after = t.mailCursor();
  await page.getByRole("button", { name: "Continue with email" }).click();
  await page.getByLabel("Code").waitFor({ timeout: 60_000 });
  await t.screenshot(page, "邀请页-发码后在页上填验证码");
  const otp = await t.latestSignInCode(inviteeEmail, { after });
  await page.getByLabel("Code").fill(otp);
  await page.waitForURL((url) => url.pathname === "/chat", { timeout: 60_000 });
  await page.getByRole("heading", { name: "Chat", exact: true }).waitFor({ timeout: 60_000 });
  // Show the team-joined notice on entering web chat.
  await page.getByText("You joined Iris Team.").waitFor({ timeout: 30_000 });
  await page.waitForTimeout(500); // Wait for the toast to finish fading in before capturing it.
  await t.screenshot(page, "概览-受邀人登录后自动加入，提示条在输入框上方，不挡输入框");
  // In chat the toast sits above the message box, clear of it.
  const toastBox = await page.locator("[data-sonner-toast]").first().boundingBox();
  const messageBox = await page.getByRole("textbox", { name: "Message Setall" }).boundingBox();
  t.assert.ok(toastBox && messageBox && toastBox.y >= 0 && toastBox.y + toastBox.height < messageBox.y, `toast ${JSON.stringify(toastBox)} above message box ${JSON.stringify(messageBox)}`);
  // Members see only the team name, without a rename action.
  await page.getByText("Iris Team", { exact: true }).first().waitFor();
  t.assert.equal(await page.getByRole("button", { name: "Rename" }).count(), 0);
  await t.screenshot(page, "聊天应用-成员看到团队名，团队名没有「Rename」");

  const rows = await t.query(
    `select m.role, m."organizationId" from member m join "user" u on u.id = m."userId" where u.email = $1`,
    [inviteeEmail],
  );
  t.assert.deepEqual(rows, [{ role: "member", organizationId: team.id }], "joined the inviting team and no team of their own");
  t.assert.deepEqual(page.errors.filter((e) => !/\/api\/me\/context/.test(e)), []);
}, { timeout: 150_000 });

test("invite: a signed-in invitee joins with one button; a different account is asked to switch", async (t) => {
  const admin = await t.user("Wes Admin");
  const team = await t.team(admin, "Wes Team");

  // When signed in with the invited address, show Join team as the primary action and Decline as secondary.
  const kimEmail = `${t.uid("e2e-")}@example.test`;
  const kimInvite = await t.api(admin, "/api/auth/organization/invite-member", {
    method: "POST",
    body: { email: kimEmail, role: "member", organizationId: team.id },
  });
  const kim = await t.signIn(kimEmail, { name: "Kim" });
  const kimPage = await t.page(kim);
  await kimPage.goto(`/invite/${kimInvite.id}`);
  const join = kimPage.getByRole("button", { name: "Join team" });
  await join.waitFor({ timeout: 60_000 });
  await kimPage.getByRole("button", { name: "Decline" }).waitFor();
  await t.screenshot(kimPage, "邀请页-已登录的受邀人：一个「Join team」，「Decline」是次要操作");
  await join.click();
  await kimPage.waitForURL((url) => url.pathname === "/chat", { timeout: 60_000 });
  t.assert.equal((await t.query(`select id from member where "organizationId" = $1 and "userId" = $2`, [team.id, kim.userId])).length, 1);
  // Reopening an accepted email link takes the existing member straight to the overview.
  await kimPage.goto("/reminders");
  await kimPage.goto(`/invite/${kimInvite.id}`);
  await kimPage.waitForURL((url) => url.pathname === "/chat", { timeout: 60_000 });

  // After a decline, show the declined state with one button back to Waka.
  const declineEmail = `${t.uid("e2e-")}@example.test`;
  const declineInvite = await t.api(admin, "/api/auth/organization/invite-member", {
    method: "POST",
    body: { email: declineEmail, role: "member", organizationId: team.id },
  });
  const dee = await t.signIn(declineEmail, { name: "Dee" });
  const deePage = await t.page(dee);
  await deePage.goto(`/invite/${declineInvite.id}`);
  await deePage.getByRole("button", { name: "Decline" }).click({ timeout: 60_000 });
  await deePage.getByText("You declined this invitation.").waitFor({ timeout: 30_000 });
  await t.screenshot(deePage, "邀请页-拒绝后显示已拒绝和「Back to Setall」");
  t.assert.equal(await deePage.getByRole("button", { name: "Back to Setall" }).getAttribute("href"), "/");

  // For a different account, prompt for the invited email and hide the join action.
  const invitedEmail = `${t.uid("e2e-")}@example.test`;
  const invitation = await t.api(admin, "/api/auth/organization/invite-member", {
    method: "POST",
    body: { email: invitedEmail, role: "member", organizationId: team.id },
  });
  const other = await t.user("Otto");
  const page = await t.page(other);
  await page.goto(`/invite/${invitation.id}`);
  await page.getByText("This invitation is for a different account. Sign in with the invited email.").waitFor({ timeout: 60_000 });
  t.assert.equal(await page.getByRole("button", { name: "Join team" }).count(), 0);
  await t.screenshot(page, "邀请页-别的账号：提示换被邀请的邮箱登录，没有加入按钮");

  // Switching accounts signs out and returns to this page with the invited address prefilled for code sign-in.
  await page.getByRole("button", { name: "Sign in with another account" }).click();
  await page.getByLabel("Work email").waitFor({ timeout: 30_000 });
  t.assert.equal(await page.getByLabel("Work email").inputValue(), invitedEmail);
  await t.screenshot(page, "邀请页-换账号后回到收码登录，邮箱填好被邀请的那个");
  t.assert.deepEqual(await t.query(`select id from member where "organizationId" = $1 and "userId" = $2`, [team.id, other.userId]), []);
}, { timeout: 150_000 });

test("join link: a signed-out visitor sees the team, signs in on the page and joins", async (t) => {
  const admin = await t.user("Jo Admin");
  const team = await t.team(admin, "Jo Team");
  const { token } = await t.api(admin, `/api/orgs/${team.id}/invite-link`, { method: "POST" });

  // Anonymous callers can preview only the team name and avatar. Omit the team ID and member flag. An invalid token returns 404.
  const preview = await t.request(`/api/join/${token}`);
  t.assert.equal(preview.status, 200);
  t.assert.deepEqual(preview.json, { organization: { name: "Jo Team", logo: null } });
  t.assert.equal((await t.request(`/api/join/${"x".repeat(43)}`)).status, 404);

  const page = await t.page(null);
  await page.goto(`/join/${token}`);
  await page.getByText("Join Jo Team on Setall").first().waitFor({ timeout: 60_000 });
  t.assert.ok(new URL(page.url()).pathname.startsWith("/join/"), "stays on the join page instead of /login");
  t.assert.equal(await page.getByRole("button", { name: /WhatsApp/i }).count(), 0);
  await t.screenshot(page, "加入链接-未登录预览团队，就在页上登录", { caption: "Visitors sign in on the team join page." });
  // Capture the Chinese mobile layout for the change demo.
  const zhJoin = await t.page(null, { locale: "zh", viewport: { width: 390, height: 844 } });
  await zhJoin.goto(`/join/${token}`);
  await zhJoin.getByText(/Jo Team/).first().waitFor({ timeout: 60_000 });
  await t.screenshot(zhJoin, "加入链接-未登录，中文 手机宽度");

  const email = `${t.uid("e2e-")}@example.test`;
  const after = t.mailCursor();
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("button", { name: "Continue with email" }).click();
  await page.getByRole("button", { name: "Join team" }).waitFor();
  await t.screenshot(page, "加入链接-发码后填验证码，按钮是「Join team」");
  const otp = await t.latestSignInCode(email, { after });
  await page.getByLabel("Code").fill(otp);
  await page.waitForURL((url) => url.pathname === "/chat", { timeout: 60_000 });
  await page.getByText("Jo Team", { exact: true }).first().waitFor({ timeout: 60_000 });
  await page.getByText("You joined Jo Team.").waitFor({ timeout: 30_000 });
  await page.waitForTimeout(500); // Wait for the toast to finish fading in before capturing it.
  await t.screenshot(page, "概览-通过链接加入，提示「You joined Jo Team.」");
  const rows = await t.query(
    `select m.role, m."organizationId" from member m join "user" u on u.id = m."userId" where u.email = $1`,
    [email],
  );
  t.assert.deepEqual(rows, [{ role: "member", organizationId: team.id }], "joined as a member and no team of their own");

  // An existing member reopening the link goes straight to the overview.
  const adminPage = await t.page(admin);
  await adminPage.goto(`/join/${token}`);
  await adminPage.waitForURL((url) => url.pathname === "/chat", { timeout: 60_000 });

  // A signed-in nonmember clicks Join team.
  const lee = await t.user("Lee");
  const leePage = await t.page(lee);
  await leePage.goto(`/join/${token}`);
  await leePage.getByRole("button", { name: "Join team" }).waitFor({ timeout: 60_000 });
  await t.screenshot(leePage, "加入链接-已登录、还不是成员：一个「Join team」");
  await leePage.getByRole("button", { name: "Join team" }).click({ timeout: 60_000 });
  await leePage.waitForURL((url) => url.pathname === "/chat", { timeout: 60_000 });
  t.assert.equal((await t.query(`select role from member where "organizationId" = $1 and "userId" = $2`, [team.id, lee.userId]))[0]?.role, "member");

  // An invalid token shows an expired link.
  const bad = await t.page(null);
  await bad.goto(`/join/${"y".repeat(43)}`);
  await bad.getByText("This invite link no longer works. Ask an admin for a new one.").waitFor({ timeout: 60_000 });
  await t.screenshot(bad, "加入链接-令牌不对，提示链接失效");

  // A previously registered user can sign in after the invite is reset and continue to create their own team.
  const { email: lateEmail } = await t.user("Late visitor");
  const late = await t.page(null);
  await late.goto(`/join/${token}`);
  const lateAfter = t.mailCursor();
  await late.getByLabel("Work email").fill(lateEmail);
  await late.getByRole("button", { name: "Continue with email" }).click();
  const lateOtp = await t.latestSignInCode(lateEmail, { after: lateAfter });
  await t.api(admin, `/api/orgs/${team.id}/invite-link`, { method: "POST" });
  await late.getByLabel("Code").fill(lateOtp);
  await late.getByText("This invite link no longer works. Ask an admin for a new one.").waitFor({ timeout: 60_000 });
  await t.screenshot(late, "加入链接-登录途中管理员重置了链接：提示失效，「Continue」继续");
  await late.getByRole("button", { name: "Continue" }).click();
  await t.createTeamInBrowser(late, "Late Team");
  const lateTeams = await t.query(
    `select o.name, m.role from member m join organization o on o.id = m."organizationId" join "user" u on u.id = m."userId" where u.email = $1`,
    [lateEmail],
  );
  t.assert.deepEqual(lateTeams, [{ name: "Late Team", role: "admin" }]);
  t.assert.deepEqual(page.errors.filter((e) => !/\/api\/me\/context/.test(e)), []);
}, { timeout: 180_000 });

test("Setup stops prompting for a first task after a retained web chat message", async (t) => {
  const owner = await t.user("Setup Owner");
  const team = await t.team(owner, "Studio");
  const [{ id: memberId }] = await t.query(
    'SELECT id FROM member WHERE "organizationId" = $1 AND "userId" = $2',
    [team.id, owner.userId],
  );
  const page = await t.page(owner);
  const prompt = page.getByText("Have Setall do one thing", { exact: true });
  const finish = page.getByRole("button", { name: "Finish setup", exact: true });
  await page.goto("/setup");
  await prompt.waitFor({ timeout: 60_000 });
  await t.screenshot(page, "first-task-visible");

  await t.query(`INSERT INTO chat_state_lists (key_prefix, list_key, value) VALUES ('web', $1, $2)`, [
    `msg-history:web:${memberId}:chat`,
    JSON.stringify({
      id: "setup-e2e-first-message",
      author: { userId: memberId, isMe: false },
      text: "Show me this week's orders.",
      metadata: { dateSent: new Date().toISOString() },
    }),
  ]);
  await page.goto("/account");
  await page.goto("/setup");
  await finish.waitFor({ timeout: 60_000 });
  t.assert.equal(await prompt.count(), 0);
  await page.reload();
  await finish.waitFor({ timeout: 60_000 });
  t.assert.equal(await prompt.count(), 0);
  t.assert.deepEqual(page.errors, []);
  await t.screenshot(page, "first-task-cleared-after-reload");
}, { timeout: 120_000 });
