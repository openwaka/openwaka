import { authBaseURL } from "./auth/origin";
import { docReaderPath } from "./doc-path";

type Env = Record<string, string | undefined>;

export const DOC_DOMAIN_ORIGIN = "x-waka-doc-origin";

/** Server pages pass this value to the client so a single runtime setting works for both. */
export function docsPublicOrigin(env: Env = process.env): string | null {
  // The direct reference lets Next inline a build-time public value even without a runtime override.
  const client = env === process.env ? process.env.NEXT_PUBLIC_WAKA_DOCS_PUBLIC_ORIGIN : env.NEXT_PUBLIC_WAKA_DOCS_PUBLIC_ORIGIN;
  const value = env.WAKA_DOCS_PUBLIC_ORIGIN?.trim() || client?.trim();
  if (!value) return null;
  const url = URL.parse(value);
  // Routing is by host. A different scheme alone would redirect the app to itself.
  if (!url || !["https:", "http:"].includes(url.protocol) || url.host === new URL(authBaseURL(env)).host) return null;
  return url.origin;
}

export function docsPublicHost(env: Env = process.env): string | null {
  const origin = docsPublicOrigin(env);
  return origin && new URL(origin).host;
}

/** The host the visitor used. The first forwarded value wins over the internal host behind a reverse proxy. */
export function requestHost(request: Request | Headers): string {
  const headers = "get" in request ? request : request.headers;
  return headers.get("x-forwarded-host")?.split(",")[0].trim() || headers.get("host") ||
    ("url" in request ? new URL(request.url).host : "");
}

export function isDocsPublicHost(request: Request | Headers, env: Env = process.env): boolean {
  const headers = "get" in request ? request : request.headers;
  if (headers.has(DOC_DOMAIN_ORIGIN)) return true;
  const origin = docsPublicOrigin(env);
  if (!origin) return false;
  const url = new URL(origin);
  return URL.parse(`${url.protocol}//${requestHost(request)}`)?.host === url.host;
}

export function docUrl(docId: string, options: {
  visibility: string;
  primaryOrigin: string;
  publicOrigin?: string | null;
  version?: number | string | null;
}): string {
  const { visibility, primaryOrigin, publicOrigin, version } = options;
  // Pinned historical versions require member authentication on the primary host.
  const origin = visibility === "public" && publicOrigin && !version ? publicOrigin : primaryOrigin;
  return new URL(docReaderPath(docId, version), origin).href;
}
