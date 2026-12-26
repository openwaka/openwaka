import { chatAppIconSvg, isChatAppChannel, openConnectLink } from "@/lib/connect-link";
import { connectServiceLook } from "@/lib/api/catalog-connection";

export const dynamic = "force-dynamic";

/**
 * The logo of the service a chat sign-in link is for, shown on the web chat's sign-in card. Read-only like the link's
 * page: it does not use the link. The logo comes from the catalog (or built-in channel icons) by the link's service,
 * never from the request.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const link = openConnectLink(token);
  if (link?.kind === "channel" && isChatAppChannel(link.service)) {
    return new Response(chatAppIconSvg(link.service), {
      status: 200,
      headers: { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "private, max-age=3600", "Referrer-Policy": "no-referrer" },
    });
  }
  // The catalog lists Google Ads under its own name.
  const icon = link ? (await connectServiceLook(link.kind === "ads" && link.service === "google" ? "googleads" : link.service))?.iconUrl : null;
  if (!icon) return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  return new Response(null, { status: 302, headers: { Location: icon, "Cache-Control": "private, max-age=3600", "Referrer-Policy": "no-referrer" } });
}
