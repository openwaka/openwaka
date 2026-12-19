import { z } from "zod";
import { json, requireOrgAdmin, requireOrgMember } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { disconnectTeams, teamsStatus } from "@/lib/api/teams-connection";

type Params = { params: Promise<{ orgId: string }> };

export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  return Response.json(await teamsStatus(orgId, isOrgAdminRole(ctx.actor.role)), {
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function DELETE(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const body = z.object({ connectionId: z.string().min(1) }).safeParse(await request.json().catch(() => null));
  if (!body.success) return json({ error: "invalid_request" }, 400);
  const result = await disconnectTeams(ctx.actor, body.data.connectionId);
  if (result === "forbidden") return json({ error: "forbidden_role" }, 403);
  if (result === "stale") return json({ error: "connection_changed" }, 409);
  return json(await teamsStatus(orgId, true));
}
