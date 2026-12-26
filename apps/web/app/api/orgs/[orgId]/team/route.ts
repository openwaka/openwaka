import { z } from "zod";

import { json, requireOrgAdmin, requireOrgMember, type OrgActor } from "@/lib/api/org-context";
import { setApprovalMode, setCloudBrowserEnabled, setCoverOutOfOffice, setNextStepSuggestions, teamSettings } from "@/lib/api/team-settings";
import { APPROVAL_MODES } from "@/lib/approval-mode";

type Params = { params: Promise<{ orgId: string }> };
/** One setting per request. */
const patch = z.union([
  z.strictObject({ coverOutOfOffice: z.boolean() }),
  z.strictObject({ approvalMode: z.enum(APPROVAL_MODES) }),
  z.strictObject({ nextStepSuggestions: z.boolean() }),
  z.strictObject({ cloudBrowserEnabled: z.boolean() }),
]);

async function settings(actor: OrgActor) {
  const view = await teamSettings(actor);
  return view ? json(view) : json({ error: "not_found" }, 404);
}

export async function GET(request: Request, { params }: Params) {
  const ctx = await requireOrgMember(request, (await params).orgId);
  return ctx.ok ? settings(ctx.actor) : json({ error: ctx.error }, ctx.status);
}

export async function PATCH(request: Request, { params }: Params) {
  const ctx = await requireOrgAdmin(request, (await params).orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const parsed = patch.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_request" }, 400);
  if ("approvalMode" in parsed.data) await setApprovalMode(ctx.actor, parsed.data.approvalMode);
  else if ("coverOutOfOffice" in parsed.data) await setCoverOutOfOffice(ctx.actor, parsed.data.coverOutOfOffice);
  else if ("nextStepSuggestions" in parsed.data) {
    if (!await setNextStepSuggestions(ctx.actor, parsed.data.nextStepSuggestions)) return json({ error: "not_found" }, 404);
  } else if (!await setCloudBrowserEnabled(ctx.actor, parsed.data.cloudBrowserEnabled)) return json({ error: "not_found" }, 404);
  return settings(ctx.actor);
}
