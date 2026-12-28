import { DocsLayout } from "fumadocs-ui/layouts/notebook";
import type { Metadata } from "next";
import { localePath } from "@/i18n/metadata";
import { DocsProvider } from "@/components/docs/docs-provider";
import { HtmlDocument, ROOT_METADATA } from "@/components/html-document";
import { DubReferralScript } from "@/components/landing/dub-referral-script";
import { EntryLink } from "@/components/landing/entry-link";
import { WakaMark } from "@/components/waka-mark";
import { DOCS_LOCALES, type DocsLocale } from "@/lib/landing-path";
import { htmlLanguage } from "@/lib/locale";
import { DOCS_COPY, DOCS_SEARCH_API, DOCS_UI_TRANSLATIONS, docGroups, docsIndexUrl, docsPageTree, docUrl } from "@/lib/product-docs";
import "@/app/docs.css";
import "@/components/landing/early-access.css";
import { applicationRequired } from "@/lib/early-access-config";
import { EARLY_ACCESS_COPY } from "@/components/landing/early-access-copy";
import { EarlyAccessBanner, EarlyAccessProvider } from "@/components/landing/early-access";

/**
 * Root layout of the product documentation (`/docs`, `/docs/<id>`), one prerendered tree per DOCS_LOCALES language; other
 * prefixes (`/zh/docs`) are 404s. It is a root layout of its own, beside the public pages' `app/(landing)/[locale]`, so
 * Fumadocs' stylesheet (app/docs.css) and its light/dark theme stay on these pages: leaving the Docs is a full page load.
 *
 * Fumadocs UI's notebook layout: a top bar (Waka mark and "Docs", search on ⌘K, a link to the site, the entry button, the
 * language switcher and the theme switch), the groups and articles in the sidebar (a drawer on phones) and the page with its
 * table of contents.
 */
export const dynamicParams = false;

export function generateStaticParams(): { locale: DocsLocale }[] {
  return DOCS_LOCALES.map((locale) => ({ locale }));
}

export const metadata: Metadata = ROOT_METADATA;

export default async function ProductDocsLayout({ children, params }: { children: React.ReactNode; params: Promise<{ locale: string }> }) {
  const locale = (await params).locale as DocsLocale;
  const copy = DOCS_COPY[locale];
  const docs = (
      <DocsProvider
        locale={locale}
        translations={DOCS_UI_TRANSLATIONS[locale]}
        searchApi={DOCS_SEARCH_API}
        searchLinks={docGroups(locale)[0].articles.slice(0, 2).map((article): [string, string] => [article.title, docUrl(article.id, locale)])}
      >
        <DocsLayout
          tree={docsPageTree(locale)}
          nav={{
            mode: "top",
            url: docsIndexUrl(locale),
            title: (
              <>
                <WakaMark className="size-6" />
                <span className="text-[15px] font-semibold tracking-[-0.01em]">{copy.docs}</span>
              </>
            ),
          }}
          links={[
            { text: copy.home, url: localePath("/", locale), active: "none" },
            {
              type: "custom",
              children: (
                <EntryLink
                  placement="navigation"
                  start={copy.start}
                  openConsole={copy.openConsole}
                  arrow={false}
                  className="inline-flex h-8 items-center rounded-md bg-fd-primary px-3 text-sm font-medium text-fd-primary-foreground transition-colors hover:bg-fd-primary/90"
                />
              ),
            },
          ]}
          themeSwitch={{ mode: "light-dark-system" }}
          sidebar={{ collapsible: false }}
        >
          {children}
        </DocsLayout>
      </DocsProvider>
  );
  return (
    <HtmlDocument lang={htmlLanguage(locale)} bodyClassName="flex min-h-screen flex-col">
      <DubReferralScript />
      {applicationRequired() ? (
        <EarlyAccessProvider value={{ locale, copy: EARLY_ACCESS_COPY[locale] }}>
          <EarlyAccessBanner />
          {docs}
        </EarlyAccessProvider>
      ) : docs}
    </HtmlDocument>
  );
}
