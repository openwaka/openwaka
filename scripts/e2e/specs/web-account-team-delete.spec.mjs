// Verify self-service account deletion (/account) and admin team deletion (/team) end-to-end with 6-digit email OTP,
// sole-admin blocking, solo-org cascading deletion, kept-team preservation, and /login?deleted=1 redirect.
import { test } from "../harness.mjs";

async function joinAsMember(t, admin, team, member) {
  const { token } = await t.api(admin, `/api/orgs/${team.id}/invite-link`, { method: "POST" });
  await t.api(member, `/api/join/${token}`, { method: "POST" });
  await t.api(member, "/api/auth/organization/set-active", { method: "POST", body: { organizationId: team.id } });
}

test("deletion: sole-admin block -> promote peer -> delete solo org + account with email OTP -> /login?deleted=1", async (t) => {
  const owner = await t.user("Nora");
  const sharedTeam = await t.team(owner, "Nora Shared Team");
  const peer = await t.user("Owen");
  await joinAsMember(t, owner, sharedTeam, peer);
  const soloTeam = await t.team(owner, "Nora Solo Team");

  const page = await t.page(owner);
  await page.goto("/account");
  await page.getByTestId("account-delete-open").waitFor({ timeout: 60_000 });
  await page.getByTestId("account-delete-open").click();

  // 1. Sole admin of Nora Shared Team (which has another real member) is blocked with Manage members link.
  const dialog = page.getByTestId("account-delete-dialog");
  await dialog.getByTestId("account-delete-blocked-admin").waitFor({ timeout: 30_000 });
  t.assert.match(await dialog.getByTestId("account-delete-blocked-admin").innerText(), /Nora Shared Team/);
  t.assert.equal(await dialog.getByTestId("account-delete-submit").count(), 0);
  await t.screenshot(page, "01-account-delete-sole-admin-blocked");

  // Promote peer to admin so owner is no longer sole admin of Nora Shared Team.
  await t.query(
    `update member set role = 'admin' where "organizationId" = $1 and "userId" = $2`,
    [sharedTeam.id, peer.userId],
  );
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // 2. Reopen delete modal: Nora Solo Team will be deleted, Nora Shared Team will stay.
  await page.getByTestId("account-delete-open").click();
  await dialog.getByTestId("account-delete-orgs-to-delete").waitFor({ timeout: 30_000 });
  t.assert.match(await dialog.getByTestId("account-delete-orgs-to-delete").innerText(), /Nora Solo Team/);
  t.assert.match(await dialog.getByTestId("account-delete-orgs-to-leave").innerText(), /Nora Shared Team/);
  t.assert.equal(await dialog.getByTestId("account-delete-submit").isDisabled(), true);

  // Send 6-digit email verification code via fake Resend and complete permanent deletion.
  const after = t.mailCursor();
  await dialog.getByTestId("account-delete-send-code").click();
  const code = await t.latestSignInCode(owner.email, { after });
  await dialog.getByTestId("account-delete-code").fill(code);
  await t.screenshot(page, "02-account-delete-ready-with-otp");

  await dialog.getByTestId("account-delete-submit").click();
  await page.waitForURL(/\/login\?deleted=1/, { timeout: 60_000 });
  await page.getByTestId("account-deleted-notice").waitFor({ timeout: 30_000 });
  await t.screenshot(page, "03-login-after-account-deleted");

  // Verify database state: owner & soloTeam deleted, sharedTeam & peer preserved, old session invalid.
  t.assert.deepEqual(await t.query(`select id from "user" where id = $1`, [owner.userId]), []);
  t.assert.deepEqual(await t.query(`select id from organization where id = $1`, [soloTeam.id]), []);
  t.assert.equal((await t.query(`select id from organization where id = $1`, [sharedTeam.id])).length, 1);
  t.assert.equal((await t.query(`select id from "user" where id = $1`, [peer.userId])).length, 1);
  const afterSession = await t.request("/api/me/deletion-preview", { cookie: owner.cookie });
  t.assert.equal(afterSession.status, 401);
  t.assert.deepEqual(page.errors, []);
}, { timeout: 180_000 });

test("deletion: admin deletes team from /team with name + 6-digit email OTP, then the account without a team; member cannot delete via API", async (t) => {
  const admin = await t.user("Lia");
  const team = await t.team(admin, "Lia Launch Team");
  const member = await t.user("Max");
  await joinAsMember(t, admin, team, member);

  // Regular member gets 403 on DELETE /api/orgs/[orgId].
  const denied = await t.request(`/api/orgs/${team.id}`, {
    method: "DELETE",
    cookie: member.cookie,
    body: { confirmName: "Lia Launch Team", code: "000000" },
  });
  t.assert.equal(denied.status, 403);

  const page = await t.page(admin);
  await page.goto("/team");
  await page.getByTestId("team-delete-open").waitFor({ timeout: 60_000 });
  await page.getByTestId("team-delete-open").click();

  const dialog = page.getByTestId("team-delete-dialog");
  await dialog.locator("#team-delete-confirm").waitFor({ timeout: 30_000 });
  t.assert.equal(await dialog.getByTestId("team-delete-submit").isDisabled(), true);
  await dialog.locator("#team-delete-confirm").fill("Lia Launch Team");

  const after = t.mailCursor();
  await dialog.getByTestId("team-delete-send-code").click();
  const code = await t.latestSignInCode(admin.email, { after });
  await dialog.getByTestId("team-delete-code").fill(code);
  await t.screenshot(page, "04-team-delete-ready-with-otp");

  await dialog.getByTestId("team-delete-submit").click();
  await page.waitForURL(/\/onboarding\/org/, { timeout: 60_000 });
  t.assert.deepEqual(await t.query(`select id from organization where id = $1`, [team.id]), []);

  // Without a team, the profile still opens from the page that asks for one, and the account can be deleted there.
  await page.getByRole("link", { name: "Profile" }).click();
  await page.waitForURL(/\/account$/, { timeout: 60_000 });
  await page.getByTestId("account-delete-open").waitFor({ timeout: 30_000 });
  await page.getByRole("link", { name: "Create team" }).waitFor();
  await t.screenshot(page, "05-profile-without-a-team");
  await page.getByTestId("account-delete-open").click();
  const account = page.getByTestId("account-delete-dialog");
  const afterTeam = t.mailCursor();
  await account.getByTestId("account-delete-send-code").click();
  await account.getByTestId("account-delete-code").fill(await t.latestSignInCode(admin.email, { after: afterTeam }));
  await account.getByTestId("account-delete-submit").click();
  await page.waitForURL(/\/login\?deleted=1/, { timeout: 60_000 });
  t.assert.deepEqual(await t.query(`select id from "user" where id = $1`, [admin.userId]), []);
  t.assert.deepEqual(page.errors, []);
}, { timeout: 180_000 });
