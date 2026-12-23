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

// Supply a large catalog and mixed Gmail accounts. E2E Shop still uses the real accounts endpoint.
async function catalogFixture(t, user, team, page) {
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
  const services = Array.from({ length: 25 }, (_, index) => ({
    service: `layout_${index + 1}`,
    displayName: `Store integration ${index + 1}`,
    description: "Orders, analytics and customer activity",
    iconUrl: null,
    accounts: accountCounts(),
    ...examples[index],
    searchAliases: [],
    categoryIds: [index < 6 ? "data" : "cross_border_ecommerce"],
    usage: index < 4 ? 4 - index : 0,
  }));
  await gmailAccountsFixture(user, team, page);
  // The page reads the whole catalog once; search, categories, sorting and pages are worked out in the browser.
  await page.route(new RegExp(`/api/orgs/${team.id}/connectors(\\?|$)`), (route) => route.fulfill({ json: {
    ...original,
    services,
    categories: [
      { id: "data", displayName: "Data", count: 6 },
      { id: "cross_border_ecommerce", displayName: "Cross-border e-commerce", count: 19 },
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
  await panel.getByText(zh ? "没有匹配的集成" : "No integrations match").waitFor();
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

test("integrations layout: readable cards, accessible pagination and responsive filters", async (t) => {
  const user = await t.user("Alex");
  const team = await t.team(user, "Integrations preview");
  const page = await t.page(user, { viewport: { width: 1440, height: 900 } });
  await catalogFixture(t, user, team, page);
  await page.goto("/connector");
  const all = page.locator('section[aria-labelledby="connector-all"]');
  const cards = all.getByRole("link");
  const pages = all.getByRole("navigation", { name: "Integration pages" });
  await cards.first().waitFor({ timeout: 60_000 });
  await pages.getByText("Page 1 / 3").waitFor();
  t.assert.equal(await cards.count(), 12);
  t.assert.equal(await page.getByRole("heading", { name: "Popular", exact: true }).count(), 0, "the catalog has no duplicated Popular section");
  t.assert.equal(await page.getByRole("link", { name: /^E2E Shop/ }).count(), 1, "each service appears once");
  await cards.filter({ hasText: "Gmail" }).getByText("1 Team · 3 Private").waitFor();
  await cards.filter({ hasText: "Linear" }).getByText("Sign-in expired", { exact: true }).waitFor();
  await cards.filter({ hasText: "PostHog" }).getByText("Reconnecting", { exact: true }).waitFor();
  t.assert.equal(await cards.getByText("OAuth", { exact: true }).count(), 0, "auth methods belong on the service page");
  t.assert.equal(await pages.getByRole("button", { name: "Previous" }).isDisabled(), true);

  const filters = page.getByRole("complementary", { name: "Filters" });
  t.assert.equal(await page.locator("select").count(), 0, "sort and categories use workbench controls, not a native select");
  // As in the design, the filter column sits beside the results while two cards fit next to it, and wraps below them otherwise.
  for (const width of [1440, 1280, 1200, 1024, 768, 640, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await assertCardLayout(t, page, cards);
    const resultsBox = await all.boundingBox();
    const filtersBox = await filters.boundingBox();
    if (width >= 1200) {
      t.assert.ok(filtersBox.x >= resultsBox.x + resultsBox.width, `filters sit beside the results at ${width}px`);
      t.assert.ok(Math.abs(filtersBox.y - resultsBox.y) <= 1, `filters start level with the results at ${width}px`);
    } else {
      t.assert.ok(filtersBox.y >= resultsBox.y + resultsBox.height, `filters wrap below the results at ${width}px`);
      if (width < 768) t.assert.ok(Math.abs(filtersBox.width - resultsBox.width) <= 1, `filters span the phone width at ${width}px`);
      else t.assert.ok(filtersBox.width <= 280, `filters keep their column width at ${width}px`);
    }
    await filters.getByRole("heading", { name: "Categories", exact: true }).waitFor();
    const pagerBox = await pages.boundingBox();
    const cardBox = await cards.first().boundingBox();
    t.assert.ok(pagerBox.y + pagerBox.height <= cardBox.y, "pagination comes before the first result");
    t.assert.ok(pagerBox.y + pagerBox.height < 500, "pagination is reachable without scrolling through results");
    if ([1440, 1200, 1024, 390].includes(width)) {
      await t.screenshot(page, `catalog-${width}-en`, {
        caption: width >= 1200
          ? `${width}px：和设计稿一致，结果右侧是「Filter & Sort」和「Categories」两张卡片，结果每行两张卡片；分页在列表上方。测试目录包含 25 个服务。`
          : `${width}px：两张卡片放不下右侧栏时，「Filter & Sort」和「Categories」移到结果下方（设计稿的换行方式），不再换成原生下拉框。`,
      });
    }
  }

  // Sort is the workbench Select inside Filter & Sort, and the card collapses as in the design.
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.evaluate(() => window.scrollTo(0, 0));
  const sort = filters.getByRole("combobox", { name: "Sort", exact: true });
  await sort.click();
  await page.getByRole("option", { name: "Name A–Z", exact: true }).waitFor();
  await page.locator('[data-slot="select-content"]').evaluate((popup) => Promise.all(popup.getAnimations().map((animation) => animation.finished)));
  await t.screenshot(page, "sort-open-1200-en", { caption: "1200px：排序在「Filter & Sort」卡片里，展开的是工作台统一样式的菜单，不是系统原生下拉框。" });
  await page.keyboard.press("Escape");
  const filterToggle = filters.getByRole("button", { name: "Filter & Sort", exact: true });
  t.assert.equal(await filterToggle.getAttribute("aria-expanded"), "true", "Filter & Sort starts open");
  await filterToggle.click();
  t.assert.equal(await filterToggle.getAttribute("aria-expanded"), "false");
  t.assert.equal(await sort.count(), 0, "collapsing Filter & Sort hides the sort control");
  await filterToggle.click();
  await sort.waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  await cards.last().scrollIntoViewIfNeeded();
  const sticky = await pages.boundingBox();
  t.assert.ok(sticky.y >= 48 && sticky.y + sticky.height < 200, "pagination stays below the mobile header while scrolling");
  await t.screenshot(page, "pagination-scrolled-en", { caption: "手机列表滚动到末尾时，上一页、页码和下一页仍在顶部可见，无需寻找页底翻页器。" });
  await pages.getByRole("button", { name: "Next" }).click();
  await pages.getByText("Page 2 / 3").waitFor();
  await page.waitForURL(/page=2/);
  await cards.first().getByText("Store integration 13", { exact: true }).waitFor();
  t.assert.ok((await cards.first().boundingBox()).y < 220, "changing pages reveals the first result");
  await t.screenshot(page, "pagination-page-2-en", { caption: "点击下一页后进入第 2 页，地址带 page=2，自动回到新结果开头。" });
  await pages.getByRole("button", { name: "Next" }).click();
  await pages.getByText("Page 3 / 3").waitFor();
  t.assert.equal(await cards.count(), 1);
  t.assert.equal(await pages.getByRole("button", { name: "Next" }).isDisabled(), true);
  await pages.getByRole("button", { name: "Previous" }).click();
  await pages.getByText("Page 2 / 3").waitFor();

  // On a phone the filters come after the results; picking one scrolls back to the results it changed.
  const dataCategory = filters.getByRole("button", { name: /^Data & analytics/ });
  await dataCategory.scrollIntoViewIfNeeded();
  await t.screenshot(page, "filters-below-results-390-en", { caption: "手机宽度滚到列表末尾：分类是设计稿里的按钮列表，每行带图标和数量，当前是「All integrations」。" , locator: filters });
  await dataCategory.click();
  await all.getByRole("heading", { name: "Data & analytics" }).waitFor();
  await t.waitFor(async () => (await cards.count()) === 6);
  t.assert.equal(await dataCategory.getAttribute("aria-pressed"), "true");
  t.assert.equal(await filters.getByRole("button", { name: /^All integrations/ }).getAttribute("aria-pressed"), "false");
  const filteredHeading = await all.getByRole("heading", { name: "Data & analytics" }).boundingBox();
  t.assert.ok(filteredHeading.y >= 0 && filteredHeading.y + filteredHeading.height <= 844, "picking a category below the results brings the results back into view");
  await t.screenshot(page, "category-picked-390-en", { caption: "在下方点了「Data & analytics」后，页面回到结果开头，显示这个分类的 6 个服务，并重置到第 1 页。" });
  t.assert.equal(await pages.count(), 0, "one page of filtered results needs no pager");
  await page.waitForURL((url) => url.searchParams.get("category") === "data" && !url.searchParams.has("page"));
  t.assert.equal(new URL(page.url()).searchParams.has("page"), false, "filter changes reset the page");
  await filters.getByRole("button", { name: /^All integrations/ }).click();
  await pages.getByText("Page 1 / 3").waitFor();
  await sort.click();
  await page.getByRole("option", { name: "Popular", exact: true }).waitFor();
  await page.getByRole("option", { name: "Name A–Z", exact: true }).click();
  await page.waitForURL(/sort=name/);
  const sortedResults = await all.boundingBox();
  t.assert.ok(sortedResults.y >= 0 && sortedResults.y < 200, `changing the sort below the results brings the results back into view: ${sortedResults.y}`);
  await page.getByPlaceholder("Search integrations").fill("no matching integration");
  await all.getByText("No integrations match").waitFor();
  await t.screenshot(page, "catalog-no-results-en", { caption: "搜索无匹配时显示空结果；筛选或搜索会重置页码，不留下无效翻页按钮。" });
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
  const all = page.locator('section[aria-labelledby="connector-all"]');
  await all.getByText("1 团队 · 3 私有", { exact: true }).waitFor({ timeout: 60_000 });
  await all.getByText("登录已过期", { exact: true }).waitFor();
  await all.getByText("正在重新连接", { exact: true }).waitFor();
  const filters = page.getByRole("complementary", { name: "筛选" });
  await filters.getByRole("button", { name: "筛选与排序", exact: true }).waitFor();
  await filters.getByRole("combobox", { name: "排序", exact: true }).getByText("热门", { exact: true }).waitFor();
  await filters.getByRole("heading", { name: "分类", exact: true }).waitFor();
  await filters.getByRole("button", { name: /^全部集成/ }).waitFor();
  for (const width of [390, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await assertCardLayout(t, page, all.getByRole("link"));
    await t.screenshot(page, `catalog-${width}-zh`, { caption: `${width}px 中文界面：可用、登录过期、正在重新连接三种状态各自完整显示；「筛选与排序」和「分类」卡片${width >= 1200 ? "在结果右侧" : "在结果下方"}。` });
  }
  const pages = all.getByRole("navigation", { name: "集成分页" });
  await pages.getByRole("button", { name: "下一页" }).click();
  await pages.getByText("第 2 / 3 页").waitFor();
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

test("integrations pagination: visible results keep their scroll position", async (t) => {
  const user = await t.user("Pat");
  const team = await t.team(user, "Pagination regression");
  const page = await t.page(user);
  await catalogFixture(t, user, team, page);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/connector?category=cross_border_ecommerce");
    const all = page.locator('section[aria-labelledby="connector-all"]');
    const pager = all.getByRole("navigation", { name: "Integration pages" });
    await pager.getByText("Page 1 / 2").waitFor();
    for (const offset of [0, 40]) {
      await page.evaluate((y) => window.scrollTo(0, y), offset);
      const before = await all.boundingBox();
      const scrollBefore = await page.evaluate(() => window.scrollY);
      t.assert.ok(before.y > 0, "the results start is already visible");
      await t.screenshot(page, `pagination-${width}-${offset}-before`, { caption: `${width}px，滚动 ${offset}px：翻页前列表顶部可见。` });
      await pager.getByRole("button", { name: "Next", exact: true }).click();
      await pager.getByText("Page 2 / 2").waitFor();
      await page.waitForURL(/page=2/);
      t.assert.equal(await page.evaluate(() => window.scrollY), scrollBefore, "next page preserves scrolling when results are visible");
      const after = await all.boundingBox();
      t.assert.ok(Math.abs(after.y - before.y) < 1, `the results heading does not jump (${before.y} to ${after.y} at ${width}px)`);
      await t.screenshot(page, `pagination-${width}-${offset}-after`, { caption: `${width}px，滚动 ${offset}px：下一页已加载，列表标题和页面滚动位置保持不变。` });
      await pager.getByRole("button", { name: "Previous", exact: true }).click();
      await pager.getByText("Page 1 / 2").waitFor();
      await page.waitForURL((url) => !url.searchParams.has("page"));
      t.assert.equal(await page.evaluate(() => window.scrollY), scrollBefore, "previous page also preserves scrolling");
    }
  }
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

test("integrations categories: 14+ categories stay bounded with internal scroll and no viewport overflow", async (t) => {
  const user = await t.user("Sam");
  const team = await t.team(user, "Long categories");
  const page = await t.page(user, { viewport: { width: 1440, height: 820 } });
  const original = await t.api(user, `/api/orgs/${team.id}/connectors`);
  const shop = original.services.find((service) => service.service === "e2e_shop");
  const categories = [
    { id: "data", displayName: "Data & Analytics", count: 683 },
    { id: "productivity", displayName: "Productivity", count: 582 },
    { id: "developer_tools", displayName: "Developer Tools", count: 422 },
    { id: "marketing", displayName: "Marketing", count: 398 },
    { id: "communication", displayName: "Communication", count: 279 },
    { id: "ai", displayName: "AI", count: 251 },
    { id: "finance", displayName: "Finance", count: 150 },
    { id: "design_media", displayName: "Design & Media", count: 122 },
    { id: "security", displayName: "Security & Identity", count: 98 },
    { id: "location", displayName: "Maps & Location", count: 81 },
    { id: "documents", displayName: "Documents & Content", count: 64 },
    { id: "cross_border_ecommerce", displayName: "Cross-border E-commerce", count: 58 },
    { id: "social", displayName: "Social", count: 51 },
    { id: "storage", displayName: "Storage", count: 33 },
  ];
  const services = Array.from({ length: 14 }, (_, index) => ({
    ...shop,
    service: index === 0 ? "e2e_shop" : `cat_svc_${index + 1}`,
    displayName: `Service ${index + 1}`,
    description: "Connected workflow integration",
    searchAliases: [],
    accounts: { active: index < 2 ? 1 : 0, expired: 0, reconnecting: 0 },
    categoryIds: [categories[index].id],
    usage: 14 - index,
  }));
  await page.route(new RegExp(`/api/orgs/${team.id}/connectors(\\?|$)`), (route) => route.fulfill({ json: {
    ...original,
    services,
    categories,
  } }));

  await page.goto("/connector");
  const list = page.getByTestId("connector-category-list");
  await list.waitFor({ timeout: 60_000 });
  const filters = page.getByRole("complementary", { name: "Filters" });

  // Desktop 1440x820: the entire filter column stays inside the laptop viewport and the category list scrolls internally.
  const desktopMetrics = await list.evaluate((el) => ({
    clientHeight: el.clientHeight,
    scrollHeight: el.scrollHeight,
    scrollTop: el.scrollTop,
  }));
  const filtersBox = await filters.boundingBox();
  t.assert.ok(desktopMetrics.scrollHeight > desktopMetrics.clientHeight, `category list overflows internally (${desktopMetrics.scrollHeight} > ${desktopMetrics.clientHeight})`);
  t.assert.ok(desktopMetrics.clientHeight <= 421, `category list height stays capped (${desktopMetrics.clientHeight}px)`);
  t.assert.ok(filtersBox.y + filtersBox.height <= 820, `right filter column fits inside 820px laptop viewport (bottom=${Math.round(filtersBox.y + filtersBox.height)}px)`);
  await t.screenshot(page, "categories-bounded-1440-top", { caption: "1440×820 桌面端：14 个分类限高内部滚动，整个右侧栏不溢出首屏，底部有轻渐隐提示。" });

  // Scroll to bottom of category list and pick the last category ("Storage").
  await list.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  const storageBtn = list.getByRole("button", { name: /^Storage/ });
  await storageBtn.click();
  await page.waitForURL((url) => url.searchParams.get("category") === "storage");
  t.assert.equal(await storageBtn.getAttribute("aria-pressed"), "true");
  await t.screenshot(page, "categories-bounded-1440-bottom", { caption: "1440×820 桌面端：滚到最底部选中 Storage，渐隐提示消失，列表筛选正常。" });

  // Reloading with ?category=storage keeps the active category scrolled into view.
  await page.reload();
  await list.waitFor({ timeout: 60_000 });
  const storageBox = await list.getByRole("button", { name: /^Storage/ }).boundingBox();
  const listBox = await list.boundingBox();
  t.assert.ok(storageBox.y >= listBox.y - 1 && storageBox.y + storageBox.height <= listBox.y + listBox.height + 1, "active category from URL is scrolled into view");

  // Mobile 390x844: category list stays capped at 320px.
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileMetrics = await list.evaluate((el) => ({
    clientHeight: el.clientHeight,
    scrollHeight: el.scrollHeight,
  }));
  t.assert.ok(mobileMetrics.clientHeight <= 321, `mobile category list stays capped at 320px (${mobileMetrics.clientHeight}px)`);
  await list.scrollIntoViewIfNeeded();
  await t.screenshot(page, "categories-bounded-390", { caption: "390×844 移动端：分类卡片限高 320px 内部滚动，不拉长整页。", locator: filters });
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
    const all = page.locator('section[aria-labelledby="connector-all"]');
    await all.getByText("Page 1 / 2").waitFor();
    const before = await all.boundingBox();
    release();
    await page.getByRole("tab", { name: "Custom 0", exact: true }).waitFor();
    const after = await all.boundingBox();
    t.assert.equal(after.y, before.y, `the results stay in place at ${width}px (${before.y} to ${after.y})`);
    t.assert.equal(await page.getByRole("button", { name: "Add Custom", exact: true }).count(), 1, "the add button is there");
    await t.screenshot(page, `custom-list-loaded-${width}`, { caption: `${width}px：自定义集成较晚返回时，列表位置不变。` });
    await page.unroute(custom);
  }
});
