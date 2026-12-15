import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { getLandingMessages } from "@/components/landing/messages";
import { SolutionPageView } from "@/components/landing/product-view";
import { SkillSolutionPageView } from "@/components/landing/skill-solution-view";
import { localePath, publicPageMetadata } from "@/i18n/metadata";
import { isSolutionPage, SOLUTION_PAGES, solutionHref, type SolutionPageId } from "@/lib/landing-path";
import { htmlLanguage, type Locale } from "@/lib/locale";
import { SITE_ORIGIN } from "@/lib/site";
import {
  SKILL_SOLUTION_SLUGS,
  skillSolutionHref,
  skillSolutionMetaTitle,
  skillSolutionOf,
  type SkillSolution,
} from "@/lib/skill-solutions";

/**
 * Audience solution pages (`/solutions/agencies`, …) and skill solution articles (`/solutions/amazon-category-report`, …),
 * statically prerendered for every language (`/solutions/…`, `/zh/solutions/…`, `/pt-br/solutions/…`).
 */
export const dynamicParams = false;

export function generateStaticParams(): { page: string }[] {
  return [...SOLUTION_PAGES, ...SKILL_SOLUTION_SLUGS].map((page) => ({ page }));
}

type Params = { params: Promise<{ locale: string; page: string }> };

type ResolvedSolution =
  | { kind: "audience"; locale: Locale; page: SolutionPageId }
  | { kind: "skill"; locale: Locale; solution: SkillSolution };

async function resolve(params: Params["params"]): Promise<ResolvedSolution> {
  const { locale, page } = await params;
  if (isSolutionPage(page)) return { kind: "audience", locale: locale as Locale, page };
  const solution = skillSolutionOf(page);
  if (solution) return { kind: "skill", locale: locale as Locale, solution };
  notFound();
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const resolved = await resolve(params);
  if (resolved.kind === "audience") {
    const t = await getTranslations(`Meta.solutions.${resolved.page}`);
    return publicPageMetadata({ path: solutionHref(resolved.page), locale: resolved.locale, title: t("title"), description: t("description") });
  }
  const { locale, solution } = resolved;
  const copy = solution.locales[locale];
  return publicPageMetadata({
    path: skillSolutionHref(solution.slug),
    locale,
    title: skillSolutionMetaTitle(solution, locale),
    description: copy.tagline,
    ogImage: copy.ogImage,
  });
}

export default async function SolutionPage({ params }: Params) {
  const resolved = await resolve(params);
  if (resolved.kind === "audience") {
    const { locale, page } = resolved;
    const { product } = await getLandingMessages();
    const faq = {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      url: `${SITE_ORIGIN}${localePath(solutionHref(page), locale)}`,
      inLanguage: htmlLanguage(locale),
      mainEntity: product.solutions[page].faq.map((item) => ({
        "@type": "Question",
        name: item.q,
        acceptedAnswer: { "@type": "Answer", text: item.a },
      })),
    };
    return (
      <>
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faq).replace(/</g, "\\u003c") }} />
        <SolutionPageView locale={locale} page={page} />
      </>
    );
  }

  const { locale, solution } = resolved;
  const copy = solution.locales[locale];
  const faq = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    url: `${SITE_ORIGIN}${localePath(skillSolutionHref(solution.slug), locale)}`,
    inLanguage: htmlLanguage(locale),
    mainEntity: copy.faq.map((item) => ({
      "@type": "Question",
      name: item.q,
      acceptedAnswer: { "@type": "Answer", text: item.a },
    })),
  };
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faq).replace(/</g, "\\u003c") }} />
      <SkillSolutionPageView locale={locale} solution={solution} />
    </>
  );
}
