import { auth } from "@/lib/auth";

export default auth.middleware({ loginUrl: "/sign-in" });
export const config = { matcher: ["/((?!api/auth|sign-in|_next/|favicon.ico).*)"] };
