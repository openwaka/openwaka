import type { Locale } from "@/lib/locale";

/**
 * Skills whose article stays off the public site: no `/solutions/<slug>` page and no menu, footer, library or sitemap
 * entry. The skill and its card in the workbench gallery are unchanged. Remove a slug to publish its article again.
 */
export const UNPUBLISHED_SOLUTION_SLUGS: ReadonlySet<string> = new Set(["cn-content-research"]);

/** Localized public path for a skill solution article (safe to call from client workbench components). */
export function skillSolutionLocalePath(slug: string, locale: Locale): string {
  const prefix = locale === "en" ? "" : locale === "pt-BR" ? "/pt-br" : `/${locale}`;
  return `${prefix}/solutions/${slug}`;
}
