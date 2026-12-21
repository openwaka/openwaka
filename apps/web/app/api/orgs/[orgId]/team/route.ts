import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { captureProductEvent } from "@/lib/analytics/product-server";
import { json, requireOrgAdmin, requireOrgMember } from "@/lib/api/org-context";

type Context = { params: Promise<{ orgId: string }> };

export async function GET(request: Request, { params }: Context) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  return json(await db.query.organization.findFirst({ where: { id: orgId }, columns: { coverOutOfOffice: true } }));
}

export async function PATCH(request: Request, { params }: Context) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const parsed = z.strictObject({ coverOutOfOffice: z.boolean() }).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_setting" }, 400);
  await db.update(tables.organization).set(parsed.data).where(eq(tables.organization.id, orgId));
  captureProductEvent("waka_cover_changed", { orgId, userId: ctx.actor.userId }, { enabled: parsed.data.coverOutOfOffice });
  return json(parsed.data);
}
