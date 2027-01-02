import { randomBytes } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import { type NextRequest, NextResponse } from "next/server";
import { browserHash, challengeCookie, deployedSso, siteHost, privateHeaders, sessionCookie, sessionSeconds, sitePath } from "@/lib/site-sso";

const cookie = { httpOnly: true, secure: true, path: "/" };
const fallback = () => new NextResponse(null, { status: 303, headers: { ...privateHeaders, Location: "/sign-in" } });

export function HEAD() {
  return new Response(null, { headers: { ...privateHeaders, "Waka-Site-SSO": "1" } });
}

// A copied callback URL cannot sign someone into the sender's account. The browser
// must also return this host-only cookie on the cross-site form POST.
export function GET(request: NextRequest) {
  const host = siteHost(request.headers);
  const sso = deployedSso(host);
  if (!sso || !process.env.WAKA_SSO_URL) return fallback();
  const url = new URL(process.env.WAKA_SSO_URL);
  const nonce = randomBytes(32).toString("base64url");
  url.searchParams.set("host", host!);
  url.searchParams.set("to", sitePath(request.nextUrl.searchParams.get("to")));
  url.searchParams.set("proof", sso.proof(nonce));
  const response = NextResponse.redirect(url, { status: 303, headers: privateHeaders });
  response.cookies.set(challengeCookie(browserHash(nonce)), nonce, { ...cookie, sameSite: "none", maxAge: 60 });
  return response;
}

export async function POST(request: NextRequest) {
  try {
    const sso = deployedSso(siteHost(request.headers));
    if (!sso) return fallback();
    const value = (await request.formData()).get("ticket");
    if (typeof value !== "string") return fallback();
    const result = await sso.redeem(value, name => request.cookies.get(name)?.value, async ({ id, expires, email }) => {
      const sql = neon(process.env.DATABASE_URL!);
      const [row] = await sql`SELECT waka_private.consume_ticket(${id}, ${expires}, ${email}) AS accepted`;
      return row?.accepted === true;
    });
    if (!result) return fallback();
    const response = new NextResponse(null, { status: 303, headers: { ...privateHeaders, Location: result.to } });
    response.cookies.delete({ name: challengeCookie(result.challenge), ...cookie, sameSite: "none" });
    response.cookies.set(sessionCookie, result.session, { ...cookie, sameSite: "lax", maxAge: sessionSeconds });
    return response;
  } catch {
    return fallback();
  }
}
