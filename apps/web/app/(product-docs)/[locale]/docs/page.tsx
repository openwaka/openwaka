import { Illustration } from "@/components/landing/illustration";
import { keepWords } from "@/components/landing/keep-words";
import { Card, Cards } from "fumadocs-ui/components/card";
import { DocsDescription, DocsPage, DocsTitle } from "fumadocs-ui/layouts/notebook/page";
import type { Metadata } from "next";
import { publicPageMetadata } from "@/i18n/metadata";
import { DOCS_LOCALES, DOCS_PATH, type DocsLocale } from "@/lib/landing-path";
import { DOCS_COPY, docGroups, docUrl, shortSummary } from "@/lib/product-docs";

/** The product documentation index, `/docs`: a short intro, then each group's articles as cards with a one-line description. */
type Params = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const locale = (await params).locale as DocsLocale;
  const copy = DOCS_COPY[locale];
  return publicPageMetadata({ path: DOCS_PATH, locale, locales: DOCS_LOCALES, title: copy.siteTitle, description: copy.indexDescription });
}

export default async function DocsIndexPage({ params }: Params) {
  const locale = (await params).locale as DocsLocale;
  const copy = DOCS_COPY[locale];
  return (
    <DocsPage full breadcrumb={{ enabled: false }} footer={{ enabled: false }} tableOfContent={{ enabled: false }} tableOfContentPopover={{ enabled: false }}>
      <div className="flex items-center justify-between gap-4">
        <div>
          <DocsTitle>{keepWords(copy.indexTitle)}</DocsTitle>
          <DocsDescription className="mb-0 max-w-[680px]">{copy.indexLead}</DocsDescription>
        </div>
        <Illustration scene="library" className="docs-art" eager />
      </div>
      <p className="flex flex-wrap gap-x-3 text-xs text-fd-muted-foreground">
        <span>{copy.forAgents}:</span>
        <a href="/llms.txt" className="font-mono underline-offset-4 hover:text-fd-foreground hover:underline">llms.txt</a>
        <a href="/llms-full.txt" className="font-mono underline-offset-4 hover:text-fd-foreground hover:underline">llms-full.txt</a>
      </p>
      <div className="mt-6 flex flex-col gap-10">
        {docGroups(locale).map((group) => (
          <section key={group.category} aria-labelledby={`group-${group.category}`} className="flex flex-col gap-3">
            <h2 id={`group-${group.category}`} className="text-sm font-semibold text-fd-muted-foreground">{keepWords(group.title)}</h2>
            <Cards className="lg:grid-cols-3">
              {group.articles.map((article) => (
                <Card key={article.id} href={docUrl(article.id, locale)} title={keepWords(article.title)} description={shortSummary(article.summary)} />
              ))}
            </Cards>
          </section>
        ))}
      </div>
    </DocsPage>
  );
}
