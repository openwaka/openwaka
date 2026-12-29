import { communitySlackUrl } from "@/lib/community";

/** Saved welcomes keep working when the operator replaces an expired invitation. */
export function GET() {
  const url = communitySlackUrl();
  return url ? Response.redirect(url, 307) : new Response(null, { status: 404 });
}
