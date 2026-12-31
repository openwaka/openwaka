import { test } from "../harness.mjs";

function accountCounts({ team = 0, personal = 0, expired = 0, reconnecting = 0 } = {}) {
  return {
    active: team + personal, expired, reconnecting,
    team: { active: team, expired, reconnecting: 0 },
    personal: { active: personal, expired: 0, reconnecting },
  };
}

const gmail = {
  service: "gmail", displayName: "Gmail", description: "Mail & drafts", iconUrl: "/brands/integrations/gmail.svg",
  accounts: accountCounts({ team: 1, personal: 3 }),
};

const TOTAL = 130;

// Supply a large catalog and mixed Gmail accounts. E2E Shop still uses the real accounts endpoint; shopAt moves it down the list.
async function catalogFixture(t, user, team, page, { shopAt = 0 } = {}) {
  const original = await t.api(user, `/api/orgs/${team.id}/connectors`);
  const shop = original.services.find((service) => service.service === "e2e_shop");
  const examples = [
    { ...shop, accounts: accountCounts({ team: 2, expired: 1 }) },
    gmail,
    { service: "linear", displayName: "Linear", description: "Issues", iconUrl: "/brands/integrations/linear.svg", accounts: accountCounts({ expired: 1 }) },
    { service: "posthog", displayName: "PostHog", description: "Analytics", iconUrl: "/brands/integrations/posthog.svg", accounts: accountCounts({ reconnecting: 1 }) },
    { service: "google_analytics", displayName: "Google Analytics", description: "Traffic", iconUrl: "/brands/integrations/google-analytics.svg", accounts: accountCounts({ personal: 1 }) },
    { displayName: "Long integration name for a regional storefront" },
  ];
  const services = Array.from({ length: TOTAL }, (_, index) => ({
    service: `layout_${index + 1}`,
    displayName: `Store integration ${index + 1}`,
    description: "Orders, analytics and customer activity",
    iconUrl: null,
    accounts: accountCounts(),
    ...examples[index],
    searchAliases: [],
    categoryIds: [index < 6 ? "data" : "cross_border_ecommerce"],
  }));
  services.splice(shopAt, 0, ...services.splice(0, 1));
  await gmailAccountsFixture(user, team, page);
  // The page reads the whole catalog once; search, categories and sorting are worked out in the browser.
  await page.route(new RegExp(`/api/orgs/${team.id}/connectors(\\?|$)`), (route) => route.fulfill({ json: {
    ...original,
    services,
    categories: [
      { id: "data", displayName: "Data", count: 6 },
      { id: "cross_border_ecommerce", displayName: "Cross-border e-commerce", count: TOTAL - 6 },
    ],
  } }));
}

async function gmailAccountsFixture(user, team, page, teamStatus = "active") {
  const accounts = [
    { id: "inbox", label: "Inbox", scope: "personal" },
    { id: "support", label: "Customer support", scope: "team", status: teamStatus },
    { id: "billing", label: "Billing", scope: "personal" },
    { id: "orders", label: "Orders", scope: "personal" },
  ];
  await page.route(`**/api/orgs/${team.id}/connectors/gmail/accounts`, (route) => route.fulfill({ json: {
    canManage: true,
    service: {
      ...gmail, modes: ["oauth"],
      accounts: teamStatus === "expired" ? accountCounts({ personal: 3, expired: 1 }) : gmail.accounts,
    },
    accounts: accounts.map((account) => ({
      status: "active", canManage: true, ...account, accessScope: account.scope, isOwner: account.scope === "personal",
      sharedWith: [], sharedBy: null, canShareToTeam: account.scope === "personal",
      addedBy: { id: user.userId, name: user.name, email: user.email, image: null }, addedAt: "2026-05-07T12:00:00Z",
    })),
  } }));
}

async function assertCardLayout(t, page, cards) {
  const boxes = await cards.evaluateAll((links) => links.map((link) => {
    const [name, description] = link.querySelectorAll("[title]");
    const state = description.nextElementSibling;
    const count = state?.querySelector("[title]");
    return {
      card: link.getBoundingClientRect().toJSON(),
      name: name.getBoundingClientRect().toJSON(),
      description: description.getBoundingClientRect().toJSON(),
      state: state?.getBoundingClientRect().toJSON(),
      countClipped: count && count.scrollWidth > count.clientWidth,
    };
  }));
  for (const { card, name, description, state, countClipped } of boxes) {
    t.assert.ok(card.width >= 279, `card is usable at ${page.viewportSize().width}px: ${card.width}px`);
    t.assert.ok(name.bottom <= description.top, "the name has its own line");
    if (state) {
      t.assert.ok(!countClipped, "the full active count fits");
      t.assert.ok(description.right + 7 <= state.left, "description and account state do not overlap");
      t.assert.ok(state.right <= card.right - 12, "account state stays inside its card");
      t.assert.ok(state.bottom <= card.bottom - 10, "account state stays inside its card vertically");
    }
  }
  t.assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "no horizontal page overflow");
  const tabRows = await page.getByRole("tab").evaluateAll((tabs) => tabs.map((tab) => tab.getBoundingClientRect().top));
  t.assert.equal(new Set(tabRows).size, 1, "the integration tabs fit on one line");
}

async function checkConnected(t, page, locale) {
  const zh = locale === "zh";
  const tab = page.getByRole("tab", { name: zh ? /^已连接/ : /^Connected/ });
  await tab.click();
  await page.waitForURL(/tab=connected/);
  const panel = page.getByRole("tabpanel", { name: zh ? "已连接" : "Connected" });
  const cards = panel.getByRole("link");
  const gmailCard = panel.locator('a[href="/connector/gmail"]');
  await gmailCard.getByText(zh ? "1 团队 · 3 私有" : "1 Team · 3 Private", { exact: true }).waitFor();
  await cards.getByText(zh ? "2 团队" : "2 Team", { exact: true }).waitFor();
  await cards.getByText(zh ? "1 私有" : "1 Private", { exact: true }).waitFor();
  t.assert.match(await tab.innerText(), /5$/);
  t.assert.equal(await cards.count(), 5, "one link per connected service");
  t.assert.equal(await panel.getByRole("region").count(), 0, "no scope sections in the catalog");
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await assertCardLayout(t, page, cards);
    await t.screenshot(page, `connected-${width}-${locale}`, { caption: "Connected shows each service once. Gmail has one active Team account and three active Private accounts." });
  }
  const search = page.getByRole("searchbox");
  await search.fill("missing");
  await panel.getByText(zh ? "没有匹配的集成" : "No matching integrations").waitFor();
  await search.fill("posthog");
  await panel.getByText(zh ? "正在重新连接" : "Reconnecting", { exact: true }).waitFor();
  t.assert.equal(await cards.count(), 1);
  for (const query of ["TRAFFIC", "google_analytics"]) {
    await search.fill(query);
    await panel.getByText("Google Analytics", { exact: true }).waitFor();
    t.assert.equal(await cards.count(), 1, "search matches the description or the service ID");
  }
  await search.fill("");
  await gmailCard.click();
  await page.waitForURL(/\/connector\/gmail$/);
  const team = page.getByRole("region", { name: zh ? "全团队" : "Team", exact: true });
  const privateAccounts = page.getByRole("region", { name: zh ? "仅自己" : "Private", exact: true });
  await team.getByText("1", { exact: true }).waitFor();
  await privateAccounts.getByText("3", { exact: true }).waitFor();
  t.assert.deepEqual(await team.getByRole("link").allTextContents(), ["Customer support"]);
  t.assert.deepEqual(await privateAccounts.getByRole("link").allTextContents(), ["Inbox", "Billing", "Orders"]);
  t.assert.ok((await team.boundingBox()).y < (await privateAccounts.boundingBox()).y);
  t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await t.screenshot(page, `gmail-1440-${locale}`, { caption: "Gmail lists Team accounts first and Private accounts below, with a count for each group." });
}

const resultsOf = (page) => page.locator('section[aria-labelledby="connector-all"]');

/** Whether two cards fit beside the category column. It depends on the sidebar the member chose, so the window does not tell. */
const fitsColumn = async (page) => (await page.getByRole("tabpanel").boundingBox()).width >= 844;

/** The category column while two cards fit beside it, a select above the results otherwise. */
async function assertCategoryControl(t, page, { columnName, selectName }) {
  const width = page.viewportSize().width;
  const column = page.getByRole("complementary", { name: columnName, exact: true });
  const select = resultsOf(page).getByRole("combobox", { name: selectName, exact: true });
  const firstCard = await resultsOf(page).getByRole("link").first().boundingBox();
  if (await fitsColumn(page)) {
    t.assert.equal(await select.isVisible(), false, `one category control at ${width}px`);
    const columnBox = await column.boundingBox();
    const resultsBox = await resultsOf(page).boundingBox();
    t.assert.ok(columnBox.x >= resultsBox.x + resultsBox.width, `categories sit beside the results at ${width}px`);
  } else {
    t.assert.equal(await column.isVisible(), false, `one category control at ${width}px`);
    const selectBox = await select.boundingBox();
    t.assert.ok(selectBox.y + selectBox.height <= firstCard.y, `categories come before the results at ${width}px`);
  }
}

/** After a pick from far down the list, its results start right below the controls and none is covered. */
async function assertStartsBelowControls(t, page) {
  const results = resultsOf(page);
  const controls = await results.getByRole("combobox", { name: "Sort", exact: true }).boundingBox();
  const first = await results.getByRole("link").first().boundingBox();
  const gap = first.y - (controls.y + controls.height);
  t.assert.ok(controls.y >= 0 && gap >= 11 && gap <= 13, `the first result starts below the controls at ${page.viewportSize().width}px: ${gap}px`);
}

test("integrations layout: readable cards, with categories and sorting in reach at every width", async (t) => {
  const user = await t.user("Alex");
  const team = await t.team(user, "Integrations preview");
  const page = await t.page(user, { viewport: { width: 1440, height: 900 } });
  await catalogFixture(t, user, team, page);
  await page.goto("/connector");
  const all = resultsOf(page);
  const cards = all.getByRole("link");
  await cards.first().waitFor({ timeout: 60_000 });
  t.assert.equal(await all.getByRole("navigation").count(), 0, "the list has no pages");
  t.assert.equal(await page.getByRole("link", { name: /^E2E Shop/ }).count(), 1, "each service appears once");
  await cards.filter({ hasText: "Gmail" }).getByText("1 Team · 3 Private").waitFor();
  await cards.filter({ hasText: "Linear" }).getByText("Sign-in expired", { exact: true }).waitFor();
  await cards.filter({ hasText: "PostHog" }).getByText("Reconnecting", { exact: true }).waitFor();
  t.assert.equal(await cards.getByText("OAuth", { exact: true }).count(), 0, "auth methods belong on the service page");
  t.assert.equal(await page.locator("select").count(), 0, "sort and categories use workbench controls, not a native select");

  const sort = all.getByRole("combobox", { name: "Sort", exact: true });
  for (const width of [1440, 1280, 1200, 1024, 768, 640, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await assertCardLayout(t, page, cards);
    await assertCategoryControl(t, page, { columnName: "Categories", selectName: "Categories" });
    // The controls stay above the results however far the list has scrolled.
    await page.evaluate(() => window.scrollTo(0, 2000));
    await t.waitFor(async () => (await sort.boundingBox()).y < 120, { message: `the sort stays at the top at ${width}px` });
    t.assert.ok((await sort.boundingBox()).y >= (width < 768 ? 48 : 0), `the sort is not under the header at ${width}px`);
    if (![1440, 1024, 390].includes(width)) continue;
    await t.screenshot(page, `catalog-${width}-scrolled-en`, { fullPage: false, caption: `${width}px, scrolled down: the category and sort controls stay in reach and cards fill the screen.` });
    await page.evaluate(() => window.scrollTo(0, 0));
    await t.screenshot(page, `catalog-${width}-en`, { fullPage: false, caption: await fitsColumn(page) ? `${width}px: every category shows beside the results.` : `${width}px: no room for the category column, so categories become a select above the results.` });
  }

  // On a phone, picking a category far down the list returns to the start of the new results.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.scrollTo(0, 2000));
  const category = all.getByRole("combobox", { name: "Categories", exact: true });
  await category.click();
  const option = page.getByRole("option", { name: /^Data & analytics/ });
  await option.getByText("6", { exact: true }).waitFor();
  await page.locator('[data-slot="select-content"]').evaluate((popup) => Promise.all(popup.getAnimations().map((animation) => animation.finished)));
  await t.screenshot(page, "category-select-390-en", { fullPage: false, caption: "390px: the category select lists every category with how many integrations it has." });
  await option.click();
  await page.waitForURL((url) => url.searchParams.get("category") === "data");
  await t.waitFor(async () => (await cards.count()) === 6);
  await category.getByText("Data & analytics", { exact: true }).waitFor();
  await assertStartsBelowControls(t, page);
  await category.click();
  await page.getByRole("option", { name: /^E-commerce/ }).click();
  await t.waitFor(async () => (await cards.count()) > 6);
  await page.evaluate(() => window.scrollTo(0, 2000));
  await category.click();
  await page.getByRole("option", { name: /^All integrations/ }).click();
  await page.waitForURL((url) => !url.searchParams.has("category"));
  await cards.first().getByText("E2E Shop", { exact: true }).waitFor();
  await assertStartsBelowControls(t, page);
  await t.screenshot(page, "category-picked-390-en", { fullPage: false, caption: "390px: picking a category from far down the list returns to the first of its results." });

  // The catalog has no such category, so the link shows everything and the control says so.
  await page.goto("/connector?category=storage");
  await category.getByText("130", { exact: true }).waitFor();
  await category.getByText("All integrations", { exact: true }).waitFor();
  t.assert.ok((await cards.count()) >= 48, "an unknown category does not empty the list");
  await page.waitForURL((url) => !url.searchParams.has("category"));

  await sort.click();
  await page.getByRole("option", { name: "Popular", exact: true }).waitFor();
  await page.getByRole("option", { name: "Name A–Z", exact: true }).click();
  await page.waitForURL(/sort=name/);
  await cards.first().getByText("E2E Shop", { exact: true }).waitFor();
  await cards.nth(1).getByText("Gmail", { exact: true }).waitFor();
  await page.getByPlaceholder("Search integrations").fill("no matching integration");
  await all.getByText("No matching integrations").waitFor();
  t.assert.equal(await category.getByText("130", { exact: true }).count(), 0, "a category counts what the search found");
  await all.getByRole("button", { name: "Clear", exact: true }).click();
  await category.getByText("130", { exact: true }).waitFor();
  t.assert.equal(await page.getByPlaceholder("Search integrations").inputValue(), "");
  await page.getByPlaceholder("Search integrations").fill("");
  await checkConnected(t, page, "en");
  await page.goto("/connector?tab=connected");
  await page.getByRole("link", { name: /^E2E Shop/ }).click();
  await page.waitForURL(/\/connector\/e2e_shop$/);
  await page.getByRole("button", { name: "Add account" }).waitFor();
  await page.getByText("API key", { exact: true }).waitFor();
  t.assert.deepEqual(page.errors, []);
}, { timeout: 180_000 });

test("integrations layout: Chinese account states fit at phone and desktop widths", async (t) => {
  const user = await t.user("Lin");
  const team = await t.team(user, "集成演示");
  await t.api(user, "/api/auth/update-user", { method: "POST", body: { locale: "zh" } });
  const page = await t.page(user, { locale: "zh", viewport: { width: 390, height: 844 } });
  await catalogFixture(t, user, team, page);
  await page.goto("/connector");
  const all = resultsOf(page);
  await all.getByText("1 团队 · 3 私有", { exact: true }).waitFor({ timeout: 60_000 });
  await all.getByText("登录已过期", { exact: true }).waitFor();
  await all.getByText("正在重新连接", { exact: true }).waitFor();
  await all.getByRole("combobox", { name: "排序", exact: true }).getByText("热门", { exact: true }).waitFor();
  await all.getByRole("combobox", { name: "分类", exact: true }).getByText("全部集成", { exact: true }).waitFor();
  for (const width of [390, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await assertCardLayout(t, page, all.getByRole("link"));
    await assertCategoryControl(t, page, { columnName: "分类", selectName: "分类" });
    await t.screenshot(page, `catalog-${width}-zh`, { fullPage: false, caption: `${width}px in Chinese: active, expired and reconnecting accounts each show in full.` });
  }
  await checkConnected(t, page, "zh");
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

test("integrations layout: a long reconnect action leaves the account name readable on a phone", async (t) => {
  const user = await t.user("Alex Chen");
  const team = await t.team(user, "Integrationen");
  await t.api(user, "/api/auth/update-user", { method: "POST", body: { locale: "de" } });
  const page = await t.page(user, { locale: "de", viewport: { width: 320, height: 900 } });
  await gmailAccountsFixture(user, team, page, "expired");
  await page.goto("/connector/gmail");
  const section = page.getByRole("region", { name: "Team", exact: true });
  await section.getByRole("link", { name: "Customer support" }).waitFor();
  await section.getByRole("button", { name: "Erneut verbinden" }).waitFor();
  const fits = await section.getByRole("listitem").evaluate((row) =>
    row.scrollWidth <= row.clientWidth && [...row.querySelectorAll(".truncate")].every((node) => node.scrollWidth <= node.clientWidth),
  );
  t.assert.ok(fits, "the account, member and reconnect action fit inside the panel");
  await t.screenshot(page, "gmail-expired-320-de", { caption: "A long status and reconnect button wrap below the account details on a narrow phone." });
  t.assert.deepEqual(page.errors, []);
});

test("integrations scrolling: the list continues to its end, and Back returns to the same place", async (t) => {
  const user = await t.user("Pat");
  const team = await t.team(user, "Scrolling");
  const page = await t.page(user);
  await catalogFixture(t, user, team, page, { shopAt: 100 });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/connector");
    const cards = resultsOf(page).getByRole("link");
    await cards.first().waitFor({ timeout: 60_000 });
    const initial = await cards.count();
    t.assert.ok(initial >= 48 && initial < TOTAL, `the first screen does not render the whole catalog (${initial})`);
    await page.mouse.move(width / 2, 500);
    await t.waitFor(async () => {
      await page.mouse.wheel(0, 1200);
      return (await cards.count()) === TOTAL;
    }, { interval: 60, message: `every service shows at ${width}px` });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const end = await cards.last().boundingBox();
    t.assert.ok(end.y + end.height <= 844 && end.y + end.height > 844 - 140, `no blank space after the last card: ${end.y + end.height}`);
    await t.screenshot(page, `list-end-${width}`, { fullPage: false, caption: `${width}px: scrolling reaches the last of ${TOTAL} integrations without paging.` });

    const shop = cards.filter({ hasText: "E2E Shop" });
    await shop.scrollIntoViewIfNeeded();
    const before = await shop.boundingBox();
    await shop.click();
    await page.waitForURL(/\/connector\/e2e_shop$/);
    await page.getByRole("button", { name: "Add account" }).waitFor();
    await page.goBack();
    await page.waitForURL(/\/connector$/);
    await t.waitFor(async () => Math.abs((await shop.boundingBox()).y - before.y) < 2, { timeout: 10_000, message: `Back returns to the card at ${width}px` });
    await t.screenshot(page, `list-back-${width}`, { fullPage: false, caption: `${width}px: Back from E2E Shop, the 101st integration, returns to its card.` });
  }
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

test("integrations categories: all show on a tall screen and scroll inside a short one", async (t) => {
  const user = await t.user("Sam");
  const team = await t.team(user, "Long categories");
  const page = await t.page(user, { viewport: { width: 1440, height: 900 } });
  const original = await t.api(user, `/api/orgs/${team.id}/connectors`);
  const shop = original.services.find((service) => service.service === "e2e_shop");
  const names = {
    cross_border_ecommerce: "Cross-border E-commerce", marketing: "Marketing", social: "Social", finance: "Finance",
    data: "Data & Analytics", productivity: "Productivity", communication: "Communication", documents: "Documents & Content",
    ai: "AI", storage: "Storage", design_media: "Design & Media", location: "Maps & Location",
    developer_tools: "Developer Tools", security: "Security & Identity",
  };
  const ids = Object.keys(names);
  const services = Array.from({ length: 140 }, (_, index) => ({
    ...shop,
    service: index === 0 ? "e2e_shop" : `cat_svc_${index + 1}`,
    displayName: `Service ${index + 1}`,
    description: "Connected workflow integration",
    searchAliases: [],
    accounts: { active: index < 2 ? 1 : 0, expired: 0, reconnecting: 0 },
    // Finance is long enough to scroll; the others hold ten each.
    categoryIds: [...new Set([ids[index % ids.length], ...(index < 60 ? ["finance"] : [])])],
  }));
  const categories = ids.map((id) => ({ id, displayName: names[id], count: services.filter((service) => service.categoryIds.includes(id)).length }));
  await page.route(new RegExp(`/api/orgs/${team.id}/connectors(\\?|$)`), (route) => route.fulfill({ json: {
    ...original,
    services,
    categories,
  } }));

  await page.goto("/connector");
  const list = page.getByTestId("connector-category-list");
  const column = page.getByRole("complementary", { name: "Categories", exact: true });
  await list.getByRole("button", { name: /^Security/ }).waitFor({ timeout: 60_000 });
  const overflow = () => list.evaluate((el) => el.scrollHeight - el.clientHeight);
  t.assert.equal(await overflow(), 0, "900px is tall enough for every category");

  // Tab goes from the search to the tabs, then to the categories and to the results, which grow as focus nears their end.
  await page.getByRole("searchbox").focus();
  await page.keyboard.press("Tab");
  t.assert.equal(await page.getByRole("tab", { selected: true }).evaluate((el) => el === document.activeElement), true, "the tabs come right after the search");
  await page.keyboard.press("Tab");
  // The tab panel takes focus itself first.
  await page.keyboard.press("Tab");
  t.assert.equal(await list.getByRole("button").first().evaluate((el) => el === document.activeElement), true, "the categories come right after the tabs");

  // Far down the list the column is still beside the results, and a pick returns to their start.
  await page.evaluate(() => window.scrollTo(0, 1500));
  await list.getByRole("button", { name: /^Finance/ }).click();
  await page.waitForURL((url) => url.searchParams.get("category") === "finance");
  const cards = resultsOf(page).getByRole("link");
  await resultsOf(page).getByRole("heading", { name: "Finance", exact: true }).waitFor();
  await cards.first().getByText("Service 1", { exact: true }).waitFor();
  await assertStartsBelowControls(t, page);
  await t.screenshot(page, "category-picked-1440", { fullPage: false, caption: "1440×900: every category shows at once. Picking one far down the list returns to the first of its results." });

  // A laptop with less room: the column still ends inside the window and scrolls inside.
  await page.setViewportSize({ width: 1440, height: 640 });
  await page.evaluate(() => window.scrollTo(0, 0));
  t.assert.ok((await overflow()) > 0, "640px is too short for every category");
  const box = await column.boundingBox();
  t.assert.ok(box.y + box.height <= 640, `the column ends inside the window: ${box.y + box.height}`);
  await list.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await list.getByRole("button", { name: /^Security/ }).click();
  await page.waitForURL((url) => url.searchParams.get("category") === "security");
  await t.screenshot(page, "categories-short-1440", { fullPage: false, caption: "1440×640: the category list scrolls inside its card." });

  // Reloading a shared link keeps the active category in view.
  await page.reload();
  const active = list.getByRole("button", { name: /^Security/ });
  await active.waitFor({ timeout: 60_000 });
  await t.waitFor(async () => {
    const [button, frame] = [await active.boundingBox(), await list.boundingBox()];
    return button.y >= frame.y - 1 && button.y + button.height <= frame.y + frame.height + 1;
  }, { timeout: 10_000, message: "the active category from the address is in view" });

  // In the narrowest window, the longest translated names fit the menu with their counts.
  await t.api(user, "/api/auth/update-user", { method: "POST", body: { locale: "pt-BR" } });
  const phone = await t.page(user, { locale: "pt-BR", viewport: { width: 320, height: 844 } });
  await phone.route(new RegExp(`/api/orgs/${team.id}/connectors(\\?|$)`), (route) => route.fulfill({ json: { ...original, services, categories } }));
  await phone.goto("/connector");
  await resultsOf(phone).getByRole("combobox", { name: "Categorias", exact: true }).click();
  const longest = phone.getByRole("option", { name: /^Ferramentas de desenvolvimento/ });
  await longest.waitFor();
  await phone.locator('[data-slot="select-content"]').evaluate((popup) => Promise.all(popup.getAnimations().map((animation) => animation.finished)));
  for (const row of await phone.getByRole("option").all()) {
    const fits = await row.evaluate((el) => {
      const popup = el.closest('[data-slot="select-content"]').getBoundingClientRect();
      const count = el.querySelector(".tabular-nums").getBoundingClientRect();
      return count.right <= popup.right - 28 && popup.right <= innerWidth && popup.left >= 0;
    });
    t.assert.ok(fits, `the count shows in "${await row.innerText()}"`);
  }
  await t.screenshot(phone, "category-select-320-pt", { fullPage: false, caption: "320px in Portuguese: long category names keep their counts in view." });
  t.assert.deepEqual(phone.errors, []);
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

test("integrations header: a slow custom list does not move the results", async (t) => {
  const user = await t.user("Pat");
  const team = await t.team(user, "Slow custom list");
  const page = await t.page(user);
  await catalogFixture(t, user, team, page);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const custom = new RegExp(`/api/orgs/${team.id}/(mcp-servers|custom-apis)$`);
    await page.route(custom, async (route) => {
      await held;
      await route.continue().catch(() => {});
    });
    await page.goto("/connector?category=cross_border_ecommerce");
    const all = resultsOf(page);
    await all.getByRole("link").first().waitFor({ timeout: 60_000 });
    const before = await all.boundingBox();
    release();
    await page.getByRole("tab", { name: "Custom 0", exact: true }).waitFor();
    const after = await all.boundingBox();
    t.assert.equal(after.y, before.y, `the results stay in place at ${width}px (${before.y} to ${after.y})`);
    t.assert.equal(await page.getByRole("button", { name: "Add custom", exact: true }).count(), 1, "the add button is there");
    await t.screenshot(page, `custom-list-loaded-${width}`, { caption: `${width}px：自定义集成较晚返回时，列表位置不变。` });
    await page.unroute(custom);
  }
});
