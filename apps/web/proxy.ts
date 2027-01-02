import { billingEnabled } from "@waka/db/credits";
import { siteDomains } from "@waka/db/doc-source";
import createMiddleware from "next-intl/middleware";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { lookupDocDomain, routeDocDomain } from "@/lib/api/doc-domain-proxy";
import { routeSite } from "@/lib/api/site-proxy";
import { authBaseURL } from "@/lib/auth/origin";
import { DOC_DOMAIN_ORIGIN, isDocsPublicHost } from "@/lib/docs-origin";
import { isPhoneOnboardingEnabled } from "@/lib/feature-flags";
import { adminApprovalResultPath } from "@/lib/microsoft-approval";
import { previousHostTarget } from "@/lib/previous-hosts";
import { routing } from "@/i18n/routing";
import { DOCS_MARKDOWN_SEGMENT, docsMarkdownRewrite, legacyLandingPath } from "@/lib/landing-path";

/** next-intl's locale routing for the public pages: `/zh` → `app/(landing)/[locale]` with `zh`, `/en/…` → `/…`, `/pt-BR` → `/pt-br`. */
const handleI18nRouting = createMiddleware(routing);

export async function proxy(request: NextRequest) {
  // Only the proxy may mark a request as coming from a custom Doc domain.
  if (request.headers.has(DOC_DOMAIN_ORIGIN)) return new Response(null, { status: 400 });
  const { pathname, search } = request.nextUrl;
  const asset = !appPath.test(pathname);
  // Outside a move, only the original 25-character host matcher routes assets through Sites.
  if (asset && !/^[a-z0-9]{25}\./i.test(request.headers.get("host") || request.nextUrl.host) && !siteDomains()[1]) {
    return NextResponse.next();
  }
  const site = await routeSite(request);
  if (site) return site;
  if (asset) return NextResponse.next();

  const custom = await routeDocDomain(request, lookupDocDomain);
  if (custom) return custom;

  // After a domain change, pages move and everything other systems call keeps answering on the old host.
  const currentAddress = previousHostTarget(request);
  if (currentAddress) {
    const response = NextResponse.redirect(currentAddress, 308);
    // Whether an /api address moves depends on how it was opened, so no cache may reuse the answer.
    const api = pathname.startsWith("/api/");
    response.headers.set("Cache-Control", search || api ? "no-store" : "public, max-age=300");
    if (api) response.headers.set("Vary", "Sec-Fetch-Mode");
    return response;
  }

  if (isDocsPublicHost(request)) {
    if (pathname === "/robots.txt") {
      return new Response("User-agent: *\nDisallow: /\n", { headers: { "Content-Type": "text/plain; charset=utf-8" } });
    }
    if (/^\/p\/[^/]+(?:\/raw)?$/.test(pathname) || /^\/api\/docs\/[^/]+(?:\/(?:file|pdf|data|attachments\/[^/]+))?$/.test(pathname)) {
      if (!request.headers.has("cookie")) return NextResponse.next();
      const headers = new Headers(request.headers);
      headers.delete("cookie");
      return NextResponse.next({ request: { headers } });
    }
    const primary = new URL(authBaseURL()).origin;
    const response = NextResponse.redirect(primary + pathname + search, 308);
    const cacheable = ["GET", "HEAD"].includes(request.method) && !pathname.startsWith("/api/") && !search;
    response.headers.set("Cache-Control", cacheable ? "public, max-age=300" : "no-store");
    return response;
  }

  // Billing is a workbench page: a real 404 while billing is off, before the App Router can stream the layout, and
  // never next-intl's locale routing while it is on.
  if (pathname === "/billing" || pathname === "/checkout") {
    return billingEnabled() ? NextResponse.next() : NextResponse.rewrite(new URL("/404", request.url), { status: 404 });
  }

  // Handle this before App Router re-encodes the query. skipProxyUrlNormalize preserves the original URL.
  if (pathname === "/api/connector-oauth/callback") {
    if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    const query = new URL(request.url).search;
    const approval = adminApprovalResultPath(new URLSearchParams(query));
    const connectorOrigin = (process.env.OOMOL_CONNECTOR_BASE_URL?.trim() || "https://connector.oomol.com").replace(/\/+$/, "");
    return new Response(null, {
      status: 302,
      headers: {
        Location: approval ? new URL(approval, authBaseURL()).href : `${connectorOrigin}/v1/oauth/callback${query}`,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
  }

  // Only the original landing routes participate in locale handling on the app host.
  if (!/^\/(?:apply|privacy|terms|support|security|delete-account|playbooks|integrations|experts|pricing|slack|teams)?$/.test(pathname) &&
      !/^\/(?:docs|product|solutions|templates|for|en|zh|pt-br|pt-BR|de|landing)(?:\/|$)/.test(pathname)) {
    return NextResponse.next();
  }

  // Where ads lead, in any language. A visitor has no team yet, so these pages open once the flag is on for everyone. They
  // are prerendered, so only the proxy can close them.
  if (/^(?:\/[^/]+)?\/for\//.test(pathname) && !await isPhoneOnboardingEnabled()) {
    return NextResponse.rewrite(new URL("/404", request.url), { status: 404 });
  }

  // An article's Markdown (`/docs/<id>.md`) comes from an internal route handler, since a segment cannot be named
  // `[topic].md`. The internal path itself is not a second address: asking for it directly is a 404.
  if (pathname.split("/").includes(DOCS_MARKDOWN_SEGMENT)) return NextResponse.rewrite(new URL("/404", request.url), { status: 404 });
  const markdown = docsMarkdownRewrite(pathname);
  if (markdown) return NextResponse.rewrite(new URL(markdown, request.url));

  // The language versions' old addresses were indexed and listed in the sitemap: move them for good, keeping campaign parameters.
  const moved = legacyLandingPath(pathname);
  if (moved) return NextResponse.redirect(new URL(`${moved}${search}`, request.url), 308);

  // next-intl sends `/en/…` and `/pt-BR` to their one address with a temporary redirect; make it permanent, so a link to the
  // spare form passes to the canonical page.
  const response = handleI18nRouting(request);
  const location = response.headers.get("location");
  if (response.status === 307 && location) return NextResponse.redirect(location, 308);
  return response;
}

export const config = {
  // Next.js requires literal matchers. Legacy Doc reader redirects run first in next.config.ts.
  matcher: [
    // The suffix is runtime configuration. Even invalid wildcard labels must reach routeSite for assets.
    { source: "/:path*", has: [{ type: "host", value: ".+\\..+\\..+" }] },
    "/((?!_next/static/|_next/image(?:/|$)|docs-runtime/|doc-reader/frame\\.js$|brands/|editorial/|favicon\\.ico$|(?:icon|apple-icon|opengraph-image)$|solutions/.+\\.(?:png|jpe?g|webp|avif|gif|svg)$).*)",
  ],
};

// Reuse the literal path matcher to bypass app routing on non-Site subdomains.
const appPath = new RegExp("^" + config.matcher[1] + "$", "i");
