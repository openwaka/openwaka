import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import sitemap from "@/app/sitemap";
import { hreflang, publicPageMetadata } from "@/i18n/metadata";
import { DOCS_LOCALES, docHref, docsMarkdownRewrite } from "@/lib/landing-path";
import {
  articleMarkdown,
  DOC_CATEGORIES,
  docGroups,
  docsPageTree,
  docsSearchIndexes,
  docUrl,
  headingSlug,
  llmsFullTxt,
  llmsTxt,
  localizedArticle,
  localizedArticles,
  publishedArticle,
  publishedArticles,
  publishedIds,
  renderArticle,
  renderLocalizedArticle,
  shortSummary,
} from "@/lib/product-docs";
import { SITE_ORIGIN } from "@/lib/site";
import { BODY_SECTIONS, compileManual } from "../scripts/build-product-manual.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const topic = (id: string, category: string, visibility = "public", status = "shipped") => ({
  id,
  title: `Title ${id}`,
  summary: `Summary ${id}.`,
  category,
  visibility,
  status,
  body: "## What it does\n\nText.",
});

describe("published Docs articles", () => {
  it("publish only public, shipped articles, in group order", () => {
    const articles = publishedArticles([
      topic("b-billing", "billing"),
      topic("internal", "getting-started", "internal"),
      topic("beta", "chat-apps", "public", "beta"),
      topic("old", "chat-apps", "public", "deprecated"),
      topic("z-start", "getting-started"),
      topic("a-start", "getting-started"),
      topic("slack", "chat-apps"),
    ]);
    assert.deepEqual(articles.map((article) => article.id), ["a-start", "z-start", "slack", "b-billing"]);
    assert.deepEqual(
      docGroups("en", articles).map((group) => [group.title, group.articles.map((article) => article.id)]),
      [["Getting started", ["a-start", "z-start"]], ["Chat apps", ["slack"]], ["Billing", ["b-billing"]]],
    );
  });

  it("open with what Setall is and how to start", () => {
    assert.deepEqual(publishedArticles().slice(0, 2).map((article) => article.id), ["overview", "getting-started"]);
  });

  it("match the compiled manual's public, shipped articles exactly", async () => {
    const manual = await compileManual(root);
    const expected = manual.topics.filter((entry: { visibility: string; status: string }) => entry.visibility === "public" && entry.status === "shipped");
    assert.deepEqual([...publishedIds()].sort(), expected.map((entry: { id: string }) => entry.id).sort());
    for (const hidden of manual.topics.filter((entry: { visibility: string; status: string }) => entry.visibility !== "public" || entry.status !== "shipped")) {
      assert.equal(publishedArticle(hidden.id), undefined, hidden.id);
    }
    const order = docGroups("en").map((group) => DOC_CATEGORIES.indexOf(group.category));
    assert.deepEqual(order, [...order].sort((left, right) => left - right), "groups follow the category order");
    assert.ok(docGroups("en").every((group) => group.articles.length > 0), "no empty group");
  });

  it("serve an article's Markdown as its title, summary and body", () => {
    const article = publishedArticles()[0];
    const markdown = articleMarkdown(article);
    assert.equal(markdown, `# ${article.title}\n\n${article.summary}\n\n${article.body}\n`);
    assert.ok(markdown.startsWith(`# ${article.title}\n\n${article.summary}\n\n## `));
  });

  it("give every H2 a stable anchor and list them as the table of contents", () => {
    assert.equal(headingSlug("Limits and boundaries"), "limits-and-boundaries");
    assert.equal(headingSlug("Team & security"), "team-security");
    for (const article of publishedArticles()) {
      const { html, toc } = renderArticle(article.body);
      assert.deepEqual(toc.map((entry) => entry.text), BODY_SECTIONS, article.id);
      assert.deepEqual(toc.map((entry) => entry.id), ["what-it-does", "availability-and-prerequisites", "how-to-use-it", "limits-and-boundaries", "common-misconceptions"]);
      for (const entry of toc) assert.ok(html.includes(`<h2 id="${entry.id}">`), `${article.id} #${entry.id}`);
    }
    const repeated = renderArticle("## A & B\n\nx\n\n## A & B\n\ny");
    assert.deepEqual(repeated.toc, [{ id: "a-b", text: "A & B" }, { id: "a-b-2", text: "A & B" }]);
  });

  it("turn links to a published article's Markdown into its page, and escape raw HTML", () => {
    const { html } = renderArticle("See [Slack](channel-slack.md#how-to-use-it), [other](unknown.md) and <script>x</script>.", { ids: ["channel-slack"] });
    assert.match(html, /href="\/docs\/channel-slack#how-to-use-it"/);
    assert.match(html, /href="unknown\.md"/);
    assert.doesNotMatch(html, /<script>/);
    const chinese = renderArticle("见 [Slack](channel-slack.md)。", { ids: ["channel-slack"], locale: "zh" }).html;
    assert.match(chinese, /href="\/zh\/docs\/channel-slack"/);
    const portuguese = renderArticle("Veja [Slack](channel-slack.md).", { ids: ["channel-slack"], locale: "pt-BR" }).html;
    assert.match(portuguese, /href="\/pt-br\/docs\/channel-slack"/);
  });

  it("show the translation in Chinese and Portuguese, with the same ids, groups, order and section anchors as English", () => {
    const english = publishedArticles();
    for (const locale of ["zh", "pt-BR"] as const) {
      const articles = localizedArticles(locale);
      assert.deepEqual(articles.map((article) => [article.id, article.category]), english.map((article) => [article.id, article.category]), locale);
      for (const article of articles) {
        const original = publishedArticle(article.id)!;
        assert.notEqual(article.title, original.title, `${locale} ${article.id} is translated`);
        const { html, toc } = renderLocalizedArticle(article, locale);
        assert.deepEqual(toc.map((entry) => entry.id), renderArticle(original.body).toc.map((entry) => entry.id), `${locale} ${article.id}`);
        assert.doesNotMatch(html, /href="\/docs\//, `${locale} ${article.id} links stay in its language`);
      }
      assert.deepEqual(docsPageTree(locale).children.map((node) => node.name), docGroups(locale).map((group) => group.title));
    }
    const translations = { zh: [{ id: "a", title: "甲", summary: "摘要。", body: "## 功能说明\n\n文字。" }] };
    const sample = [{ id: "a", title: "A", summary: "S.", category: "billing", body: "## What it does\n\nText." }, { id: "b", title: "B", summary: "T.", category: "billing", body: "" }];
    assert.deepEqual(localizedArticles("zh", sample, translations).map((article) => article.title), ["甲", "B"], "a missing translation falls back to English");
    assert.equal(localizedArticle("internal-or-unknown", "zh"), undefined);
  });
});

describe("Docs sidebar, cards and search", () => {
  it("build the sidebar as one open folder per group, articles in Docs order, what Setall is first", () => {
    const tree = docsPageTree("en");
    assert.deepEqual(
      tree.children.map((node) => [node.type, node.name]),
      docGroups("en").map((group) => ["folder", group.title]),
    );
    const pages = tree.children.flatMap((node) => (node.type === "folder" ? node.children : []));
    assert.deepEqual(pages.map((page) => (page.type === "page" ? page.url : null)), publishedIds().map(docHref));
    assert.equal(pages[0].name, "What Setall is");
    const chinese = docsPageTree("zh").children.flatMap((node) => (node.type === "folder" ? node.children : []));
    assert.deepEqual(chinese.map((page) => (page.type === "page" ? page.url : null)), publishedIds().map((id) => `/zh/docs/${id}`));
    assert.ok(tree.children.every((node) => node.type === "folder" && node.defaultOpen && node.children.length > 0));
  });

  it("shorten a summary to its first clause, at most one line", () => {
    assert.equal(shortSummary("Setall is your team's shared AI coworker. Each member talks to it privately."), "Setall is your team's shared AI coworker");
    assert.equal(shortSummary("From sign-up to your first result: sign in, create a team."), "From sign-up to your first result");
    const long = shortSummary("Setall looks up current outside information, such as web search, companies, prices, social media and finance, quoting the price.");
    assert.ok(long.length <= 91 && long.endsWith("…") && !long.includes(",…"), long);
    for (const article of publishedArticles()) assert.ok(shortSummary(article.summary).length <= 91, article.id);
    assert.equal(shortSummary("Setall 是你团队共用的 AI 同事。每个成员都可以私下和它聊。"), "Setall 是你团队共用的 AI 同事");
    for (const article of localizedArticles("zh")) assert.ok(shortSummary(article.summary).length <= 46, article.id);
  });

  it("index only published articles in each language, with their group and the page's H2 anchors", async () => {
    const manual = await compileManual(root);
    const hidden = manual.topics.filter((entry: { visibility: string; status: string }) => entry.visibility !== "public" || entry.status !== "shipped");
    for (const locale of DOCS_LOCALES) {
      const indexes = docsSearchIndexes(locale);
      assert.deepEqual(indexes.map((index) => index.url), publishedIds().map((id) => docUrl(id, locale)));
      assert.ok(indexes.every((index) => index.locale === locale));
      for (const entry of hidden) assert.ok(!indexes.some((index) => index.id === `${locale}:${entry.id}`), entry.id);
      for (const index of indexes) {
        const article = localizedArticle(index.id.slice(locale.length + 1), locale)!;
        assert.equal(index.title, article.title);
        assert.equal(index.description, article.summary);
        assert.deepEqual(index.breadcrumbs, [docGroups(locale).find((group) => group.category === article.category)!.title]);
        assert.deepEqual(index.structuredData.headings, renderLocalizedArticle(article, locale).toc.map(({ id, text }) => ({ id, content: text })));
        assert.ok(index.structuredData.contents.length > 0, index.id);
      }
    }
    const [one] = docsSearchIndexes("en", [{ id: "a", title: "A", summary: "S.", category: "billing", body: "Intro *text*.\n\n## Limits & more\n\n- One &amp; two\n- <b>x</b>" }]);
    assert.deepEqual(one.structuredData, {
      headings: [{ id: "limits-more", content: "Limits & more" }],
      contents: [
        { heading: undefined, content: "Intro text." },
        { heading: "limits-more", content: "One & two" },
        { heading: "limits-more", content: "<b>x</b>" },
      ],
    });
  });
});

describe("llms.txt", () => {
  it("lists every published article under its group with its Markdown address", () => {
    const text = llmsTxt("https://example.test");
    assert.ok(text.startsWith("# Setall\n\n> "));
    for (const group of docGroups("en")) assert.ok(text.includes(`\n## ${group.title}\n`), group.title);
    for (const article of publishedArticles()) {
      assert.ok(text.includes(`- [${article.title}](https://example.test/docs/${article.id}.md): ${article.summary}\n`), article.id);
    }
    assert.equal(text.match(/^- \[/gm)?.length, publishedIds().length);
  });

  it("puts every published article's Markdown in llms-full.txt and nothing else", async () => {
    const full = llmsFullTxt();
    for (const article of publishedArticles()) assert.ok(full.includes(articleMarkdown(article)), article.id);
    const manual = await compileManual(root);
    for (const hidden of manual.topics.filter((entry: { visibility: string; status: string }) => entry.visibility !== "public" || entry.status !== "shipped")) {
      assert.ok(!full.includes(`# ${hidden.title}\n`), hidden.id);
      assert.ok(!llmsTxt(SITE_ORIGIN).includes(`/docs/${hidden.id}.md`), hidden.id);
    }
  });
});

describe("Docs addresses", () => {
  it("exist in English, Chinese, Portuguese and German", () => {
    assert.deepEqual([...DOCS_LOCALES], ["en", "zh", "pt-BR", "de"]);
    assert.deepEqual(hreflang("/docs/memory", DOCS_LOCALES), { en: "/docs/memory", "zh-Hans": "/zh/docs/memory", "pt-BR": "/pt-br/docs/memory", de: "/de/docs/memory", "x-default": "/docs/memory" });
    const metadata = publicPageMetadata({ path: "/docs/memory", locale: "zh", locales: DOCS_LOCALES, title: "t", description: "d" });
    assert.equal(metadata.alternates?.canonical, "/zh/docs/memory");
  });

  it("rewrite /docs/<id>.md to the internal Markdown route with its language", () => {
    assert.equal(docsMarkdownRewrite("/docs/memory.md"), "/en/docs-markdown/memory");
    assert.equal(docsMarkdownRewrite("/zh/docs/memory.md"), "/zh/docs-markdown/memory");
    assert.equal(docsMarkdownRewrite("/pt-br/docs/memory.md"), "/pt-BR/docs-markdown/memory");
    assert.equal(docsMarkdownRewrite("/de/docs/memory.md"), "/de/docs-markdown/memory");
    assert.equal(docsMarkdownRewrite("/fr/docs/memory.md"), null);
    assert.equal(docsMarkdownRewrite("/docs/memory"), null);
    assert.equal(docsMarkdownRewrite("/docs/a/b.md"), null);
  });

  it("list the index and every published article in the sitemap, in every Docs language", () => {
    const urls = sitemap().map((entry) => entry.url);
    const docs = urls.filter((url) => /\/docs(\/|$)/.test(url));
    const expected = DOCS_LOCALES.flatMap((locale) => [`${SITE_ORIGIN}${locale === "en" ? "" : locale === "zh" ? "/zh" : locale === "de" ? "/de" : "/pt-br"}/docs`, ...publishedIds().map((id) => `${SITE_ORIGIN}${docUrl(id, locale)}`)]);
    assert.deepEqual(docs.sort(), expected.sort());
    const entry = sitemap().find((item) => item.url === `${SITE_ORIGIN}/docs`);
    assert.deepEqual(entry?.alternates?.languages, { en: `${SITE_ORIGIN}/docs`, "zh-Hans": `${SITE_ORIGIN}/zh/docs`, "pt-BR": `${SITE_ORIGIN}/pt-br/docs`, de: `${SITE_ORIGIN}/de/docs`, "x-default": `${SITE_ORIGIN}/docs` });
  });
});
