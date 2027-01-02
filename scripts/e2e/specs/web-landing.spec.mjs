// Check the lean initial bundles: the mobile drawer opens and closes after loading on demand, and the root 404 follows the locale without the workbench dictionary.
// Mount toasts only on auth and workbench routes. The landing page omits them.
import { test } from "../harness.mjs";

const NOTIFICATIONS = "section[aria-label^='Notifications']";

test("web: landing mobile menu loads on demand and still opens, closes and switches language", async (t) => {
  const page = await t.page(null, { locale: "zh", viewport: { width: 390, height: 844 } });
  await page.goto("/zh");
  await page.getByRole("heading", { level: 1 }).waitFor({ timeout: 60_000 });

  // Opening the menu makes the rest of the page inert via Base UI. Locate the button by selector.
  const button = page.locator('header button[aria-haspopup="dialog"]');
  await button.click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor({ timeout: 60_000 });
  t.assert.equal(await button.getAttribute("aria-expanded"), "true");
  await dialog.getByRole("button", { name: "关闭" }).waitFor();
  await t.screenshot(page, "mobile-menu");

  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  t.assert.ok(await button.evaluate((el) => document.activeElement === el), "focus returns to the menu button");

  await button.click();
  // The drawer lists the Product, Solutions and Resources menus under their headings: Product has the product page and its
  // sections, Solutions the audiences and playbooks, Resources the homepage sections.
  t.assert.equal(await dialog.getByRole("link", { name: "认识 Setall", exact: true }).getAttribute("href"), "/zh/product");
  t.assert.equal(await dialog.getByRole("link", { name: "如何交代任务", exact: true }).getAttribute("href"), "/zh/product#ask");
  t.assert.equal(await dialog.getByRole("link", { name: "竞品广告库拆解", exact: true }).getAttribute("href"), "/zh/solutions/ad-library-spy");
  t.assert.equal(await dialog.getByRole("link", { name: "广告代理公司", exact: true }).getAttribute("href"), "/zh/solutions/agencies");
  await dialog.getByRole("link", { name: "常见问题" }).click();
  await dialog.waitFor({ state: "hidden" });
  t.assert.ok(page.url().endsWith("#faq"), page.url());

  await button.click();
  const language = dialog.getByRole("combobox", { name: "语言" });
  await language.click();
  await page.getByRole("option", { name: "简体中文", selected: true }).waitFor();
  await t.screenshot(page, "mobile-language-menu", { caption: "The mobile language list opens inside the navigation drawer and marks the current language.", locator: dialog });
  await page.keyboard.press("Escape");
  await page.getByRole("listbox").waitFor({ state: "hidden" });
  t.assert.ok(await language.evaluate(el => el === document.activeElement), "Escape returns focus to the language control inside the open drawer");
  await language.click();
  await page.getByRole("option", { name: "English" }).click();
  await page.waitForFunction(() => document.documentElement.lang === "en", null, { timeout: 60_000 });
  t.assert.equal(new URL(page.url()).pathname, "/", "English is the unprefixed address");
  t.assert.equal(await page.locator(NOTIFICATIONS).count(), 0, "landing mounts no toaster");
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

// Homepage (redesign): illustrated panorama, the app demo that replays chat by chat in each app's skin, integrations, the rotating headline,
// collaboration, why Setall, the comparison, setup, safety, chat apps, FAQ and the closing CTA, in zh and en.
test("web: the homepage plays the workspace demo, switches comparisons and shows the FAQ in zh and en", async (t) => {
  const page = await t.page(null, { locale: "zh" });
  await page.goto("/zh");
  // The slogan stays in English on every language's page; the line under it is said in the page's language.
  await page.getByRole("heading", { level: 1, name: "Just @Setall. All set.", exact: true }).waitFor({ timeout: 60_000 });
  await page.getByText("介绍一下，团队新同事 Setall。", { exact: true }).waitFor();
  t.assert.equal(await page.getByRole("link", { name: "免费使用" }).first().getAttribute("href"), "/login");
  const hero = page.locator('section[aria-labelledby="landing-hero"]');
  const repository = hero.getByRole("link", { name: "Viktor 的开源替代方案 GitHub", exact: true });
  t.assert.equal(await repository.getAttribute("href"), "https://github.com/setall-ai/setall");
  t.assert.equal(await repository.locator('img[src="/brands/integrations/github.svg"]').count(), 1);
  t.assert.equal(await repository.locator('svg[aria-hidden="true"]').count(), 1);
  t.assert.equal(await repository.getByText("GitHub", { exact: true }).count(), 1);
  const channels = hero.locator("p > span").filter({ has: page.locator("svg") });
  t.assert.equal(await channels.locator('svg[aria-hidden="true"]').count(), 4);
  t.assert.deepEqual(await channels.locator("[data-hero-channel]").allTextContents(), ["Slack", "Microsoft Teams", "WhatsApp", "Telegram"]);
  for (const badge of await channels.locator("[data-hero-channel]").all()) {
    t.assert.equal(await badge.evaluate((el) => getComputedStyle(el).opacity), "1");
    t.assert.equal(await badge.evaluate((el) => getComputedStyle(el).animationName), "none");
  }
  t.assert.equal(await channels.locator(".sr-only").textContent(), "Slack、Microsoft Teams、WhatsApp、Telegram");
  const panorama = hero.locator(".panorama");
  const heroTitle = page.getByRole("heading", { level: 1 });
  const heroViewport = page.viewportSize();
  for (const width of [1440, 390, 768]) {
    await page.setViewportSize({ width, height: 900 });
    const art = await panorama.boundingBox();
    const title = await heroTitle.boundingBox();
    t.assert.ok(art.y + art.height <= title.y, `at ${width}px the panorama is above the title`);
    t.assert.equal(art.width, width);
    t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `no horizontal scroll at ${width}px`);
  }
  await page.setViewportSize(heroViewport);
  await t.screenshot(page, "landing-zh-hero", { caption: "The meeting panorama, message, launch film and entry button.", locator: hero });
  const video = hero.locator("video");
  t.assert.equal(await video.getAttribute("src"), null);
  await hero.getByRole("button").click();
  await hero.getByRole("dialog").waitFor();
  t.assert.equal(await video.getAttribute("src"), "/editorial/launch.mp4");
  await page.keyboard.press("Escape");
  await hero.getByRole("dialog").waitFor({ state: "hidden" });

  t.assert.equal(await page.getByText("即将支持").count(), 0, "no chat app is marked as coming soon");
  const surfaces = page.locator("#channels").getByRole("listitem");
  t.assert.deepEqual(await surfaces.getByRole("heading", { level: 3 }).allTextContents(), ["Slack", "Microsoft Teams", "WhatsApp", "Telegram"]);
  // Each card opens the demo on its app's tab.
  t.assert.deepEqual(await surfaces.evaluateAll((items) => items.map((item) => item.querySelector("a").getAttribute("href"))), ["#demo-slack", "#demo-teams", "#demo-whatsapp", "#demo-telegram"]);
  t.assert.equal(await surfaces.locator("svg").count(), 4, "each surface shows its mark");
  // Every card fits its cell at phone and tablet widths (the page's overflow-x-hidden would hide a spill).
  const viewport = page.viewportSize();
  for (const width of [390, 768]) {
    await page.setViewportSize({ width, height: 900 });
    const spills = await surfaces.evaluateAll((items) => items.filter((item) => item.scrollWidth > item.clientWidth).length);
    t.assert.equal(spills, 0, `the surface cards fit at ${width}px`);
  }
  await page.setViewportSize(viewport);
  await t.screenshot(page, "landing-zh", { caption: "首页 · 中文 · 桌面：首屏、工作台示意、集成、轮换大标题、群里协作、像同事的三点、对比、上手、安全、聊天应用、常见问题、结尾" });

  // The app demo: one window with a tab per app, Slack first. It replays once on screen: Mia's @mention starts a thread,
  // Setall replies in it and Leo follows up there without a mention. The height never changes, across scenes and apps.
  const demo = page.locator("#what");
  await demo.scrollIntoViewIfNeeded();
  const tabs = demo.getByRole("tablist", { name: "选择聊天应用查看演示" });
  t.assert.deepEqual(await tabs.getByRole("tab").allTextContents(), ["Slack", "Microsoft Teams", "WhatsApp", "Telegram"]);
  t.assert.equal(await tabs.getByRole("tab", { name: "Slack" }).getAttribute("aria-selected"), "true");
  const figure = demo.getByRole("figure");
  await figure.waitFor();
  const height = await figure.evaluate((el) => el.getBoundingClientRect().height);
  const played = (panel, text) => page.waitForFunction(([panel, text]) => [...document.querySelectorAll(`#demo-panel-${panel} ol:not([aria-hidden]) li`)].some((li) => li.textContent.includes(text) && !li.classList.contains("invisible")), [panel, text], { timeout: 20_000 });
  await played("slack", "哪条投得最久");
  await t.screenshot(page, "landing-zh-demo-slack", { caption: "示意 · Slack：Mia @Setall 开出线程，Setall 在线程里回复表格，Leo 不用 @ 直接追问", locator: figure });
  // Picking another channel: the email waits for Slack's Approve and Deny buttons.
  await demo.getByRole("button", { name: /店铺运营/ }).click();
  t.assert.equal(await demo.getByRole("button", { name: /店铺运营/ }).getAttribute("aria-pressed"), "true");
  await played("slack", "邮件已发出");
  // Once the result arrives, the approval card is the answered card, as Eve updates it in Slack.
  t.assert.ok(await demo.locator("#demo-panel-slack ol:not([aria-hidden])").getByText("已批准（@Mia）").isVisible(), "the card shows who answered");
  t.assert.equal(await figure.evaluate((el) => el.getBoundingClientRect().height), height, "the demo keeps one height");
  // Seven channels, two for each audience and one they share. An agency's: one spreadsheet for three clients, and a
  // teammate's follow-up in the thread.
  const sidebar = demo.locator("#demo-panel-slack button[aria-pressed]:visible");
  t.assert.deepEqual(await sidebar.allTextContents(), ["市场", "店铺运营", "产品", "客户周报", "用户反馈", "达人", "更新说明"]);
  await demo.getByRole("button", { name: /客户周报/ }).click();
  await played("slack", "再营销 · 购物车");
  t.assert.equal(await figure.evaluate((el) => el.getBoundingClientRect().height), height, "the demo keeps one height");
  // The results are not all spreadsheets: issues opened in another tool, an email that waits for the teammate who
  // asked for it, and a document that Setall revises.
  const thread = demo.locator("#demo-panel-slack ol:not([aria-hidden])");
  await demo.getByRole("button", { name: /用户反馈/ }).click();
  await played("slack", "三个任务都在 Linear 里");
  await demo.getByRole("button", { name: /达人/ }).click();
  await played("slack", "邮件已发出");
  t.assert.ok(await thread.getByText("已批准（@Leo）").isVisible(), "the teammate who asked for the email approved it");
  await demo.getByRole("button", { name: /更新说明/ }).click();
  await played("slack", "新手引导清单现在排在最前面");
  t.assert.deepEqual(await thread.locator("b").filter({ hasText: ".docx" }).allTextContents(), ["更新说明-草稿.docx", "更新说明-第二版.docx"]);
  await t.screenshot(page, "landing-zh-demo-slack-notes", { caption: "示意 · Slack：七个频道，更新说明以文档发回，改过后再发一版", locator: figure });
  t.assert.equal(await figure.evaluate((el) => el.getBoundingClientRect().height), height, "the demo keeps one height");
  // Every channel fits the sidebar.
  t.assert.ok(await sidebar.last().evaluate((el) => el.getBoundingClientRect().bottom <= el.closest("#demo-panel-slack").getBoundingClientRect().bottom), "the last channel is inside the window");
  // Arrow keys move between the tabs; each re-skins the window as that app and starts at its first chat.
  await tabs.getByRole("tab", { name: "Slack" }).focus();
  await page.keyboard.press("ArrowRight");
  t.assert.equal(await tabs.getByRole("tab", { name: "Microsoft Teams" }).getAttribute("aria-selected"), "true");
  const teamsSidebar = demo.locator("#demo-panel-teams button[aria-pressed]:visible");
  t.assert.deepEqual(await teamsSidebar.allTextContents(), ["上线筹备", "客户同步", "运营周报", "销售跟进", "用户反馈"]);
  await played("teams", "年付升级");
  await page.setViewportSize({ width: 1280, height: 960 });
  await figure.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await t.screenshot(page, "landing-zh-demo-teams", { caption: "示意 · Microsoft Teams：顶部四渠道切换栏、Teams 左侧应用栏与频道列表、白色帖子卡片内的交接清单与同事追问", locator: figure });
  await demo.locator("#demo-panel-teams").getByRole("button", { name: /客户同步/ }).click();
  await played("teams", "邮件已发出");
  t.assert.ok(await demo.locator("#demo-panel-teams ol:not([aria-hidden])").getByText("已批准（@Mia）").isVisible(), "the Teams card shows who answered");
  await figure.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await t.screenshot(page, "landing-zh-demo-teams-approval", { caption: "示意 · Microsoft Teams：外发客户复盘邮件前通过 Adaptive Card 批准后发出", locator: figure });
  await page.setViewportSize(viewport);
  await tabs.getByRole("tab", { name: "WhatsApp" }).click();
  t.assert.equal(await tabs.getByRole("tab", { name: "WhatsApp" }).getAttribute("aria-selected"), "true");
  await played("whatsapp", "哪条投得最久");
  await t.screenshot(page, "landing-zh-demo-whatsapp", { caption: "示意 · WhatsApp：米色聊天背景，自己的消息是绿色气泡带蓝色双勾", locator: figure });
  await tabs.getByRole("tab", { name: "Telegram" }).click();
  await played("telegram", "坎皮纳斯");
  await t.screenshot(page, "landing-zh-demo-telegram", { caption: "示意 · Telegram：蓝绿背景，表格作为附件发回", locator: figure });
  t.assert.equal(await figure.evaluate((el) => el.getBoundingClientRect().height), height, "every app keeps the same height");
  await demo.getByRole("button", { name: "暂停演示" }).click();
  await demo.getByRole("button", { name: "播放演示" }).waitFor();
  // A chat-app card opens the demo on its tab.
  await page.locator("#channels").getByRole("link", { name: "查看 Teams 演示" }).click();
  await tabs.getByRole("tab", { name: "Microsoft Teams", selected: true }).waitFor();
  await page.locator("#channels").getByRole("link", { name: "查看 Telegram 演示" }).click();
  await tabs.getByRole("tab", { name: "Telegram", selected: true }).waitFor();

  // Integrations wall and the rotating headline: the whole sentence is readable, only the moving word is decorative.
  t.assert.equal(await page.locator("#integrations ul:not([aria-hidden]) img").count(), 28);
  t.assert.equal(await page.locator("#integrations").getByRole("link", { name: /查看全部集成/ }).getAttribute("href"), "/zh/integrations");
  const rotate = page.getByRole("heading", { name: "把客户周报、店铺早报、更新说明和竞品广告分析交给 Setall。" });
  await rotate.waitFor();
  // Every word shares one grid cell, so the headline keeps one height while the word changes on screen.
  await rotate.scrollIntoViewIfNeeded();
  const initialWord = await rotate.evaluate((el) => [...el.querySelectorAll("[aria-hidden].inline-grid > span")].find((s) => !s.classList.contains("invisible"))?.textContent ?? "");
  const rotateHeight = await rotate.evaluate((el) => el.getBoundingClientRect().height);
  await page.waitForFunction(
    (before) => {
      const spans = [...document.querySelectorAll("#landing-rotate [aria-hidden].inline-grid > span")];
      const current = spans.find((s) => !s.classList.contains("invisible"))?.textContent ?? "";
      return current !== "" && current !== before;
    },
    initialWord,
    { timeout: 6_000 },
  );
  t.assert.equal(await rotate.evaluate((el) => el.getBoundingClientRect().height), rotateHeight, "the rotating headline keeps one height");

  // The comparison: personal AI tools on the left, Setall on the right; the task buttons switch both sides.
  const compare = page.locator("section", { has: page.getByRole("heading", { name: "有了 Setall，团队少做哪几步？" }) });
  await compare.getByText("结果：周一上班，周报已经在群里了").waitFor();
  await compare.getByRole("button", { name: "给供应商发邮件" }).click();
  t.assert.equal(await compare.getByRole("button", { name: "给供应商发邮件" }).getAttribute("aria-pressed"), "true");
  t.assert.ok(await compare.getByText("结果：在群里确认，邮件就能发出").isVisible());
  t.assert.equal(await compare.getByText("结果：周一上班，周报已经在群里了").isVisible(), false);
  await compare.scrollIntoViewIfNeeded();
  await t.screenshot(page, "landing-zh-compare", { caption: "对比 · 给供应商发邮件：个人 AI 工具 vs Setall", locator: compare });

  // Safety: what runs alone and what waits; the deletion sample asks on a card.
  const trust = page.locator("#trust");
  await trust.getByText("删除商品不能撤销").waitFor();
  t.assert.equal(await trust.getByText(/MIT|开源/).count(), 0, "no open-source claim while the repository is private");

  // FAQ: four show, the rest behind "show all"; every answer is in the HTML and in FAQPage data.
  await page.getByText("Setall 能处理哪些文件？").click();
  await page.getByText("在网页或 Slack、Microsoft Teams、Telegram、WhatsApp 里，都可以把图片、PDF 和其他文件发给 Setall。", { exact: false }).waitFor();
  t.assert.equal(await page.getByText("谁能看到我的对话和私人文件？").isVisible(), false);
  await page.getByText("查看全部 7 个问题").click();
  await page.getByText("谁能看到我的对话和私人文件？").waitFor();
  // The toggle retains its position and keyboard focus and now shows the localized collapse label.
  t.assert.ok(await page.locator("#faq summary", { hasText: "收起" }).isVisible(), "the open toggle reads 收起");
  await page.locator("#faq").scrollIntoViewIfNeeded();
  await t.screenshot(page, "landing-zh-faq", { caption: "常见问题：展开一条，再点「查看全部 7 个问题」" });
  // Structured data: the site's name for search results, and the same FAQ in the page's language.
  const ld = JSON.parse(await page.locator('script[type="application/ld+json"]').textContent());
  const site = ld["@graph"].find((node) => node["@type"] === "WebSite");
  const faqPage = ld["@graph"].find((node) => node["@type"] === "FAQPage");
  t.assert.deepEqual([site.name, site.about.name, site.inLanguage], ["Setall", "Setall", "zh-Hans"]);
  t.assert.equal(faqPage.mainEntity.length, 7);
  t.assert.equal(site.url, new URL("/", t.base).href);
  t.assert.equal(faqPage.url, new URL("/zh", t.base).href);
  t.assert.ok((await page.locator("#start .night-sky").evaluate(el => getComputedStyle(el).backgroundImage)).includes("night.webp"));

  // English.
  const en = await t.page(null, { locale: "en" });
  await en.goto("/");
  const enHeroTitle = en.getByRole("heading", { level: 1, name: "Just @Setall. All set.", exact: true });
  await enHeroTitle.waitFor({ timeout: 60_000 });
  await en.getByRole("link", { name: "The Open Source Alternative to Viktor GitHub", exact: true }).waitFor();
  t.assert.deepEqual(await enHeroTitle.locator(":scope > span").allTextContents(), ["Just @Setall.", "All set."]);
  t.assert.ok(await en.evaluate(() => [...document.fonts].some((font) => font.family.includes("Newsreader Slogan") && font.status === "loaded")), "the slogan's own letters load");
  await en.getByRole("heading", { name: "FAQ" }).waitFor();
  await en.getByRole("heading", { name: "What can you take off your plate?" }).waitFor();
  await t.screenshot(en, "landing-en", { caption: "Homepage · English · desktop" });
  const enDemo = en.locator("#what").getByRole("figure", { name: /Slack channel sample/ });
  await enDemo.getByText("Rival Shoes has 14 active ads", { exact: false }).first().waitFor({ state: "attached" });
  await en.getByRole("heading", { name: "In the chat apps you already use" }).waitFor();
  t.assert.deepEqual(await en.locator("#channels").getByRole("heading", { level: 3 }).allTextContents(), ["Slack", "Microsoft Teams", "WhatsApp", "Telegram"]);
  // The closing period stays on the rotating word's line instead of a line of its own.
  const enRotate = en.getByRole("heading", { name: /^Let Setall handle client reports/ });
  t.assert.equal(await enRotate.locator("br").count(), 1, "English breaks once, after the opening words");
  t.assert.match(await enRotate.locator("[aria-hidden].inline-grid > span").first().textContent(), /Monday’s client reports\.$/);
  // The old per-language address moves to the page's one address; the section links stay on the page.
  await en.goto("/landing/en");
  await en.getByText("Meet Setall, your team’s AI coworker.", { exact: true }).waitFor({ timeout: 60_000 });
  t.assert.equal(new URL(en.url()).pathname, "/");
  t.assert.equal(await en.getByRole("banner").locator('#nav-resources a[href="#faq"]').count(), 1, "the FAQ link stays on the page");
  t.assert.equal(await en.getByRole("contentinfo").getByRole("link", { name: "FAQ" }).getAttribute("href"), "#faq");
  t.assert.equal(await en.getByRole("contentinfo").getByRole("link", { name: "Asking Setall" }).getAttribute("href"), "/product#ask");
  t.assert.equal(await en.getByRole("contentinfo").getByRole("link", { name: "B2B & Local Lead Finder" }).getAttribute("href"), "/solutions/b2b-lead-finder");

  // Phone width: no chat list, no horizontal scroll.
  const phone = await t.page(null, { locale: "zh", viewport: { width: 390, height: 844 } });
  await phone.goto("/zh");
  await phone.getByRole("heading", { level: 1 }).waitFor({ timeout: 60_000 });
  await t.screenshot(phone, "landing-zh-phone", { caption: "首页 · 中文 · 手机 390px" });
  // The channel list is hidden on a phone; the same channels are chips above the conversation, so every scene is reachable.
  await phone.locator("#what").getByRole("button", { name: "# 产品" }).click();
  await phone.locator("#what").getByRole("figure", { name: /Leo 在 Slack 里请 Setall 每周一/ }).waitFor();
  await phone.waitForFunction(() => [...document.querySelectorAll("#demo-panel-slack ol:not([aria-hidden]) li")].some((li) => li.textContent.includes("上周合并了 14 个 PR") && !li.classList.contains("invisible")), null, { timeout: 20_000 });
  await phone.locator("#what").getByRole("tab", { name: "Telegram" }).waitFor();
  await t.screenshot(phone, "landing-zh-phone-demo", { caption: "手机 390px · 示意：顶部只显示应用图标，频道变成对话上方的一排按钮，切到 # 产品", locator: phone.locator("#what") });
  // The last chip is past the row's edge while the first one is selected. Once it is the selected one, the row brings
  // it into view: picked here with a DOM click, which does not scroll as Playwright's does, as when the demo plays on to it.
  // The demo is paused first, so that it does not move on by itself in between.
  await phone.locator("#what").getByRole("button", { name: "暂停演示" }).click();
  await phone.locator("#what").getByRole("button", { name: "# 市场" }).click();
  const lastChip = await phone.locator("#what").getByRole("button", { name: "# 更新说明" }).elementHandle();
  await phone.waitForFunction((el) => el.getBoundingClientRect().right > el.parentElement.getBoundingClientRect().right, lastChip, { timeout: 10_000 });
  await lastChip.evaluate((el) => el.click());
  await phone.waitForFunction((el) => el.getAttribute("aria-pressed") === "true" && el.getBoundingClientRect().right <= el.parentElement.getBoundingClientRect().right, lastChip, { timeout: 10_000 });
  t.assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no horizontal scroll on a phone");

  // Portuguese at 1024px: the three menus and direct links fit the header on one line.
  const pt = await t.page(null, { locale: "pt-BR", viewport: { width: 1024, height: 800 } });
  await pt.goto("/pt-br");
  await pt.getByText("Conheça a Setall, a colega de IA da equipe.", { exact: true }).waitFor({ timeout: 60_000 });
  await pt.getByRole("link", { name: "A alternativa de código aberto ao Viktor GitHub", exact: true }).waitFor();
  const wrapped = await pt.getByRole("banner").getByRole("navigation").locator(":scope > a, :scope > div > button").evaluateAll((links) => links.filter((link) => link.getBoundingClientRect().height > 24).map((link) => link.textContent));
  t.assert.deepEqual(wrapped, [], "no Portuguese header link wraps at 1024px");
  t.assert.ok(await pt.getByRole("banner").evaluate((el) => el.getBoundingClientRect().height <= 64), "the header stays one row");
  const ptHeaderOverlap = await pt.getByRole("banner").evaluate((header) => {
    const row = header.firstElementChild;
    const [logoEl, navEl, actionsEl] = [...row.children];
    const logo = logoEl.getBoundingClientRect();
    const actions = actionsEl.getBoundingClientRect();
    const navItems = [...navEl.querySelectorAll(":scope > a, :scope > div > button")].map((el) => el.getBoundingClientRect());
    const navLeft = Math.min(...navItems.map((r) => r.left));
    const navRight = Math.max(...navItems.map((r) => r.right));
    return { logoRight: Math.round(logo.right), navLeft: Math.round(navLeft), navRight: Math.round(navRight), actionsLeft: Math.round(actions.left) };
  });
  t.assert.ok(ptHeaderOverlap.logoRight <= ptHeaderOverlap.navLeft, `Portuguese nav clears logo at 1024px: ${JSON.stringify(ptHeaderOverlap)}`);
  t.assert.ok(ptHeaderOverlap.navRight <= ptHeaderOverlap.actionsLeft, `Portuguese nav clears community/actions at 1024px: ${JSON.stringify(ptHeaderOverlap)}`);
  // The Portuguese title fits under the panorama at 1024px and at phone width.
  const ptTitle = pt.getByRole("heading", { level: 1 });
  const ptFits = () => ptTitle.evaluate((el) => [...el.children].every((line) => line.scrollWidth <= el.parentElement.clientWidth));
  t.assert.ok(await ptFits(), "the Portuguese title fits below the panorama at 1024px");
  await pt.setViewportSize({ width: 390, height: 844 });
  t.assert.ok(await ptFits(), "the Portuguese title fits at 390px");
  await t.screenshot(pt, "landing-pt-phone-hero", { caption: "Hero · Portuguese · 390px: the meeting above the title", locator: pt.locator("main > section").first() });

  // The favicon is the same mark.
  const icon = await page.request.get(new URL("/icon.svg", page.url()).href);
  t.assert.match(await icon.text(), /#22C777/);

  t.assert.deepEqual([...page.errors, ...en.errors, ...phone.errors, ...pt.errors], []);
}, { timeout: 240_000 });

test("web: demo booking opens the host in the visitor's working day and offers another host's times", async (t) => {
  const plain = await t.page(null);
  await plain.goto("/");
  await plain.getByRole("heading", { level: 1 }).waitFor({ timeout: 60_000 });
  t.assert.equal(await plain.locator(".demo-booking, #live-demo").count(), 0, "no booking without a configured link");

  // The stack refuses outside addresses, so local ones stand in for the hosts' booking pages.
  const west = "https://localhost/west/demo";
  const east = "https://localhost/east/demo";
  const fallback = "https://localhost/fallback/demo";
  const en = { locale: "en", path: "/", book: "Book a live demo", other: "See other times" };
  const zh = { locale: "zh", path: "/zh", book: "预约真人演示", other: "看其他时间" };
  const de = { locale: "de", path: "/de", book: "Live-Demo buchen", other: "Weitere Termine ansehen" };
  for (const { fallbackUrl, visitors } of [
    { fallbackUrl: fallback, visitors: [
      { ...en, timezoneId: "America/Vancouver", near: west, far: fallback },
      { ...zh, timezoneId: "Asia/Shanghai", viewport: { width: 390, height: 844 }, near: east, far: fallback },
      { ...de, timezoneId: "Europe/Berlin", near: fallback, far: east },
      { ...en, timezoneId: "Europe/London", near: fallback, far: east },
    ] },
    // Two hosts only: they split at UTC+1.
    { fallbackUrl: "", visitors: [
      { ...en, timezoneId: "America/Vancouver", near: west, far: east },
      { ...de, timezoneId: "Europe/Berlin", near: east, far: west },
    ] },
  ]) {
    const web = await t.stack.startWeb("web-landing-booking", { WAKA_DEMO_BOOKING_URL: west, WAKA_DEMO_BOOKING_EAST_URL: east, WAKA_DEMO_BOOKING_FALLBACK_URL: fallbackUrl });
    try {
      for (const { locale, path, timezoneId, viewport, book, other, near, far } of visitors) {
        const page = await t.page(null, { locale, timezoneId, viewport });
        await page.context().route("https://localhost/**", (route) => route.fulfill({ contentType: "text/html", body: "Booking page" }));
        await page.goto(web.url + path);
        const hero = page.locator('section[aria-labelledby="landing-hero"]');
        const section = page.locator("#live-demo");
        for (const [link, address] of [
          [hero.getByRole("link", { name: book }), near],
          [section.getByRole("link", { name: book }), near],
          [section.getByRole("link", { name: other }), far],
        ]) {
          const popup = page.waitForEvent("popup");
          // The browser picks the host during hydration, so wait for its address.
          await link.and(page.locator(`[href="${address}"]`)).click({ timeout: 60_000 });
          const tab = await popup;
          await tab.waitForURL(address);
          await tab.close();
        }
        const name = timezoneId.split("/")[1].toLowerCase() + (fallbackUrl ? "" : "-two-hosts");
        await t.screenshot(page, `landing-booking-${name}`, { caption: `${timezoneId}: the section after pricing, with another host's times beside the booking button`, locator: section });
        await hero.scrollIntoViewIfNeeded();
        await t.screenshot(page, `landing-booking-hero-${name}`, { caption: `${timezoneId}: the hero with booking configured`, locator: hero });
        t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `no horizontal scroll in ${locale}`);
        t.assert.deepEqual(page.errors, []);
      }
    } finally {
      await web.stop();
    }
  }
}, { timeout: 240_000 });

test("web: the public language picker fits the header and tablet drawer, and the footer links every language", async (t) => {
  const page = await t.page(null, { locale: "en", viewport: { width: 1280, height: 800 } });
  await page.goto("/");
  const header = page.getByRole("banner");
  const picker = header.getByRole("combobox");
  const list = page.getByRole("listbox");
  await picker.waitFor();
  const englishWidth = (await picker.boundingBox()).width;
  await picker.press("ArrowDown");
  await list.getByRole("option", { name: "English", selected: true }).waitFor();
  t.assert.deepEqual(await list.getByRole("option").allTextContents(), ["English", "简体中文", "Português (Brasil)", "Deutsch"]);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.getByText("Conheça a Setall, a colega de IA da equipe.", { exact: true }).waitFor();
  t.assert.equal(new URL(page.url()).pathname, "/pt-br", "picking a language opens that language's address");
  t.assert.ok((await picker.boundingBox()).width > englishWidth + 20, "the trigger width follows the selected label");
  await picker.click();
  await list.getByRole("option", { name: "Português (Brasil)", selected: true }).waitFor();
  await t.screenshot(page, "desktop-language-menu", { caption: "The desktop header shows the full Portuguese label and marks it in the open list." });
  await page.mouse.click(10, 80);
  await list.waitFor({ state: "hidden" });

  await page.setViewportSize({ width: 768, height: 900 });
  await header.getByRole("button", { name: "Menu" }).click();
  const drawer = page.getByRole("dialog");
  await drawer.getByRole("combobox", { name: "Idioma" }).waitFor();
  await drawer.getByRole("button", { name: "Fechar" }).click();
  await drawer.waitFor({ state: "hidden" });

  // The footer lists every language as a plain link that crawlers follow, marking the current one.
  await page.setViewportSize({ width: 320, height: 640 });
  const footerLanguages = page.getByRole("contentinfo").getByRole("navigation", { name: "Idioma" });
  await footerLanguages.scrollIntoViewIfNeeded();
  t.assert.deepEqual(
    await footerLanguages.getByRole("link").evaluateAll((links) => links.map((link) => [link.textContent, link.getAttribute("href"), link.hreflang, link.getAttribute("aria-current")])),
    [["English", "/", "en", null], ["简体中文", "/zh", "zh-Hans", null], ["Português (Brasil)", "/pt-br", "pt-BR", "page"], ["Deutsch", "/de", "de", null]],
  );
  t.assert.ok(await footerLanguages.evaluate((el) => el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth), "the language links fit at 320px");
  await t.screenshot(page, "footer-language-links", { caption: "At 320px the footer lists English, 简体中文, Português (Brasil) and Deutsch as links, with the current language marked.", locator: page.getByRole("contentinfo") });
  await footerLanguages.getByRole("link", { name: "English" }).click();
  await page.getByText("Meet Setall, your team’s AI coworker.", { exact: true }).waitFor();
  t.assert.equal(new URL(page.url()).pathname, "/");
  t.assert.equal(await page.evaluate(() => localStorage.getItem("waka_locale_preference")), "en", "a footer link saves the choice");
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

test("web: signed in, the landing entry buttons open the console", async (t) => {
  const user = await t.user("Ada");
  await t.team(user, "Ada Team");
  const page = await t.page(user, { locale: "zh" });
  await page.goto("/zh");
  await page.getByRole("link", { name: "进入控制台" }).first().waitFor({ timeout: 60_000 });
  t.assert.equal(await page.getByRole("link", { name: "进入控制台" }).first().getAttribute("href"), "/chat");
  t.assert.equal(await page.getByRole("banner").getByRole("link", { name: "登录" }).count(), 0, "no sign-in link once signed in");
  await t.screenshot(page, "landing-signed-in", { caption: "介绍页 · 已登录：顶栏和首屏按钮变成「进入控制台」" });
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

test("web: root 404 follows the saved language and toggles it", async (t) => {
  const page = await t.page(null, { locale: "zh" });
  await page.goto("/does-not-exist");
  await page.getByRole("heading", { name: "页面不存在" }).waitFor({ timeout: 60_000 });
  t.assert.equal(await page.getByRole("link", { name: "返回 Setall" }).getAttribute("href"), "/chat");
  t.assert.equal(await page.getByRole("link", { name: "回到首页" }).getAttribute("href"), "/");
  t.assert.equal(await page.getByRole("link", { name: "联系支持" }).getAttribute("href"), "/support");
  await t.screenshot(page, "root-404-zh", { caption: "统一的 404 页：「4 Setall 标志 4」、标题、一句说明，「返回 Setall」和「回到首页」，下面是联系支持。" });

  await page.getByRole("combobox", { name: "语言" }).click();
  await page.getByRole("option", { name: "English" }).click();
  await page.getByRole("heading", { name: "Page not found" }).waitFor();
  await t.screenshot(page, "root-404-en", { caption: "切换到英文后的 404 页。" });
  t.assert.equal(await page.evaluate(() => localStorage.getItem("waka_locale_preference")), "en");
  t.assert.equal(await page.evaluate(() => document.documentElement.lang), "en");
  t.assert.deepEqual(page.errors.filter((e) => !/404/.test(e)), []);
  // A build for tests has no list of the languages, so an unknown address opens Next's own 404 page.
}, { timeout: 120_000, nextDev: true });

test("web: sign-in and workbench pages still mount the toaster", async (t) => {
  const page = await t.page(null);
  await page.goto("/login");
  await page.getByText("Continue to Setall").first().waitFor({ timeout: 60_000 });
  await page.locator(NOTIFICATIONS).waitFor({ state: "attached" });
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

test("web: landing navigation and social links match the homepage metadata", async (t) => {
  const page = await t.page(null, { viewport: { width: 1440, height: 900 } });
  await page.goto("/");
  const header = page.getByRole("banner");
  const footer = page.getByRole("contentinfo");
  const profiles = ["https://x.com/setall_ai", "https://www.linkedin.com/company/openwaka/"];
  t.assert.equal(await header.getByRole("link", { name: "Integrations", exact: true }).getAttribute("href"), "/integrations");
  const resources = header.getByRole("button", { name: "Resources" });
  await resources.click();
  for (const [label, href] of [["Chat apps", "#channels"], ["Integrations", "#integrations"], ["FAQ", "#faq"]]) {
    t.assert.equal(await header.locator(`#nav-resources a[href="${href}"]`).locator("strong").textContent(), label);
  }
  t.assert.equal(await header.getByRole("link", { name: "Join Discord" }).getAttribute("href"), "https://discord.gg/2gqB7tdAzh");
  t.assert.equal(await header.getByRole("link", { name: "Setall on GitHub" }).getAttribute("href"), "https://github.com/setall-ai/setall");
  await t.screenshot(page, "header-social", { caption: "Direct homepage navigation and icon-only Discord and GitHub links.", locator: header });
  const follow = footer.getByText("Follow us", { exact: true }).locator("..");
  t.assert.deepEqual(await follow.getByRole("link").evaluateAll(links => links.map(link => link.href)), profiles);
  await t.screenshot(page, "footer-social", { caption: "The Follow us column lists X and LinkedIn with external-link arrows.", locator: follow });
  const graph = JSON.parse(await page.locator('script[type="application/ld+json"]').first().textContent())["@graph"];
  t.assert.deepEqual(graph.find(node => node["@type"] === "WebSite").about.sameAs, profiles);
  const image = await page.locator('meta[property="og:image"]').getAttribute("content");
  t.assert.equal(new URL(image).pathname, "/og/en/home.jpg");
  t.assert.equal(await page.locator('meta[name="twitter:image"]').getAttribute("content"), image);
  await header.locator('#nav-resources a[href="#faq"]').click();
  await page.waitForURL("**/#faq");

  await page.goto("/zh/product");
  const product = header.getByRole("button", { name: "产品", exact: true });
  await product.focus();
  await page.keyboard.press("Enter");
  const panel = page.locator("#nav-product");
  await panel.waitFor();
  t.assert.match(await panel.getByRole("link", { name: /^文档/ }).getAttribute("href"), /^(\/zh)?\/docs$/);
  t.assert.equal(await panel.getByRole("link", { name: /^帮助与支持/ }).getAttribute("href"), "/zh/support");
  await page.keyboard.press("Escape");
  t.assert.equal(await product.getAttribute("aria-expanded"), "false");
  t.assert.ok(await product.evaluate(el => document.activeElement === el));
  t.assert.equal(await header.locator('#nav-resources a[href$="#faq"]').getAttribute("href"), "/zh#faq");
  const footerDocs = page.getByRole("contentinfo").getByRole("link", { name: "文档", exact: true });
  t.assert.match(await footerDocs.getAttribute("href"), /^(\/zh)?\/docs$/, "the footer's Resources column links the Docs");

  t.assert.deepEqual(page.errors, []);

  // Phone, for a Chinese visitor (no language bar over the header): the drawer lists Resources under its heading.
  const phone = await t.page(null, { locale: "zh", viewport: { width: 390, height: 844 } });
  await phone.goto("/zh/product");
  await phone.getByRole("heading", { level: 1 }).waitFor({ timeout: 60_000 });
  await phone.getByRole("banner").getByRole("button", { name: "菜单" }).click();
  const drawer = phone.getByRole("dialog");
  await drawer.getByText("资源", { exact: true }).waitFor();
  t.assert.equal(await drawer.getByRole("link", { name: "帮助与支持", exact: true }).getAttribute("href"), "/zh/support");
  await t.screenshot(phone, "resources-drawer", { caption: "On a phone, Resources is a section of the menu drawer." });
  t.assert.deepEqual(phone.errors, []);
}, { timeout: 120_000 });

test("web: the homepage, the Resources menu and the footer lead to the Slack and Teams pages and the template library", async (t) => {
  const COPY = {
    en: { prefix: "", add: "Add to Slack", teamsAdd: "Set up Microsoft Teams", templates: "Automation templates", resources: "Resources" },
    zh: { prefix: "/zh", add: "添加到 Slack", teamsAdd: "接入 Teams", templates: "自动化模板", resources: "资源" },
    "pt-BR": { prefix: "/pt-br", add: "Adicionar ao Slack", teamsAdd: "Configurar no Teams", templates: "Modelos de automação", resources: "Recursos" },
    de: { prefix: "/de", add: "Zu Slack hinzufügen", teamsAdd: "In Teams einrichten", templates: "Automatisierungsvorlagen", resources: "Ressourcen" },
  };
  for (const [locale, { prefix, add, teamsAdd, templates, resources }] of Object.entries(COPY)) {
    const page = await t.page(null, { locale, viewport: { width: 1440, height: 900 } });
    await page.goto(prefix || "/");
    await page.getByRole("heading", { level: 1 }).waitFor({ timeout: 60_000 });
    // The Slack and Teams cards keep their demo links and link to their dedicated pages, in the page's language.
    const card = page.locator("#channels").getByRole("link", { name: add });
    t.assert.equal(await card.getAttribute("href"), `${prefix}/slack`, `${locale}: Slack card`);
    const teamsCard = page.locator("#channels").getByRole("link", { name: teamsAdd });
    t.assert.equal(await teamsCard.getAttribute("href"), `${prefix}/teams`, `${locale}: Teams card`);
    for (const width of [1440, 1024]) {
      await page.setViewportSize({ width, height: 900 });
      t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${locale}: no horizontal scroll at ${width}px`);
      const spills = await page.locator("#channels").getByRole("listitem").evaluateAll((items) => items.filter((item) => item.scrollWidth > item.clientWidth).length);
      t.assert.equal(spills, 0, `${locale}: channel cards fit at ${width}px`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    const footer = page.getByRole("contentinfo");
    t.assert.equal(await footer.getByRole("link", { name: "Slack", exact: true }).getAttribute("href"), `${prefix}/slack`, `${locale}: footer Slack`);
    t.assert.equal(await footer.getByRole("link", { name: "Microsoft Teams", exact: true }).getAttribute("href"), `${prefix}/teams`, `${locale}: footer Microsoft Teams`);
    t.assert.equal(await footer.getByRole("link", { name: templates, exact: true }).getAttribute("href"), `${prefix}/templates`, `${locale}: footer templates`);
    const menuButton = page.getByRole("banner").getByRole("button", { name: resources });
    await menuButton.click();
    const menuLink = page.locator("#nav-resources").getByRole("link", { name: templates, exact: true });
    t.assert.equal(await menuLink.getAttribute("href"), `${prefix}/templates`, `${locale}: Resources menu`);
    if (locale === "en") {
      await t.screenshot(page, "resources-menu-templates", { fullPage: false, caption: "The Resources menu lists Automation templates under Docs." });
      await page.keyboard.press("Escape");
      await card.scrollIntoViewIfNeeded();
      await t.screenshot(page, "slack-card-install", { caption: "The homepage's Slack and Microsoft Teams cards link to their demos and dedicated pages.", locator: page.locator("#channels") });
      await t.screenshot(page, "footer-slack-templates", { caption: "The footer lists Slack and Microsoft Teams under Product and Automation templates under Resources.", locator: footer });
    }
    if (locale === "zh") {
      await page.keyboard.press("Escape");
      await teamsCard.click();
      await page.waitForURL("**/zh/teams");
      await page.getByRole("heading", { level: 1, name: /Teams/ }).waitFor();
      await page.goto("/zh");
      await page.locator("#channels").getByRole("link", { name: add }).click();
      await page.waitForURL("**/zh/slack");
      await page.getByRole("heading", { level: 1 }).waitFor();
      await page.goto("/zh/templates");
      await page.getByRole("heading", { level: 1 }).waitFor({ timeout: 60_000 });
      await page.getByRole("banner").getByRole("button", { name: resources }).click();
      t.assert.equal(await page.locator('#nav-resources a[aria-current="page"]').textContent(), templates, "the menu marks the template library as the current page");
      await t.screenshot(page, "resources-menu-templates-zh", { fullPage: false, caption: "中文模板库页：「资源」菜单里的「自动化模板」标为当前页。" });
    }
    t.assert.deepEqual(page.errors, []);
    await page.close();
  }

  // Phone: the drawer lists the template library under Resources.
  const phone = await t.page(null, { locale: "zh", viewport: { width: 390, height: 844 } });
  await phone.goto("/zh");
  await phone.getByRole("button", { name: "菜单" }).click();
  const drawer = phone.getByRole("dialog");
  t.assert.equal(await drawer.getByRole("link", { name: "自动化模板", exact: true }).getAttribute("href"), "/zh/templates");
  await drawer.getByRole("link", { name: "自动化模板", exact: true }).scrollIntoViewIfNeeded();
  await t.screenshot(phone, "drawer-templates-zh", { fullPage: false, caption: "手机菜单的「资源」里有「自动化模板」。" });
}, { timeout: 180_000 });

test("web: a Chinese heading breaks between words on a desktop and a phone", async (t) => {
  // The lines of a heading as they are drawn.
  const lines = (heading) => heading.evaluate((el) => {
    const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const drawn = [];
    let top = null;
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      for (let i = 0; i < node.data.length; i += 1) {
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const box = range.getClientRects()[0];
        if (!box) continue;
        if (top === null || Math.abs(box.top - top) > 5) drawn.push("");
        top = box.top;
        drawn[drawn.length - 1] += node.data[i];
      }
    }
    return drawn;
  });
  // Each of these headings used to end a line inside one of the words listed after it.
  const HEADINGS = [
    ["/zh", "群里刚聊到的问题，就在群里解决。", ["问题", "群里", "解决"]],
    ["/zh/product", "用哪些工具，给哪些权限，由你决定。", ["哪些", "工具", "权限", "决定"]],
    ["/zh/product", "团队的做法，教一次就能复用。", ["做法", "教一次", "复用"]],
    ["/zh/solutions/ad-library-spy", "别再靠手动翻广告库截图凑创意周报", ["手动", "广告库", "截图", "创意", "周报"]],
    ["/zh/solutions/voice-of-customer-miner", "弄清楚你的用户一直在要什么", ["用户", "什么"]],
  ];
  for (const [device, viewport] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
    const page = await t.page(null, { locale: "zh", viewport });
    for (const [path, name, words] of HEADINGS) {
      await page.goto(path);
      const heading = page.getByRole("heading", { name, exact: true }).first();
      await heading.waitFor({ timeout: 60_000 });
      await page.evaluate(() => document.fonts.ready);
      const drawn = await lines(heading);
      t.assert.equal(drawn.join(""), name, `${path}: the heading's text is unchanged`);
      for (const word of words) t.assert.ok(drawn.some((line) => line.includes(word)), `${path} on a ${device}: 「${word}」 is split across lines: ${drawn.join(" / ")}`);
      t.assert.ok(await heading.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), `${path} on a ${device}: the heading fits its column`);
      if (path !== "/zh/solutions/voice-of-customer-miner") {
        await heading.scrollIntoViewIfNeeded();
        await t.screenshot(page, `zh-heading-${device}-${HEADINGS.findIndex(([, text]) => text === name) + 1}`, {
          caption: `${device === "desktop" ? "电脑" : "手机"}上的标题「${name}」：每一行都在词和词之间换行。`,
          locator: heading,
        });
      }
    }
    t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `no horizontal scroll on a ${device}`);
    await page.close();
  }
}, { timeout: 180_000 });
