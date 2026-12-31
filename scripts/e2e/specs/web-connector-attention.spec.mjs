// Expired accounts sit at the top of Integrations, with Reconnect only for the people who can fix them.
import { randomUUID } from "node:crypto";
import { test } from "../harness.mjs";

const MOBILE = { width: 375, height: 812 };
const DESKTOP = { width: 1280, height: 860 };
const fits = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

async function shot(t, page, name, caption) {
  // Toasts cover the list on a phone.
  await page.locator("[data-sonner-toast]").first().waitFor({ state: "detached", timeout: 15_000 }).catch(() => {});
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await t.screenshot(page, name, { caption });
}

test("expired accounts need attention: each member sees their own, who can fix it, and reconnects from the list", async (t) => {
  const admin = await t.user("Alex Chen");
  const team = await t.team(admin, "Northwind");
  const owner = await t.member(admin, team, "Olivia Park");
  const mate = await t.member(admin, team, "Maya Silva");
  const section = (page, name = "Needs attention") => page.getByRole("region", { name, exact: true });
  const open = async (person, options) => {
    const page = await t.page(person, { viewport: DESKTOP, ...options });
    await page.goto("/connector");
    await page.getByRole("tab").first().waitFor({ timeout: 60_000 });
    return page;
  };

  // The owner signs in to a private account, and the team has another one from the admin.
  const page = await t.page(owner, { viewport: DESKTOP });
  await page.context().route("https://oauth.example.test/**", (route) =>
    route.fulfill({ status: 302, headers: { location: `${t.connector.origin}/oauth/${new URL(route.request().url()).pathname.slice(1)}` } }));
  await page.goto("/connector/linear");
  await page.getByRole("button", { name: "Add account", exact: true }).click({ timeout: 60_000 });
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: /^Private/ }).check();
  await dialog.getByLabel("Account name").fill("Olivia's board");
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await dialog.getByRole("button", { name: /^Continue to/ }).click();
  await page.getByRole("link", { name: "Olivia's board", exact: true }).waitFor({ timeout: 45_000 });
  await t.query(
    `INSERT INTO connection (id, "organizationId", provider, "accountLabel", status, "connectedByUserId", "connectedAccountId",
      "remoteProjectId", "providerConfigId", "remoteUserId", "updatedAt")
     SELECT $1, "organizationId", provider, 'Support board', 'active', $2, $3, "remoteProjectId", "providerConfigId", "organizationId", now()
     FROM connection WHERE "organizationId" = $4`,
    [randomUUID(), admin.userId, `ca_${randomUUID()}`, team.id],
  );
  await page.goto("/connector");
  await page.getByRole("link", { name: /Linear/ }).first().waitFor({ timeout: 60_000 });
  t.assert.equal(await section(page).count(), 0, "nothing needs attention while every account works");
  await t.query(`UPDATE connection SET status = 'expired' WHERE "organizationId" = $1`, [team.id]);

  // The owner can fix their private account but only read about the team's.
  await page.reload();
  await section(page).getByText("Only you can reconnect it").waitFor({ timeout: 60_000 });
  await section(page).getByText("Alex Chen or a team admin can reconnect it").waitFor();
  t.assert.equal(await section(page).getByRole("button", { name: "Reconnect", exact: true }).count(), 1);
  t.assert.ok((await section(page).boundingBox()).y < (await page.getByRole("tab").first().boundingBox()).y, "above the tabs");
  await shot(t, page, "attention-owner", "The owner of a private account can reconnect it. The team account says who can.");

  // A teammate and an admin never see the private account.
  const guest = await open(mate);
  await section(guest).getByText("Alex Chen or a team admin can reconnect it").waitFor({ timeout: 60_000 });
  t.assert.equal(await section(guest).getByRole("button").count(), 0);
  const manager = await open(admin);
  await section(manager).getByText("You or a team admin can reconnect it").waitFor({ timeout: 60_000 });
  t.assert.equal(await section(manager).getByRole("button", { name: "Reconnect", exact: true }).count(), 1);
  for (const screen of [guest, manager]) t.assert.equal(await screen.getByText("Olivia's board").count(), 0);
  await shot(t, guest, "attention-member", "Another member sees only the team account, without a button.");
  await shot(t, manager, "attention-admin", "An admin can reconnect the team account and never sees the private one.");

  // The preview directory, which lists apps and plugins together, has the same section.
  await manager.route("**/api/orgs/*/integrations", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), pluginPreview: true } });
  });
  await manager.reload();
  await manager.getByRole("tab", { name: /^Added/ }).waitFor({ timeout: 60_000 });
  await section(manager).getByRole("button", { name: "Reconnect", exact: true }).waitFor({ timeout: 30_000 });
  t.assert.ok((await section(manager).boundingBox()).y < (await manager.getByRole("tab").first().boundingBox()).y, "above the tabs of the directory");
  await shot(t, manager, "attention-directory", "The preview directory shows the same section above its tabs.");

  // Reconnecting happens in place, and the account leaves the list.
  await section(page).getByRole("button", { name: "Reconnect", exact: true }).click();
  await dialog.getByRole("button", { name: /^Continue to/ }).waitFor({ timeout: 30_000 });
  await shot(t, page, "attention-dialog", "Reconnect opens the existing sign-in dialog on the same page.");
  await dialog.getByRole("button", { name: /^Continue to/ }).click();
  // An open dialog hides the page from role queries, so wait for it to close before reading the list.
  await dialog.waitFor({ state: "hidden", timeout: 45_000 });
  await page.getByText("Only you can reconnect it").waitFor({ state: "detached" });
  t.assert.equal(new URL(page.url()).pathname, "/connector");
  await section(page).getByText("Support board").waitFor();

  await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', ["zh", admin.userId]);
  const phone = await open(admin, { locale: "zh", viewport: MOBILE });
  await section(phone, "需要处理").getByRole("button", { name: "重新连接", exact: true }).waitFor({ timeout: 60_000 });
  t.assert.ok(await fits(phone));
  await shot(t, phone, "attention-mobile-zh", "The section on a 375 px screen in Chinese.");
  for (const screen of [page, guest, manager, phone]) t.assert.deepEqual(screen.errors, []);
}, { timeout: 240_000 });
