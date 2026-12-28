import {
  db, connectionAccessScope, departmentReader, visibleConnectionWhere, TOOL_POLICY_MODES, listConnectionToolPolicies, bulkSetConnectionToolPolicies, resetConnectionToolPolicies,
} from "@waka/db";
import { z } from "zod";
import { connectorActionId } from "@/agent/lib/connector-batch";
import { captureProductEvent } from "@/lib/analytics/product-server";
import { accountTools, connectorToolCatalog, lockManagedAccount, policyMetric } from "@/lib/api/connector-tools";
import { canManageAccount } from "@/lib/api/org-role";
import { json, requireOrgMember } from "@/lib/api/org-context";
import { logOomolFailure } from "@/lib/upstream-events";

type Params = { params: Promise<{ orgId: string; service: string; id: string }> };
const update = z.object({ actionId: connectorActionId, mode: z.enum(TOOL_POLICY_MODES).nullable() }).strict();
const patch = z.union([update, z.object({ updates: z.array(update).min(1).max(500) }).strict(), z.object({ resetAll: z.literal(true) }).strict()]);

async function access(request: Request, { params }: Params) {
  const { orgId, service, id } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const account = await db.query.connection.findFirst({
    where: { ...visibleConnectionWhere(orgId, ctx.actor.userId, undefined, { department: true }), provider: service, id, accountLabel: { isNotNull: true } },
    columns: { ownerMemberId: true, connectedByUserId: true, department: true },
    with: { owner: { columns: { userId: true } } },
  });
  if (!account) return json({ error: "not_found" }, 404);
  // Everyone who can use the account can read its settings. Only its managers change them.
  return { actor: ctx.actor, service, id, owner: account.ownerMemberId, canManage: canManageAccount(ctx.actor, account),
    readsOnly: departmentReader({ accessScope: connectionAccessScope({ ...account, memberAccess: [] }), isOwner: account.owner?.userId === ctx.actor.userId }) };
}

export async function GET(request: Request, context: Params) {
  const target = await access(request, context);
  if (target instanceof Response) return target;
  try {
    const catalog = await connectorToolCatalog(target.service, request.signal);
    return json({ canManage: target.canManage, tools: await accountTools(target.id, catalog, target.readsOnly) });
  } catch (error) {
    logOomolFailure(error, target.actor.organizationId, request.signal);
    return json({ error: "catalog_unavailable" }, 502);
  }
}

export async function PATCH(request: Request, context: Params) {
  const target = await access(request, context);
  if (target instanceof Response) return target;
  if (!target.canManage) return json({ error: "forbidden_role" }, 403);
  const { actor, id, owner, service } = target;
  const parsed = patch.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_input" }, 400);
  const data = parsed.data;
  const updates = "resetAll" in data ? [] : "updates" in data ? data.updates : [data];
  if (new Set(updates.map(u => u.actionId)).size !== updates.length) return json({ error: "invalid_input" }, 400);
  if (updates.some(u => u.mode !== null)) {
    try {
      const catalog = await connectorToolCatalog(service, request.signal);
      if (updates.some(u => u.mode !== null && !catalog.has(u.actionId))) return json({ error: "unknown_tool" }, 400);
    } catch (error) {
      logOomolFailure(error, actor.organizationId, request.signal);
      return json({ error: "catalog_unavailable" }, 502);
    }
  }

  const overrides = await db.transaction(async tx => {
    const row = await lockManagedAccount(tx, actor, id);
    if (!row || row.ownerMemberId !== owner || row.provider !== service) return null;
    if ("resetAll" in data) await resetConnectionToolPolicies(id, tx);
    else await bulkSetConnectionToolPolicies({ connectionId: id, updates, updatedByUserId: actor.userId }, tx);
    return Object.fromEntries(await listConnectionToolPolicies(id, tx));
  });
  if (!overrides) return json({ error: "forbidden_role" }, 403);
  captureProductEvent("waka_approval_policy_changed", { userId: actor.userId, orgId: actor.organizationId }, {
    channel: "web", scope: owner ? "personal" : "team", mode: policyMetric(updates), entry_point: "tools",
  });
  return json({ ok: true, overrides });
}
