import { test } from "../harness.mjs";

test("skills showcase: browse Playbook Gallery, filter categories, launch into chat, and use chat quick-start cards", async (t) => {
  const admin = await t.user("Showcase Admin");
  const team = await t.team(admin, "Showcase Team");

  const page = await t.page(admin);
  await page.goto("/skills");
  await page.getByRole("heading", { name: "Skills & Playbooks" }).waitFor({ timeout: 60_000 });
  await page.getByRole("heading", { name: "Influencer Discovery & Outreach" }).waitFor();
  await page.getByRole("heading", { name: "Competitor Ad Library Teardown" }).waitFor();
  await page.getByRole("heading", { name: "B2B & Local Lead Finder" }).waitFor();
  await page.getByRole("heading", { name: "Amazon Category First-Batch Report" }).waitFor();
  // Built-in file-format utilities (pdf/pptx/xlsx/docx) stay active in chat but are not shown as gallery cards or sidebar items.
  t.assert.equal(await page.getByRole("button", { name: /Documents/ }).count(), 0);
  const managedTree = page.getByRole("tree", { name: "Provided by Setall" });
  for (const hidden of ["Docx", "Pdf", "Pptx", "Xlsx"]) {
    t.assert.equal(await managedTree.getByRole("treeitem", { name: hidden, exact: true }).count(), 0, `${hidden} should be hidden from sidebar`);
  }
  // The list on the left has the same names as the cards. The name to type in chat is found too.
  const search = page.getByRole("searchbox", { name: "Search skills" });
  await search.fill("ad-library-spy");
  await managedTree.getByRole("treeitem", { name: "Competitor Ad Library Teardown", exact: true }).waitFor();
  t.assert.equal(await managedTree.getByRole("treeitem", { name: "Influencer Discovery & Outreach", exact: true }).count(), 0);
  await search.fill("");
  await managedTree.getByRole("treeitem", { name: "Influencer Discovery & Outreach", exact: true }).waitFor();
  await t.screenshot(page, "01-gallery-en", {
    caption: "英文版技能首页升级为实战场景卡片墙：只展示业务场景卡（达人发现、竞品广告拆解、B2B 获客、亚马逊类目报告等），不再展示 PDF/PPT/Excel/Word 等基础文件格式卡。",
  });

  // Category tabs filter the gallery cleanly.
  await page.getByRole("button", { name: /Find customers/ }).click();
  await page.getByRole("heading", { name: "Influencer Discovery & Outreach" }).waitFor();
  await page.getByRole("heading", { name: "B2B & Local Lead Finder" }).waitFor();
  t.assert.equal(await page.getByRole("heading", { name: "Amazon Category First-Batch Report" }).count(), 0);
  await t.screenshot(page, "02-gallery-filtered-en", {
    caption: "点击「Find customers」分类标签，精准筛选出达人发现与 B2B 获客场景卡片。",
  });

  // Open detail page and verify Playbook action header + file chips + documentation.
  await page.getByRole("link", { name: "Influencer Discovery & Outreach" }).click();
  await page.waitForURL((url) => url.pathname === "/skills/influencer-outreach");
  const banner = page.getByRole("region", { name: "Influencer Discovery & Outreach" });
  await banner.waitFor({ timeout: 30_000 });
  await banner.getByText("Uses AIsa data · No sign-in needed").waitFor();
  await banner.getByRole("link", { name: "references/aisa-tools.md" }).waitFor();
  await banner.getByRole("link", { name: "references/practice-tips.md" }).waitFor();
  // No external channels connected yet -> only Web Chat primary CTA shows (no terminal copy button or disconnected channel buttons).
  t.assert.equal(await banner.getByRole("button", { name: "/influencer-outreach" }).count(), 0);
  t.assert.equal(await banner.getByRole("link", { name: /Use in (WhatsApp|Telegram)/ }).count(), 0);
  t.assert.equal(await banner.getByRole("button", { name: "Use in Slack" }).count(), 0);
  await t.screenshot(page, "03-detail-playbook-en", {
    caption: "技能详情页顶部实战启动栏：主按钮「Try in chat」，未连接外部渠道时不展示多余渠道按钮，下方示例行右侧操作垂直居中对齐。",
  });

  // Simulate WhatsApp + Telegram connected (Slack still disconnected) -> only connected channels appear with prefilled deep links.
  await page.route("**/api/orgs/*/channels", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        channels: [
          { platform: "whatsapp", phase: "connected", live: true, canDeliver: true, displayName: "WhatsApp", since: "2026-12-04T00:00:00.000Z", canManage: true, openUrl: "https://wa.me/15550001111" },
        ],
      }),
    });
  });
  await page.route("**/api/orgs/*/channels/telegram", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ available: true, linked: true, openUrl: "https://t.me/waka_demo_bot" }),
    });
  });
  await page.reload();
  await banner.waitFor({ timeout: 30_000 });
  const waHref = await banner.getByRole("link", { name: "Use in WhatsApp" }).getAttribute("href");
  const tgHref = await banner.getByRole("link", { name: "Use in Telegram" }).getAttribute("href");
  t.assert.ok(waHref?.startsWith("https://wa.me/15550001111?text=%2Finfluencer-outreach"), `unexpected WhatsApp href: ${waHref}`);
  t.assert.ok(tgHref?.startsWith("https://t.me/waka_demo_bot?text=%2Finfluencer-outreach"), `unexpected Telegram href: ${tgHref}`);
  t.assert.equal(await banner.getByRole("button", { name: "Use in Slack" }).count(), 0);
  await page.unroute("**/api/orgs/*/channels");
  await page.unroute("**/api/orgs/*/channels/telegram");

  // Click "Try in chat" -> navigates to /chat, pre-fills composer with /influencer-outreach ..., and cleans URL.
  await page.getByRole("link", { name: "Try in chat" }).first().click();
  await page.waitForURL((url) => url.pathname === "/chat");
  const composer = page.getByRole("textbox", { name: "Message Setall" });
  await composer.waitFor({ timeout: 30_000 });
  const prefilled = await composer.inputValue();
  t.assert.ok(prefilled.startsWith("/influencer-outreach "), `expected prefilled slash command, got: ${prefilled}`);
  t.assert.equal(new URL(page.url()).searchParams.has("prompt"), false, "prompt query param should be cleaned after prefill");
  await t.screenshot(page, "04-chat-prefilled-en", {
    caption: "点击「Try in chat」直接跳进网页聊天并自动预填 `/influencer-outreach` 与具体话术，URL 同步清理干净，改改参数按回车就能跑。",
  });

  // Fresh chat page shows the 2x2 quick-start Playbook cards above the composer.
  await page.goto("/chat");
  await composer.waitFor({ timeout: 30_000 });
  const starterRegion = page.getByRole("region", { name: "Start with a ready-to-run playbook" });
  await starterRegion.waitFor({ timeout: 30_000 });
  await starterRegion.getByRole("button", { name: /Competitor Ad Library Teardown/ }).waitFor();
  await t.screenshot(page, "05-chat-starters-en", {
    caption: "新对话页输入框上方展示 4 张精选实战场景卡片，点击即可一键填入带技能命令的开场白。",
  });
  await starterRegion.getByRole("button", { name: /Competitor Ad Library Teardown/ }).click();
  const starterFilled = await composer.inputValue();
  t.assert.ok(starterFilled.startsWith("/ad-library-spy "), `expected /ad-library-spy command, got: ${starterFilled}`);
  await starterRegion.waitFor({ state: "detached" });

  // Switch account to Chinese and verify both desktop and mobile layouts.
  await t.api(admin, "/api/auth/update-user", { method: "POST", body: { locale: "zh" } });
  const zhPage = await t.page(admin, { locale: "zh" });
  await zhPage.goto("/skills");
  await zhPage.getByRole("heading", { name: "技能与实战场景" }).waitFor({ timeout: 60_000 });
  await zhPage.getByRole("heading", { name: "达人发现与建联" }).waitFor();
  await zhPage.getByRole("heading", { name: "竞品广告库拆解" }).waitFor();
  await zhPage.getByRole("heading", { name: "外贸与本地商家获客" }).waitFor();
  await t.screenshot(zhPage, "06-gallery-zh", {
    caption: "中文桌面版技能与实战场景卡片墙：达人发现与建联、竞品广告库拆解、外贸与本地商家获客一目了然，全部标注内置 AIsa 数据免配置开跑。",
  });

  const zhMobile = await t.page(admin, { locale: "zh", viewport: { width: 390, height: 844 } });
  await zhMobile.goto("/skills");
  await zhMobile.getByRole("heading", { name: "技能与实战场景" }).waitFor({ timeout: 60_000 });
  await zhMobile.getByRole("heading", { name: "达人发现与建联" }).waitFor();
  await t.screenshot(zhMobile, "07-gallery-mobile-zh", {
    caption: "中文手机端（390px）卡片墙单列自适应排版，标签、示例与试用按钮均清晰无溢出。",
  });

  await zhMobile.goto("/chat");
  await zhMobile.getByRole("region", { name: /不知道从哪开始/ }).waitFor({ timeout: 30_000 });
  await t.screenshot(zhMobile, "08-chat-starters-mobile-zh", {
    caption: "中文手机端聊天首页同样提供一键试跑的实战场景入口。",
  });

  // Confirm org id stayed valid and zero console/page errors across all pages.
  t.assert.ok(team.id);
  t.assert.deepEqual(page.errors, []);
  t.assert.deepEqual(zhPage.errors, []);
  t.assert.deepEqual(zhMobile.errors, []);
}, { timeout: 240_000 });
