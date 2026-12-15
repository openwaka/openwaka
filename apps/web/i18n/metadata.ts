import type { Metadata } from "next";
import { getPathname } from "@/i18n/navigation";
import { routing } from "@/i18n/routing";
import { htmlLanguage, type Locale } from "@/lib/locale";
import { OPEN_GRAPH_LOCALES } from "@/lib/site";

/** The public pages, by their English (unprefixed) path. */
export type PublicPath =
  | "/"
  | "/product"
  | "/pricing"
  | `/solutions/${string}`
  | "/playbooks"
  | "/integrations"
  | "/privacy"
  | "/terms"
  | "/support"
  | "/security"
  | "/docs"
  | `/docs/${string}`;

/** A public page's address in one language, relative to the site origin: `/`, `/zh`, `/pt-br/solutions/agencies`. */
export function localePath(path: PublicPath, locale: Locale): string {
  return getPathname({ href: path, locale });
}

/**
 * `hreflang` → address for every language version, plus `x-default` (English, which is also `/` itself). Each version lists
 * itself and all the others, as https://developers.google.com/search/docs/specialty/international/localized-versions asks.
 * `locales` narrows the list for a page that exists in fewer languages (the Docs).
 */
export function hreflang(path: PublicPath, locales: readonly Locale[] = routing.locales): Record<string, string> {
  return {
    ...Object.fromEntries(locales.map((locale) => [htmlLanguage(locale), localePath(path, locale)])),
    "x-default": localePath(path, routing.defaultLocale),
  };
}

/** Canonical, language alternates and Open Graph for one language version of a public page in `locales` (default: all). */
export function publicPageMetadata({
  path,
  locale,
  title,
  description,
  locales = routing.locales,
}: {
  path: PublicPath;
  locale: Locale;
  title: string;
  description: string;
  locales?: readonly Locale[];
}): Metadata {
  const url = localePath(path, locale);
  return {
    title,
    description,
    alternates: { canonical: url, languages: hreflang(path, locales) },
    openGraph: {
      type: "website",
      siteName: "Waka",
      title,
      description,
      url,
      images: [{
        url: "/waka-og.png",
        width: 1731,
        height: 909,
        type: "image/png",
        alt: "OpenWaka, an AI coworker for your team",
      }],
      locale: OPEN_GRAPH_LOCALES[locale],
      alternateLocale: locales.filter((other) => other !== locale).map((other) => OPEN_GRAPH_LOCALES[other]),
    },
  };
}
