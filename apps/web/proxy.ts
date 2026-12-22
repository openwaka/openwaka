import { billingEnabled } from "@waka/db/credits";
import createMiddleware from "next-intl/middleware";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { authBaseURL } from "@/lib/auth/origin";
import { DOC_DOMAIN_ORIGIN, isDocsPublicHost } from "@/lib/docs-origin";
import { routing } from "@/i18n/routing";
import { DOCS_MARKDOWN_SEGMENT, docsMarkdownRewrite, legacyLandingPath } from "@/lib/landing-path";

/** next-intl's locale routing for the public pages: `/zh` → `app/(landing)/[locale]` with `zh`, `/en/…` → `/…`, `/pt-BR` → `/pt-br`. */
const handleI18nRouting = createMiddleware(routing);

const legacy = new Map([
  ["/waka-og.png", "/og/en/home.jpg"], ["/overview", "/chat"], ["/bots", "/channels"],
]);
for (const prefix of ["", "/zh", "/pt-br", "/de"]) {
  for (const [from, to] of Object.entries({
    "/integrations/slack": "/slack", "/integrations/telegram": "", "/integrations/whatsapp": "",
    "/product/reports": "/solutions/ecommerce", "/product/competitor-ads": "/solutions/ad-library-spy",
    "/product/lead-lists": "/solutions/b2b-lead-finder", "/product/influencers": "/solutions/influencer-outreach",
  })) legacy.set(prefix + from, prefix + to || "/");
}

export function proxy(request: NextRequest) {
  // Only a successful domain lookup can mark the downstream reader as isolated.
  if (request.headers.has(DOC_DOMAIN_ORIGIN)) return new Response(null, { status: 400 });
  const { pathname, search } = request.nextUrl;
  if (pathname !== "/" && pathname.endsWith("/") && !pathname.startsWith("/.well-known/")) {
    return NextResponse.redirect(new URL(pathname.slice(0, -1) + search, request.url), 308);
  }
  if (/^\/(?:_next\/(?:static\/|image(?:\/|$))|docs-runtime\/|doc-reader\/frame\.js$|brands\/|editorial\/|favicon\.ico$|(?:icon|apple-icon|opengraph-image)$|solutions\/.+\.(?:png|jpe?g|webp|avif|gif|svg)$)/i.test(pathname)) {
    return NextResponse.next();
  }

  const shared = isDocsPublicHost(request);
  const oldDoc = /^\/docs\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|c[a-z0-9]{24})(\/raw|\/manage)?$/i.exec(pathname);
  if (oldDoc && (!shared || oldDoc[2] !== "/manage")) {
    return NextResponse.redirect(new URL("/p/" + oldDoc[1] + (oldDoc[2] ?? "") + search, request.url), 308);
  }
  if (shared) {
    if (pathname === "/robots.txt") {
      return new Response("User-agent: *\nDisallow: /\n", { headers: { "Content-Type": "text/plain; charset=utf-8" } });
    }
    if (/^\/p\/[^/]+(?:\/raw)?$/.test(pathname) || /^\/api\/docs\/[^/]+(?:\/(?:file|pdf|attachments\/[^/]+))?$/.test(pathname)) {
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

  const destination = legacy.get(pathname);
  if (destination) return NextResponse.redirect(new URL(destination + search, request.url), 308);

  // Billing is a workbench page: a real 404 while billing is off, before the App Router can stream the layout, and
  // never next-intl's locale routing while it is on.
  if (pathname === "/billing") {
    return billingEnabled() ? NextResponse.next() : NextResponse.rewrite(new URL("/404", request.url), { status: 404 });
  }

  // Handle this before App Router re-encodes the query. skipProxyUrlNormalize preserves the original URL.
  if (pathname === "/api/connector-oauth/callback") {
    if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    const connectorOrigin = (process.env.OOMOL_CONNECTOR_BASE_URL?.trim() || "https://connector.oomol.com").replace(/\/+$/, "");
    return new Response(null, {
      status: 302,
      headers: {
        Location: `${connectorOrigin}/v1/oauth/callback${new URL(request.url).search}`,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
  }

  // Only the original landing routes participate in locale handling on the app host.
  if (!/^\/(?:privacy|terms|support|security|playbooks|integrations|experts|pricing|slack|teams)?$/.test(pathname) &&
      !/^\/(?:docs|product|solutions|templates|en|zh|pt-br|pt-BR|de|landing)(?:\/|$)/.test(pathname)) {
    return NextResponse.next();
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

// Even static paths and legacy redirects must pass the host check first.
export const config = { matcher: "/:path*" };
