// The public product documentation at /docs (Fumadocs UI): the index with its groups as cards, search on ⌘K, an article
// with its sidebar, table of contents, prev/next, Copy Markdown and the "Open in" menu, the theme switch, the Markdown and
// llms.txt addresses (English only), 404s for unpublished articles, a phone layout with the sidebar drawer, and the Chinese
// and Portuguese versions with the language switcher.
import { readFileSync } from "node:fs";
import { test } from "../harness.mjs";

/** A translation's title, from knowledge/locales/<locale>/<id>.md. */
const translatedTitle = (locale, id) =>
  /^title: (.+)$/m.exec(readFileSync(new URL(`../../../knowledge/locales/${locale}/${id}.md`, import.meta.url), "utf8"))[1];

const ARTICLE = { id: "link-whatsapp", title: "Link WhatsApp", group: "Chat apps" };
const SECTIONS = ["What it does", "Availability and prerequisites", "How to use it", "Limits and boundaries", "Common misconceptions"];

test("web: the Docs index shows the groups as cards and ⌘K search finds an article", async (t) => {
  const page = await t.page(null);
  const response = await page.goto("/docs");
  t.assert.equal(response.status(), 200);
  await page.getByRole("heading", { level: 1, name: "Setall documentation" }).waitFor({ timeout: 60_000 });
  t.assert.equal(await page.title(), "Setall Docs");
  t.assert.equal(await page.locator('link[rel="canonical"]').getAttribute("href"), `${new URL(t.base).origin}/docs`);
  t.assert.equal(await page.locator('link[hreflang="zh-Hans"]').getAttribute("href"), `${new URL(t.base).origin}/zh/docs`);
  t.assert.equal(await page.locator('link[hreflang="pt-BR"]').getAttribute("href"), `${new URL(t.base).origin}/pt-br/docs`);

  const groups = await page.locator("#nd-page section h2").allTextContents();
  t.assert.deepEqual(groups.slice(0, 3), ["Getting started", "Chat apps", "Capabilities"]);
  t.assert.deepEqual((await page.locator("#nd-page section").first().locator("[data-card] h3").allTextContents()).slice(0, 2), ["What Setall is", "Getting started"], "what Setall is comes first");
  t.assert.ok(!groups.includes("Boundaries"), "a group without published articles is left out");
  t.assert.equal(await page.getByRole("link", { name: /What Setall does not do/ }).count(), 0, "internal articles are not listed");
  for (const description of await page.locator("#nd-page [data-card] p").allTextContents()) t.assert.ok(description.length <= 91, description);
  t.assert.deepEqual(await page.locator("#nd-sidebar a[href^='/docs/']").first().textContent(), "What Setall is", "the sidebar starts with what Setall is");
  // The top bar is translucent, so compare the color it is painted with.
  const paint = (selector) => page.locator(selector).first().evaluate((el) => {
    const context = document.createElement("canvas").getContext("2d");
    context.fillStyle = getComputedStyle(el).backgroundColor;
    context.fillRect(0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
  });
  for (const part of ["body", "#nd-subnav", "#nd-page [data-card]"]) t.assert.deepEqual(await paint(part), [255, 255, 255], `${part} is white in the light theme`);
  await t.screenshot(page, "docs-index", { caption: "The Docs index: a short intro, then each group's articles as cards with a one-line description." });

  await page.keyboard.press("ControlOrMeta+k");
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  await dialog.locator("input").fill("whatsapp");
  const hit = dialog.getByText(ARTICLE.title, { exact: true }).first();
  await hit.waitFor({ timeout: 30_000 });
  await t.screenshot(page, "docs-search", { caption: "⌘K opens the search; “whatsapp” finds the WhatsApp article and its sections." });
  await hit.click();
  await page.waitForURL(new RegExp(`/docs/${ARTICLE.id}(#.*)?$`));
  await page.getByRole("heading", { level: 1, name: ARTICLE.title }).waitFor();
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

test("web: a Docs article has its sidebar, table of contents, prev/next and Copy Markdown", async (t) => {
  const page = await t.page(null, { viewport: { width: 1440, height: 900 } });
  await page.goto("/docs");
  await page.locator("#nd-page [data-card]").filter({ hasText: ARTICLE.title }).click();
  await page.waitForURL(`**/docs/${ARTICLE.id}`);
  await page.getByRole("heading", { level: 1, name: ARTICLE.title }).waitFor({ timeout: 60_000 });
  t.assert.equal(await page.title(), `${ARTICLE.title} · Setall Docs`);
  t.assert.equal(await page.locator('#nd-sidebar a[aria-current="page"]').textContent(), ARTICLE.title, "the sidebar marks the current article");
  t.assert.equal((await page.locator("#nd-page > div").first().textContent()).trim(), ARTICLE.group, "the breadcrumb names the group");

  const toc = page.locator("#nd-toc");
  t.assert.deepEqual(await toc.locator('a[href^="#"]').allTextContents(), SECTIONS);
  await toc.getByRole("link", { name: "Limits and boundaries" }).click();
  await page.waitForURL(`**/docs/${ARTICLE.id}#limits-and-boundaries`);
  const heading = page.locator("h2#limits-and-boundaries");
  t.assert.ok(await heading.evaluate((el) => { const top = el.getBoundingClientRect().top; return top >= 0 && top < window.innerHeight / 2; }), "the anchor scrolls to its heading");
  await toc.locator('a[data-active="true"]', { hasText: "Limits and boundaries" }).waitFor();
  await t.screenshot(page, "docs-article", { caption: "An article: sidebar with the current article, the body, and “On this page” marking the section in view." });

  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(t.base).origin });
  await page.getByRole("button", { name: "Copy Markdown" }).click();
  await page.getByRole("button", { name: "Copied Markdown" }).waitFor();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  t.assert.ok(copied.startsWith(`# ${ARTICLE.title}\n\n`), copied.slice(0, 80));
  t.assert.match(copied, /\n## Limits and boundaries\n/);
  const served = await page.request.get(`${t.base}/docs/${ARTICLE.id}.md`);
  t.assert.equal(await served.text(), copied, "Copy Markdown copies the same text as the .md address");
  t.assert.equal(await page.getByRole("link", { name: "View as Markdown" }).getAttribute("href"), `/docs/${ARTICLE.id}.md`);

  // "Open in" offers ChatGPT and Claude only, each asked to read the article's Markdown.
  await page.getByRole("button", { name: "Open in" }).click();
  const menu = page.getByRole("dialog");
  await menu.waitFor();
  t.assert.deepEqual((await menu.getByRole("link").allTextContents()).map((text) => text.trim()), ["ChatGPT", "Claude"]);
  t.assert.ok(decodeURIComponent(await menu.getByRole("link", { name: "Claude" }).getAttribute("href")).includes(`/docs/${ARTICLE.id}.md`));
  await page.keyboard.press("Escape");

  // The footer links the next article in sidebar order.
  const order = await page.locator("#nd-sidebar a[href^='/docs/']").evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  const expected = order[order.indexOf(`/docs/${ARTICLE.id}`) + 1];
  const next = page.locator("#nd-page a", { hasText: "Next Page" });
  t.assert.equal(await next.getAttribute("href"), expected);
  await next.click();
  await page.waitForURL(`**${expected}`);
  t.assert.equal(await page.locator('#nd-sidebar a[aria-current="page"]').getAttribute("href"), expected);
  t.assert.equal(await page.locator("#nd-page a", { hasText: "Previous Page" }).getAttribute("href"), `/docs/${ARTICLE.id}`);

  // The theme switch turns the Docs dark and back; the rest of the site stays light.
  await page.locator("[data-theme-toggle]").getByRole("button", { name: "Dark" }).click();
  await page.waitForFunction(() => document.documentElement.classList.contains("dark"));
  await t.screenshot(page, "docs-article-dark", { caption: "The Docs in the dark theme." });
  await page.reload();
  t.assert.ok(await page.evaluate(() => document.documentElement.classList.contains("dark")), "the choice is remembered");
  await page.goto("/product");
  await page.getByRole("heading", { level: 1 }).waitFor({ timeout: 60_000 });
  t.assert.equal(await page.evaluate(() => document.documentElement.className.includes("dark")), false, "public pages stay light");
  await page.goto(`/docs/${ARTICLE.id}`);
  await page.locator("[data-theme-toggle]").getByRole("button", { name: "Light" }).click();
  await page.waitForFunction(() => !document.documentElement.classList.contains("dark"));
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

test("web: the Docs serve Markdown and llms.txt, and 404 what is not published", async (t) => {
  const page = await t.page(null);
  const origin = new URL(t.base).origin;

  const markdown = await page.request.get(`${t.base}/docs/${ARTICLE.id}.md`);
  t.assert.equal(markdown.status(), 200);
  t.assert.equal(markdown.headers()["content-type"], "text/markdown; charset=utf-8");
  t.assert.match(await markdown.text(), new RegExp(`^# ${ARTICLE.title}\\n\\n.+\\n\\n## What it does\\n`));

  const llms = await page.request.get(`${t.base}/llms.txt`);
  t.assert.equal(llms.status(), 200);
  const index = await llms.text();
  t.assert.ok(index.startsWith("# Setall\n\n> "), index.slice(0, 40));
  t.assert.match(index, new RegExp(`\\n## ${ARTICLE.group}\\n`));
  t.assert.ok(index.includes(`- [${ARTICLE.title}](${origin}/docs/${ARTICLE.id}.md): `));
  t.assert.ok(!index.includes("unsupported-and-boundaries"), "internal articles are not listed");
  const full = await page.request.get(`${t.base}/llms-full.txt`);
  t.assert.ok((await full.text()).includes(`# ${ARTICLE.title}\n`));

  // unsupported-and-boundaries is internal; the Markdown is English only; then the internal Markdown route and an unknown id.
  for (const path of [
    "/docs/unsupported-and-boundaries",
    "/docs/unsupported-and-boundaries.md",
    "/zh/docs/unsupported-and-boundaries",
    "/docs/no-such-article",
    "/zh/docs/link-whatsapp.md",
    "/pt-br/docs/link-whatsapp.md",
    "/en/docs-markdown/link-whatsapp",
  ]) {
    t.assert.equal((await page.request.get(`${t.base}${path}`, { maxRedirects: 0 })).status(), 404, path);
  }
  // Old links to published Docs still move to /p.
  const legacy = await page.request.get(`${t.base}/docs/00000000-0000-4000-8000-000000000000`, { maxRedirects: 0 });
  t.assert.equal(legacy.status(), 308);
  t.assert.equal(new URL(legacy.headers().location, t.base).pathname, "/p/00000000-0000-4000-8000-000000000000");

  const sitemap = await (await page.request.get(`${t.base}/sitemap.xml`)).text();
  t.assert.ok(sitemap.includes(`<loc>${origin}/docs/${ARTICLE.id}</loc>`));
  t.assert.ok(sitemap.includes(`<loc>${origin}/zh/docs/${ARTICLE.id}</loc>`) && sitemap.includes(`<loc>${origin}/pt-br/docs/${ARTICLE.id}</loc>`));
  t.assert.ok(!sitemap.includes("unsupported-and-boundaries"));
}, { timeout: 120_000 });

test("web: the Docs fit a 375px phone, with the sidebar in a drawer", async (t) => {
  const page = await t.page(null, { viewport: { width: 375, height: 812 } });
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  await page.goto("/docs");
  await page.getByRole("heading", { level: 1 }).waitFor({ timeout: 60_000 });
  t.assert.ok(await fits(), "no horizontal scroll on the index");

  await page.goto(`/docs/${ARTICLE.id}`);
  await page.getByRole("heading", { level: 1, name: ARTICLE.title }).waitFor({ timeout: 60_000 });
  t.assert.ok(await fits(), "no horizontal scroll on an article");
  t.assert.equal(await page.locator("#nd-toc").isVisible(), false, "the table of contents column is hidden on a phone");
  await page.getByRole("button", { name: "Open Sidebar" }).click();
  const current = page.locator('#nd-sidebar-mobile a[aria-current="page"]');
  await current.waitFor();
  t.assert.equal(await current.textContent(), ARTICLE.title);
  t.assert.ok(await fits(), "no horizontal scroll with the drawer open");
  await t.screenshot(page, "docs-article-phone", { caption: "On a phone the groups and articles open in a drawer from the top bar." });
  await page.locator("#nd-sidebar-mobile a[href='/docs/web-chat']").click();
  await page.waitForURL("**/docs/web-chat");
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });

test("web: the Docs in Chinese and Portuguese, with search and the language switcher", async (t) => {
  const page = await t.page(null, { viewport: { width: 1440, height: 900 } });
  const zhTitle = translatedTitle("zh", ARTICLE.id);
  const response = await page.goto("/zh/docs");
  t.assert.equal(response.status(), 200);
  await page.getByRole("heading", { level: 1, name: "Setall 使用文档" }).waitFor({ timeout: 60_000 });
  t.assert.equal(await page.locator("html").getAttribute("lang"), "zh-Hans");
  t.assert.equal(await page.title(), "Setall 文档");
  t.assert.deepEqual((await page.locator("#nd-page section h2").allTextContents()).slice(0, 2), ["入门", "聊天应用"]);
  t.assert.equal(await page.locator("#nd-sidebar a[href^='/zh/docs/']").count(), await page.locator("#nd-page [data-card]").count(), "the sidebar links stay in Chinese");
  t.assert.equal(await page.locator("#nd-sidebar a[href^='/docs/']").count(), 0);
  await t.screenshot(page, "docs-index-zh", { caption: "The Chinese Docs index at /zh/docs." });

  await page.keyboard.press("ControlOrMeta+k");
  const dialog = page.getByRole("dialog");
  await dialog.locator("input").fill("WhatsApp");
  const hit = dialog.getByText(zhTitle, { exact: true }).first();
  await hit.waitFor({ timeout: 30_000 });
  await t.screenshot(page, "docs-search-zh", { caption: "Search on a Chinese page finds the Chinese articles." });
  await hit.click();
  await page.waitForURL(new RegExp(`/zh/docs/${ARTICLE.id}(#.*)?$`));
  await page.getByRole("heading", { level: 1, name: zhTitle }).waitFor();
  t.assert.equal(await page.locator("#nd-toc a[href='#how-to-use-it']").count(), 1, "section anchors are the same as in English");
  t.assert.equal(await page.getByRole("button", { name: "Copy Markdown" }).count(), 0, "the Markdown is English only");
  t.assert.equal(await page.getByRole("button", { name: "在 AI 中打开" }).count(), 1);
  await t.screenshot(page, "docs-article-zh", { caption: "A Chinese article: the same layout, sections and anchors as the English one." });

  // The language switcher opens the same article in another language.
  await page.getByRole("button", { name: "选择语言" }).click();
  await page.getByRole("button", { name: "Português (Brasil)" }).click();
  await page.waitForURL(`**/pt-br/docs/${ARTICLE.id}`);
  await page.getByRole("heading", { level: 1, name: translatedTitle("pt-BR", ARTICLE.id) }).waitFor({ timeout: 60_000 });
  t.assert.equal(await page.locator("html").getAttribute("lang"), "pt-BR");
  t.assert.equal(await page.locator('link[rel="canonical"]').getAttribute("href"), `${new URL(t.base).origin}/pt-br/docs/${ARTICLE.id}`);
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });
