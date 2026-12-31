import type { Metadata } from "next";
import { getPathname } from "@/i18n/navigation";
import { routing } from "@/i18n/routing";
import headlines from "@/i18n/share-cards.json";
import { htmlLanguage, type Locale } from "@/lib/locale";
import { OPEN_GRAPH_LOCALES } from "@/lib/site";

/** The public pages, by their English (unprefixed) path. */
export type PublicPath =
  | "/"
  | "/product"
  | "/pricing"
  | "/experts"
  | "/slack"
  | "/teams"
  | `/solutions/${string}`
  | `/for/${string}`
  | "/templates"
  | `/templates/${string}`
  | "/playbooks"
  | "/integrations"
  | "/privacy"
  | "/terms"
  | "/support"
  | "/security"
  | "/delete-account"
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

/** Docs articles share their localized guide cover. New playbooks can ship before their artwork. */
function shareImage(path: PublicPath, locale: Locale) {
  const fallback = path.startsWith("/docs/") ? "/docs" : path.startsWith("/solutions/") ? "/playbooks" : "/";
  const page = Object.hasOwn(headlines, path) ? path as keyof typeof headlines : fallback;
  const lines = headlines[page][locale];
  const headline = lines.replace(/-\n/g, "").replace(/\n/g, locale === "zh" && !lines.startsWith("Setall") ? "" : " ");
  return {
    url: `/og/${locale.toLowerCase()}${page === "/" ? "/home" : page}.jpg`,
    width: 1200,
    height: 630,
    type: "image/jpeg",
    alt: headline.startsWith("Setall") ? headline : `Setall · ${headline}`,
  };
}

/** Canonical, language alternates and Open Graph for one language version of a public page in `locales` (default: all). */
export function publicPageMetadata({
  path,
  locale,
  title,
  description,
  locales = routing.locales,
  ogImage,
}: {
  path: PublicPath;
  locale: Locale;
  title: string;
  description: string;
  locales?: readonly Locale[];
  ogImage?: string;
}): Metadata {
  const url = localePath(path, locale);
  const images = [ogImage ? { url: ogImage, alt: title } : shareImage(path, locale)];
  return {
    title,
    description,
    alternates: { canonical: url, languages: hreflang(path, locales) },
    twitter: { card: "summary_large_image", title, description, images },
    openGraph: {
      type: "website",
      siteName: "Setall",
      title,
      description,
      url,
      images,
      locale: OPEN_GRAPH_LOCALES[locale],
      alternateLocale: locales.filter((other) => other !== locale).map((other) => OPEN_GRAPH_LOCALES[other]),
    },
  };
}
