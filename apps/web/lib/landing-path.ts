import { localePrefix } from "@/i18n/routing";
import { isLocale, LOCALES, type Locale } from "@/lib/locale";

export const OPENWAKA_REPOSITORY_URL = "https://github.com/openwaka/openwaka";

/** Accept Google Calendar's public sharing links, never a private calendar or account URL. */
export function demoBookingUrl(value: string | undefined) {
  if (!value || !URL.canParse(value)) return;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password) return;
  const short = url.origin === "https://calendar.app.google" && /^\/[\w-]+\/?$/.test(url.pathname);
  const schedule = url.origin === "https://calendar.google.com" && /^\/calendar\/(?:u\/\d+\/)?appointments\/schedules\/[\w-]+\/?$/.test(url.pathname);
  if (short || schedule) return url.origin + url.pathname;
}

/** Solution pages (`/solutions/<page>`), in menu order: the primary team audiences that Waka serves. */
export const SOLUTION_PAGES = ["agencies", "ecommerce", "small-business"] as const;
export type SolutionPageId = (typeof SOLUTION_PAGES)[number];

/** The product page's path in English: how Waka works. It has no subpages; the old task pages redirect (next.config.ts). */
export const PRODUCT_OVERVIEW = "/product";

/** The playbook library's path in English: every skill playbook, filtered by category. */
export const PLAYBOOKS_PATH = "/playbooks";

/** The public pricing page's path in English: Free, Team, Self-Hosted and top-up packs. */
export const PRICING_PATH = "/pricing";
export const EXPERTS_PATH = "/experts";
export const SLACK_PATH = "/slack";
export const TEAMS_PATH = "/teams";

/** Public legal and support pages (`/privacy`, `/terms`, `/support`), in display order. */
export const PRIVACY_PATH = "/privacy";
export const TERMS_PATH = "/terms";
export const SUPPORT_PATH = "/support";
export const SECURITY_PATH = "/security";
export const INFO_PATHS = [PRIVACY_PATH, TERMS_PATH, SUPPORT_PATH, SECURITY_PATH] as const;

export function solutionHref(page: SolutionPageId): `/solutions/${SolutionPageId}` {
  return `/solutions/${page}`;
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
