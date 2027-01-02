import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";

export const sessionCookie = "__Host-waka-site";
/** One cookie per attempt, so two tabs opening the same Site cannot replace each other's. */
export const challengeCookie = (challenge: string) => "__Host-waka-challenge-" + challenge;
export const sessionSeconds = 8 * 60 * 60;
export const privateHeaders = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
export const receiver = "/api/waka/open";

/** Keep deep links, including their query and fragment, on the exact signed origin. */
export function sitePath(value: string | null) {
  if (!value || value.length > 4096) return "/";
  let path = value.split(/[?#]/, 1)[0]!;
  try {
    for (let i = 0; i < 5; i++) {
      if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\") ||
          /[\x00-\x1f\x7f]/.test(path) || new URL(path, "https://site.invalid").pathname.startsWith("//")) return "/";
      if (!/%[\da-f]{2}/i.test(path)) return value;
      path = decodeURIComponent(path);
    }
  } catch { /* Invalid encoding. */ }
  return "/";
}

export const browserHash = (nonce: string) => createHash("sha256").update(nonce).digest("base64url");

type Proof = { challenge: string };
type Ticket = Proof & { email: string; id: string; to: string };
type Session = { email: string };
type Claims = { proof: Proof; ticket: Ticket; session: Session };

/** Shared by the issuer and the protected starter. Each purpose has its own signature domain. */
export function siteSso(secret: string, docId: string, origin: string) {
  const mac = (kind: keyof Claims, body: string) =>
    createHmac("sha256", secret).update(JSON.stringify(["v1", kind, docId, origin, body])).digest("base64url");
  function sign<K extends keyof Claims>(kind: K, fields: Claims[K]) {
    const expires = Date.now() + (kind === "session" ? sessionSeconds : 60) * 1000;
    const body = Buffer.from(JSON.stringify({ ...fields, expires })).toString("base64url");
    return body + "." + mac(kind, body);
  }
  function read<K extends keyof Claims>(kind: K, value?: string | null): (Claims[K] & { expires: number }) | null {
    if (!value || !/^[\w-]+\.[\w-]{43}$/.test(value)) return null;
    const [body, signature] = value.split(".");
    if (!timingSafeEqual(Buffer.from(signature!), Buffer.from(mac(kind, body!)))) return null;
    const claims = JSON.parse(Buffer.from(body!, "base64url").toString());
    return claims.expires > Date.now() ? claims : null;
  }
  return {
    proof: (nonce: string) => sign("proof", { challenge: browserHash(nonce) }),
    issue(proof: string, email: string, to: string) {
      const verified = read("proof", proof);
      return verified && sign("ticket", { challenge: verified.challenge, email, id: randomUUID(), to: sitePath(to) });
    },
    async redeem(value: string, cookie: (name: string) => string | undefined, consume: (ticket: Ticket & { expires: number }) => Promise<boolean>) {
      const ticket = read("ticket", value);
      const nonce = ticket && cookie(challengeCookie(ticket.challenge));
      if (!nonce || browserHash(nonce) !== ticket.challenge || !await consume(ticket)) return null;
      return { challenge: ticket.challenge, to: sitePath(ticket.to), session: sign("session", { email: ticket.email }) };
    },
    email: (cookie?: string) => read("session", cookie)?.email,
  };
}

// A removed teammate may have since been invited as a client. Only Neon can establish client access.
export function allowedMember(role: unknown, teamEmail?: string) {
  return role === "team" || (!teamEmail && role === "client");
}

export function deployedSso(host: string | null) {
  const secret = process.env.WAKA_SSO_SECRET, id = process.env.WAKA_SITE_ID;
  return host && secret && id && !process.env.WAKA_SITE_PREVIEW ? siteSso(secret, id, "https://" + host) : null;
}

// Vercel routes on the production Host. Only a signed assertion can select the
// browser origin for a handoff through the shared domain.
export function siteHostSignature(secret: string, host: string) {
  return createHmac("sha256", secret).update("site-host-v1:" + host).digest("base64url");
}

export function siteHost(headers: Headers) {
  const direct = headers.get("host"), host = headers.get("x-waka-site-host");
  const secret = process.env.WAKA_SSO_SECRET;
  const signature = headers.get("x-waka-site-signature");
  if (host && secret && signature && /^[\w-]{43}$/.test(signature) && direct === `waka-site-${process.env.WAKA_SITE_ID}.vercel.app` &&
      timingSafeEqual(Buffer.from(signature), Buffer.from(siteHostSignature(secret, host)))) return host;
  return direct;
}
