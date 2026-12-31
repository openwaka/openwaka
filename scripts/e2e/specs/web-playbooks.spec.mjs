// Playbook categories (apps/web/lib/skill-categories.ts) in the three places that show them: the header's Solutions
// menu (one column per category, the drawer on a phone), the playbook library at /playbooks, and the /skills gallery tabs.
import { test } from "../harness.mjs";

const CATEGORIES_ZH = ["找客户", "SEO 与 AI 搜索", "广告与社媒", "电商"];
const LIBRARY = [
  "influencer-outreach",
  "b2b-lead-finder",
  "demand-signal-finder",
  "keyword-niche-research",
  "competitor-site-intel",
  "ai-visibility-check",
  "ad-library-spy",
  "social-trend-radar",
  "voice-of-customer-miner",
  "account-tracker",
  "amazon-category-report",
];
const noHorizontalScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const visibleCards = (page) => page.locator("main li:visible a[href^='/zh/solutions/']").evaluateAll((links) => links.map((link) => link.getAttribute("href")));

test("web: the Solutions menu lists the audiences beside one column of playbooks per category and links the library", async (t) => {
  const page = await t.page(null, { locale: "zh", viewport: { width: 1440, height: 900 } });
  await page.goto("/zh");
  await page.getByRole("heading", { level: 1 }).waitFor({ timeout: 60_000 });
  const header = page.getByRole("banner");
  const solutions = header.getByRole("button", { name: "解决方案" });
  const menu = page.locator(`#${await solutions.getAttribute("aria-controls")}`);
  // A hover before the page is interactive opens nothing.
  await t.waitFor(async () => {
    await page.mouse.move(0, 0);
    await solutions.hover();
    return menu.isVisible();
  }, { timeout: 30_000, message: "the Solutions menu to open" });

  // Each group is a list named by its label: the audiences, then the four categories in order.
  t.assert.deepEqual(await menu.getByRole("list").evaluateAll((lists) => lists.map((list) => document.getElementById(list.getAttribute("aria-labelledby"))?.textContent)), ["适用团队", ...CATEGORIES_ZH]);
  t.assert.deepEqual(
    await menu.getByRole("list", { name: "适用团队" }).getByRole("link").evaluateAll((links) => links.map((link) => link.getAttribute("href"))),
    ["/zh/solutions/agencies", "/zh/solutions/ecommerce", "/zh/solutions/tech"],
  );
  const columns = await Promise.all(CATEGORIES_ZH.map((name) => menu.getByRole("list", { name, exact: true }).getByRole("link").evaluateAll((links) => links.map((link) => link.getAttribute("href")))));
  t.assert.deepEqual(columns.flat(), LIBRARY.map((slug) => `/zh/solutions/${slug}`));
  t.assert.ok(columns.every((column) => column.length >= 1 && column.length <= 4), "a column lists at most four playbooks");
  // The panel spans the content frame and stays inside the window.
  const box = await menu.locator("> div").boundingBox();
  t.assert.ok(box.x >= 0 && box.x + box.width <= 1440 && box.width > 1000, `the panel fits the frame: ${JSON.stringify(box)}`);
  await t.screenshot(page, "menu-desktop-zh", { caption: "桌面 · 中文：解决方案菜单展开。左边「适用团队」三个页面，右边四个分类各一栏，11 个实战方案都在里面，底部是「查看全部实战方案」", fullPage: false });

  // Keyboard: Enter opens, Tab moves into the panel, Escape closes and returns focus.
  await page.mouse.move(720, 850);
  await menu.waitFor({ state: "hidden" });
  await solutions.focus();
  await page.keyboard.press("Enter");
  await menu.waitFor();
  await page.keyboard.press("Tab");
  t.assert.ok(await menu.evaluate((el) => el.contains(document.activeElement)), "Tab moves into the open menu");
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  t.assert.ok(await solutions.evaluate((el) => el === document.activeElement), "Escape returns focus to the menu button");

  // The closing link opens the library.
  await solutions.click();
  await menu.getByRole("link", { name: /查看全部实战方案/ }).click();
  await page.waitForURL("**/zh/playbooks");
  await page.getByRole("heading", { level: 1, name: "实战方案库" }).waitFor({ timeout: 60_000 });

  // At the narrowest desktop width the panel still fits.
  await page.setViewportSize({ width: 1024, height: 800 });
  await header.getByRole("button", { name: "解决方案" }).click();
  const narrow = await page.locator("#nav-solutions > div").boundingBox();
  t.assert.ok(narrow.x >= 0 && narrow.x + narrow.width <= 1024, `the panel fits at 1024px: ${JSON.stringify(narrow)}`);
  t.assert.ok(await noHorizontalScroll(page), "no horizontal scroll at 1024px");
  await t.screenshot(page, "menu-desktop-1024-zh", { caption: "桌面最窄宽度 1024px：菜单仍在内容区内，标题自动换行", fullPage: false });
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

test("web: the playbook library lists every playbook, filters by category and is prerendered in each language", async (t) => {
  const page = await t.page(null, { locale: "zh", viewport: { width: 1440, height: 900 } });
  await page.goto("/zh/playbooks");
  await page.getByRole("heading", { level: 1, name: "实战方案库" }).waitFor({ timeout: 60_000 });
  t.assert.equal(await page.title(), "Setall 实战方案库 · 找客户、做调研、看销售");
  t.assert.equal(await page.evaluate(() => document.documentElement.lang), "zh-Hans");
  t.assert.equal(await page.locator('link[rel="canonical"]').getAttribute("href"), `${new URL(page.url()).origin}/zh/playbooks`);

  const tabs = page.getByRole("group", { name: "按分类筛选实战方案" }).getByRole("button");
  t.assert.deepEqual(await tabs.allTextContents(), ["全部11", "找客户3", "SEO 与 AI 搜索3", "广告与社媒4", "电商1"]);
  t.assert.deepEqual(await tabs.evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-pressed"))), ["true", "false", "false", "false", "false"]);
  t.assert.deepEqual(await visibleCards(page), LIBRARY.map((slug) => `/zh/solutions/${slug}`));
  await page.locator("main img").last().scrollIntoViewIfNeeded();
  await page.waitForFunction(() => [...document.querySelectorAll("main img")].every((img) => img.complete && img.naturalWidth > 0));
  await t.screenshot(page, "library-all-zh", { caption: "实战方案库 · 中文 · 全部：标题、一句话说明、分类标签（带数量）和三列封面卡片，每张卡片是封面、分类名、标题和一句话" });

  await tabs.filter({ hasText: "SEO 与 AI 搜索" }).click();
  t.assert.deepEqual(await visibleCards(page), ["keyword-niche-research", "competitor-site-intel", "ai-visibility-check"].map((slug) => `/zh/solutions/${slug}`));
  await page.getByText("了解品牌在搜索结果和 AI 回答中的表现").waitFor();
  await t.screenshot(page, "library-seo-zh", { caption: "实战方案库 · 选中「SEO 与 AI 搜索」：只剩这一类的 3 个方案，标签下面多一句这个分类的说明" });
  await tabs.filter({ hasText: "全部" }).click();
  t.assert.equal((await visibleCards(page)).length, 11);

  // A card opens its playbook.
  await page.getByRole("link", { name: /竞品广告库拆解/ }).first().click();
  await page.waitForURL("**/zh/solutions/ad-library-spy");

  // Phone: one column, the tabs scroll in their own row, the page never scrolls sideways.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/zh/playbooks");
  await page.getByRole("heading", { level: 1, name: "实战方案库" }).waitFor({ timeout: 60_000 });
  t.assert.ok(await noHorizontalScroll(page), "no horizontal scroll at 390px");
  await t.screenshot(page, "library-phone-zh", { caption: "实战方案库 · 手机 390px：卡片单列，分类标签在自己那一行里横向滑动", fullPage: false });

  // Every card is in the HTML of every language version (no JavaScript needed), and the sitemap and footer list the page.
  const origin = new URL(page.url()).origin;
  for (const [prefix, title] of [["", "Playbook library"], ["/zh", "实战方案库"], ["/pt-br", "Biblioteca de playbooks"]]) {
    const response = await page.request.get(`${origin}${prefix}/playbooks`);
    t.assert.equal(response.status(), 200, `${prefix}/playbooks`);
    const html = await response.text();
    t.assert.ok(html.includes(title), `${prefix}/playbooks has its title`);
    for (const slug of LIBRARY) t.assert.ok(html.includes(`href="${prefix}/solutions/${slug}"`), `${prefix}/playbooks links ${slug}`);
    t.assert.doesNotMatch(html, /<li hidden/, "no card is hidden before JavaScript runs");
  }
  const sitemap = await (await page.request.get(`${origin}/sitemap.xml`)).text();
  for (const path of ["/playbooks", "/zh/playbooks", "/pt-br/playbooks"]) t.assert.ok(sitemap.includes(`<loc>${origin}${path}</loc>`), `sitemap lists ${path}`);
  // An unpublished playbook has no page of its own: its address goes to the library and the sitemap leaves it out.
  const unpublished = await page.request.get(`${origin}/zh/solutions/cn-content-research`, { maxRedirects: 0 });
  t.assert.equal(unpublished.status(), 307);
  t.assert.equal(new URL(unpublished.headers().location, origin).pathname, "/zh/playbooks");
  t.assert.ok(!sitemap.includes("cn-content-research"), "the sitemap leaves out the unpublished playbook");
  t.assert.equal(await page.getByRole("contentinfo").getByRole("link", { name: "实战方案库" }).getAttribute("href"), "/zh/playbooks");
  t.assert.deepEqual(page.errors, []);
}, { timeout: 180_000 });

test("web: the phone drawer lists the audiences, then the playbooks by category, then the library link", async (t) => {
  const page = await t.page(null, { locale: "zh", viewport: { width: 390, height: 844 } });
  await page.goto("/zh");
  await page.getByRole("heading", { level: 1 }).waitFor({ timeout: 60_000 });
  await page.locator('header button[aria-haspopup="dialog"]').click();
  const drawer = page.getByRole("dialog");
  await drawer.getByRole("link", { name: "广告代理公司" }).waitFor({ timeout: 60_000 });
  const lines = (await drawer.innerText()).split("\n").map((line) => line.trim());
  const order = ["解决方案", "广告代理公司", "科技公司", ...CATEGORIES_ZH, "查看全部实战方案"].map((label) => lines.indexOf(label));
  t.assert.ok(order.every((at, index) => at >= 0 && (index === 0 || at > order[index - 1])), `drawer order: ${order.join(", ")}`);
  for (const slug of LIBRARY) t.assert.equal(await drawer.locator(`a[href="/zh/solutions/${slug}"]`).count(), 1, slug);
  await t.screenshot(page, "drawer-phone-zh", { caption: "手机抽屉 · 中文：「解决方案」下先是三个角色页面，再按分类列出实战方案", fullPage: false });
  await drawer.getByRole("link", { name: "查看全部实战方案" }).scrollIntoViewIfNeeded();
  await t.screenshot(page, "drawer-phone-zh-scrolled", { caption: "手机抽屉往下滑：四个分类的实战方案列完后是「查看全部实战方案」，再下面是首页锚点", fullPage: false });
  await drawer.getByRole("link", { name: "查看全部实战方案" }).click();
  await page.waitForURL("**/zh/playbooks");
  await drawer.waitFor({ state: "hidden" });
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

test("skills gallery: the category tabs are the same four playbook categories", async (t) => {
  const admin = await t.user("Category Admin");
  await t.team(admin, "Category Team");
  await t.api(admin, "/api/auth/update-user", { method: "POST", body: { locale: "zh" } });
  const page = await t.page(admin, { locale: "zh", viewport: { width: 1440, height: 900 } });
  await page.goto("/skills");
  await page.getByRole("heading", { name: "技能与实战场景" }).waitFor({ timeout: 60_000 });
  await page.getByRole("heading", { name: "达人发现与建联" }).waitFor();
  const tabs = page.getByRole("navigation", { name: "技能" }).getByRole("button");
  t.assert.deepEqual(await tabs.allTextContents(), ["全部14", "找客户3", "SEO 与 AI 搜索3", "广告与社媒7", "电商1"]);
  await t.screenshot(page, "skills-tabs-all-zh", { caption: "/skills · 中文：分类标签改成和官网一样的四类（找客户、SEO 与 AI 搜索、广告与社媒、电商）", fullPage: false });
  await tabs.filter({ hasText: "广告与社媒" }).click();
  await page.getByRole("heading", { name: "竞品广告库拆解" }).waitFor();
  await page.getByRole("heading", { name: "社媒热点雷达" }).waitFor();
  t.assert.equal(await page.getByRole("heading", { name: "达人发现与建联" }).count(), 0);
  await t.screenshot(page, "skills-tabs-ads-zh", { caption: "/skills · 选中「广告与社媒」：只剩竞品广告库拆解和社媒热点雷达", fullPage: false });
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });
