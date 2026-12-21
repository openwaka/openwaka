import { PRODUCT_SECTIONS, type ProductMessages } from "@/components/landing/product-copy";
import { showPartnerProgram } from "@/lib/partner-program";
import { EXPERTS_PATH, DOCS_LOCALES, DOCS_PATH, PLAYBOOKS_PATH, PRODUCT_OVERVIEW, SOLUTION_PAGES, solutionHref, SUPPORT_PATH } from "@/lib/landing-path";
import type { Locale } from "@/lib/locale";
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
 * Resources has the Docs, the homepage sections and Support.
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
