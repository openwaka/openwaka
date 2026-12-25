import { buttonVariants } from "fumadocs-ui/components/ui/button";
import { DocsBody, DocsDescription, DocsPage, DocsTitle, MarkdownCopyButton } from "fumadocs-ui/layouts/notebook/page";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { OpenInAi } from "@/components/docs/open-in-ai";
import { keepWords } from "@/components/landing/keep-words";
import { publicPageMetadata } from "@/i18n/metadata";
import { DOCS_LOCALES, docHref, docMarkdownHref, type DocsLocale } from "@/lib/landing-path";
import { DOCS_COPY, localizedArticle, publishedIds, renderLocalizedArticle } from "@/lib/product-docs";
import { SITE_ORIGIN } from "@/lib/site";

/** A product documentation article, `/docs/<id>`, prerendered for each published article in every Docs language. */
export const dynamicParams = false;

export function generateStaticParams(): { topic: string }[] {
  return publishedIds().map((topic) => ({ topic }));
}

type Params = { params: Promise<{ locale: string; topic: string }> };

async function resolve(params: Params["params"]) {
  const { locale, topic } = await params;
  const article = localizedArticle(topic, locale as DocsLocale);
  if (!article) notFound();
  return { locale: locale as DocsLocale, article };
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { locale, article } = await resolve(params);
  return publicPageMetadata({
    path: docHref(article.id),
    locale,
    locales: DOCS_LOCALES,
    title: `${article.title} · ${DOCS_COPY[locale].siteTitle}`,
    description: article.summary,
  });
}

/**
 * The article: title, summary, page actions, then the server-rendered body. The table of contents follows the H2 anchors
 * (the same in every language) and marks the section in view; the footer links the previous and next article in sidebar
 * order. The Markdown is English only, so Copy Markdown and "View as Markdown" are on the English page; every language can
 * ask ChatGPT or Claude to read the article (its English Markdown), and they answer in the reader's language.
 */
export default async function DocsArticlePage({ params }: Params) {
  const { locale, article } = await resolve(params);
  const copy = DOCS_COPY[locale];
  const { html, toc } = renderLocalizedArticle(article, locale);
  const markdown = docMarkdownHref(article.id);
  return (
    <DocsPage toc={toc.map((entry) => ({ title: entry.text, url: `#${entry.id}`, depth: 2 }))}>
      <DocsTitle>{keepWords(article.title)}</DocsTitle>
      <DocsDescription className="mb-0">{article.summary}</DocsDescription>
      <div className="flex flex-wrap items-center gap-2 border-b pb-6">
        {locale === "en" && (
          <>
            <MarkdownCopyButton markdownUrl={markdown} />
            <a href={markdown} className={buttonVariants({ variant: "secondary", size: "sm" })}>View as Markdown</a>
          </>
        )}
        <OpenInAi label={copy.openIn} markdownUrl={`${SITE_ORIGIN}${markdown}`} prompt={copy.askPrompt} />
      </div>
      <DocsBody className="[&_h2]:scroll-mt-24" dangerouslySetInnerHTML={{ __html: html }} />
    </DocsPage>
  );
}
