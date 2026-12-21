import { db, resolveTimeZone, routineStates } from "@waka/db";
import { json, requireOrgMember } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { requestLocale } from "@/lib/locale";
import { nextRoutineSlot, SYSTEM_ROUTINES } from "@/lib/proactive-updates";

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const [rows, team] = await Promise.all([
    routineStates(orgId),
    db.query.organization.findFirst({ where: { id: orgId }, columns: { timeZone: true, createdAt: true } }),
  ]);
  const timeZone = resolveTimeZone(null, team?.timeZone);
  const locale = requestLocale(request.headers) ?? "en";
  return json(SYSTEM_ROUTINES.map(def => {
    const row = rows.find(item => item.kind === def.kind);
    return {
      kind: def.kind, ...def[locale], timeZone, canManage: isOrgAdminRole(ctx.actor.role),
      status: row?.status ?? "active", pauseReason: row?.pauseReason ?? null,
      lastRunAt: row?.lastRunAt ?? null, lastSkippedAt: row?.lastSkippedAt ?? null, lastSkipReason: row?.lastSkipReason ?? null,
      nextRunAt: row ? row.nextRunAt : nextRoutineSlot(def.kind, team!.createdAt, timeZone),
    };
  }));
}
