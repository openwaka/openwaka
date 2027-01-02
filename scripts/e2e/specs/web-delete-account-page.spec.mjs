// The public page that tells how to delete an account, which the app stores link to: every language without signing in, and
// its one button, which leads through sign-in to the delete section of Profile and deletes nothing by itself.
import { visitorPage } from "../analytics-page.mjs";
import { test } from "../harness.mjs";

const PAGES = [
  ["en", "/delete-account", "en", "Delete your Setall account", "Delete my account", "/support", "Delete your account", "Delete account"],
  ["zh", "/zh/delete-account", "zh-Hans", "删除 Setall 账号", "删除我的账号", "/zh/support", "删除账号", "删除账号"],
  ["pt-BR", "/pt-br/delete-account", "pt-BR", "Exclua sua conta da Setall", "Excluir minha conta", "/pt-br/support", "Excluir sua conta", "Excluir conta"],
  ["de", "/de/delete-account", "de", "Setall-Konto löschen", "Mein Konto löschen", "/de/support", "Konto löschen", "Konto löschen"],
];
const DESKTOP = { width: 1280, height: 800 }, PHONE = { width: 390, height: 844 };

/** The delete section is on the screen, and nothing has started. */
async function atDeleteSection(t, page) {
  await page.waitForURL((url) => url.pathname === "/account" && url.hash === "#delete", { timeout: 90_000 });
  const section = page.locator("#delete");
  await section.getByTestId("account-delete-open").waitFor({ timeout: 60_000 });
  await t.waitFor(() => section.evaluate((el) => {
    const { top, bottom } = el.getBoundingClientRect();
    return top >= 0 && bottom <= innerHeight;
  }), { message: "the delete section is on the screen" });
  t.assert.equal(await page.getByTestId("account-delete-dialog").count(), 0, "the dialog waits for a press");
}

/** Loads the open page again in the dark theme, which is a setting of the console and not of the device. */
async function inTheDark(t, page, picture) {
  await page.context().addCookies([{ name: "waka_appearance", value: "theme=dark", url: t.base }]);
  await page.reload();
  await atDeleteSection(t, page);
  t.assert.ok(await page.evaluate(() => document.documentElement.classList.contains("dark")), "the dark theme is on");
  await t.screenshot(page, picture, { fullPage: false, caption: "The same in the dark theme, after a reload." });
}

test("delete account page: opens without signing in, in every language and on a phone", async (t) => {
  const page = await t.page(null, { viewport: DESKTOP });
  const origin = new URL(t.base).origin;
  for (const [locale, path, lang, title, button, support, link, footer] of PAGES) {
    await page.setViewportSize(DESKTOP);
    const response = await page.goto(path);
    t.assert.equal(response.status(), 200, path);
    t.assert.match(await response.text(), new RegExp(`<html lang="${lang}"`));
    await page.getByRole("heading", { level: 1, name: title }).waitFor();
    t.assert.equal(await page.locator('link[rel="canonical"]').getAttribute("href"), origin + path);
    t.assert.equal(await page.locator('meta[property="og:image"]').getAttribute("content"), `${origin}/og/${locale.toLowerCase()}/delete-account.jpg`);
    const main = page.getByRole("main");
    t.assert.equal(await main.getByRole("link", { name: button, exact: true }).getAttribute("href"), "/login?next=%2Faccount%23delete");
    t.assert.equal(await main.locator("form, input, button").count(), 0, "nothing to fill in, and nothing that deletes");
    t.assert.ok(await main.locator('a[href="mailto:support@openwaka.com"]').count() >= 3, "the way for people who cannot sign in");
    await t.screenshot(page, `delete-account-${locale}`, { caption: `${path} on a computer.` });
    await page.setViewportSize(PHONE);
    t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${path} fits a phone`);
    await t.screenshot(page, `delete-account-${locale}-phone`, { caption: `${path} on a phone.` });
    // The support page leads here, and so does the footer.
    await page.goto(support);
    await page.getByRole("main").getByRole("link", { name: link }).click();
    await page.waitForURL((url) => url.pathname === path);
    await page.getByRole("heading", { level: 1, name: title }).waitFor();
    t.assert.equal(await page.getByRole("contentinfo").getByRole("link", { name: footer, exact: true }).getAttribute("href"), path);
  }
  // Public pages have one light look, also on a dark device.
  await page.setViewportSize(DESKTOP);
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.goto("/delete-account");
  const light = await background();
  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  t.assert.equal(await background(), light);
  await t.screenshot(page, "delete-account-en-dark-device", { fullPage: false, caption: "Public pages look the same on a dark device." });
  t.assert.deepEqual(page.errors, []);
}, { timeout: 240_000 });

test("delete account page: a signed-out visitor signs in and lands on the delete section, and nothing is deleted before they confirm", async (t) => {
  // The collector is shared with the specs that ran before.
  const seen = t.posthog.events.length;
  const events = (name) => t.posthog.events.slice(seen).filter((event) => event.event === name);
  const user = await t.user("Rita");
  const team = await t.team(user, "Rita Studio");
  const page = await visitorPage(t, null, { viewport: DESKTOP });
  await page.goto("/delete-account?utm_source=e2e-store");
  await page.getByRole("link", { name: "Delete my account", exact: true }).click();
  await page.waitForURL("**/login?next=**");
  await page.getByLabel("Work email").waitFor();
  await t.signInInBrowser(page, user.email, page.url());
  await atDeleteSection(t, page);
  await t.screenshot(page, "profile-delete-section", { fullPage: false, caption: "After sign-in, Profile opens at its delete section." });
  await inTheDark(t, page, "profile-delete-section-dark");

  const deletions = () => events("waka_deletion_flow_started");
  t.assert.equal((await t.query('select id from "user" where id = $1', [user.userId])).length, 1);
  t.assert.equal(deletions().length, 0, "opening the section starts nothing");
  const views = await t.waitFor(() => {
    const found = events("$pageview").filter((event) => event.properties.$pathname === "/delete-account");
    return found.length && found;
  }, { message: "the visit is counted under its own path" });
  t.assert.equal(views[0].properties.utm_source, "e2e-store");
  t.assert.ok(!JSON.stringify(t.posthog.requests).includes("#delete"), "no fragment leaves the page");

  // The steps the page describes, to the end.
  await page.getByTestId("account-delete-open").click();
  const dialog = page.getByTestId("account-delete-dialog");
  t.assert.match(await dialog.getByTestId("account-delete-orgs-to-delete").innerText(), /Rita Studio/);
  const after = t.mailCursor();
  await dialog.getByRole("button", { name: "Send 6-digit email code" }).click();
  await dialog.getByTestId("account-delete-code").fill(await t.latestSignInCode(user.email, { after }));
  await dialog.getByRole("button", { name: "Delete account permanently" }).click();
  await page.waitForURL(/\/login\?deleted=1/, { timeout: 60_000 });
  t.assert.deepEqual(await t.query('select id from "user" where id = $1', [user.userId]), []);
  t.assert.deepEqual(await t.query("select id from organization where id = $1", [team.id]), []);
  await t.waitFor(() => deletions().length === 1, { message: "the confirmed deletion is counted once" });
  t.assert.deepEqual([deletions()[0].properties.target_kind, deletions()[0].properties.blocker_class], ["account", "none"]);
  t.assert.deepEqual(page.errors, []);
}, { timeout: 240_000 });

test("delete account page: a signed-in member goes straight to the delete section, also on a phone", async (t) => {
  const user = await t.user("Tomas");
  await t.team(user, "Tomas Studio");
  const page = await t.page(user, { viewport: PHONE, touch: true });
  // The list of devices above the section comes late, and is long enough to push the section off the screen.
  const list = Promise.withResolvers();
  await page.route("**/api/me/devices", async (route) => {
    const response = await route.fetch();
    const { devices: [current] } = await response.json();
    await list.promise;
    await route.fulfill({ response, json: { devices: [current, ...["a", "b", "c", "d"].map((id) => ({ ...current, id, current: false }))] } });
  });
  await page.goto("/delete-account");
  await page.getByRole("link", { name: "Delete my account", exact: true }).click();
  await atDeleteSection(t, page);
  list.resolve();
  await page.getByText("This device", { exact: true }).waitFor();
  await atDeleteSection(t, page);
  await t.screenshot(page, "profile-delete-section-phone", { fullPage: false, caption: "A signed-in member lands on the section at once." });
  await inTheDark(t, page, "profile-delete-section-phone-dark");
  t.assert.deepEqual(page.errors, []);
}, { timeout: 180_000 });

test("delete account page: someone without a team lands there too, and gets no team on the way", async (t) => {
  const page = await t.page(null, { viewport: DESKTOP });
  await page.goto("/delete-account");
  await page.getByRole("link", { name: "Delete my account", exact: true }).click();
  await page.waitForURL("**/login?next=**");
  const email = await t.signInInBrowser(page, undefined, page.url());
  await atDeleteSection(t, page);
  t.assert.deepEqual(await t.query('select m.id from member m join "user" u on u.id = m."userId" where u.email = $1', [email]), []);
  await t.screenshot(page, "profile-delete-section-without-team", { fullPage: false, caption: "An account without a team." });
  t.assert.deepEqual(page.errors, []);
}, { timeout: 180_000 });
