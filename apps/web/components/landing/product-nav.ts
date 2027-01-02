import type { LandingCopy } from "@/components/landing/copy";
import { PRODUCT_SECTIONS, type ProductMessages } from "@/components/landing/product-copy";
import { localePath, type PublicPath } from "@/i18n/metadata";
import { templateCopy } from "@/lib/automation-template-copy";
import { showPartnerProgram } from "@/lib/partner-program";
import {
  AISA_URL, CONNECTOR_CATALOG_URL, DELETE_ACCOUNT_PATH, DOCS_LOCALES, DOCS_PATH, EXPERTS_PATH, isLegalPath, PLAYBOOKS_PATH, PRICING_PATH, PRIVACY_PATH, PRODUCT_OVERVIEW, SECURITY_PATH,
  SLACK_PATH, SOLUTION_PAGES, solutionHref, SUPPORT_PATH, TEAMS_PATH, TEMPLATES_PATH, TERMS_PATH,
} from "@/lib/landing-path";
import type { Locale } from "@/lib/locale";
import { OPENWAKA_SOCIAL_PROFILES } from "@/lib/site";
import { groupByPlaybookCategory, PLAYBOOK_CATEGORY_COPY } from "@/lib/skill-categories";
import { SKILL_SOLUTIONS, skillSolutionHref } from "@/lib/skill-solutions";

/** One link in a header menu. `href` is the English path (with a `#section` for a part of a page); the header adds the page's language prefix. */
export type NavMenuItem = { href: string; label: string; blurb: string };

/** The most playbooks one category column of the Solutions menu lists; the rest are in the playbook library. */
const MENU_PLAYBOOKS_PER_CATEGORY = 4;

/**
 * The header's Product, Solutions and Resources menus: Product has a featured "Meet Waka" card
 * and the `/product` sections; Solutions has the audience pages beside one column of playbooks per category (the task
 * playbooks among them), and a link to the playbook library;
 * Resources has the Docs, the automation template library, the homepage sections and Support.
 */
export type NavMenus = {
  product: { label: string; overview: NavMenuItem & { link: string }; items: NavMenuItem[]; trust: { label: string; blurb: string } };
  solutions: {
    label: string;
    audiences: { label: string; items: NavMenuItem[] };
    categories: { id: string; label: string; items: NavMenuItem[] }[];
    all: { href: string; label: string };
  };
  resources: {
    label: string;
    /** The Docs, in this language when the Docs have it (DOCS_LOCALES), else in English: a separate site, opened in full. */
    docs: NavMenuItem & { localized: boolean };
    /** The automation template library, under the heading its own page has. */
    templates: { href: string; label: string };
    /** Homepage sections, by their anchor; the header points them at the homepage in this language. */
    sections: { anchor: "#channels" | "#integrations" | "#faq"; label: string; blurb: string }[];
    support: NavMenuItem;
    partners?: NavMenuItem;
  };
};

/** The homepage sections' names, as the header and footer already call them (Landing.nav). */
type SectionNames = { channels: string; integrations: string; faq: string };

/** Built on the server from the page's messages and compiled skill solutions, so the menus need no messages in the browser. */
export function navMenus({ shared, solutions }: ProductMessages, locale: Locale, sections: SectionNames): NavMenus {
  const resources = shared.menu.resources;
  return {
    product: {
      label: shared.menu.product,
      overview: { href: PRODUCT_OVERVIEW, label: shared.menu.overview.menu, blurb: shared.menu.overview.blurb, link: shared.menu.explore },
      items: PRODUCT_SECTIONS.map((id) => ({ href: `${PRODUCT_OVERVIEW}#${id}`, label: shared.menu.sections[id].menu, blurb: shared.menu.sections[id].blurb })),
      trust: { label: shared.menu.trust.menu, blurb: shared.menu.trust.blurb },
    },
    solutions: {
      label: shared.menu.solutions,
      audiences: {
        label: shared.menu.byRole,
        items: SOLUTION_PAGES.map((page) => ({ href: solutionHref(page), label: solutions[page].menu, blurb: solutions[page].blurb })),
      },
      categories: groupByPlaybookCategory(SKILL_SOLUTIONS).map(({ category, items }) => ({
        id: category,
        label: PLAYBOOK_CATEGORY_COPY[category][locale].label,
        items: items.slice(0, MENU_PLAYBOOKS_PER_CATEGORY).map((solution) => ({
          href: skillSolutionHref(solution.slug),
          label: solution.locales[locale].title,
          blurb: solution.locales[locale].blurb,
        })),
      })),
      all: { href: PLAYBOOKS_PATH, label: shared.playbooks.all },
    },
    resources: {
      label: resources.label,
      docs: { href: DOCS_PATH, label: resources.docs.menu, blurb: resources.docs.blurb, localized: (DOCS_LOCALES as readonly Locale[]).includes(locale) },
      templates: { href: TEMPLATES_PATH, label: templateCopy[locale].heading },
      sections: [
        { anchor: "#channels", label: sections.channels, blurb: resources.channels },
        { anchor: "#integrations", label: sections.integrations, blurb: resources.integrations },
        { anchor: "#faq", label: sections.faq, blurb: resources.faq },
      ],
      partners: showPartnerProgram ? { href: EXPERTS_PATH, label: resources.partners.menu, blurb: resources.partners.blurb } : undefined,
      support: { href: SUPPORT_PATH, label: resources.support.menu, blurb: resources.support.blurb },
    },
  };
}

/** One column of the footer. A link to a public page is its address in the page's language. */
export type FooterColumn = { title: string; showArrow?: boolean; links: { href: string; label: string; external?: boolean }[] };

/**
 * The footer's link columns on the page at `path`: product, solutions, resources, company and social profiles. Every page
 * in the sitemap is linked here or from an index page linked here, so none can be reached only by its address
 * (lib/landing-seo.test.ts names the exceptions).
 */
export function footerColumns({ landing: home, product }: { landing: LandingCopy; product: ProductMessages }, locale: Locale, path: PublicPath): FooterColumn[] {
  // On the homepage the section links stay on the page; elsewhere they go back to it.
  const base = path === "/" ? "" : localePath("/", locale);
  return [
    {
      title: product.shared.menu.product,
      links: [
        { href: localePath(PRODUCT_OVERVIEW, locale), label: product.shared.menu.overview.menu },
        ...PRODUCT_SECTIONS.map((id) => ({ href: `${localePath(PRODUCT_OVERVIEW, locale)}#${id}`, label: product.shared.menu.sections[id].menu })),
        { href: localePath(SLACK_PATH, locale), label: home.channels.cards.slack.name },
        { href: localePath(TEAMS_PATH, locale), label: home.channels.cards.teams.name },
        { href: localePath(SECURITY_PATH, locale), label: product.shared.menu.trust.menu },
        { href: `${base}#compare`, label: home.compare.title },
        { href: `${base}#open-source`, label: home.source.deploy },
        ...(isLegalPath(path) ? [] : [{ href: localePath(PRICING_PATH, locale), label: home.nav.pricing }]),
      ],
    },
    {
      title: product.shared.menu.solutions,
      links: [
        ...SOLUTION_PAGES.map((page) => ({ href: localePath(solutionHref(page), locale), label: product.solutions[page].menu })),
        { href: localePath(PLAYBOOKS_PATH, locale), label: product.shared.playbooks.library.title },
        ...SKILL_SOLUTIONS.map((solution) => ({ href: localePath(skillSolutionHref(solution.slug), locale), label: solution.locales[locale].title })),
      ],
    },
    {
      title: home.footer.resources,
      links: [
        { href: (DOCS_LOCALES as readonly Locale[]).includes(locale) ? localePath(DOCS_PATH, locale) : DOCS_PATH, label: product.shared.menu.resources.docs.menu },
        { href: localePath(TEMPLATES_PATH, locale), label: templateCopy[locale].heading },
        { href: localePath("/integrations", locale), label: home.nav.integrations },
        { href: `${base}#faq`, label: home.nav.faq },
        { href: localePath(SUPPORT_PATH, locale), label: home.footer.support },
        { href: CONNECTOR_CATALOG_URL, label: home.footer.catalog, external: true },
        { href: "/login", label: home.footer.console },
      ],
    },
    {
      title: home.footer.company,
      links: [
        { href: AISA_URL, label: "AIsa", external: true },
        ...(showPartnerProgram ? [{ href: localePath(EXPERTS_PATH, locale), label: product.shared.menu.resources.partners.menu }] : []),
        { href: localePath(PRIVACY_PATH, locale), label: home.footer.privacy },
        { href: localePath(TERMS_PATH, locale), label: home.footer.terms },
        { href: localePath(DELETE_ACCOUNT_PATH, locale), label: home.footer.deleteAccount },
      ],
    },
    {
      title: home.footer.followUs,
      showArrow: true,
      links: OPENWAKA_SOCIAL_PROFILES.map((profile) => ({ ...profile, external: true })),
    },
  ];
}
