import { and, eq, lt, ne, or } from "drizzle-orm";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { db } from "./client";
import { readDocHtml, teamDocReader } from "./docs";
import type { BlobStore } from "./blob-store";
import { proactiveRoutineState as state, workspaceUsageReport as report } from "./schema";

type Kind = typeof state.$inferSelect["kind"];

export function routineStates(organizationId: string) {
  return db.query.proactiveRoutineState.findMany({ where: { organizationId } });
}

export async function setRoutineStatus(organizationId: string, kind: Kind, pausedByUserId: string | null, nextRunAt: Date | null) {
  const values = {
    status: pausedByUserId ? "paused" as const : "active" as const,
    pauseReason: pausedByUserId ? "manual" as const : null,
    pausedByUserId, nextRunAt, updatedAt: new Date(),
  };
  await db.insert(state).values({ organizationId, kind, ...values }).onConflictDoUpdate({
    target: [state.organizationId, state.kind], set: values,
  });
}

const staleAfter = 5 * 60_000;
export async function readWorkspaceReport(organizationId: string) {
  const row = await db.query.workspaceUsageReport.findFirst({ where: { organizationId } });
  if (!row) return { status: "idle", reportMarkdown: null, periodFrom: null, periodTo: null, generatedAt: null };
  const { status, reportMarkdown, periodFrom, periodTo, generatedAt } = row;
  const interrupted = status === "generating" && row.updatedAt.getTime() < Date.now() - staleAfter;
  return { status: interrupted ? "failed" : status, reportMarkdown, periodFrom, periodTo, generatedAt };
}

export async function startWorkspaceReport(organizationId: string, now: Date) {
  const set = { status: "generating" as const, updatedAt: now };
  const rows = await db.insert(report).values({ organizationId, ...set }).onConflictDoUpdate({
    target: report.organizationId, set,
    setWhere: or(ne(report.status, "generating"), lt(report.updatedAt, new Date(now.getTime() - staleAfter))),
  }).returning({ organizationId: report.organizationId });
  return rows.length === 1;
}

export async function finishWorkspaceReport(organizationId: string, startedAt: Date, result?: {
  reportMarkdown: string; periodFrom: Date; periodTo: Date;
}) {
  const now = new Date();
  await db.update(report).set({
    ...(result && { ...result, generatedAt: now }),
    status: result ? "ready" : "failed", updatedAt: now,
  }).where(and(eq(report.organizationId, organizationId), eq(report.status, "generating"), eq(report.updatedAt, startedAt)));
}

// Only quote a plain paragraph in the rendered team Doc. Never expose script contents, attributes or source drafts.
export async function teamDocExcerpt(organizationId: string, docId: string, terms: string[], blobs: BlobStore) {
  const { bytes, version } = await readDocHtml({ ...teamDocReader(organizationId), docId, blobs });
  if (bytes.byteLength > 512_000) return;
  const pending: DefaultTreeAdapterMap["node"][] = [parse(new TextDecoder().decode(bytes))];
  while (pending.length) {
    const node = pending.pop()!;
    if ("tagName" in node) {
      if (["head", "script", "style", "noscript", "template", "svg"].includes(node.tagName)
          || node.attrs.some(attr => ["hidden", "aria-hidden"].includes(attr.name) ||
            (attr.name === "style" && /display:\s*none|visibility:\s*hidden/i.test(attr.value)))) continue;
      if (["p", "li"].includes(node.tagName) && node.childNodes.length === 1) {
        const child = node.childNodes[0];
        if ("value" in child) {
          const line = child.value.replace(/\s+/g, " ").trim();
          if (line.length <= 240 && terms.some(term => line.toLowerCase().includes(term))) {
            return { line, version: version.number };
          }
        }
      }
    }
    if ("childNodes" in node) for (let i = node.childNodes.length - 1; i >= 0; i--) pending.push(node.childNodes[i]);
  }
}
