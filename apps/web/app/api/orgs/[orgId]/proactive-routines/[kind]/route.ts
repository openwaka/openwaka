import { db, setRoutineStatus } from "@waka/db";
import { z } from "zod";
import { captureProductEvent } from "@/lib/analytics/product-server";
import { json, requireOrgAdmin } from "@/lib/api/org-context";
import { nextRoutineSlot, SYSTEM_ROUTINES } from "@/lib/proactive-updates";

export async function PATCH(request: Request, { params }: { params: Promise<{ orgId: string; kind: string }> }) {
  const { orgId, kind } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const def = SYSTEM_ROUTINES.find(item => item.kind === kind);
  if (!def) return json({ error: "not_found" }, 404);
  const parsed = z.strictObject({ action: z.enum(["pause", "resume"]) }).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_action" }, 400);
  const { action } = parsed.data;
  const { userId } = ctx.actor;
  const pause = action === "pause";
  const [team, row] = pause ? [] : await Promise.all([
    db.query.organization.findFirst({ where: { id: orgId }, columns: { timeZone: true } }),
    db.query.proactiveRoutineState.findFirst({ where: { organizationId: orgId, kind: def.kind }, columns: { proposalCount: true } }),
  ]);
  await setRoutineStatus(orgId, def.kind, pause ? userId : null, pause ? null : nextRoutineSlot(def.kind, new Date(), team?.timeZone ?? null, row?.proposalCount));
  captureProductEvent("waka_routine_changed", { orgId, userId }, { kind, action });
  return json({ kind, status: pause ? "paused" : "active" });
}
