// The product page (/product, /zh/product, /pt-br/product) and the Solutions pages (/solutions/<page>), reached from the
// header's two menus and the footer, prerendered per language like `/`. /product shows Setall as a coworker the whole team
// shares, one section per question; the tasks it does live in Solutions, and the old /product/<task> addresses redirect
// there. WhatsApp is not live yet, so /product never names it.
import { test } from "../harness.mjs";

const SOLUTION_PAGES = ["agencies", "ecommerce", "tech"];
const PREFIX = { en: "", zh: "/zh", "pt-BR": "/pt-br" };
/** The `/product` sections, in page order. */
const SECTIONS = ["ask", "tools", "memory", "scheduled", "approvals", "team", "solutions"];
/** Each old task page and the Solutions page that took it over (next.config.ts). */
const MOVED = {
  reports: "/solutions/ecommerce",
  "competitor-ads": "/solutions/ad-library-spy",
  "lead-lists": "/solutions/b2b-lead-finder",
  influencers: "/solutions/influencer-outreach",
};
const noHorizontalScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const inView = (locator) => locator.evaluate((el) => {
  const box = el.getBoundingClientRect();
  return box.top < window.innerHeight && box.bottom > 0;
});

test("web: the header's Product and Solutions menus open on hover, click and keyboard and lead to the pages", async (t) => {
  const page = await t.page(null, { locale: "en", viewport: { width: 1280, height: 860 } });
  await page.goto("/");
  await page.getByRole("heading", { level: 1 }).waitFor({ timeout: 60_000 });
  const header = page.getByRole("banner");
  const product = header.getByRole("button", { name: "Product" });
  const solutions = header.getByRole("button", { name: "Solutions" });
  t.assert.equal(await product.getAttribute("aria-expanded"), "false");
  // The menus are in the HTML before they open, so crawlers follow their links.
  t.assert.equal(await page.locator('header a[href="/product#ask"]').count(), 1);
  await page.evaluate(() => document.fonts.ready);
  await t.screenshot(page, "header-en", { fullPage: false, caption: "The illustrated homepage, launch film entry point and navigation." });

  // Hover opens Product: the "Meet Setall" card, the product page's four sections and security.
  await product.hover();
  const productMenu = page.locator(`#${await product.getAttribute("aria-controls")}`);
  await productMenu.waitFor();
  t.assert.equal(await product.getAttribute("aria-expanded"), "true");
  t.assert.deepEqual(
    await productMenu.getByRole("link").evaluateAll((links) => links.map((link) => link.getAttribute("href"))),
    ["/product", "/product#ask", "/product#tools", "/product#memory", "/product#scheduled", "/security", "/docs", "/support"],
  );
  await t.screenshot(page, "menu-product", { caption: "顶栏 Product 菜单（悬停打开）：左边「Meet Setall」大卡片，右边产品页四个小节（如何交代任务、能用的工具、记忆和技能、自动任务）和安全", locator: productMenu });
  // A click right after the hover keeps it open instead of toggling it shut.
  await product.click();
  t.assert.equal(await product.getAttribute("aria-expanded"), "true", "a click after a hover keeps the menu open");
  // Moving to Solutions closes Product and opens Solutions, which lists the task playbooks that left /product.
  await solutions.hover();
  const solutionsMenu = page.locator(`#${await solutions.getAttribute("aria-controls")}`);
  await solutionsMenu.waitFor();
  await productMenu.waitFor({ state: "hidden" });
  for (const href of ["/solutions/ad-library-spy", "/solutions/b2b-lead-finder", "/solutions/influencer-outreach", "/solutions/ecommerce"]) {
    t.assert.equal(await solutionsMenu.locator(`a[href="${href}"]`).count(), 1, `Solutions menu links ${href}`);
  }
  await t.screenshot(page, "menu-solutions", { caption: "顶栏 Solutions 菜单：左边三个角色页面，右边按分类列出实战方案（含原来产品菜单里的竞品广告、客户名单、达人）", locator: solutionsMenu });

  // Keyboard: Enter opens, Escape closes and returns focus to the button.
  await page.mouse.move(640, 700);
  await solutionsMenu.waitFor({ state: "hidden" });
  await solutions.focus();
  await page.keyboard.press("Enter");
  await solutionsMenu.waitFor();
  await page.keyboard.press("Tab");
  t.assert.ok(await solutionsMenu.evaluate((menu) => menu.contains(document.activeElement)), "Tab moves into the open menu");
  await page.keyboard.press("Escape");
  await solutionsMenu.waitFor({ state: "hidden" });
  t.assert.ok(await solutions.evaluate((el) => el === document.activeElement), "Escape returns focus to the menu button");

  // A section link opens the product page at that section; the "Meet Setall" card marks the page as current.
  await product.click();
  await productMenu.getByRole("link", { name: /^Asking Setall/ }).click();
  await page.waitForURL("**/product#ask");
  await page.getByRole("heading", { level: 1, name: "One AI coworker for the whole team." }).waitFor({ timeout: 60_000 });
  // On client navigation Next can stream the metadata after the page heading.
  await t.waitFor(async () => (await page.title()) === "How Setall works with your team", { message: "product page title" });
  await t.waitFor(() => inView(page.locator("#ask")), { message: "the menu link lands on the #ask section" });
  t.assert.equal(await page.locator('header a[href="/product"]').getAttribute("aria-current"), "page");
  t.assert.equal(await header.getByRole("button", { name: "Product" }).getAttribute("aria-expanded"), "false", "the menu closes on navigation");
  // From the product page, another section link scrolls to that section.
  await header.getByRole("button", { name: "Product" }).click();
  await page.locator("#nav-product").getByRole("link", { name: /^Automations/ }).click();
  await page.waitForURL("**/product#scheduled");
  await t.waitFor(() => inView(page.locator("#scheduled")), { message: "the menu link scrolls to the #scheduled section" });
  // Outside a click closes an open menu.
  await header.getByRole("button", { name: "Solutions" }).click();
  await page.mouse.click(640, 700);
  await page.locator(`#${await header.getByRole("button", { name: "Solutions" }).getAttribute("aria-controls")}`).waitFor({ state: "hidden" });
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

test("web: the product page shows Setall as a team coworker in every language, with FAQ data and no WhatsApp", async (t) => {
  const pages = [
    ["en", "/product", "One AI coworker for the whole team.", "How Setall works with your team", /AI employee/, "en"],
    ["zh", "/zh/product", "Setall，团队里的 AI 同事。", "Setall 产品介绍 · 团队的 AI 同事", /AI 员工/, "zh-Hans"],
    ["pt-BR", "/pt-br/product", "Uma colega de IA para a equipe toda.", "Como a Setall trabalha com sua equipe", /funcionária de IA/, "pt-BR"],
  ];
  for (const [locale, path, h1, title, employee, lang] of pages) {
    const page = await t.page(null, { locale, viewport: { width: 1440, height: 900 } });
    await page.goto(path);
    await page.getByRole("heading", { level: 1, name: h1 }).waitFor({ timeout: 60_000 });
    t.assert.equal(await page.title(), title, `${path} title`);
    t.assert.equal(await page.evaluate(() => document.documentElement.lang), lang);
    // The team profile, then one section per question, then the FAQ.
    await page.locator("#team figure dl").waitFor();
    t.assert.equal(await page.locator("main dl dt").count(), 4, `${path} job card rows`);
    for (const id of [...SECTIONS, "faq"]) t.assert.equal(await page.locator(`main section#${id}`).count(), 1, `${path} #${id}`);
    t.assert.deepEqual(
      await page.locator("main section[id]").evaluateAll((sections) => sections.map((section) => section.id)),
      [...SECTIONS, "faq"],
      `${path} section order`,
    );
    // The same six questions as FAQPage data; the first catches the "AI employee" search term.
    const data = (await page.locator('script[type="application/ld+json"]').allTextContents()).map((text) => JSON.parse(text)).find((item) => item["@type"] === "FAQPage");
    t.assert.ok(data, `${path} FAQPage data`);
    t.assert.equal(data.mainEntity.length, 6);
    t.assert.match(data.mainEntity[0].name, employee, `${path} first question`);
    t.assert.equal(await page.locator("#faq details").count(), 6);
    // WhatsApp is not live yet: the page names web chat, Slack and Telegram only.
    const text = await page.evaluate(() => document.body.innerText);
    t.assert.doesNotMatch(text, /WhatsApp/, `${path} names WhatsApp`);
    t.assert.match(await page.locator("main dl").innerText(), /Slack[\s\S]*Telegram/, `${path} job card names the chat apps`);
    await t.screenshot(page, `product-${locale}`, { caption: `产品页 · ${locale} · 桌面整页：岗位卡、如何交代任务、能用的工具、记忆和技能、自动任务、先问你、团队共用和个人私有、交给解决方案、常见问题` });

    // Phone: the job card sits under the title, and the page never scrolls sideways.
    await page.setViewportSize({ width: 390, height: 844 });
    t.assert.ok(await noHorizontalScroll(page), `${path} no horizontal scroll at 390px`);
    if (locale !== "pt-BR") await t.screenshot(page, `product-${locale}-phone`, { caption: `产品页 · ${locale} · 手机 390px：岗位卡在标题下面，页面不横向滚动` });
    t.assert.deepEqual(page.errors, []);
  }
}, { timeout: 240_000 });

test("web: the old task pages under /product redirect permanently to Solutions in every language", async (t) => {
  const page = await t.page(null, { locale: "en" });
  await page.goto("/product");
  await page.getByRole("heading", { level: 1 }).waitFor({ timeout: 60_000 });
  for (const prefix of Object.values(PREFIX)) {
    for (const [task, target] of Object.entries(MOVED)) {
      const response = await page.request.get(new URL(`${prefix}/product/${task}`, page.url()).href, { maxRedirects: 0 });
      t.assert.equal(response.status(), 308, `${prefix}/product/${task}`);
      t.assert.equal(new URL(response.headers().location, page.url()).pathname, `${prefix}${target}`, `${prefix}/product/${task} goes to ${prefix}${target}`);
    }
  }
  // The small-business page gave way to the software and tech page; its address goes to the lead-list playbook.
  for (const prefix of Object.values(PREFIX)) {
    const response = await page.request.get(new URL(`${prefix}/solutions/small-business`, page.url()).href, { maxRedirects: 0 });
    t.assert.equal(response.status(), 308, `${prefix}/solutions/small-business`);
    t.assert.equal(new URL(response.headers().location, page.url()).pathname, `${prefix}/solutions/b2b-lead-finder`);
  }
  // Following the redirect lands on the playbook in the same language.
  await page.goto("/zh/product/competitor-ads");
  await page.waitForURL("**/zh/solutions/ad-library-spy");
  await page.getByRole("heading", { level: 1 }).waitFor({ timeout: 60_000 });
  t.assert.equal(await page.evaluate(() => document.documentElement.lang), "zh-Hans");
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

test("web: an audience page links its tasks to the playbooks, and the e-commerce page does not link to itself", async (t) => {
  const page = await t.page(null, { locale: "en" });
  await page.goto("/solutions/ecommerce");
  await page.getByRole("heading", { level: 1, name: "One morning brief instead of four dashboards." }).waitFor({ timeout: 60_000 });
  const jobs = page.locator("#jobs > div > ul");
  t.assert.equal(await jobs.getByRole("listitem").count(), 4);
  // The morning brief is this very page, so its card is plain text.
  const brief = jobs.getByRole("listitem").first();
  t.assert.match(await brief.innerText(), /Morning store brief/);
  t.assert.equal(await brief.getByRole("link").count(), 0, "the brief card is not a link");
  t.assert.deepEqual(
    await jobs.getByRole("link").evaluateAll((links) => links.map((link) => link.getAttribute("href"))),
    ["/solutions/ad-library-spy", "/solutions/voice-of-customer-miner", "/solutions/influencer-outreach"],
  );
  // The jobs section Slack sample: the spreadsheet opens in place, with the rows the reply talks about.
  const hero = page.getByRole("figure");
  t.assert.equal(await hero.getByRole("table").isVisible(), false, "the sheet starts closed");
  await hero.getByText("morning-brief.xlsx").click();
  await hero.getByRole("columnheader", { name: "Days left" }).waitFor({ timeout: 10_000 });
  t.assert.equal(await hero.getByRole("row").count(), 6, "header and five products");
  await t.screenshot(page, "ecommerce-hero-sheet-en", { caption: "电商方案页 · 英文：右侧 Slack 示意，点开表格后显示前 5 个商品，库存不足两周的标黄", locator: hero });
  await t.screenshot(page, "ecommerce-jobs-en", { caption: "电商方案页 · 英文：四张任务卡，店铺早报就在本页（不是链接），其余三张链到对应的实战方案", locator: jobs });
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

test("web: a solution page in Portuguese links its tasks to the playbooks and fits a phone", async (t) => {
  const page = await t.page(null, { locale: "pt-BR" });
  await page.goto("/pt-br/solutions/tech");
  await page.getByRole("heading", { level: 1, name: "O que entrou no ar, o que mudou e o que os clientes disseram. Toda segunda." }).waitFor({ timeout: 60_000 });
  t.assert.equal(await page.evaluate(() => document.documentElement.lang), "pt-BR");
  t.assert.match(await page.getByRole("figure").innerText(), /resumo-de-produto\.xlsx/);
  t.assert.deepEqual(
    await page.locator("#jobs").getByRole("link").evaluateAll((links) => links.map((link) => link.getAttribute("href"))),
    ["/pt-br/solutions/voice-of-customer-miner", "/pt-br/solutions/demand-signal-finder", "/pt-br/solutions/ai-visibility-check"],
  );
  await t.screenshot(page, "tech-pt", { caption: "科技公司方案页 · 巴西葡语 · 桌面整页：Slack 示意（表格收起）、四个任务（产品周报在本页，其余链到实战方案）、三个理由、常见问题" });

  // At 1024px the Portuguese menus and links fit the header on one row.
  await page.setViewportSize({ width: 1024, height: 800 });
  t.assert.ok(await page.getByRole("banner").evaluate((el) => el.getBoundingClientRect().height <= 64), "the header stays one row");
  // Phone: the drawer groups the pages under Produto and Soluções.
  await page.setViewportSize({ width: 390, height: 844 });
  t.assert.ok(await noHorizontalScroll(page), "no horizontal scroll at 390px");
  await t.screenshot(page, "tech-pt-phone", { caption: "科技公司方案页 · 巴西葡语 · 手机 390px" });
  await page.locator('header button[aria-haspopup="dialog"]').click();
  const drawer = page.getByRole("dialog");
  await drawer.getByRole("link", { name: "Como pedir" }).waitFor({ timeout: 60_000 });
  t.assert.equal(await drawer.getByRole("link", { name: "Como pedir" }).getAttribute("href"), "/pt-br/product#ask");
  t.assert.equal(await drawer.getByRole("link", { name: "Conheça a Setall" }).getAttribute("href"), "/pt-br/product");
  t.assert.equal(await drawer.getByRole("link", { name: "Equipes de software e tecnologia" }).getAttribute("aria-current"), "page");
  await t.screenshot(page, "drawer-pt", { caption: "手机抽屉菜单 · 巴西葡语：Produto 下是「Conheça a Setall」和产品页各小节，Soluções 下是角色页和实战方案，当前页高亮", locator: drawer });
  await drawer.getByRole("link", { name: "Como pedir" }).click();
  await page.waitForURL("**/pt-br/product#ask");
  await page.getByRole("heading", { level: 1, name: "Uma colega de IA para a equipe toda." }).waitFor({ timeout: 60_000 });
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

test("web: the agencies and tech pages open with their own Slack sample in Chinese, and every drawing loads", async (t) => {
  const page = await t.page(null, { locale: "zh" });
  // The lines of the title as they are drawn. Its words are in spans of their own (keep-words.tsx), so read every text node.
  const titleLines = () => page.getByRole("heading", { level: 1 }).evaluate((el) => {
    const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const lines = [];
    let top = null;
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      for (let i = 0; i < node.data.length; i += 1) {
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const box = range.getClientRects()[0];
        if (!box) continue;
        if (top === null || Math.abs(box.top - top) > 5) lines.push("");
        top = box.top;
        lines[lines.length - 1] += node.data[i];
      }
    }
    return lines;
  });
  for (const [slug, lines, file, firstTask, caption] of [
    ["agencies", ["周一的客户周报，", "已经做好了。"], "aurora-客户周报.xlsx", "客户周报", "广告代理公司页 · 中文 · 桌面整页：Slack 示意里是某个客户上周的广告数据（表格已展开），四个任务，三个理由，常见问题"],
    ["tech", ["上周上线了什么，", "周一就能看到。"], "产品周报.xlsx", "产品周报和更新说明", "科技公司页 · 中文 · 桌面整页：Slack 示意里是上周上线的改动（表格已展开），四个任务，三个理由，常见问题"],
  ]) {
    await page.goto(`/zh/solutions/${slug}`);
    await page.getByRole("heading", { level: 1, name: lines.join("") }).waitFor({ timeout: 60_000 });
    // A Chinese title breaks after its comma, never inside a word, on a desktop and on a phone.
    t.assert.deepEqual(await titleLines(), lines, `${slug}: title lines on a desktop`);
    await page.setViewportSize({ width: 390, height: 844 });
    t.assert.deepEqual(await titleLines(), lines, `${slug}: title lines on a phone`);
    t.assert.ok(await noHorizontalScroll(page), `${slug}: no horizontal scroll at 390px`);
    await page.setViewportSize({ width: 1280, height: 720 });
    const hero = page.getByRole("figure");
    await hero.getByText(file).click();
    await hero.getByRole("table").waitFor({ timeout: 10_000 });
    t.assert.equal(await hero.getByRole("row").count(), 6, `${slug}: header and five rows`);
    // The first task is the page's own, so its card is plain text.
    const first = page.locator("#jobs > div > ul").getByRole("listitem").first();
    t.assert.match(await first.innerText(), new RegExp(firstTask));
    t.assert.equal(await first.getByRole("link").count(), 0, `${slug}: the first card is not a link`);
    // The tech page has no drawing of its own yet and shows the product one; a missing file would leave an empty box.
    const drawing = page.locator("main img.spot-art").first();
    t.assert.equal(new URL(await drawing.evaluate((img) => img.currentSrc), page.url()).pathname, slug === "tech" ? "/editorial/product.webp" : `/editorial/${slug}.webp`);
    t.assert.ok(await drawing.evaluate((img) => img.complete && img.naturalWidth > 0), `${slug}: the drawing loads`);
    await t.screenshot(page, `${slug}-zh`, { caption });
  }
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

test("web: the product page and every Solutions page are prerendered in each language with their own canonical and FAQ data", async (t) => {
  const page = await t.page(null, { locale: "en" });
  const origin = new URL(t.base).origin;
  await page.goto("/product");
  await page.getByRole("heading", { level: 1 }).waitFor({ timeout: 60_000 });
  const paths = ["/product", ...SOLUTION_PAGES.map((p) => `/solutions/${p}`)];
  for (const [locale, prefix] of Object.entries(PREFIX)) {
    for (const path of paths) {
      const url = `${prefix}${path}`;
      const response = await page.request.get(new URL(url, page.url()).href);
      t.assert.equal(response.status(), 200, url);
      const html = await response.text();
      t.assert.match(html, /<h1[ >]/, `${url} has a title`);
      t.assert.ok(html.includes(`<link rel="canonical" href="${origin}${url}"`), `${url} canonical`);
      t.assert.match(html, /hrefLang="x-default"/, `${url} alternates`);
      t.assert.match(html, /"@type":"FAQPage"/, `${url} FAQ data`);
      t.assert.ok(html.includes(`lang="${locale === "zh" ? "zh-Hans" : locale}"`), `${url} lang`);
    }
  }
  const missing = await page.request.get(new URL("/product/not-a-page", page.url()).href);
  t.assert.equal(missing.status(), 404, "an unknown product page is a 404");
  const sitemap = await (await page.request.get(new URL("/sitemap.xml", page.url()).href)).text();
  for (const path of ["/product", "/zh/product", "/pt-br/product", "/pt-br/solutions/ecommerce", "/solutions/ad-library-spy"]) {
    t.assert.ok(sitemap.includes(`<loc>${origin}${path}</loc>`), `sitemap lists ${path}`);
  }
  t.assert.ok(!sitemap.includes(`${origin}/product/`) && !sitemap.includes("/product/"), "the sitemap lists no product subpages");
  t.assert.deepEqual(page.errors, []);
}, { timeout: 240_000 });

test("web: the Security page opens from the Product menu and the footer in each language and fits a phone", async (t) => {
  const page = await t.page(null, { locale: "en", viewport: { width: 1280, height: 860 } });
  await page.goto("/product");
  await page.getByRole("heading", { level: 1 }).waitFor({ timeout: 60_000 });
  t.assert.equal(await page.getByRole("contentinfo").getByRole("link", { name: "Security & trust" }).getAttribute("href"), "/security", "the footer links the page");
  await page.getByRole("banner").getByRole("button", { name: "Product" }).click();
  await page.getByRole("banner").getByRole("link", { name: /Security & trust/ }).click();
  await page.waitForURL(/\/security$/);
  await page.getByRole("heading", { level: 1, name: "Security & trust" }).waitFor();
  // Five sections, each in the table of contents; the Privacy Policy is one click away.
  t.assert.deepEqual(
    await page.locator("article > section").evaluateAll((sections) => sections.map((section) => section.id)),
    ["private-and-team", "connected-accounts", "approvals", "who-can-use-waka", "your-data"],
  );
  t.assert.equal(await page.getByRole("navigation", { name: "Related pages" }).getByRole("link", { name: /Privacy Policy/ }).getAttribute("href"), "/privacy");
  await t.screenshot(page, "security-en", { caption: "安全页 · 英文：私人与团队空间、连接的账号、审批、谁能用、你的数据" });
  for (const [path, title, link] of [["/zh/security", "安全与信任", "安全与信任"], ["/pt-br/security", "Segurança e confiança", "Segurança e confiança"]]) {
    await page.goto(path);
    await page.getByRole("heading", { level: 1, name: title }).waitFor();
    t.assert.equal(await page.getByRole("contentinfo").getByRole("link", { name: link, exact: true }).getAttribute("href"), path, `${path} footer link`);
  }
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto("/zh/security");
  await page.getByRole("heading", { level: 1, name: "安全与信任" }).waitFor();
  t.assert.ok(await noHorizontalScroll(page), "no horizontal scroll at 375px");
  await t.screenshot(page, "security-zh-mobile", { caption: "安全页 · 中文 · 手机 375px" });
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

test("web: Team prices, credits and entry labels change together on desktop and mobile", async (t) => {
  const page = await t.page(null);
  await page.goto("/pricing");
  const team = page.locator(".team-plan");
  const trigger = team.locator("button[aria-expanded]");
  await trigger.waitFor({ timeout: 60_000 });
  t.assert.equal(await trigger.getAttribute("aria-expanded"), "false");
  t.assert.match(await trigger.innerText(), /40,000/);
  // The free plan states this deployment's starter offer (the e2e stack's default price: US$0.0025 a credit).
  const free = page.locator(".plan-grid article").first();
  t.assert.match(await free.innerText(), /Up to 10,000 free credits worth \$25/);
  t.assert.match(await free.innerText(), /1,000 credits to start, 4,000 more when you add Setall to Slack, 1,000 more when you link a chat app, and 4,000 more when two members verify their emails or you start Team\./);
  await free.scrollIntoViewIfNeeded();
  await t.screenshot(page, "free-plan", { fullPage: false, caption: "The free plan's starter figures come from the deployment's starter settings and credit price." });
  await page.setViewportSize({ width: 1280, height: 720 });
  await trigger.evaluate(el => el.scrollIntoView({ block: "end" }));
  await trigger.press("ArrowDown");
  const group = team.getByRole("radiogroup");
  await group.waitFor();
  const bounds = await group.boundingBox();
  t.assert.ok(bounds.y + bounds.height <= 720, "all tiers fit even when the trigger starts at the viewport edge");
  await t.screenshot(page, "tiers-expanded", { fullPage: false, caption: "All five tiers remain visible on a 720px-tall screen." });
  await page.keyboard.press("End");
  t.assert.match(await team.getByRole("link").innerText(), /\$500/);
  await page.keyboard.press("Escape");
  await group.waitFor({ state: "hidden" });
  t.assert.ok(await trigger.evaluate(el => document.activeElement === el));
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 960 });
    await trigger.click();
    await group.waitFor();
    await t.screenshot(page, `pricing-${width}`, { caption: "Monthly Team allowance menu showing Setall's five tiers.", locator: team });
    await team.getByRole("heading").click();
    await group.waitFor({ state: "hidden" });
    for (const [i, price] of [25, 50, 100, 250, 500].entries()) {
      await trigger.click();
      await group.getByRole("radio").nth(i).click();
      t.assert.equal(await trigger.getAttribute("aria-expanded"), "false");
      t.assert.ok((await trigger.innerText()).includes((price * 800).toLocaleString("en-US")));
      t.assert.ok((await team.locator(".plan-price").innerText()).includes(`$${price}`));
      t.assert.ok((await team.getByRole("link").innerText()).includes(`$${price}/mo`));
      const tier = ["20k", "40k", "80k", "200k", "400k"][i];
      t.assert.equal(await team.getByRole("link").getAttribute("href"), `/login?next=%2Fbilling%3Ftier%3D${tier}`);
    }
  }
  // The public price list is in US dollars even when Billing offers a local quote in reais.
  await page.goto("/pt-br/pricing");
  await trigger.waitFor({ timeout: 60_000 });
  t.assert.match(await team.locator(".plan-price").innerText(), /US\$\s*50/);
  t.assert.match(await trigger.innerText(), /40\.000 créditos/);
  await trigger.click();
  await group.getByRole("radio").last().click();
  t.assert.match(await team.getByRole("link").innerText(), /US\$\s*500\/mês/);
  t.assert.match(await page.locator("#top-ups table").innerText(), /US\$\s*25/);
  await t.screenshot(page, "pricing-pt", { caption: "Brazilian Portuguese prices distinguish the USD list from a local quote.", locator: team });
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

test("web: connector search and category filters compose, and sign-in preserves the request", async (t) => {
  const page = await t.page(null, { viewport: { width: 390, height: 844 } });
  await page.goto("/integrations");
  const directory = page.locator("#directory");
  const search = directory.getByRole("searchbox");
  await search.waitFor({ timeout: 60_000 });
  t.assert.equal(await directory.getByRole("listitem").count(), 28);
  await search.fill("gitH");
  await directory.getByRole("button", { name: "Analytics" }).click();
  t.assert.equal(await directory.getByRole("listitem").count(), 0);
  await directory.getByRole("button", { name: "Engineering" }).click();
  const link = directory.getByRole("link", { name: /GitHub/ });
  const next = new URL(await link.getAttribute("href"), t.base).searchParams.get("next");
  t.assert.match(new URL(next, t.base).searchParams.get("prompt"), /GitHub/);
  t.assert.deepEqual(page.errors, []);
}, { timeout: 90_000 });


test("web: browse a team example, inspect its handoff and find a support article", async (t) => {
  const page = await t.page(null, { viewport: { width: 1280, height: 860 } });
  await page.goto("/");
  const teams = page.locator('section[aria-labelledby="teams"]');
  const ecommerce = teams.getByRole("group").getByRole("button", { name: /commerce/i });
  await ecommerce.click();
  t.assert.equal(await ecommerce.getAttribute("aria-pressed"), "true");
  const sample = teams.locator("figure:visible");
  await sample.locator("summary").click();
  t.assert.equal(await sample.getByRole("row").count(), 6);
  const next = new URL(await teams.locator('a[href^="/login"]:visible').getAttribute("href"), page.url()).searchParams.get("next");
  // The button carries a task that runs with nothing connected, not the sample's question about the store's own numbers.
  t.assert.match(decodeURIComponent(next), /^\/chat\?prompt=Go through the reviews of a product I sell/);
  await t.screenshot(page, "team-example", { locator: teams, caption: "The selected team's spreadsheet opens inline and the task can continue in chat." });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/support");
  const search = page.getByRole("searchbox");
  await search.fill("billing");
  const article = page.locator('main a[href="/docs/credits-and-billing"]').first();
  await article.waitFor();
  await t.screenshot(page, "support-search", { fullPage: false, caption: "On a phone, matching support sections expand to show the articles." });
  await search.fill("zzzz-no-such-article");
  await page.getByRole("status").filter({ hasText: /.+/ }).first().waitFor();
  t.assert.equal(await article.isVisible(), false);
  await search.fill("billing");
  await article.click();
  await page.waitForURL("**/docs/credits-and-billing");
  await page.getByRole("heading", { level: 1, name: "Credits and billing" }).waitFor();
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });
