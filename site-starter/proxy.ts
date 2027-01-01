import { NextResponse, type NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { hostCookies } from "@/lib/auth-cookies";
import { deployedSso, siteHost, sessionCookie } from "@/lib/site-sso";

const neon = hostCookies(auth.middleware({ loginUrl: "/sign-in" }));
export default function proxy(request: NextRequest) {
  if (request.nextUrl.pathname === "/sign-in") {
    // Switching back to email sign-in must not leave a team session masking the client.
    const response = NextResponse.next();
    if (request.cookies.has(sessionCookie)) response.cookies.delete({ name: sessionCookie, secure: true, path: "/" });
    return response;
  }
  if (deployedSso(siteHost(request.headers))?.email(request.cookies.get(sessionCookie)?.value)) return NextResponse.next();
  return neon(request);
}
export const config = { matcher: ["/((?!api/auth/|api/waka/open|_next/|favicon.ico).*)"] };
