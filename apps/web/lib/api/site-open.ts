import { createHmac, randomBytes } from "node:crypto";
import { databaseSecret, db, readDoc } from "@waka/db";
import { isPlaceholderEmail } from "@waka/db/placeholder-email";
import { privateHeaders, receiver, sitePath, siteSso } from "../../../../site-starter/lib/site-sso";
import { captureProductEvent } from "../analytics/product-server";
import { resolveRequestUserId } from "../auth/session-user";
import { siteLink } from "../site-link";

export function siteSsoSecret(docId: string, env: NodeJS.ProcessEnv = process.env) {
  const root = env.BETTER_AUTH_SECRET?.trim() || databaseSecret("site-sso", env) || env.CHANNEL_SECRET_KEY?.trim();
  return root ? createHmac("sha256", root).update("waka-site-sso-v1:" + docId).digest("hex") : null;
}

function redirect(location: string) {
  return new Response(null, { status: 303, headers: { ...privateHeaders, Location: location } });
}

// Keep the ticket out of URLs, request logs and history. Only fixed markup, a
// validated origin and base64url values enter the document.
function submit(origin: string, ticket: string) {
  const nonce = randomBytes(18).toString("base64url");
  return new Response(`<!doctype html><meta charset="utf-8">
<form method="post" action="${origin}${receiver}"><input type="hidden" name="ticket" value="${ticket}"></form>
<noscript><meta http-equiv="refresh" content="0;url=${origin}/sign-in"></noscript>
<script nonce="${nonce}">document.forms[0].submit()</script>`, { headers: {
    ...privateHeaders, "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; form-action ${origin}; base-uri 'none'; frame-ancestors 'none'`,
  } });
}

export async function openSite(request: Request, docId: string) {
  const params = new URL(request.url).searchParams;
  const host = params.get("host");
  const site = siteLink("https://" + host, process.env.WAKA_SITES_DOMAIN);
  if (!site || site.docId !== docId || site.origin !== "https://" + host) return redirect("/");
  const to = sitePath(params.get("to"));
  const fallback = redirect(new URL(to, site.origin).href);
  try {
    const secret = siteSsoSecret(docId);
    const userId = await resolveRequestUserId(request);
    if (!secret || !userId) return fallback;
    const { member, sourceFormat, doc } = await readDoc({ docId, userId });
    if (!member || sourceFormat !== "app") return fallback;
    const user = await db.query.user.findFirst({ where: { id: userId }, columns: { email: true, emailVerified: true } });
    if (!user?.emailVerified || isPlaceholderEmail(user.email)) return fallback;

    const proof = params.get("proof");
    if (proof === null) {
      // Older deployments have no receiver. Do not send them to a missing route.
      const start = new URL(receiver, site.origin);
      const ready = await fetch(start, { method: "HEAD", redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(5000) });
      if (!ready.ok || ready.headers.get("Waka-Site-SSO") !== "1") {
        captureProductEvent("waka_site_handoff", { userId, orgId: doc.organizationId }, { outcome: "unavailable" });
        return fallback;
      }
      start.searchParams.set("to", to);
      return redirect(start.href);
    }
    const ticket = siteSso(secret, docId, site.origin).issue(proof, user.email.toLowerCase(), to);
    captureProductEvent("waka_site_handoff", { userId, orgId: doc.organizationId }, { outcome: ticket ? "issued" : "rejected" });
    return ticket ? submit(site.origin, ticket) : fallback;
  } catch {
    return fallback;
  }
}
