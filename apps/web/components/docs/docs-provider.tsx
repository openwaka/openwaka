"use client";

import { trackProductEvent } from "@/lib/analytics/product-client";

import { useEffect, useRef } from "react";
import { useSearch } from "fumadocs-ui/components/dialog/search";
import { FrameworkProvider, type Framework } from "fumadocs-core/framework";
import { RootProvider } from "fumadocs-ui/provider/base";
import Link from "next/link";
import { useParams, usePathname, useRouter } from "next/navigation";
import { localePrefix } from "@/i18n/routing";
import { DOCS_LOCALES, type DocsLocale } from "@/lib/landing-path";
import { LOCALE_LABELS } from "@/lib/locale";
import { rememberLocale } from "@/lib/locale-preference";

const LANGUAGES = DOCS_LOCALES.map((locale) => ({ locale, name: LOCALE_LABELS[locale] }));

// The prerender sees /en/docs or /pt-BR/docs, while the browser and page tree use /docs or /pt-br/docs.
// Match the same article on both sides so the breadcrumb, TOC and adjacent links hydrate together.
function useDocsPathname() {
  return usePathname().replace(/^\/(en|pt-BR)(?=\/docs(?:\/|$))/, (_, code: DocsLocale) => localePrefix(code));
}

function SearchObservation({ locale }: { locale: DocsLocale }) {
  const { data, search, open, isLoading, error } = useSearch();
  const reported = useRef<typeof data>(undefined);
  useEffect(() => {
    if (!open || !data || !search.trim() || search !== data.query || isLoading || error || reported.current === data) return;
    reported.current = data;
    const count = data.items.length;
    trackProductEvent("waka_docs_search_finished", { surface: "docs", locale, result_band: count === 0 ? "none" : count === 1 ? "one" : count <= 5 ? "few" : "many" });
  }, [open, data, search, isLoading, error, locale]);
  return null;
}

const DocsLink: Framework["Link"] = ({ href, ...props }) => href ? <Link href={href} {...props} /> : <a {...props} />;

/**
 * Fumadocs' provider for the Docs: theme, search (its dialog sends `locale`, so results come from this language), Fumadocs'
 * own labels in this language, and the header's language switcher, which opens the same page in the language picked
 * (`/docs/memory` → `/zh/docs/memory`, a full page load) and remembers the choice like the site's other language links.
 */
export function DocsProvider({
  locale,
  translations,
  searchApi,
  searchLinks,
  children,
}: {
  locale: DocsLocale;
  translations: Record<string, string>;
  searchApi: string;
  searchLinks: [string, string][];
  children: React.ReactNode;
}) {
  const pathname = useDocsPathname();
  const changeLocale = (next: string) => {
    const target = LANGUAGES.find((language) => language.locale === next)?.locale;
    if (!target || target === locale) return;
    const path = pathname.slice(localePrefix(locale).length) || "/";
    rememberLocale(target);
    // A full page load, like the site's other language links: the root layout's <html lang> and Fumadocs' theme script
    // belong to the language, and a client-side switch would re-render that script.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full load is the point here
    window.location.assign(`${localePrefix(target)}${path}${window.location.hash}`);
  };
  return (
    <FrameworkProvider usePathname={useDocsPathname} useRouter={useRouter} useParams={useParams} Link={DocsLink}>
      <RootProvider
        theme={{ storageKey: "waka-docs-theme" }}
        search={{ options: { api: searchApi, footer: <SearchObservation locale={locale} /> }, links: searchLinks }}
        i18n={{ locale, locales: LANGUAGES, translations, onLocaleChange: changeLocale }}
      >
        {children}
      </RootProvider>
    </FrameworkProvider>
  );
}
