import { db, legacySiteUrl, siteUrl } from "@waka/db";
import { siteDomains } from "@waka/db/doc-source";
import { hostCookies } from "../../../../site-starter/lib/auth-cookies";
import { receiver, siteHostSignature } from "../../../../site-starter/lib/site-sso";
import { authBaseURL } from "../auth/origin";
import { siteLink } from "../site-link";
import { siteSsoSecret } from "./site-sso-secret";

const requestHeaders = [
  "accept", "accept-language", "content-type", "user-agent", "range", "if-range", "x-file-part",
  "rsc", "next-action", "next-url", "next-router-state-tree", "next-router-prefetch", "next-router-segment-prefetch",
];
const responseHeaders = [
  "content-type", "content-disposition", "content-range", "accept-ranges", "content-security-policy",
  "x-content-type-options", "x-frame-options", "referrer-policy", "vary", "waka-site-sso",
  "x-action-revalidated", "x-action-redirect", "x-nextjs-stale-time", "x-nextjs-postponed",
];
const handoffCookie = /^__Host-waka-(?:site|challenge-[\w-]{43})=/;
const privateHeaders = { "cache-control": "private, no-store", "x-robots-tag": "noindex" };
const empty = (status: number) => new Response(null, { status, headers: privateHeaders });

function staticAsset(method: string, path: string) {
  return (method === "GET" || method === "HEAD") && path.startsWith("/_next/static/");
}

function copy(from: Headers, names: string[]) {
  const headers = new Headers();
  for (const name of names) {
    const value = from.get(name);
    if (value !== null) headers.set(name, value);
  }
  return headers;
}

// Only the browser-facing hop uses __Host- Neon names. The existing Vercel
// deployment must receive its SDK names, including on Server Action requests.
const forward = hostCookies(async (clean: Request, request: Request, target: URL, callback: URL, probe: boolean) => {
  if (!clean.headers.get("cookie")) clean.headers.delete("cookie");
  const timeout = AbortSignal.timeout(60_000);
  const init: RequestInit & { duplex: "half" } = {
    method: request.method, headers: clean.headers, body: request.body, duplex: "half",
    redirect: "manual", cache: "no-store", signal: AbortSignal.any([request.signal, timeout]),
  };
  let upstream: Response;
  try { upstream = await fetch(target, init); }
  catch { return empty(timeout.aborted ? 504 : 502); }
  if (probe) {
    await upstream.body?.cancel();
    return empty(upstream.status);
  }

  const headers = copy(upstream.headers, responseHeaders);
  for (const [key, value] of Object.entries(privateHeaders)) headers.set(key, value);
  if (staticAsset(request.method, target.pathname) && upstream.status === 200) {
    const policy = upstream.headers.get("cache-control");
    const directives = policy?.toLowerCase().split(",").map(item => item.trim());
    if (policy && directives?.includes("public") && directives.includes("immutable") &&
        !directives.some(item => /^(private|no-store|no-cache)\b/.test(item))) {
      headers.set("cache-control", policy);
      return new Response(upstream.body, { headers });
    }
  }
  const location = upstream.headers.get("location");
  if (location) {
    const url = URL.parse(location, target);
    if (url?.origin === target.origin && !url.username && !url.password) url.host = new URL(clean.url).host;
    else if (!url || target.pathname !== receiver || url.origin !== callback.origin || url.pathname !== callback.pathname) {
      await upstream.body?.cancel();
      return empty(502);
    }
    headers.set("location", url.href);
  }
  for (const cookie of upstream.headers.getSetCookie()) {
    if (/^__Secure-neon-auth\./.test(cookie) || (handoffCookie.test(cookie) && !/;\s*domain=/i.test(cookie))) {
      headers.append("set-cookie", cookie);
    }
  }
  return new Response(upstream.body, { status: upstream.status, headers });
});

export async function routeSite(request: Request) {
  const domains = siteDomains();
  const [current] = domains;
  if (!current) return null;
  const url = new URL(request.url);
  const host = (request.headers.get("host") || url.host).toLowerCase();
  const forwarded = request.headers.get("x-forwarded-host")?.toLowerCase();
  const underDomain = (value: string) => {
    const name = value.replace(/\.?(:\d+)?$/, "");
    return !domains.includes(name) && domains.some(domain => name.endsWith("." + domain));
  };
  if (!underDomain(host) && !forwarded?.split(",").some(value => underDomain(value.trim()))) return null;
  if (forwarded && forwarded !== host) return empty(400);
  const domain = host.slice(host.indexOf(".") + 1);
  if (!domains.includes(domain)) return empty(404);
  const site = siteLink("https://" + host, domain);
  if (!site || site.origin !== "https://" + host) return empty(404);
  if (domain !== current) {
    if (request.method !== "GET" && request.method !== "HEAD") return empty(404);
    // Keep the redirect reversible. The current host checks the Doc and version.
    const location = siteUrl(site.docId, current) + url.pathname + url.search;
    return new Response(null, { status: 307, headers: { ...privateHeaders, location } });
  }

  const callback = new URL(`/api/sites/${site.docId}/open`, authBaseURL());
  const origin = request.headers.get("origin");
  // The console's no-referrer policy makes the cross-site form Origin opaque.
  // Only the ticket receiver can accept that form. It verifies the browser challenge.
  const handoff = request.method === "POST" && url.pathname === receiver && !request.headers.has("next-action") &&
    (origin === callback.origin || origin === "null") &&
    request.headers.get("content-type")?.split(";")[0] === "application/x-www-form-urlencoded";
  if (!handoff && origin !== site.origin && (origin || !["GET", "HEAD"].includes(request.method))) return empty(403);

  // A deleted project's Vercel name could be reused. Never route by label alone.
  const doc = await db.query.doc.findFirst({
    where: { id: site.docId }, columns: { id: true },
    with: { versions: { limit: 1, columns: { sourceFormat: true } } },
  });
  if (!doc) return empty(404);
  const probe = !doc.versions.length && request.method === "GET" && url.pathname === "/sign-in" && !url.search;
  if (!probe && doc.versions[0]?.sourceFormat !== "app") return empty(404);

  const target = new URL(legacySiteUrl(site.docId));
  target.pathname = url.pathname;
  target.search = url.search;
  const asset = staticAsset(request.method, target.pathname);
  const headers = probe ? new Headers() : copy(request.headers, asset ? ["accept", "range", "if-range"] : requestHeaders);
  if (!probe && !asset) {
    // Next.js compares Origin with its own Host for actions. Neon trusts the public origin.
    if (origin) headers.set("origin", handoff || url.pathname.startsWith("/api/auth/") ? origin : target.origin);
    const cookies = (request.headers.get("cookie") ?? "").split(";").map(c => c.trim())
      .filter(c => c.startsWith("__Host-neon-auth.") || handoffCookie.test(c));
    if (cookies.length) headers.set("cookie", cookies.join("; "));
    const secret = siteSsoSecret(site.docId);
    if (secret) {
      headers.set("x-waka-site-host", host);
      headers.set("x-waka-site-signature", siteHostSignature(secret, host));
    }
  }
  return forward(new Request(site.origin, { headers }), request, target, callback, probe);
}
