import { and, eq, lt, ne, or } from "drizzle-orm";
import { db } from "./client";
import { workspaceUsageReport as report } from "./schema";

/** A run still generating after this long was interrupted: it reads as failed, and another run can start. */
const STALE_MS = 15 * 60_000;

export async function readWorkspaceReport(organizationId: string) {
  const row = await db.query.workspaceUsageReport.findFirst({ where: { organizationId } });
  if (!row) return { status: "idle" as const, reportMarkdown: null, periodFrom: null, periodTo: null, generatedAt: null };
  const { updatedAt, status, reportMarkdown, periodFrom, periodTo, generatedAt } = row;
  const interrupted = status === "generating" && updatedAt.getTime() < Date.now() - STALE_MS;
  return { status: interrupted ? "failed" as const : status, reportMarkdown, periodFrom, periodTo, generatedAt };
}

/** Claims the team's report for one run. False while another run is generating it. */
export async function startWorkspaceReport(organizationId: string, now: Date) {
  const set = { status: "generating" as const, updatedAt: now };
  const claimed = await db.insert(report).values({ organizationId, ...set }).onConflictDoUpdate({
    target: report.organizationId, set,
    setWhere: or(ne(report.status, "generating"), lt(report.updatedAt, new Date(now.getTime() - STALE_MS))),
  }).returning({ organizationId: report.organizationId });
  return claimed.length === 1;
}

/** Ends the run started at `startedAt`: ready with a result, failed without. A run replaced by a later one changes nothing. */
export async function finishWorkspaceReport(organizationId: string, startedAt: Date, result?: {
  reportMarkdown: string; periodFrom: Date; periodTo: Date;
}) {
  const now = new Date();
  await db.update(report).set({
    ...(result && { ...result, generatedAt: now }), status: result ? "ready" : "failed", updatedAt: now,
  }).where(and(eq(report.organizationId, organizationId), eq(report.status, "generating"), eq(report.updatedAt, startedAt)));
}
