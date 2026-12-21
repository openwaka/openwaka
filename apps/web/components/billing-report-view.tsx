"use client";

import { useState } from "react";
import { FileText } from "lucide-react";
import { toast } from "sonner";
import { Markdown } from "@/components/markdown";
import { PageLoadError } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { Locale } from "@/lib/locale";
import { useOrgResource } from "@/lib/org-data";
import { proactiveCopy } from "./proactive-copy";

type Report = { status: "idle" | "generating" | "ready" | "failed"; reportMarkdown: string | null; generatedAt: string | null };

export function BillingReportView({ orgId, locale }: { orgId: string; locale: Locale }) {
  const copy = proactiveCopy[locale];
  const url = `/api/orgs/${orgId}/billing/report`;
  const [pending, setPending] = useState(false);
  const { data, error, reload } = useOrgResource<Report>({ key: url, load: async () => {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error();
    return res.json();
  } }, { refreshInterval: value => value?.status === "generating" ? 2500 : 0 });

  async function generate() {
    setPending(true);
    try {
      const response = await fetch(url, { method: "POST" });
      if (!response.ok) toast.error(copy.failed);
    } catch { toast.error(copy.failed); }
    finally {
      await reload().catch(() => undefined);
      setPending(false);
    }
  }

  if (error) return <PageLoadError message={copy.error} onRetry={() => void reload()} />;
  if (!data) return <Skeleton className="h-48 w-full" />;
  if (pending || data.status === "generating") return <p role="status" className="py-12 text-center text-sm text-muted-foreground">{copy.generating}</p>;
  const button = <Button variant={data.reportMarkdown ? "outline" : "default"} onClick={generate}>
    {data.reportMarkdown ? copy.regenerate : copy.generate}
  </Button>;
  return <section aria-label={copy.reports} className="space-y-4 rounded-xl border border-border bg-card p-5 sm:p-8">
    {data.status === "failed" && <p role="alert" className="text-sm text-destructive">{copy.failed}</p>}
    {data.reportMarkdown ? <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <time className="text-xs text-muted-foreground">{data.generatedAt && new Date(data.generatedAt).toLocaleString(locale)}</time>
        {button}
      </div>
      <Markdown source={data.reportMarkdown} variant="document" className="[&_h2]:mt-0" />
    </> : <div className="flex flex-col items-center gap-4 py-10">
      <FileText className="size-7 text-muted-foreground" />
      <p className="text-sm">{copy.empty}</p>
      {button}
    </div>}
  </section>;
}
