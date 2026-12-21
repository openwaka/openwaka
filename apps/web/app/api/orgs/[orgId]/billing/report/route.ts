import { finishWorkspaceReport, readWorkspaceReport, startWorkspaceReport } from "@waka/db";
import { billingEnabled } from "@waka/db/credits";
import { captureProductEvent } from "@/lib/analytics/product-server";
import { readUsageBreakdown } from "@/lib/api/billing-usage";
import { json, requireOrgAdmin } from "@/lib/api/org-context";
import { usageInsight } from "@/lib/api/usage-insight";
import { requestLocale } from "@/lib/locale";
import { buildUsageReportMarkdown } from "@/lib/proactive-updates";

type Context = { params: Promise<{ orgId: string }> };

async function latest(orgId: string) {
  const response = json(await readWorkspaceReport(orgId));
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export async function GET(request: Request, { params }: Context) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (!billingEnabled()) return json({ error: "not_found" }, 404);
  return latest(orgId);
}

export async function POST(request: Request, { params }: Context) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (!billingEnabled()) return json({ error: "not_found" }, 404);
  const now = new Date();
  const locale = requestLocale(request.headers) ?? "en";
  const record = (outcome: "ready" | "failed" | "busy") =>
    captureProductEvent("waka_usage_report_generated", { orgId, userId: ctx.actor.userId }, { outcome });
  if (!await startWorkspaceReport(orgId, now)) {
    record("busy");
    return latest(orgId);
  }
  try {
    // The snapshot is shared by all admins, including future ones. Hide even the caller's personal task titles.
    const usage = await readUsageBreakdown(ctx.actor, "30d", null, { now, sharedRoom: true });
    const insight = await usageInsight(usage, locale);
    await finishWorkspaceReport(orgId, now, {
      reportMarkdown: buildUsageReportMarkdown(usage, locale, insight),
      periodFrom: new Date(usage.from), periodTo: new Date(usage.to),
    });
    record("ready");
  } catch {
    await finishWorkspaceReport(orgId, now);
    record("failed");
    return json({ error: "generation_failed" }, 500);
  }
  return latest(orgId);
}
