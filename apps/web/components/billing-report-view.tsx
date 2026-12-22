"use client";

import { useState } from "react";
import { FileText } from "lucide-react";
import { toast } from "sonner";

import { Markdown } from "@/components/markdown";
import { PageLoadError } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { orgResources, useOrgResource } from "@/lib/org-data";
import type { BillingFormat } from "./billing-format";

const POLL_MS = 2_500;

type Report = { status: "idle" | "generating" | "ready" | "failed"; reportMarkdown: string | null; generatedAt: string | null };

export function BillingReportView({ orgId, format }: { orgId: string; format: BillingFormat }) {
  const { copy, fill, locale } = format;
  const [pending, setPending] = useState(false);
  const resource = orgResources.billingReport(orgId);
  const { data, error, reload } = useOrgResource(resource, {
    refreshInterval: (latest) => latest?.status === "generating" ? POLL_MS : 0,
  });
  const report = data as Report | undefined;

  async function generate() {
    setPending(true);
    const response = await fetch(resource.key, { method: "POST" }).catch(() => null);
    // 409: another admin is generating the report. The reload shows its progress.
    if (!response?.ok && response?.status !== 409) toast.error(copy.reportFailed);
    await reload().catch(() => undefined);
    setPending(false);
  }

  if (error) return <PageLoadError message={copy.reportLoadError} onRetry={() => void reload().catch(() => undefined)} />;
  if (!report) return <Skeleton className="h-60 w-full" />;
  if (pending || report.status === "generating") {
    return (
      <div role="status" className="space-y-4 rounded-xl border border-border bg-card p-5 sm:p-8">
        <p className="text-sm text-muted-foreground">{copy.generatingReport}</p>
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  return (
    <section aria-label={copy.reports} className="space-y-5 rounded-xl border border-border bg-card p-5 sm:p-8">
      {report.status === "failed" ? <p role="alert" className="text-sm text-destructive">{copy.reportFailed}</p> : null}
      {report.reportMarkdown && report.generatedAt ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <time dateTime={report.generatedAt} className="text-[13px] text-muted-foreground">
              {fill(copy.reportGenerated, {
                date: new Date(report.generatedAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }),
              })}
            </time>
            <Button variant="outline" onClick={() => void generate()}>{copy.regenerateReport}</Button>
          </div>
          <Markdown source={report.reportMarkdown} variant="document" className="[&_h2]:mt-0" />
        </>
      ) : (
        <div className="flex flex-col items-center gap-4 py-10">
          <FileText aria-hidden className="size-7 text-muted-foreground" />
          {report.status === "failed" ? null : <p className="text-sm">{copy.noReport}</p>}
          <Button onClick={() => void generate()}>{copy.generateReport}</Button>
        </div>
      )}
    </section>
  );
}
