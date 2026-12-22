import { z } from "zod";
import { installTemplate } from "@/lib/api/automation-templates-api";
import { json, requireOrgMember } from "@/lib/api/org-context";

const options = z.object({ rerun: z.boolean().optional(), preferredChannel: z.enum(["web", "slack"]).optional() }).strict();

export async function POST(request: Request, { params }: { params: Promise<{ orgId: string; templateId: string }> }) {
  const { orgId, templateId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const body = options.safeParse(request.body ? await request.json().catch(() => null) : {});
  if (!body.success) return json({ error: "invalid_request" }, 400);
  const result = await installTemplate(ctx.actor, request, templateId, body.data);
  return result ? json(result) : json({ error: "not_found" }, 404);
}
