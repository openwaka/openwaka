import {
  disconnectServiceAccount,
  leaveSharedAccount,
  parseServiceId,
  renameServiceAccount,
  shareServiceAccount,
  updateCommentRequests,
  updateServiceAccountExternalAccess,
  updateServiceAccountScope,
} from "@/lib/api/catalog-connection";
import { json, requireOrgMember } from "@/lib/api/org-context";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string; service: string; id: string }> };

/** One change per request. */
const CHANGES = ["label", "scope", "sharedMemberIds", "leaveShared", "allowExternalChannels", "commentRequests"];

/**
 * Account managers can rename the account and choose who can use it: only them, specific teammates, their own department or the team. The
 * member who connected a team account manages it like an admin does. A teammate an account is shared with can only leave, and
 * one who has it through the department changes nothing.
 * Use in external Slack channels is an admin setting.
 */
export async function PATCH(request: Request, { params }: Params) {
  const { orgId, service, id } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const parsedService = parseServiceId(service);
  if (!parsedService) return json({ error: "invalid_input" }, 400);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "invalid_input" }, 400);
  const fields = body as Record<string, unknown>;
  if (CHANGES.filter((key) => key in fields).length > 1) return json({ error: "invalid_input" }, 400);
  if ("accessScope" in fields && (fields.accessScope !== "shared" || !("sharedMemberIds" in fields))) return json({ error: "invalid_input" }, 400);
  if ("scope" in fields) {
    const result = await updateServiceAccountScope(ctx.actor, parsedService, id, fields.scope, fields.expectedScope, fields.department);
    if (!result.ok) return json({ error: result.error }, result.status);
    return json({ scope: result.scope, accessScope: result.accessScope });
  }
  if ("sharedMemberIds" in fields) {
    const result = await shareServiceAccount(ctx.actor, parsedService, id, fields.sharedMemberIds);
    if (!result.ok) return json({ error: result.error }, result.status);
    return json({ scope: "personal", accessScope: result.accessScope, sharedMemberIds: result.sharedMemberIds });
  }
  if ("leaveShared" in fields) {
    if (fields.leaveShared !== true) return json({ error: "invalid_input" }, 400);
    const result = await leaveSharedAccount(ctx.actor, parsedService, id);
    if (!result.ok) return json({ error: result.error }, result.status);
    return json({ status: "left" });
  }
  if ("allowExternalChannels" in fields) {
    const result = await updateServiceAccountExternalAccess(ctx.actor, parsedService, id, fields.allowExternalChannels);
    if (!result.ok) return json({ error: result.error }, result.status);
    return json({ allowExternalChannels: result.allowExternalChannels });
  }
  if ("commentRequests" in fields) {
    const result = await updateCommentRequests(ctx.actor, parsedService, id, fields.commentRequests);
    if (!result.ok) return json({ error: result.error }, result.status);
    return json({ commentRequests: result.commentRequests });
  }
  const result = await renameServiceAccount(ctx.actor, parsedService, id, fields.label);
  if (!result.ok) return json({ error: result.error }, result.status);
  return json({ label: result.label });
}

/** Only an account manager can disconnect it. Revoke the remote account and delete its row. */
export async function DELETE(request: Request, { params }: Params) {
  const { orgId, service, id } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const parsedService = parseServiceId(service);
  if (!parsedService) return json({ error: "invalid_input" }, 400);
  const result = await disconnectServiceAccount(ctx.actor, parsedService, id);
  if (!result.ok) return json({ error: result.error }, result.status);
  return json({ status: "disconnected" });
}
