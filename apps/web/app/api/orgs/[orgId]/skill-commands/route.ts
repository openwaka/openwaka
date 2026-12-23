import { availableSkillNames, webSkillCommands } from "@/agent/lib/skill-command";
import { json, requireOrgMember } from "@/lib/api/org-context";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  return json(webSkillCommands(await availableSkillNames(orgId), ctx.actor.role));
}
