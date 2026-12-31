import { consumeCustomApiSetup, db, setupTokenHash } from "@waka/db";
import { publicHostname } from "@waka/connector-client/mcp";
import { apiView, connected, credentialsSchema, sealCredentials } from "@/lib/api/custom-api-config";
import { json } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { isMemberCustomToolsAllowed } from "@/lib/api/team-settings";
import { authBaseURL } from "@/lib/auth/origin";
import { resolveRequestUserId } from "@/lib/auth/session-user";
import { tellConnectOrigin } from "@/lib/connect-origin";

type Params = { params: Promise<{ token: string }> };

async function access(request: Request, { params }: Params) {
  const userId = await resolveRequestUserId(request);
  if (!userId) return json({ error: "unauthorized" }, 401);
  const { token } = await params;
  const draft = await db.query.customApi.findFirst({ where: { setupTokenHash: setupTokenHash(token) } });
  if (!draft) return json({ error: "expired" }, 410);
  const member = await db.query.member.findFirst({ where: { organizationId: draft.organizationId, userId }, columns: { id: true, role: true } });
  if (!member) return json({ error: "forbidden_role" }, 403);
  if (draft.ownerMemberId) {
    if (draft.ownerMemberId !== member.id) return json({ error: "forbidden_role" }, 403);
    if (!await isMemberCustomToolsAllowed(draft.organizationId)) return json({ error: "member_custom_tools_disabled" }, 403);
  } else if (draft.createdByUserId !== userId && !isOrgAdminRole(member.role)) {
    return json({ error: "forbidden_role" }, 403);
  }
  if (draft.credentialsSealed || draft.setupTokenConsumedAt || !draft.setupTokenExpiresAt || draft.setupTokenExpiresAt.getTime() <= Date.now()) {
    return json({ error: "expired" }, 410);
  }
  return { draft, userId, member };
}

export async function GET(request: Request, context: Params) {
  const target = await access(request, context);
  if (target instanceof Response) return target;
  return json({
    api: apiView(target.draft, { isAdmin: isOrgAdminRole(target.member.role), viewerMemberId: target.member.id, allowMemberCustomTools: true }),
    expiresAt: target.draft.setupTokenExpiresAt,
  });
}

export async function POST(request: Request, context: Params) {
  const target = await access(request, context);
  if (target instanceof Response) return target;
  const { draft, userId } = target;
  const parsed = credentialsSchema.safeParse(await request.json().catch(() => null));
  const sealed = parsed.success && sealCredentials(draft.authType, parsed.data);
  if (!sealed) return json({ error: "auth_required" }, 400);
  if (!await publicHostname(new URL(draft.baseUrl).hostname)) return json({ error: "invalid_url_or_auth" }, 400);
  if (!await consumeCustomApiSetup(draft, userId, sealed)) return json({ error: "expired" }, 410);
  connected({ userId, organizationId: draft.organizationId }, draft.authType, draft.ownerMemberId ? "personal" : "team");
  return json({ ok: true, chatGoesOn: await tellConnectOrigin((await context.params).token, authBaseURL()) === "asked" });
}
