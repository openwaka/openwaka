import bundle from "@/lib/generated/skill-solutions.json";
import { loginHref } from "@/lib/auth/post-auth-destination";
import type { SolutionPageId } from "@/lib/landing-path";
import type { Locale } from "@/lib/locale";
import type { PlaybookCategory } from "@/lib/skill-categories";

type SkillSolutionSetup = "aisa" | "ready";

type SkillSolutionPoint = {
  h: string;
  b: string;
};

type SkillSolutionStep = {
  title: string;
  body: string;
};

type SkillSolutionTable = {
  columns: readonly string[];
  rows: readonly (readonly string[])[];
};

type SkillSolutionImage = {
  src: string;
  alt: string;
  caption?: string;
};

type SkillSolutionFaq = {
  q: string;
  a: string;
};

type SkillSolutionLocale = {
  title: string;
  tagline: string;
  /** One short line for menus; `tagline` is the longer search description. */
  blurb: string;
  deliverable: string;
  cover?: { src: string; alt: string };
  ogImage?: string;
  prompts: readonly string[];
  problem: {
    heading: string;
    paragraphs: readonly string[];
    points: readonly SkillSolutionPoint[];
  };
  howItWorks: {
    heading: string;
    steps: readonly SkillSolutionStep[];
  };
  whatYouGet: {
    heading: string;
    paragraphs: readonly string[];
    bullets: readonly string[];
    table: SkillSolutionTable | null;
    images: readonly SkillSolutionImage[];
  };
  faq: readonly SkillSolutionFaq[];
  cta: {
    label: string;
    heading: string;
    body: string;
  };
};

export type SkillSolution = {
  slug: string;
  category: PlaybookCategory;
  setup: SkillSolutionSetup;
  featured: boolean;
  order: number;
  audiences: readonly SolutionPageId[];
  locales: Record<Locale, SkillSolutionLocale>;
};

type CompiledBundle = {
  schemaVersion: number;
  skills: Record<string, SkillSolution>;
};

const compiled = bundle as unknown as CompiledBundle;
const solutionsBySlug: Record<string, SkillSolution> = compiled.skills;

/**
 * Skills whose article stays off the public site: no `/solutions/<slug>` page and no menu, footer, library or sitemap
 * entry. The skill and its card in the workbench gallery are unchanged. Remove a slug to publish its article again.
 */
const UNPUBLISHED_SOLUTION_SLUGS: ReadonlySet<string> = new Set(["cn-content-research"]);

/** Every skill with a compiled `skills/<slug>/solution.md`, published or not: the source of the workbench gallery's cards. */
export const COMPILED_SOLUTION_SLUGS: readonly string[] = Object.keys(solutionsBySlug);

export function compiledSolutionOf(slug: string): SkillSolution | undefined {
  return Object.hasOwn(solutionsBySlug, slug) ? solutionsBySlug[slug] : undefined;
}

/** Every published skill solution article, ordered by `order` then slug. */
export const SKILL_SOLUTIONS: readonly SkillSolution[] = Object.values(solutionsBySlug)
  .filter((solution) => !UNPUBLISHED_SOLUTION_SLUGS.has(solution.slug))
  .sort((a, b) => (a.order !== b.order ? a.order - b.order : a.slug.localeCompare(b.slug)));

/** Slugs routed under `/solutions/<slug>` alongside the audience pages. */
export const SKILL_SOLUTION_SLUGS: readonly string[] = SKILL_SOLUTIONS.map((solution) => solution.slug);

export function isSkillSolutionPage(value: unknown): value is string {
  return typeof value === "string" && SKILL_SOLUTION_SLUGS.includes(value);
}

/** A published article by its slug. */
export function skillSolutionOf(slug: string): SkillSolution | undefined {
  return isSkillSolutionPage(slug) ? solutionsBySlug[slug] : undefined;
}

/** Skill solution articles tagged for a given audience solution page (`/solutions/<audience>`). */
export function skillSolutionsForAudience(audience: SolutionPageId): readonly SkillSolution[] {
  return SKILL_SOLUTIONS.filter((solution) => solution.audiences.includes(audience));
}

/** English (unprefixed) public path for a skill solution article. */
export function skillSolutionHref(slug: string): `/solutions/${string}` {
  return `/solutions/${slug}`;
}

/** Localized public path for a skill solution article (safe to call from client workbench components). */
export function skillSolutionLocalePath(slug: string, locale: Locale): string {
  const prefix = locale === "en" ? "" : locale === "pt-BR" ? "/pt-br" : `/${locale}`;
  return `${prefix}/solutions/${slug}`;
}

/** SEO title for a skill solution article page. */
export function skillSolutionMetaTitle(solution: SkillSolution, locale: Locale): string {
  return `${solution.locales[locale].title} · Setall`;
}

/**
 * Target href for a skill solution CTA ("Try it in OpenWaka") or clickable example prompt.
 * Signed-in users land directly in `/chat?prompt=/<slug> <prompt>`; logged-out visitors go through
 * `/login?next=...` so the prefilled skill prompt survives sign-in.
 */
export function skillSolutionCtaHref(slug: string, prompt: string | undefined, signedIn: boolean): string {
  const text = prompt?.trim() ? `/${slug} ${prompt.trim()}` : `/${slug} `;
  const chatTarget = `/chat?${new URLSearchParams({ prompt: text }).toString()}`;
  return signedIn ? chatTarget : loginHref(chatTarget);
}
