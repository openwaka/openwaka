import type { TemplateList } from "@waka/protocol/api";
import { memberTemplates } from "@/lib/api/automation-templates-api";
import { json, requireOrgMember } from "@/lib/api/org-context";

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const ctx = await requireOrgMember(request, (await params).orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  return json({ items: await memberTemplates(ctx.actor, request) } satisfies TemplateList);
}
