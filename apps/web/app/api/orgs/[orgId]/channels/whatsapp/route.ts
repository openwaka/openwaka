import { readOwnWhatsappBinding, startOwnWhatsappLink, unlinkOwnWhatsapp } from "@/lib/api/whatsapp-binding";
import { connectEntry, json, requireOrgMember } from "@/lib/api/org-context";
import { readWhatsappSettings, whatsappOrgAiChatExempt, whatsappRegionRestrictionEnabled } from "@waka/db";
import type { WhatsappLink, WhatsappLinkStatus } from "@waka/protocol/api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string }> };

/** The caller's own WhatsApp link: linked or not, and when the pending code expires. */
export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const displayNumber = readWhatsappSettings()?.displayNumber ?? null;
  const status = await readOwnWhatsappBinding(ctx.actor, displayNumber);
  if (!status) return json({ error: "not_found" }, 404);
  const regionRestricted = whatsappRegionRestrictionEnabled() && !whatsappOrgAiChatExempt(orgId);
  const link = { available: Boolean(displayNumber), regionRestricted, ...status };
  return json(link satisfies WhatsappLinkStatus);
}

/** A new link code for the caller. 403 whatsapp_unavailable when the deployment has no WhatsApp configuration. */
export async function POST(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const number = readWhatsappSettings()?.displayNumber;
  if (!number) return json({ error: "whatsapp_unavailable" }, 403);
  const started = await startOwnWhatsappLink(ctx.actor, number, connectEntry(request));
  if (!started) return json({ error: "not_found" }, 404);
  if ("error" in started) return json(started, 403);
  return json(started satisfies WhatsappLink);
}

/** Unlinks the caller's own WhatsApp account. Any member can unlink their own. */
export async function DELETE(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const result = await unlinkOwnWhatsapp(ctx.actor);
  if (!result) return json({ error: "not_found" }, 404);
  return json({ removed: result.removed });
}
