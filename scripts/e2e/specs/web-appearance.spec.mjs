// Appearance on the Profile page: theme, font, sidebar and chat width, kept in this browser (lib/appearance.ts).
import { visitorPage } from "../analytics-page.mjs";
import { test } from "../harness.mjs";

const look = (page) => page.evaluate(() => ({
  dark: document.documentElement.classList.contains("dark"),
  background: getComputedStyle(document.body).backgroundColor,
  font: getComputedStyle(document.body).fontFamily,
}));

const LIGHT = "rgb(251, 251, 251)";
const DARK = "rgb(17, 17, 17)";

async function choose(page, setting, value) {
  await page.getByRole("combobox", { name: setting, exact: true }).click();
  await page.getByRole("option", { name: value, exact: true }).click();
}

async function width(locator) {
  return Math.round((await locator.boundingBox()).width);
}

/** What the navigation holds from top to bottom: the pages, the lines between them (—) and the items that open the conversations. */
const sidebarParts = (page) => page.locator('[data-sidebar="content"]').locator('[data-sidebar="separator"], [data-sidebar="menu"] :is(a, button)').evaluateAll((all) =>
  all.filter((part) => !part.getAttribute("href")?.includes("?new")).map((part) => part.dataset.sidebar === "separator" ? "—" : part.getAttribute("href") ?? part.textContent));

test("Appearance: each setting applies at once and survives a reload", async (t) => {
  const ada = await t.user("Ada");
  await t.team(ada, "Ada Team");
  const page = await t.page(ada, { viewport: { width: 1440, height: 1000 } });
  await page.emulateMedia({ colorScheme: "dark" });

  await page.goto("/account");
  await page.getByRole("combobox", { name: "Theme", exact: true }).waitFor({ timeout: 60_000 });
  const before = await look(page);
  t.assert.deepEqual([before.dark, before.background], [false, LIGHT], "a dark device alone changes nothing");
  await page.getByRole("heading", { name: "Appearance" }).scrollIntoViewIfNeeded();
  await t.screenshot(page, "settings-light", { caption: "Profile has an Appearance section. The defaults are the console as it was." });

  await choose(page, "Theme", "Dark");
  await t.waitFor(async () => (await look(page)).background === DARK, { message: "dark applies without a reload" });
  await choose(page, "Font", "System font");
  await t.waitFor(async () => !/inter/i.test((await look(page)).font), { message: "the system font replaces Inter" });

  const nav = page.locator('[data-slot="sidebar-container"]');
  const recent = nav.getByRole("heading", { name: "Recent" }), settings = nav.getByRole("navigation", { name: "Settings" });
  t.assert.deepEqual([await width(nav), await settings.count()], [88, 0], "narrow, with the settings in a column beside it");
  await choose(page, "Sidebar", "Wide, with your chats");
  await t.waitFor(async () => (await width(nav)) === 248 && await settings.count() === 1, { message: "the sidebar widens and holds the settings" });
  await t.screenshot(page, "sidebar-wide", { caption: "The wide sidebar puts the settings in the place of the navigation." });
  await page.goto("/chat");
  await recent.waitFor({ timeout: 60_000 });
  t.assert.equal(await page.getByRole("button", { name: "Chats", exact: true }).count(), 0, "the sidebar already lists the conversations");
  await page.goto("/account");
  await choose(page, "Sidebar", "Icons only");
  await t.waitFor(async () => (await width(nav)) === 64, { message: "the sidebar narrows" });
  await choose(page, "Chat width", "Wide");
  await t.screenshot(page, "settings-chosen", { caption: "Dark theme, system font and a sidebar with icons only." });

  const markup = await page.context().request.get(page.url()).then((response) => response.text());
  t.assert.match(markup, /<html[^>]*data-theme="dark"/, "the server renders the choice, so the first paint has it");
  await page.reload();
  await page.getByRole("combobox", { name: "Theme", exact: true }).waitFor();
  t.assert.deepEqual([(await look(page)).dark, (await look(page)).background], [true, DARK]);
  t.assert.equal(await width(nav), 64);

  const integrations = nav.getByRole("link", { name: "Integrations" });
  await integrations.hover();
  await page.locator('[data-slot="tooltip-content"]', { hasText: "Integrations" }).waitFor();
  await t.screenshot(page, "sidebar-tooltip", { caption: "Without names, each icon names its page on hover and for screen readers." });

  await nav.getByRole("link", { name: "Chat", exact: true }).click();
  await page.waitForURL("**/chat");
  const composer = page.locator("form").filter({ has: page.getByRole("textbox") }).first();
  await composer.waitFor({ timeout: 60_000 });
  t.assert.ok(await width(composer) > 900, "the wide chat fills the content area");
  t.assert.equal((await look(page)).dark, true, "moving between pages keeps the theme");
  await t.screenshot(page, "chat-wide", { caption: "Chat at the wide setting, in the dark theme." });

  await page.goto("/account");
  await choose(page, "Theme", "Light");
  await choose(page, "Font", "Inter (default)");
  await choose(page, "Sidebar", "Narrow (default)");
  await choose(page, "Chat width", "Standard");
  t.assert.deepEqual((await page.context().cookies()).filter((cookie) => cookie.name === "waka_appearance"), [], "the defaults leave no cookie");
  const after = await look(page);
  t.assert.deepEqual(after, before);
  await page.goto("/chat");
  await composer.waitFor({ timeout: 60_000 });
  t.assert.ok(await width(composer) <= 720);
  t.assert.deepEqual([await width(nav), await recent.count()], [88, 0]);
  t.assert.equal(await page.getByRole("button", { name: "Chats", exact: true }).count(), 0, "the narrow sidebar has the way to the conversations");
  await nav.getByRole("button", { name: "Recent", exact: true }).click();
  await page.getByRole("dialog", { name: "Chats" }).getByRole("heading", { name: "Recent" }).waitFor();
  await t.screenshot(page, "chats-from-recent", { fullPage: false, caption: "Recent in the narrow sidebar opens the conversations." });
  t.assert.deepEqual(page.errors, []);
});

test("Appearance: every form of the sidebar has the same pages and the same lines", async (t) => {
  const ada = await t.user("Ada");
  await t.team(ada, "Ada Team");
  // Activity is off here.
  const pages = ["/chat", "/goals", "—", "/channels", "/reminders", "/connector", "/pages", "/files", "/skills"];
  for (const [form, viewport, end] of [["narrow", { width: 1440, height: 900 }, ["—", "Recent"]], ["icons", { width: 1440, height: 900 }, ["—", "Recent"]], ["wide", { width: 1440, height: 900 }, ["—"]], ["drawer", { width: 375, height: 812 }, ["—"]]]) {
    const page = await t.page(ada, { viewport, touch: form === "drawer", appearance: ["icons", "wide"].includes(form) ? `sidebar=${form}` : undefined });
    await page.goto("/files");
    if (form === "drawer") await page.getByRole("button", { name: "Open navigation" }).tap();
    const nav = page.getByRole("navigation", { name: "Navigation", exact: true });
    await Promise.all([nav.getByText("Recent", { exact: true }), nav.locator('a[href="/goals"]')].map((part) => part.waitFor({ timeout: 60_000 })));
    t.assert.deepEqual(await sidebarParts(page), [...pages, ...end], form);
    const [goals, line, next] = await Promise.all(['a[href="/goals"]', '[data-sidebar="separator"]', 'a[href="/channels"]'].map((part) => nav.locator(part).first().boundingBox()));
    t.assert.ok(line.height === 1 && line.width > 20 && line.y > goals.y + goals.height && line.y < next.y, `${form}: the line shows between Goals and Chat apps`);
    await t.screenshot(page, `parts-${form}`, { fullPage: false, caption: `The sidebar, ${form}: one line sets the daily pages apart, another the conversations.` });
    t.assert.deepEqual(page.errors, []);
  }
});

test("Appearance: Same as device follows the system theme, also while the page is open", async (t) => {
  const ada = await t.user("Ada");
  await t.team(ada, "Ada Team");
  const page = await t.page(ada);
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/account");
  await page.getByRole("combobox", { name: "Theme", exact: true }).waitFor({ timeout: 60_000 });
  await choose(page, "Theme", "Same as device");
  t.assert.equal((await look(page)).dark, false);
  await page.emulateMedia({ colorScheme: "dark" });
  await t.waitFor(async () => (await look(page)).background === DARK, { message: "the open page turns dark" });
  await page.reload({ waitUntil: "domcontentloaded" });
  t.assert.equal((await look(page)).dark, true, "dark before the app starts");
  t.assert.deepEqual(page.errors, []);
});

test("Appearance: a phone offers theme and font, in the page's language", async (t) => {
  const ada = await t.user("Ada");
  await t.team(ada, "Ada Team");
  const page = await t.page(ada, { locale: "zh", viewport: { width: 375, height: 812 } });
  await page.goto("/account");
  await page.getByRole("combobox", { name: "主题", exact: true }).waitFor({ timeout: 60_000 });
  t.assert.equal(await page.getByRole("combobox", { name: "字体", exact: true }).count(), 1);
  await t.waitFor(async () => await page.getByRole("combobox", { name: "侧边栏", exact: true }).count() === 0);
  t.assert.equal(await page.getByRole("combobox", { name: "聊天宽度", exact: true }).count(), 0);
  await choose(page, "主题", "深色");
  await t.waitFor(async () => (await look(page)).background === DARK);
  await page.getByRole("combobox", { name: "字体", exact: true }).evaluate((element) => element.scrollIntoView({ block: "center" }));
  await t.screenshot(page, "phone-dark-zh", { fullPage: false, caption: "On a phone only theme and font are offered: the sidebar is a drawer and the chat already fills the width." });
  t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "nothing scrolls sideways");
  t.assert.deepEqual(page.errors, []);
});

test("Appearance: a change is counted by setting, without the chosen value", async (t) => {
  const ada = await t.user("Ada");
  await t.team(ada, "Ada Team");
  const page = await visitorPage(t, ada);
  await page.goto("/account");
  await page.getByRole("combobox", { name: "Theme", exact: true }).waitFor({ timeout: 60_000 });
  await choose(page, "Theme", "Dark");
  await choose(page, "Theme", "Dark");
  await choose(page, "Chat width", "Wide");
  const events = () => t.posthog.events.filter((e) => e.event === "waka_preference_changed" && e.properties.distinct_id === ada.userId && e.properties.scope === "browser");
  await t.waitFor(() => events().length >= 2, { message: "both changes", timeout: 20_000 });
  t.assert.deepEqual(events().map((e) => e.properties.setting_class), ["theme", "chatWidth"], "choosing the current value again counts nothing");
  t.assert.ok(events().every((e) => !Object.values(e.properties).some((value) => value === "dark" || value === "wide")));
  t.assert.deepEqual(page.errors, []);
});

test("Appearance: the approval welcome page keeps its light design", async (t) => {
  const page = await t.page(null);
  await page.context().addCookies([{ name: "waka_appearance", value: "theme=dark", url: t.stack.webUrl }]);
  await page.goto("/login");
  await t.waitFor(async () => (await look(page)).dark, { message: "sign-in follows the theme" });
  await page.goto("/welcome/unknown-token");
  await page.locator("h1").first().waitFor({ timeout: 60_000 });
  t.assert.equal((await look(page)).dark, false);
});

test("Appearance: every workbench page in the dark theme", async (t) => {
  const ada = await t.user("Ada");
  await t.team(ada, "Ada Team");
  const page = await t.page(ada, { viewport: { width: 1440, height: 1000 } });
  await page.context().addCookies([{ name: "waka_appearance", value: "theme=dark", url: t.stack.webUrl }]);
  for (const path of ["/chat", "/activity", "/goals", "/goals/new", "/pages", "/files", "/channels", "/reminders", "/connector", "/skills", "/team", "/members", "/account", "/setup", "/orgs", "/onboarding/org"]) {
    await page.goto(path);
    await page.locator("main").first().waitFor({ timeout: 60_000 });
    await t.waitFor(async () => await page.locator('[aria-busy="true"], [data-slot="skeleton"]').count() === 0, { timeout: 8_000 }).catch(() => {});
    t.assert.equal((await look(page)).background, DARK, path);
    // Artwork loads after the page, so a screenshot taken at once shows only its white tile.
    await t.waitFor(() => page.evaluate(() => [...document.images].every((image) => {
      const { top, bottom, width } = image.getBoundingClientRect();
      return width === 0 || top > innerHeight || bottom < 0 || image.complete;
    })), { message: `${path}: images loaded`, timeout: 60_000 });
    await t.screenshot(page, `dark${path.replaceAll("/", "-")}`, { caption: `${path} in the dark theme.` });
  }
  t.assert.deepEqual(page.errors, []);
}, { timeout: 300_000 });
