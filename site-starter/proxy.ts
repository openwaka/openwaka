import { auth } from "@/lib/auth";
import { hostCookies } from "@/lib/auth-cookies";

export default hostCookies(auth.middleware({ loginUrl: "/sign-in" }));
export const config = { matcher: ["/((?!api/auth/|sign-in$|_next/|favicon.ico).*)"] };
