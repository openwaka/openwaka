// Verify that an admin's Waka name and reply language changes on /team reach the next turn's <turn-context>.
// Cover read-only member settings, admin transfer and team deletion.
import { test } from "../harness.mjs";

/** Collect text from all messages in the model request to find <turn-context>. */
function requestText(request) {
  return JSON.stringify(request?.messages ?? []);
}

/** Have an admin generate a reusable invite link and another user join through it as a member. */
async function joinAsMember(t, admin, team, member) {
  const { token } = await t.api(admin, `/api/orgs/${team.id}/invite-link`, { method: "POST" });
  await t.api(member, `/api/join/${token}`, { method: "POST" });
  await t.api(member, "/api/auth/organization/set-active", { method: "POST", body: { organizationId: team.id } });
}

test("team: a member sees the settings read-only and no danger zone", async (t) => {
  const admin = await t.user("Ben");
  const team = await t.team(admin, "Ben Team");
  await t.api(admin, "/api/auth/organization/update", { method: "POST", body: { organizationId: team.id, data: { wakaName: "Ada" } } });
  const member = await t.user("Mia");
  await joinAsMember(t, admin, team, member);

  const page = await t.page(member);
  await page.goto("/team");
  await page.locator("#team-waka-name").waitFor({ timeout: 60_000 });
  t.assert.equal(await page.locator("#team-waka-name").inputValue(), "Ada");
  t.assert.equal(await page.locator("#team-name").isDisabled(), true);
  t.assert.equal(await page.getByText("Danger zone").count(), 0);
  // The server also prevents members from changing team settings.
  const denied = await t.request("/api/auth/organization/update", {
    method: "POST",
    cookie: member.cookie,
    body: { organizationId: team.id, data: { name: "Hijacked" } },
  });
  t.assert.equal(denied.status, 403);
  await t.screenshot(page, "team-member");
  t.assert.deepEqual(page.errors, []);
}, { timeout: 150_000 });

test("team: an admin transfers admin to a member and deletes a throwaway team", async (t) => {
  const admin = await t.user("Cal");
  const team = await t.team(admin, "Cal Team");
  const member = await t.user("Dee");
  await joinAsMember(t, admin, team, member);

  const page = await t.page(admin);
  await page.goto("/team");
  await page.getByRole("button", { name: "Transfer", exact: true }).click({ timeout: 60_000 });
  await page.getByRole("dialog").getByRole("combobox").click();
  await page.getByRole("option", { name: /Dee/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Transfer" }).click();
  await page.getByText("Dee is now an admin").first().waitFor();
  const roles = await t.query(`select "userId", role from member where "organizationId" = $1`, [team.id]);
  t.assert.equal(roles.find((row) => row.userId === member.userId)?.role, "admin");
  t.assert.equal(roles.find((row) => row.userId === admin.userId)?.role, "member");

  const throwaway = await t.team(admin, "Throwaway");
  await page.goto("/team");
  await page.getByRole("button", { name: "Delete team" }).click({ timeout: 60_000 });
  const confirm = page.getByRole("alertdialog");
  await confirm.locator("#team-delete-confirm").waitFor({ timeout: 30_000 });
  t.assert.equal(await confirm.getByRole("button", { name: "Delete team" }).isDisabled(), true);
  await confirm.locator("#team-delete-confirm").fill("Throwaway");
  const after = t.mailCursor();
  await confirm.getByTestId("team-delete-send-code").click();
  const code = await t.latestSignInCode(admin.email, { after });
  await confirm.getByTestId("team-delete-code").fill(code);
  await confirm.getByRole("button", { name: "Delete team" }).click();
  await page.waitForURL(/\/chat/, { timeout: 60_000 });
  t.assert.deepEqual(await t.query(`select id from organization where id = $1`, [throwaway.id]), []);
  t.assert.deepEqual(page.errors, []);
}, { timeout: 150_000 });

test("team: the time zone comes from the creator's browser and an admin can change it", async (t) => {
  const admin = await t.user("Tia");
  // Create a team in a browser set to the Sao Paulo time zone.
  const page = await t.page(admin, { timezoneId: "America/Sao_Paulo" });
  await page.goto("/onboarding/org");
  await page.getByLabel("Team name").fill("Tia Team");
  await t.screenshot(page, "tz-01 建团队", { caption: "浏览器在圣保罗时区，新建团队（页面上不用填时区）" });
  await page.getByRole("button", { name: "Create and continue" }).click();
  await page.waitForURL((url) => url.pathname === "/setup", { timeout: 60_000 });
  const [team] = await t.query(`select o.id, o."timeZone" from organization o join member m on m."organizationId" = o.id join "user" u on u.id = m."userId" where u.id = $1`, [admin.userId]);
  t.assert.equal(team.timeZone, "America/Sao_Paulo");

  await page.goto("/team");
  const picker = page.getByRole("combobox", { name: "Time zone" });
  await picker.waitFor({ timeout: 60_000 });
  t.assert.match(await picker.innerText(), /S[aã]o Paulo/);
  await page.getByText("Used for members without their own time zone").scrollIntoViewIfNeeded();
  await t.screenshot(page, "tz-02 团队设置-已带出圣保罗", { caption: "团队设置里时区已经是圣保罗（UTC-03:00），下面一行说明改了只影响之后新建的任务" });

  // Have an admin switch the time zone to Lisbon.
  await picker.click();
  await page.getByPlaceholder("Search a city, zone or UTC+8").fill("Lisbon");
  await page.getByRole("option", { name: /Lisbon/ }).first().click();
  await picker.filter({ hasText: "Lisbon" }).waitFor({ timeout: 30_000 });
  t.assert.deepEqual(await t.query(`select "timeZone" from organization where id = $1`, [team.id]), [{ timeZone: "Europe/Lisbon" }]);
  await t.screenshot(page, "tz-03 团队设置-改成里斯本", { caption: "管理员把团队时区改成里斯本，标签旁写「Saved」" });

  // A name that was not saved stays in the field, which says so and offers to try again.
  const name = page.getByRole("textbox", { name: "Team name" });
  const offline = (route) => route.abort("internetdisconnected");
  await page.route("**/api/auth/organization/update", offline);
  await name.fill("Tia Studio");
  await name.blur();
  const failure = page.locator("#team-name-error");
  await failure.filter({ hasText: "Not saved. Can't reach the server." }).waitFor();
  t.assert.equal(await name.inputValue(), "Tia Studio");
  t.assert.equal(await name.getAttribute("aria-invalid"), "true");
  await t.screenshot(page, "name-not-saved", { caption: "团队名没存上：输入框描红，下面写原因和「Retry」，填的名字还在。" });
  await page.unroute("**/api/auth/organization/update", offline);
  await failure.getByRole("button", { name: "Retry" }).click();
  await failure.waitFor({ state: "detached" });
  await t.waitFor(async () => (await t.query(`select name from organization where id = $1`, [team.id]))[0].name === "Tia Studio", { message: "the new name to be saved" });
  t.assert.deepEqual(await t.query(`select name from organization where id = $1`, [team.id]), [{ name: "Tia Studio" }]);

  // Members can view the settings but cannot edit them.
  const member = await t.user("Rui");
  await joinAsMember(t, admin, { id: team.id }, member);
  const memberPage = await t.page(member);
  await memberPage.goto("/team");
  const memberPicker = memberPage.getByRole("combobox", { name: "Time zone" });
  await memberPicker.waitFor({ timeout: 60_000 });
  t.assert.equal(await memberPicker.isDisabled(), true);
  await t.screenshot(memberPage, "tz-04 团队设置-成员只读", { caption: "普通成员看到团队时区，但不能改" });
  t.assert.deepEqual(page.errors.filter((text) => !/organization\/update|ERR_INTERNET_DISCONNECTED/.test(text)), []);
  t.assert.deepEqual(memberPage.errors, []);
}, { timeout: 180_000 });
