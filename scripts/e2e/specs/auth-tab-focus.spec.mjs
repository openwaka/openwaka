import { test } from "../harness.mjs";

for (const entry of ["login", "invite", "join"]) {
  test(`auth: ${entry} preserves the code form during tab-focus session refresh`, async (t) => {
    const email = `${t.uid("focus-")}@example.test`;
    let path = "/login";
    let team;
    if (entry !== "login") {
      const admin = await t.user("Focus Admin");
      team = await t.team(admin, "Focus Team");
      if (entry === "invite") {
        const invitation = await t.api(admin, "/api/auth/organization/invite-member", {
          method: "POST", body: { email, role: "member", organizationId: team.id },
        });
        path = `/invite/${invitation.id}`;
      } else {
        const { token } = await t.api(admin, `/api/orgs/${team.id}/invite-link`, { method: "POST" });
        path = `/join/${token}`;
      }
    }
    const page = await t.page(null);
    let releaseInitial;
    const initialBlocked = new Promise((resolve) => { releaseInitial = resolve; });
    let initialRequested = false;
    const holdInitial = async (route) => {
      initialRequested = true;
      await initialBlocked;
      await route.continue();
    };
    await page.route("**/api/auth/get-session**", holdInitial);
    await page.goto(path);
    try {
      await t.waitFor(() => initialRequested);
      t.assert.equal(await page.getByLabel("Work email").count(), 0, "first session check must still show loading, not the sign-in form");
    } finally {
      releaseInitial();
    }
    await page.getByLabel("Work email").waitFor({ timeout: 60_000 });
    await page.unroute("**/api/auth/get-session**", holdInitial);
    if (entry !== "invite") await page.getByLabel("Work email").fill(email);
    const after = t.mailCursor();
    await page.getByRole("button", { name: "Continue with email" }).click();
    const code = page.getByLabel("Code from your email");
    await code.waitFor({ timeout: 60_000 });
    const otp = await t.latestSignInCode(email, { after });
    await code.fill(otp.slice(0, 3));
    const originalInput = await code.elementHandle();
    await t.screenshot(page, `${entry}-切走前`, { caption: "已发送验证码并填写前三位，切回标签时应保留输入和重发冷却。" });

    let release;
    const blocked = new Promise((resolve) => { release = resolve; });
    let requested = false;
    await page.route("**/api/auth/get-session**", async (route) => {
      requested = true;
      await blocked;
      await route.continue();
    });
    try {
      // Trigger the same public event as switching back to the tab. Wait for a real get-session request to exercise the live form.
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await t.waitFor(() => requested);
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      t.assert.equal(await originalInput.evaluate((node) => node.isConnected), true, "session refresh must not unmount the code input");
      t.assert.equal(await code.inputValue(), otp.slice(0, 3));
      t.assert.equal(await page.getByRole("button", { name: /^Resend in \d+s$/ }).isDisabled(), true);
      await t.screenshot(page, `${entry}-检查会话中`, { caption: "切回标签已触发登录状态检查；请求仍在等待，验证码输入框、已填内容和重发冷却都保留。" });
    } finally {
      release();
    }
    await page.waitForResponse((response) => response.url().includes("/api/auth/get-session"));
    await page.unroute("**/api/auth/get-session**");
    t.assert.equal(await code.inputValue(), otp.slice(0, 3));
    t.assert.equal(t.mail.messages.slice(after).filter((mail) => mail.to === email).length, 1);
    await code.fill(otp);
    // A new account from /login names its team first; invite and join links bring it into theirs.
    await page.waitForURL((url) => url.pathname === (entry === "login" ? "/onboarding/org" : "/chat"), { timeout: 60_000 });
    if (team) {
      const rows = await t.query(`select m."organizationId" from member m join "user" u on u.id = m."userId" where u.email = $1`, [email]);
      t.assert.deepEqual(rows, [{ organizationId: team.id }]);
    }
    await t.screenshot(page, `${entry}-原验证码登录成功`, { caption: "继续使用最初邮件中的验证码成功登录；邀请和通用链接也正常加入原团队，无需重发。" });
    t.assert.deepEqual(page.errors.filter((e) => !/\/api\/me\/context/.test(e)), []);
  }, { timeout: 150_000 });
}
