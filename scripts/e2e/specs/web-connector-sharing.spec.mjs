// A member shares their own account with one teammate, then with the whole team, keeps managing it and takes it back.
// Another shares theirs with their department. An admin confirms who is in it, and those members only read with it.
import { randomUUID } from "node:crypto";
import { copyFile, mkdir } from "node:fs/promises";
import { test } from "../harness.mjs";

const directory = "/tmp/openwaka-connector-sharing-screenshots";
const MOBILE = { width: 375, height: 812 };
const SCOPES = ["Only me", "Specific teammates", "Whole team"];

async function shot(t, page, name, caption) {
  await mkdir(directory, { recursive: true });
  // Toasts cover the controls on a phone.
  await page.locator("[data-sonner-toast]").first().waitFor({ state: "detached", timeout: 15_000 }).catch(() => {});
  await page.evaluate(() => document.fonts.ready.then(() => true));
  const file = await t.screenshot(page, name, { caption });
  await copyFile(file, directory + "/" + name + ".png");
}

const fits = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

test("a member shares an account with chosen teammates, then with the whole team, and keeps managing it", async (t) => {
  const admin = await t.user("Alex Chen");
  const team = await t.team(admin, "Northwind");
  const owner = await t.member(admin, team, "Olivia Park");
  const mate = await t.member(admin, team, "Maya Silva");
  const peer = await t.member(admin, team, "Lee Wong");
  const memberId = async (person) => (await t.query(`SELECT id FROM member WHERE "organizationId" = $1 AND "userId" = $2`, [team.id, person.userId]))[0].id;
  const ownerMemberId = await memberId(owner), mateMemberId = await memberId(mate);
  const id = randomUUID();
  await t.query(
    `INSERT INTO connection (id, "organizationId", provider, "accountLabel", status, "connectedByUserId", "connectedAccountId",
      "remoteProjectId", "providerConfigId", "remoteUserId", "ownerMemberId", "updatedAt")
     VALUES ($1, $2, 'linear', 'Product board', 'active', $3, 'ca_board', 'proj-e2e', 'pc_linear', $4, $4, now())`,
    [id, team.id, owner.userId, ownerMemberId],
  );
  const service = "/connector/linear", account = `${service}/${id}`;
  const seenBy = async (person) => (await t.api(person, `/api/orgs/${team.id}/connectors/linear/accounts`)).accounts.map((row) => row.id);
  const grants = async () => (await t.query(`SELECT "memberId" FROM connection_member_access WHERE "connectionId" = $1`, [id])).map((row) => row.memberId);
  const region = (page, name) => page.getByRole("region", { name, exact: true });

  // The owner starts with a private account.
  const page = await t.page(owner, { viewport: { width: 1280, height: 860 } });
  await page.goto(service);
  await region(page, "Private").getByRole("link", { name: "Product board" }).click();
  const option = (name, screen = page) => screen.getByRole("radio", { name, exact: true });
  const save = page.getByRole("button", { name: "Save", exact: true });
  await option("Only me").waitFor();
  t.assert.equal(await option("Only me").isChecked(), true);
  t.assert.equal(await save.isDisabled(), true);
  await shot(t, page, "01-owner-private", "A private account: only its owner can use it.");

  // Choosing teammates changes nothing until it is saved.
  await option("Specific teammates").check();
  const people = page.getByRole("list", { name: "Specific teammates" });
  await people.getByRole("checkbox", { name: /Maya Silva/ }).waitFor();
  t.assert.equal(await people.getByRole("checkbox").count(), 3, "everyone on the team except the owner");
  t.assert.equal(await save.isDisabled(), true);
  const search = page.getByRole("searchbox", { name: "Search teammates" });
  await search.fill("nobody");
  await page.getByText("No teammates found").waitFor();
  await search.fill(mate.email.toUpperCase());
  await people.getByRole("checkbox", { name: /Lee Wong/ }).waitFor({ state: "detached" });
  await people.getByRole("checkbox", { name: /Maya Silva/ }).check();
  await search.fill("");
  await people.getByRole("checkbox", { name: /Lee Wong/ }).waitFor();
  await page.getByText("1/50 selected").waitFor();
  await page.getByText("Through Setall, teammates can see everything in this account.", { exact: true }).waitFor();
  t.assert.deepEqual(await seenBy(mate), []);
  await shot(t, page, "02-owner-picker", "The owner picks teammates by name or email. Nothing is shared until Save.");
  await save.click();
  await t.waitFor(async () => (await grants()).length === 1);
  t.assert.deepEqual(await grants(), [mateMemberId]);

  await page.reload();
  await people.getByRole("checkbox", { name: /Maya Silva/ }).waitFor();
  t.assert.equal(await option("Specific teammates").isChecked(), true);
  t.assert.equal(await people.getByRole("checkbox", { name: /Maya Silva/ }).isChecked(), true);
  t.assert.equal(await people.getByRole("checkbox", { name: /Lee Wong/ }).isChecked(), false);
  t.assert.equal(await save.isDisabled(), true);
  await shot(t, page, "03-owner-shared", "After a reload the saved teammate is still selected and listed first.");
  await page.goto(service);
  await region(page, "Shared").getByText("Shared with 1 teammate", { exact: true }).waitFor();
  t.assert.equal(await region(page, "Private").count(), 0);
  await shot(t, page, "04-owner-list", "The owner's list shows the account under Shared with the number of teammates.");

  // The teammate can look but not manage. The other member and the admin see nothing.
  t.assert.deepEqual([await seenBy(mate), await seenBy(peer), await seenBy(admin)], [[id], [], []]);
  const guest = await t.page(mate, { viewport: { width: 1280, height: 860 } });
  await guest.goto(service);
  await region(guest, "Shared").getByText("Shared by Olivia Park", { exact: true }).waitFor();
  await shot(t, guest, "05-teammate-list", "The teammate sees who shares the account.");
  await region(guest, "Shared").getByRole("link", { name: "Product board" }).click();
  await guest.getByText("Shared with you by Olivia Park", { exact: true }).waitFor();
  t.assert.deepEqual(await guest.getByRole("main").getByRole("tab").allTextContents(), ["Access", "Tools"]);
  t.assert.equal(await guest.getByRole("radio").count(), 0);
  for (const name of ["Save", "Reconnect", "Disconnect"]) t.assert.equal(await guest.getByRole("button", { name, exact: true }).count(), 0, name);
  await shot(t, guest, "06-teammate-access", "The teammate has a read-only page and can remove the account from their list.");
  await guest.goto(`${account}?tab=settings`);
  await guest.getByText("Shared with you by Olivia Park", { exact: true }).waitFor();
  await guest.getByRole("tab", { name: "Tools" }).click();
  await guest.getByText("Only Olivia Park can change these permissions.").waitFor();
  t.assert.ok(await guest.getByRole("group", { name: "Delete issue", exact: true }).getByRole("button", { name: "Auto", pressed: true }).isDisabled());
  t.assert.equal(await guest.getByRole("button", { name: "All auto" }).count(), 0);
  await shot(t, guest, "07-teammate-tools", "The teammate can read the owner's tool permissions.");
  for (const outsider of [peer, admin]) {
    const other = await t.page(outsider);
    await other.goto(account);
    await other.getByText("Account not found.").waitFor();
  }

  // Leaving asks first, then removes only this teammate's access.
  await guest.getByRole("tab", { name: "Access" }).click();
  await guest.getByRole("button", { name: "Remove from my list" }).click();
  await guest.getByText("To use it again, Olivia Park has to share it with you again.").waitFor();
  await guest.getByRole("button", { name: "Cancel", exact: true }).click();
  t.assert.deepEqual(await seenBy(mate), [id]);
  await guest.getByRole("button", { name: "Remove from my list" }).click();
  await guest.getByRole("button", { name: "Yes, remove" }).click();
  await guest.getByText("No accounts connected yet", { exact: true }).waitFor();
  t.assert.deepEqual(await grants(), []);
  await t.api(owner, `/api/orgs/${team.id}/connectors/linear/accounts/${id}`, { method: "PATCH", body: { sharedMemberIds: [mateMemberId] } });

  // The same pages in Chinese on a phone.
  for (const person of [owner, mate]) await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', ["zh", person.userId]);
  const phone = await t.page(owner, { locale: "zh", viewport: MOBILE });
  await phone.goto(service);
  await region(phone, "小团队共享").getByText("已共享给 1 位同事", { exact: true }).waitFor();
  t.assert.ok(await fits(phone));
  await shot(t, phone, "08-owner-list-mobile-zh", "The Shared section on a 375 px screen in Chinese.");
  await phone.goto(account);
  await phone.getByRole("checkbox", { name: /Maya Silva/ }).waitFor();
  t.assert.ok(await fits(phone));
  await shot(t, phone, "09-owner-picker-mobile-zh", "The three choices and the teammate list fit a 375 px screen.");
  await option("全团队", phone).check();
  await phone.getByText("团队所有成员都可以使用这个账号。你和团队管理员可以随时管理它，或调整谁能用。现有的工具权限（自动/询问/关闭）会沿用。").waitFor();
  await phone.getByText("同事能通过 Setall 看到这个账号里的全部内容。", { exact: true }).waitFor();
  t.assert.ok(await fits(phone));
  await shot(t, phone, "10-owner-confirm-mobile-zh", "Sharing with the whole team says who can use and manage the account.");
  await phone.getByRole("button", { name: "取消", exact: true }).click();
  t.assert.equal(await option("指定同事", phone).isChecked(), true);
  const guestPhone = await t.page(mate, { locale: "zh", viewport: MOBILE });
  await guestPhone.goto(account);
  await guestPhone.getByText("由 Olivia Park 共享给你", { exact: true }).waitFor();
  t.assert.ok(await fits(guestPhone));
  await shot(t, guestPhone, "11-teammate-access-mobile-zh", "The teammate's read-only page on a phone.");

  // A regular member gives their own account to the team.
  await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', ["en", owner.userId]);
  await page.goto(account);
  await option("Whole team").check();
  await page.getByText("Everyone on the team can use this account. You and team admins can manage it or change access anytime. Existing tool permissions (Auto, Ask or Off) carry over.").waitFor();
  await page.getByText("Through Setall, teammates can see everything in this account.", { exact: true }).waitFor();
  await shot(t, page, "12-owner-confirm", "The owner sees who can use and manage the account before it goes to the whole team.");
  t.assert.deepEqual(await seenBy(peer), [], "choosing the option alone shares nothing");
  await page.getByRole("button", { name: "Share with whole team" }).click();
  await t.waitFor(async () => (await seenBy(peer)).length === 1);
  t.assert.deepEqual([await seenBy(admin), await grants()], [[id], []]);

  // The member who connected it still manages it: access, tools and settings.
  const tabs = (screen) => screen.getByRole("main").getByRole("tab").allTextContents();
  const mode = (screen, name) => screen.getByRole("group", { name: "Delete issue", exact: true }).getByRole("button", { name });
  await page.goto(service);
  await region(page, "Team").getByRole("link", { name: "Product board" }).click();
  await option("Whole team").waitFor();
  t.assert.equal(await option("Whole team").isChecked(), true);
  for (const name of SCOPES) t.assert.equal(await option(name).isEnabled(), true, name);
  t.assert.deepEqual(await tabs(page), ["Access", "Tools", "Settings"]);
  await shot(t, page, "13-creator-team-access", "After sharing with the whole team, the member who connected the account can still change who uses it.");
  await page.getByRole("tab", { name: "Tools" }).click();
  await mode(page, "Off").click();
  await page.getByRole("group", { name: "Delete issue", exact: true }).getByRole("button", { name: "Off", pressed: true }).waitFor();
  await t.waitFor(async () => (await t.query(`SELECT mode FROM service_tool_policy WHERE source = 'connector' AND "targetId" = $1`, [id])).length === 1);
  await shot(t, page, "14-creator-team-tools", "The member who connected the account turns off Delete issue for the whole team.");
  await page.getByRole("tab", { name: "Settings" }).click();
  await page.getByLabel("Account name").fill("Team board");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await t.waitFor(async () => (await t.query(`SELECT "accountLabel" FROM connection WHERE id = $1`, [id]))[0].accountLabel === "Team board");
  await page.getByRole("heading", { name: "Team board" }).waitFor();
  t.assert.equal(await page.getByRole("button", { name: "Disconnect", exact: true }).isEnabled(), true);
  await shot(t, page, "15-creator-team-settings", "The member who connected the account can rename or disconnect it.");

  // Another member can use the team account but not manage it.
  const other = await t.page(peer, { viewport: { width: 1280, height: 860 } });
  await other.goto(`${account}?tab=settings`);
  await option("Whole team", other).waitFor();
  for (const name of SCOPES) t.assert.equal(await option(name, other).isDisabled(), true, name);
  t.assert.deepEqual(await tabs(other), ["Access", "Tools"]);
  for (const name of ["Save", "Reconnect", "Disconnect"]) t.assert.equal(await other.getByRole("button", { name, exact: true }).count(), 0, name);
  await shot(t, other, "16-member-team-access", "Other members see who can use the team account and have no settings.");
  await other.getByRole("tab", { name: "Tools" }).click();
  await other.getByText("Only team admins and the person who added this account can change these permissions.").waitFor();
  t.assert.equal(await mode(other, "Off").isDisabled(), true);
  await shot(t, other, "17-member-team-tools", "Other members can read the tool permissions without changing them.");
  const patch = async (person, body) => (await t.request(`/api/orgs/${team.id}/connectors/linear/accounts/${id}`, { method: "PATCH", cookie: person.cookie, body })).status;
  for (const body of [{ scope: "personal", expectedScope: "team" }, { sharedMemberIds: [ownerMemberId] }, { label: "Mine" }]) t.assert.equal(await patch(peer, body), 403);
  t.assert.equal(await patch(owner, { allowExternalChannels: true }), 403, "external channels stay with admins");

  // So can an admin.
  const manager = await t.page(admin, { viewport: { width: 1280, height: 860 } });
  await manager.goto(account);
  await option("Whole team", manager).waitFor();
  for (const name of SCOPES) t.assert.equal(await option(name, manager).isEnabled(), true, name);
  t.assert.deepEqual(await tabs(manager), ["Access", "Tools", "Settings"]);
  await shot(t, manager, "18-admin-team-access", "A team admin manages the same account.");

  // The member who connected it narrows it to one teammate. It is theirs again and keeps its tool permissions.
  const ownedBy = async () => (await t.query(`SELECT "ownerMemberId", "allowExternalChannels" FROM connection WHERE id = $1`, [id]))[0];
  await t.query(`UPDATE connection SET "allowExternalChannels" = true WHERE id = $1`, [id]);
  await page.goto(account);
  await option("Specific teammates").check();
  await people.getByRole("checkbox", { name: /Maya Silva/ }).check();
  await page.getByText("Existing tool permissions (Auto, Ask or Off) carry over.").waitFor();
  await shot(t, page, "19-creator-narrows-access", "The member who connected the account narrows it from the whole team to one teammate.");
  await save.click();
  await t.waitFor(async () => (await grants()).length === 1);
  t.assert.deepEqual(await ownedBy(), { ownerMemberId, allowExternalChannels: false });
  t.assert.deepEqual([await grants(), await seenBy(mate), await seenBy(peer), await seenBy(admin)], [[mateMemberId], [id], [], []]);
  await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', ["en", mate.userId]);
  await guest.goto(`${account}?tab=tools`);
  await guest.getByRole("group", { name: "Delete issue", exact: true }).getByRole("button", { name: "Off", pressed: true }).waitFor();

  // They can also take it back from the whole team for themselves.
  await t.waitFor(() => save.isDisabled());
  await option("Whole team").check();
  await page.getByRole("button", { name: "Share with whole team" }).click();
  await t.waitFor(async () => (await seenBy(peer)).length === 1);
  await page.reload();
  await option("Only me").check();
  await save.click();
  await t.waitFor(async () => (await seenBy(peer)).length === 0);
  t.assert.deepEqual(await ownedBy(), { ownerMemberId, allowExternalChannels: false });
  t.assert.deepEqual([await grants(), await seenBy(owner), await seenBy(mate), await seenBy(admin)], [[], [id], [], []]);
  await page.goto(service);
  await region(page, "Private").getByRole("link", { name: "Team board" }).waitFor();
  t.assert.equal(await region(page, "Team").count(), 0);
  await shot(t, page, "20-creator-took-back", "Back to Only me: the account is private again and off everyone else's list.");
  for (const screen of [page, guest, phone, guestPhone, other, manager]) t.assert.deepEqual(screen.errors, []);
}, { timeout: 240_000 });

test("a member shares an account with their department, whose members read with it once an admin confirmed them", async (t) => {
  const admin = await t.user("Alex Chen");
  const team = await t.team(admin, "Northwind");
  const owner = await t.member(admin, team, "Olivia Park");
  const mate = await t.member(admin, team, "Maya Silva");
  const peer = await t.member(admin, team, "Lee Wong");
  /** What the person does in Profile. */
  const choose = (person, department) => t.api(person, `/api/orgs/${team.id}/member-department`, { method: "PATCH", body: { department } });
  const ownerMemberId = (await t.query(`SELECT id FROM member WHERE "organizationId" = $1 AND "userId" = $2`, [team.id, owner.userId]))[0].id;
  const id = randomUUID();
  await t.query(
    `INSERT INTO connection (id, "organizationId", provider, "accountLabel", status, "connectedByUserId", "connectedAccountId",
      "remoteProjectId", "providerConfigId", "remoteUserId", "ownerMemberId", "updatedAt")
     VALUES ($1, $2, 'linear', 'Finance board', 'active', $3, 'ca_finance', 'proj-e2e', 'pc_linear', $4, $4, now())`,
    [id, team.id, owner.userId, ownerMemberId],
  );
  const service = "/connector/linear", account = `${service}/${id}`, api = `/api/orgs/${team.id}/connectors/linear/accounts/${id}`;
  const seenBy = async (person) => (await t.api(person, `/api/orgs/${team.id}/connectors/linear/accounts`)).accounts.map((row) => row.id);
  const status = async (person, path, options = {}) => (await t.request(path, { cookie: person.cookie, ...options })).status;
  const region = (page, name) => page.getByRole("region", { name, exact: true });
  const option = (screen, name) => screen.getByRole("radio", { name, exact: true });
  const options = (screen) => screen.getByRole("radio").count();

  // Without a department there is nothing to share with.
  const page = await t.page(owner, { viewport: { width: 1280, height: 860 } });
  await page.goto(account);
  await option(page, "Only me").waitFor();
  t.assert.equal(await options(page), 3);
  t.assert.equal(await status(owner, api, { method: "PATCH", body: { scope: "department", expectedScope: "personal", department: "finance" } }) >= 400, true);

  // A department waits for an admin before it opens accounts or can be shared with.
  for (const [person, department] of [[owner, "finance"], [mate, "finance"], [peer, "sales"]]) {
    t.assert.deepEqual(await choose(person, department), { department, departmentWaiting: true });
  }
  await page.reload();
  await option(page, "Only me").waitFor();
  t.assert.equal(await options(page), 3);
  t.assert.equal(await status(owner, api, { method: "PATCH", body: { scope: "department", expectedScope: "personal", department: "finance" } }), 409);

  const boss = await t.page(admin, { viewport: { width: 1280, height: 860 } });
  await boss.goto("/members");
  const row = (name) => boss.getByRole("row").filter({ hasText: name });
  const confirm = async (name) => {
    await row(name).getByRole("button", { name: `Confirm ${name} in Finance?`, exact: true }).click();
    const dialog = boss.getByRole("alertdialog");
    await dialog.getByText(/read data with every account that teammates share with this department/).waitFor();
    if (name === "Olivia Park") await shot(t, boss, "28-members-confirm", "Before confirming, the admin reads what it gives access to.");
    await dialog.getByRole("button", { name: "Confirm", exact: true }).click();
    await boss.getByText(`${name} is confirmed in Finance`, { exact: true }).first().waitFor();
    await row(name).getByRole("button", { name: `Confirm ${name} in Finance?`, exact: true }).waitFor({ state: "detached" });
  };
  await row("Olivia Park").getByText("Finance", { exact: true }).waitFor();
  t.assert.equal(await boss.getByRole("button", { name: /^Confirm .* in / }).count(), 3);
  await shot(t, boss, "27-members-waiting", "The Members page shows admins each department that waits for them.");
  await confirm("Olivia Park");

  await page.reload();
  await option(page, "My department (Finance)").check();
  await page.getByText(/A team admin confirms who is in the department/).waitFor();
  const told = (screen) => screen.getByText("Team admins will get an email about this.", { exact: true });
  await told(page).waitFor();
  t.assert.equal(await options(page), 4);
  t.assert.deepEqual(await seenBy(mate), [], "choosing the department changes nothing until it is saved");
  await shot(t, page, "21-owner-department", "The owner chooses their department and reads who that covers before saving.");
  const since = t.mail.cursor();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const notice = await t.mail.waitFor((mail) => mail.to === admin.email, { since, message: "the admin's email about the department" });
  t.assert.equal(notice.subject, "Olivia Park shared Linear with Finance");
  t.assert.doesNotMatch(notice.text, /Finance board/);
  await told(page).waitFor({ state: "detached" });

  // A colleague who chose the department does not see the account until an admin confirmed them, and reads so in Profile.
  const guest = await t.page(mate, { viewport: { width: 1280, height: 860 } });
  await guest.goto(account);
  await guest.getByText("Account not found.").waitFor();
  t.assert.deepEqual(await seenBy(mate), []);
  await guest.goto("/account");
  await guest.getByText(/^Waiting for a team admin to confirm it\./).waitFor();
  await guest.getByRole("combobox", { name: "Department", exact: true }).scrollIntoViewIfNeeded();
  await shot(t, guest, "29-profile-waiting", "Profile says that the department waits for an admin.");
  await guest.goto("/members");
  await guest.getByRole("row").filter({ hasText: "Olivia Park" }).waitFor();
  t.assert.equal(await guest.getByText("Department", { exact: true }).count(), 0, "only admins see departments");
  t.assert.equal(await status(mate, `/api/orgs/${team.id}/members/${ownerMemberId}/department`, { method: "PATCH", body: { department: "finance", confirmed: false } }), 403);
  await confirm("Maya Silva");
  t.assert.deepEqual(await seenBy(mate), [id]);
  await guest.goto("/account");
  await guest.getByText("You can read data with accounts that teammates share with this department.", { exact: true }).waitFor();
  // The admin can take it back, which counts at once.
  await row("Maya Silva").getByRole("button", { name: "More actions" }).click();
  await boss.getByRole("menuitem", { name: "Undo department confirmation" }).click();
  await boss.getByText("Maya Silva is no longer confirmed in Finance", { exact: true }).waitFor();
  t.assert.deepEqual(await seenBy(mate), []);
  await confirm("Maya Silva");
  t.assert.deepEqual([await seenBy(owner), await seenBy(peer), await seenBy(admin)], [[id], [], []]);
  await page.goto(service);
  await region(page, "Shared").getByText("Shared with Finance", { exact: true }).waitFor();
  await shot(t, page, "22-owner-department-list", "The owner's list names the department.");

  // A colleague can look and read, and manages nothing.
  await guest.goto(account);
  await guest.getByText("Shared with your department by Olivia Park, read only", { exact: true }).waitFor();
  t.assert.equal(await guest.getByRole("radio").count(), 0);
  for (const name of ["Save", "Reconnect", "Disconnect", "Remove from my list"]) t.assert.equal(await guest.getByRole("button", { name, exact: true }).count(), 0, name);
  await shot(t, guest, "23-colleague-access", "A colleague in the department has a read-only page.");
  await guest.getByRole("tab", { name: "Tools" }).click();
  await guest.getByRole("group", { name: "Delete issue", exact: true }).getByRole("button", { name: "Off", pressed: true }).waitFor();
  await guest.getByText("Shared with your department by Olivia Park, read only", { exact: true }).waitFor();
  await shot(t, guest, "24-colleague-tools", "Tools that can change something are off for colleagues, whatever the owner allows for themselves.");
  for (const body of [{ scope: "personal", expectedScope: "department" }, { sharedMemberIds: [] }, { label: "Mine" }]) t.assert.ok(await status(mate, api, { method: "PATCH", body }) >= 400);
  t.assert.ok(await status(mate, api, { method: "DELETE" }) >= 400);
  for (const outsider of [peer, admin]) {
    const other = await t.page(outsider);
    await other.goto(account);
    await other.getByText("Account not found.").waitFor();
  }

  // An admin's own department needs no confirmation. Their own change is told to nobody, and the page does not say otherwise.
  const own = randomUUID();
  const adminMemberId = (await t.query(`SELECT id FROM member WHERE "organizationId" = $1 AND "userId" = $2`, [team.id, admin.userId]))[0].id;
  await t.query(
    `INSERT INTO connection (id, "organizationId", provider, "accountLabel", status, "connectedByUserId", "connectedAccountId",
      "remoteProjectId", "providerConfigId", "remoteUserId", "ownerMemberId", "updatedAt")
     VALUES ($1, $2, 'linear', 'Admin board', 'active', $3, 'ca_admin', 'proj-e2e', 'pc_linear', $4, $4, now())`,
    [own, team.id, admin.userId, adminMemberId],
  );
  t.assert.deepEqual(await choose(admin, "marketing"), { department: "marketing", departmentWaiting: false });
  await boss.goto(`${service}/${own}`);
  await option(boss, "My department (Marketing)").check();
  await boss.getByText(/A team admin confirms who is in the department/).waitFor();
  t.assert.equal(await told(boss).count(), 0);

  // The same pages in Chinese, on a desktop and a phone.
  for (const person of [owner, mate, admin]) await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', ["zh", person.userId]);
  for (const [size, viewport] of [["desktop", { width: 1280, height: 860 }], ["mobile", MOBILE]]) {
    const mine = await t.page(owner, { locale: "zh", viewport });
    await mine.goto(account);
    await option(mine, "我的部门（财务）").waitFor();
    t.assert.equal(await option(mine, "我的部门（财务）").isChecked(), true);
    t.assert.ok(await fits(mine));
    await shot(t, mine, `25-owner-department-${size}-zh`, "The saved department in Chinese.");
    const theirs = await t.page(mate, { locale: "zh", viewport });
    await theirs.goto(account);
    await theirs.getByText("由 Olivia Park 共享给你的部门，只能读取", { exact: true }).waitFor();
    t.assert.ok(await fits(theirs));
    await shot(t, theirs, `26-colleague-access-${size}-zh`, "The colleague's read-only page in Chinese.");
    const members = await t.page(admin, { locale: "zh", viewport });
    await members.goto("/members");
    await members.getByRole("button", { name: "确认 Lee Wong 属于「销售」部门？", exact: true }).filter({ visible: true }).waitFor();
    t.assert.ok(await fits(members));
    await shot(t, members, `29-members-${size}-zh`, "Departments on the Members page in Chinese, one of them waiting.");
    t.assert.deepEqual([...mine.errors, ...theirs.errors, ...members.errors], []);
  }

  // Changing department ends the access at once, and coming back needs an admin again.
  for (const department of ["sales", "finance"]) {
    t.assert.deepEqual(await choose(mate, department), { department, departmentWaiting: true });
    t.assert.deepEqual(await seenBy(mate), []);
    t.assert.ok(await status(mate, `${api}/tools`) >= 400);
  }
  for (const screen of [page, guest, boss]) t.assert.deepEqual(screen.errors, []);
}, { timeout: 240_000 });

test("sharing a mailbox says that teammates can also see sign-in codes and password resets", async (t) => {
  const admin = await t.user("Alex Chen");
  const team = await t.team(admin, "Northwind");
  await t.member(admin, team, "Maya Silva");
  const [{ id: memberId }] = await t.query(`SELECT id FROM member WHERE "organizationId" = $1 AND "userId" = $2`, [team.id, admin.userId]);
  const id = randomUUID();
  await t.query(
    `INSERT INTO connection (id, "organizationId", provider, "accountLabel", status, "connectedByUserId", "connectedAccountId",
      "remoteProjectId", "providerConfigId", "remoteUserId", "ownerMemberId", "updatedAt")
     VALUES ($1, $2, 'gmail', 'My inbox', 'active', $3, 'ca_inbox', 'proj-e2e', 'pc_gmail', $4, $4, now())`,
    [id, team.id, admin.userId, memberId],
  );
  const copy = {
    en: ["Through Setall, teammates can see everything in this account, including emails with sign-in codes and password resets.", "Specific teammates", "Whole team"],
    zh: ["同事能通过 Setall 看到这个账号里的全部内容，包括验证码和重置密码的邮件。", "指定同事", "全团队"],
    "pt-BR": ["Pela Setall, colegas podem ver tudo o que há nesta conta, inclusive e-mails com códigos de acesso e de redefinição de senha."],
    de: ["Über Setall können andere im Team alles in diesem Konto sehen, auch E-Mails mit Anmeldecodes und zum Zurücksetzen von Passwörtern."],
  };
  for (const [locale, [notice, teammates, wholeTeam]] of Object.entries(copy)) {
    await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', [locale, admin.userId]);
    const phone = locale !== "en";
    const page = await t.page(admin, { locale, viewport: phone ? MOBILE : { width: 1280, height: 860 } });
    await page.goto(`/connector/gmail/${id}`);
    const choose = (index) => page.getByRole("radio").nth(index).check();
    await page.getByRole("radio").first().waitFor();
    t.assert.equal(await page.getByText(notice).count(), 0, "a private account needs no warning");
    await choose(1);
    await page.getByRole("checkbox", { name: /Maya Silva/ }).waitFor();
    await page.getByText(notice, { exact: true }).waitFor();
    if (teammates) t.assert.equal(await page.getByRole("radio", { name: teammates, exact: true }).isChecked(), true);
    t.assert.ok(await fits(page));
    await shot(t, page, `30-mailbox-teammates-${locale}`, "Sharing a mailbox with chosen teammates names sign-in codes and password resets.");
    await choose(2);
    await page.getByText(notice, { exact: true }).waitFor();
    if (wholeTeam) t.assert.equal(await page.getByRole("radio", { name: wholeTeam, exact: true }).isChecked(), true);
    t.assert.ok(await fits(page));
    await shot(t, page, `31-mailbox-team-${locale}`, "Sharing it with the whole team says the same.");

    // A new account can go to the whole team at once.
    await page.goto("/connector/gmail");
    await page.getByRole("button", { name: { en: "Add account", zh: "添加账号", "pt-BR": "Adicionar conta", de: "Konto hinzufügen" }[locale] }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("radio").first().waitFor();
    t.assert.equal(await dialog.getByText(notice).count(), 0);
    await dialog.getByRole("radio").nth(1).check();
    await dialog.getByText(notice, { exact: true }).waitFor();
    await shot(t, page, `32-mailbox-connect-team-${locale}`, "Connecting a mailbox for the whole team says it before the sign-in.");
    t.assert.deepEqual(page.errors, []);
  }
}, { timeout: 180_000 });
