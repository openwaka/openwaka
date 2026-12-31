import { TOOL_POLICY_MODES } from "@waka/db";
import { z } from "zod";
import { integrationActionId } from "../../agent/lib/connector-batch";
import { captureProductEvent } from "../analytics/product-server";
import { policyMetric } from "./connector-tools";
import { json, requireOrgMember } from "./org-context";
import { isOrgAdminRole } from "./org-role";
import { saveServiceTools, serviceTools, validChanges, type ServiceTarget } from "./service-tools";
import { isMemberCustomToolsAllowed } from "./team-settings";

/** The tools page of a social account, an ad account or an MCP server. Members can read it, admins can change it. */

type Target = { orgId: string; source: string; targetId: string };
const update = z.object({ actionId: integrationActionId, mode: z.enum(TOOL_POLICY_MODES).nullable() }).strict();
const patch = z.union([update, z.object({ updates: z.array(update).min(1).max(500) }).strict(), z.object({ resetAll: z.literal(true) }).strict()]);

async function access(request: Request, { orgId, source, targetId }: Target, write: boolean) {
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (source !== "social" && source !== "ads" && source !== "mcp") return json({ error: "not_found" }, 404);
  const isAdmin = isOrgAdminRole(ctx.actor.role);
  if (write && source !== "mcp" && !isAdmin) return json({ error: "forbidden_role" }, 403);
  const target: ServiceTarget = { organizationId: orgId, source, targetId };
  try {
    const state = await serviceTools(target, request.signal, process.env, ctx.actor.memberId);
    if (!state) return json({ error: "not_found" }, 404);
    const isPersonal = "ownerMemberId" in state && Boolean(state.ownerMemberId);
    const allowPersonal = isPersonal ? await isMemberCustomToolsAllowed(orgId) : true;
    const canManage = isPersonal
      ? state.ownerMemberId === ctx.actor.memberId && allowPersonal
      : isAdmin;
    if (write && isPersonal && !allowPersonal) return json({ error: "member_custom_tools_disabled" }, 403);
    if (write && !canManage) return json({ error: "forbidden_role" }, 403);
    return { target, ...state, canManage, userId: ctx.actor.userId };
  } catch {
    return json({ error: "catalog_unavailable" }, 502);
  }
}

export async function readServiceTools(request: Request, target: Target) {
  const result = await access(request, target, false);
  if (result instanceof Response) return result;
  const { canManage, tools } = result;
  if (!("allowExternalChannels" in result)) return json({ canManage, tools });
  const { account, probeError } = result;
  // A server can repeat a secret of its own in an error.
  const { detail, ...reason } = probeError ?? {};
  return json({ server: { id: account.targetId, name: account.label }, canManage, tools,
    ...(probeError && { probeError: { ...reason, ...(canManage && detail && { detail }) } }) });
}

export async function patchServiceTools(request: Request, params: Target) {
  const result = await access(request, params, true);
  if (result instanceof Response) return result;
  const { target, tools, userId } = result;
  const parsed = patch.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_input" }, 400);
  const data = parsed.data;
  const updates = "resetAll" in data ? [] : "updates" in data ? data.updates : [data];
  // Clearing a choice needs no answer from the server, setting one does.
  if ("probeError" in result && result.probeError && updates.some(({ mode }) => mode)) return json({ error: "catalog_unavailable" }, 502);
  if (!validChanges(tools, updates)) return json({ error: "invalid_input" }, 400);
  const overrides = await saveServiceTools(target, userId, updates);
  if (!overrides) return json({ error: "forbidden_role" }, 403);
  captureProductEvent("waka_approval_policy_changed", { userId, orgId: target.organizationId }, {
    channel: "web", scope: result.account.scope, mode: policyMetric(updates), entry_point: "tools",
  });
  return json({ ok: true, overrides });
}
