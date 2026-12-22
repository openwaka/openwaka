import { finishWorkspaceReport, readWorkspaceReport, startWorkspaceReport } from "@waka/db";
import { billingEnabled } from "@waka/db/credits";

import { captureProductEvent } from "@/lib/analytics/product-server";
import { readUsageBreakdown } from "@/lib/api/billing-usage";
import { json, requireOrgAdmin } from "@/lib/api/org-context";
import { usageInsight } from "@/lib/api/usage-insight";
import { requestLocale } from "@/lib/locale";
import { buildUsageReportMarkdown } from "@/lib/usage-report";

type Context = { params: Promise<{ orgId: string }> };

async function latest(orgId: string) {
  const response = json(await readWorkspaceReport(orgId));
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

/** The team's latest usage report and its state. */
export async function GET(request: Request, { params }: Context) {
  if (!billingEnabled()) return json({ error: "not_found" }, 404);
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  return latest(orgId);
}

/** Generates a new report for the last 30 days, in the caller's language. 409 `busy` while another request generates one. */
export async function POST(request: Request, { params }: Context) {
  if (!billingEnabled()) return json({ error: "not_found" }, 404);
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);

  const record = (outcome: "ready" | "failed" | "busy") =>
    captureProductEvent("waka_usage_report_generated", { orgId, userId: ctx.actor.userId }, { outcome });
  const now = new Date();
  if (!await startWorkspaceReport(orgId, now)) {
    record("busy");
    return json({ error: "busy" }, 409);
  }
  try {
    const locale = requestLocale(request.headers) ?? "en";
    // Every admin reads this snapshot, so it hides personal task titles, including the caller's.
    const usage = await readUsageBreakdown(ctx.actor, "30d", null, { now, sharedRoom: true });
    await finishWorkspaceReport(orgId, now, {
      reportMarkdown: buildUsageReportMarkdown(usage, locale, await usageInsight(usage, locale)),
      periodFrom: new Date(usage.from), periodTo: new Date(usage.to),
    });
  } catch (error) {
    record("failed");
    await finishWorkspaceReport(orgId, now);
    throw error;
  }
  record("ready");
  return latest(orgId);
}
