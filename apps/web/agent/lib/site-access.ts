import { sitesEnabled } from "../../lib/api/site-hosting";
import { turnVerifiedInteractiveChat } from "./chat-audience";

export async function siteAccess(ctx: Parameters<typeof turnVerifiedInteractiveChat>[0]) {
  const attrs = ctx.session.auth.current?.attributes;
  if (!attrs || attrs.webAudience || attrs.eventRunId || typeof attrs.orgId !== "string" || !sitesEnabled(attrs.orgId)) return null;
  return turnVerifiedInteractiveChat(ctx);
}
