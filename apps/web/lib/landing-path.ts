import { localePrefix } from "@/i18n/routing";
import { isLocale, LOCALES, type Locale } from "@/lib/locale";

export const OPENWAKA_REPOSITORY_URL = "https://github.com/setall-ai/setall";

export const AISA_URL = "https://aisa.one";

/** The public catalog the "more services" links open. */
export const CONNECTOR_CATALOG_URL = `${AISA_URL}/catalog/connectors`;

/** A host's public booking page for live demos, from any provider. */
export function demoBookingUrl(value: string | undefined) {
  if (value && URL.canParse(value) && new URL(value).protocol === "https:") return value;
}

export type DemoBookingUrls = { primary: string; east?: string; fallback?: string };

/**
 * The booking pages for a visitor whose clock is `utcOffset` hours ahead of UTC: `main` for the booking button and `other`
 * for "See other times", which is missing when there is only one page. With a fallback, the primary host serves UTC-3 and
 * west of it, the eastern host UTC+4 to UTC+10, and the fallback everyone else. Without one, the two hosts split at UTC+1.
 */
export function demoBookingPages({ primary, east, fallback }: DemoBookingUrls, utcOffset: number) {
  const eastern = fallback ? utcOffset >= 4 && utcOffset <= 10 : utcOffset >= 1;
  const main = (eastern && east) || (utcOffset > -3 && fallback) || primary;
  return { main, other: [fallback, east, primary].find((url) => url && url !== main) };
}

/** Solution pages (`/solutions/<page>`), in menu order: the primary team audiences that Waka serves. */
export const SOLUTION_PAGES = ["agencies", "ecommerce", "tech"] as const;
export type SolutionPageId = (typeof SOLUTION_PAGES)[number];

/** Where ads lead (`/for/<page>`), one page for each kind of company. Search engines do not list them. */
export const AD_PAGES = ["shops", "agencies", "software"] as const;
export type AdPageId = (typeof AD_PAGES)[number];

/** The product page's path in English: how Waka works. It has no subpages; the old task pages redirect (next.config.ts). */
export const PRODUCT_OVERVIEW = "/product";

/** The playbook library's path in English: every skill playbook, filtered by category. */
export const PLAYBOOKS_PATH = "/playbooks";

/** The public pricing page's path in English: Free, Team, Self-Hosted and top-up packs. */
export const PRICING_PATH = "/pricing";
export const EXPERTS_PATH = "/experts";
/** The Slack install page: the homepage's Slack card and the footer link it. */
export const SLACK_PATH = "/slack";
/** The Microsoft Teams setup guide. */
export const TEAMS_PATH = "/teams";
/** The automation template library; each template's page is `/templates/<id>`. */
export const TEMPLATES_PATH = "/templates";

/** Public legal and support pages (`/privacy`, `/terms`, `/support`, `/delete-account`), in display order. */
export const PRIVACY_PATH = "/privacy";
export const TERMS_PATH = "/terms";
/** The Teams Store links to these pages and requires them to have no link to pricing or payment, in the header and footer too. */
export const isLegalPath = (path: string) => path === PRIVACY_PATH || path === TERMS_PATH;
export const SUPPORT_PATH = "/support";
export const SECURITY_PATH = "/security";
/** How to delete an account, for people without the app too. The app stores link to it. */
export const DELETE_ACCOUNT_PATH = "/delete-account";
export const INFO_PATHS = [PRIVACY_PATH, TERMS_PATH, SUPPORT_PATH, SECURITY_PATH, DELETE_ACCOUNT_PATH] as const;

export function solutionHref(page: SolutionPageId): `/solutions/${SolutionPageId}` {
  return `/solutions/${page}`;
}

export function adHref(page: AdPageId): `/for/${AdPageId}` {
  return `/for/${page}`;
}

export function isSolutionPage(value: unknown): value is SolutionPageId {
  return typeof value === "string" && (SOLUTION_PAGES as readonly string[]).includes(value);
}

/**
 * The public address that replaces a page's address from before locale prefixes: `/landing/<locale>` and
 * `/landing/<locale>/integrations/<channel>` were the language versions' canonical URLs and sitemap entries, so they now
 * redirect permanently (proxy.ts). Send Slack to its install page and other chat apps to the homepage demo in one hop.
 */
export function legacyLandingPath(pathname: string): string | null {
  const match = /^\/landing\/([^/]+)(?:\/integrations\/(whatsapp|slack|telegram))?\/?$/.exec(pathname);
  if (!match || !isLocale(match[1])) return null;
  if (match[2] === "slack") return localePrefix(match[1]) + SLACK_PATH;
  return localePrefix(match[1]) || "/";
}

/**
 * Languages the product documentation (`/docs`, `/docs/<id>`) is published in: English, the original, and the translations in
 * knowledge/locales. An article's Markdown (`/docs/<id>.md`), llms.txt and llms-full.txt are English only.
 */
export const DOCS_LOCALES = ["en", "zh", "pt-BR", "de"] as const satisfies readonly Locale[];
export type DocsLocale = (typeof DOCS_LOCALES)[number];

/** The documentation index and an article, by their English path. */
export const DOCS_PATH = "/docs";

export function docHref(id: string): `/docs/${string}` {
  return `/docs/${id}`;
}

/** An article's Markdown, served by `app/(landing)/[locale]/docs-markdown/[topic]/route.ts` through docsMarkdownRewrite. */
export function docMarkdownHref(id: string): `/docs/${string}.md` {
  return `/docs/${id}.md`;
}

/**
 * The internal segment that serves `/docs/<id>.md` (a segment cannot be named `[topic].md`). proxy.ts answers a request
 * that names it with a 404, so the Markdown has one public address.
 */
export const DOCS_MARKDOWN_SEGMENT = "docs-markdown";

/**
 * Where proxy.ts rewrites `/docs/<id>.md` (or `/zh/docs/<id>.md`): `/en/docs-markdown/<id>`, the locale segment and
 * article the route handler checks. Anything else returns null.
 */
export function docsMarkdownRewrite(pathname: string): string | null {
  const match = /^(\/[^/]+)?\/docs\/([^/]+)\.md$/.exec(pathname);
  if (!match) return null;
  const [, prefix = "", id] = match;
  const locale = LOCALES.find((value) => localePrefix(value) === prefix);
  return locale ? `/${locale}/${DOCS_MARKDOWN_SEGMENT}/${id}` : null;
}
