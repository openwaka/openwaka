import type { MetadataRoute } from "next";
import { hreflang, localePath, type PublicPath } from "@/i18n/metadata";
import { routing } from "@/i18n/routing";
import type { Locale } from "@/lib/locale";
import { listAutomationTemplates } from "@/lib/automation-templates";
import { applicationUrl } from "@/lib/partner-program";
import { EXPERTS_PATH, DOCS_LOCALES, DOCS_PATH, docHref, INFO_PATHS, PLAYBOOKS_PATH, PRICING_PATH, PRODUCT_OVERVIEW, SLACK_PATH, TEAMS_PATH, TEMPLATES_PATH, SOLUTION_PAGES, solutionHref } from "@/lib/landing-path";
import { publishedIds } from "@/lib/product-docs";
import { SITE_ORIGIN } from "@/lib/site";
import { SKILL_SOLUTION_SLUGS, skillSolutionHref } from "@/lib/skill-solutions";

const absolute = (path: string) => `${SITE_ORIGIN}${path === "/" ? "" : path}`;

/**
 * Every language version of every public page, each with the full set of language alternates (`xhtml:link`), as
 * https://developers.google.com/search/docs/specialty/international/localized-versions#sitemap describes. No invented
 * modification times. The product documentation is listed only in the languages it is written in (DOCS_LOCALES).
 */
export default function sitemap(): MetadataRoute.Sitemap {
  const paths: PublicPath[] = [
    "/",
    PRODUCT_OVERVIEW,
    PRICING_PATH,
    SLACK_PATH,
    TEAMS_PATH,
    ...SOLUTION_PAGES.map(solutionHref),
    PLAYBOOKS_PATH,
    TEMPLATES_PATH,
    ...listAutomationTemplates().map(item => `${TEMPLATES_PATH}/${item.id}` as const),
    "/integrations",
    ...SKILL_SOLUTION_SLUGS.map(skillSolutionHref),
    ...INFO_PATHS,
  ];
  if (applicationUrl) paths.push(EXPERTS_PATH);
  const docs: PublicPath[] = [DOCS_PATH, ...publishedIds().map(docHref)];
  const entries = (path: PublicPath, locales: readonly Locale[]) => {
    const languages = Object.fromEntries(Object.entries(hreflang(path, locales)).map(([lang, href]) => [lang, absolute(href)]));
    return locales.map((locale) => ({ url: absolute(localePath(path, locale)), alternates: { languages } }));
  };
  return [...paths.flatMap((path) => entries(path, routing.locales)), ...docs.flatMap((path) => entries(path, DOCS_LOCALES))];
}
