import type { InviteLink } from "@waka/protocol/api";
import { json, requireOrgAdmin } from "@/lib/api/org-context";
import { disableInviteLink, readInviteLink, resetInviteLink } from "@/lib/api/team-api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string }> };

/** Only admins can view, generate, reset or disable the team's reusable invite token. */
export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  return json(await readInviteLink(ctx.actor) satisfies InviteLink);
}

/** Generating or resetting the token immediately invalidates the previous link. */
export async function POST(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  return json(await resetInviteLink(ctx.actor) satisfies InviteLink);
}

export async function DELETE(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  return json(await disableInviteLink(ctx.actor));
}
