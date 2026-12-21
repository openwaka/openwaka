import { normalizeInboxSender } from "@waka/db";

import { json, requireOrgAdmin } from "@/lib/api/org-context";
import { changeInboxSender } from "@/lib/api/workspace-inbox";

export async function POST(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const ctx = await requireOrgAdmin(request, (await params).orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const body = await request.json().catch(() => null);
  const rule = normalizeInboxSender(body?.input);
  if (!rule) return json({ error: "invalid_sender" }, 400);
  return json(await changeInboxSender(ctx.actor, { action: "add", rule }, "web"));
}
