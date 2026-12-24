import { z } from "zod";
import { json, requireOrgAdmin, requireOrgMember } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { teamsAppOrigin } from "@/lib/teams-config";
import { sameTeamsOrganization } from "@/lib/api/teams-oauth";
import { disconnectTeams, setTeamsAccess, teamsStatus } from "@/lib/api/teams-connection";
import type { TeamsStatus } from "@waka/protocol/api";

type Params = { params: Promise<{ orgId: string }> };

export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  return Response.json(await teamsStatus(orgId, isOrgAdminRole(ctx.actor.role)) satisfies TeamsStatus, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function PATCH(request: Request, { params }: Params) {
  const origin = teamsAppOrigin();
  if (!origin || request.headers.get("origin") !== origin) return json({ error: "forbidden" }, 403);
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (!await sameTeamsOrganization(request, orgId, ctx.actor.userId)) return json({ error: "forbidden" }, 403);
  const connectionId = z.string().min(1);
  const input = z.union([
    z.strictObject({ connectionId, allowAutoJoin: z.boolean() }),
    z.strictObject({ connectionId, allowExternalConnections: z.boolean() }),
  ]).safeParse(await request.json().catch(() => null)).data;
  if (!input) return json({ error: "invalid_request" }, 400);
  const { connectionId: id, ...access } = input;
  const result = await setTeamsAccess(ctx.actor, id, access);
  if (result === "forbidden") return json({ error: "forbidden_role" }, 403);
  if (result === "stale") return json({ error: "connection_changed" }, 409);
  return json(await teamsStatus(orgId, true));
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
