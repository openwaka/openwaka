import { db, tables } from "@waka/db";
import { and, eq } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { docReaderPath } from "../doc-path";
import { DOC_DOMAIN_ORIGIN } from "../docs-origin";
import { docHostname } from "./doc-hostname";

type Binding = { docId: string | null; verifiedAt: Date | null; visibility: string | null };
type Lookup = (hostname: string) => Promise<Binding | undefined>;

export async function lookupDocDomain(hostname: string) {
  const { docDomain, doc } = tables;
  const [row] = await db.select({
    docId: docDomain.docId, verifiedAt: docDomain.verifiedAt, visibility: doc.visibility,
  }).from(docDomain).leftJoin(doc, and(eq(docDomain.docId, doc.id), eq(docDomain.organizationId, doc.organizationId)))
    .where(eq(docDomain.hostname, hostname));
  return row;
}

function unavailable() {
  return new Response("Not found", { status: 404, headers: {
    "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex", "Content-Type": "text/plain; charset=utf-8",
  } });
}

function readerResource(path: string, id: string) {
  const api = `/api/docs/${id}`;
  if (path === "/" || path === `/p/${id}/raw` || path === api || path === api + "/file" ||
    path === api + "/pdf" || path === api + "/data") return true;
  if (path.startsWith(api + "/attachments/")) {
    const name = path.slice((api + "/attachments/").length);
    return !!name && !/[/\\]|%2f|%5c/i.test(name);
  }
  return false;
}

/** An absent row falls through. A pending claim or a pending remote deletion still isolates the host. */
export async function routeDocDomain(request: NextRequest, lookup: Lookup) {
  const direct = request.headers.get("host") || request.nextUrl.host;
  const forwarded = request.headers.get("x-forwarded-host")?.split(",")[0].trim();
  // Check the actual Host first so a conflicting forwarded value cannot bypass isolation.
  const seen = new Set<string>();
  for (const host of [direct, forwarded]) {
    if (!host) continue;
    const hostname = docHostname(host.replace(/:\d+$/, ""));
    if (!hostname || seen.has(hostname)) continue;
    seen.add(hostname);
    const row = await lookup(hostname);
    if (!row) continue;
    const { pathname, searchParams } = request.nextUrl;
    if (!row.docId || !row.verifiedAt || row.visibility !== "public" ||
        !["GET", "HEAD"].includes(request.method) || searchParams.has("version") ||
        !readerResource(pathname, encodeURIComponent(row.docId))) return unavailable();

    const headers = new Headers(request.headers);
    for (const key of ["cookie", "authorization", "x-waka-user-id", "x-forwarded-host"]) headers.delete(key);
    const port = /:\d+$/.exec(host)?.[0] ?? "";
    const protocol = process.env.NODE_ENV === "production" ? "https:" : request.nextUrl.protocol;
    headers.set(DOC_DOMAIN_ORIGIN, `${protocol}//${hostname}${port}`);
    const options = { request: { headers } };
    const response = pathname === "/"
      ? NextResponse.rewrite(new URL(docReaderPath(row.docId), request.url), options)
      : NextResponse.next(options);
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet, noimageindex");
    return response;
  }
  return null;
}
