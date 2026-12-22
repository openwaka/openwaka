"use client";

import { useState, type ReactNode } from "react";
import { Check, Copy, FileText, Lock, RefreshCw, Sparkles } from "lucide-react";
import { toast } from "sonner";

import { Markdown } from "@/components/markdown";
import { PageLoadError } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { trackProductEvent } from "@/lib/analytics/product-client";
import type { UsageBreakdown } from "@/lib/api/billing-usage";
import { orgResources, useOrgResource } from "@/lib/org-data";
import { useCopy } from "@/lib/use-copy";
import { parseUsageReportMarkdown, type ParsedUsageReport } from "@/lib/usage-report";
import { billingFormat, capitalize, type BillingFormat } from "./billing-format";
import { DailyChart, dailyRange, spend } from "./billing-usage-view";

const POLL_MS = 2_500;
const CARD = "min-w-0 rounded-xl border border-border bg-card px-4 py-5 sm:px-5";
const METRICS = "grid grid-cols-1 gap-3 sm:grid-cols-3";
const BREAKDOWN = "grid gap-4 lg:grid-cols-2";
// The top three channels, then the rest.
const RING_COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)"];

type Report = { status: "idle" | "generating" | "ready" | "failed"; reportMarkdown: string | null; generatedAt: string | null };

/** The number of a text such as "1,123 runs". */
const figure = (text: string) => text.split(" ")[0];

function Channels({ report, format }: { report: ParsedUsageReport; format: BillingFormat }) {
  const { channelsHeading, channels, otherChannels, channelsEmpty, totals } = report;
  const rows = otherChannels ? [...channels, otherChannels] : channels;
  const total = rows.reduce((sum, row) => sum + row.runsCount, 0);
  const percent = new Intl.NumberFormat(format.locale, { style: "percent", maximumFractionDigits: 1 });
  const slices = rows.map((row, index) => ({
    ...row, color: RING_COLORS[index], share: row.runsCount / total,
    start: rows.slice(0, index).reduce((sum, previous) => sum + previous.runsCount, 0) / total,
  }));
  return (
    <section aria-label={channelsHeading} className={CARD}>
      <h3 className="mb-4 font-medium">{channelsHeading}</h3>
      {total ? (
        <div className="flex flex-col items-center gap-5 sm:flex-row sm:gap-6">
          <div className="relative size-32 shrink-0">
            <svg role="img" viewBox="0 0 100 100" className="size-full -rotate-90"
              aria-label={`${channelsHeading}: ${slices.map(slice => `${slice.name} ${percent.format(slice.share)}`).join(", ")}`}>
              {slices.map(({ color, share, start }, index) => (
                // A thin gap separates the segments. A small one keeps a visible sliver.
                <circle key={index} cx="50" cy="50" r="45" fill="none" stroke={color} strokeWidth="8" pathLength="100"
                  strokeDasharray={`${slices.length > 1 ? Math.max(share * 100 - 0.8, 0.4) : 100} 100`} strokeDashoffset={-start * 100} />
              ))}
            </svg>
            <div aria-hidden className="absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-lg leading-tight font-semibold tracking-tight tabular-nums">{figure(totals.runsText)}</span>
              <span className="text-xs text-muted-foreground">{format.copy.turns}</span>
            </div>
          </div>
          <ul className="w-full min-w-0 flex-1 space-y-3 text-sm tabular-nums">
            {slices.map(({ name, color, share, runsText, creditsText }, index) => (
              <li key={index} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-x-2">
                <span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: color }} />
                <span className="wrap-anywhere">{name}</span>
                <span className="font-medium">{percent.format(share)}</span>
                <span className="col-start-2 col-end-4 text-xs text-muted-foreground">{runsText} · {creditsText}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : <p className="py-4 text-sm text-muted-foreground">{channelsEmpty}</p>}
    </section>
  );
}

function RecurringWork({ report }: { report: ParsedUsageReport }) {
  const { tasksHeading, tasks, tasksEmpty } = report;
  const most = Math.max(...tasks.map(task => task.runsCount));
  return (
    <section aria-label={tasksHeading} className={CARD}>
      <h3 className="mb-4 font-medium">{tasksHeading}</h3>
      {tasks.length ? (
        <ul className="space-y-4 text-sm tabular-nums">
          {tasks.map(({ name, isPrivate, runsText, creditsText, runsCount }, index) => (
            <li key={index}>
              <div className="flex items-baseline justify-between gap-4">
                <span className="line-clamp-2 min-w-0 wrap-anywhere" title={name}>
                  {isPrivate ? <Lock aria-hidden className="mr-1.5 inline size-3.5 -translate-y-px text-muted-foreground" /> : null}
                  {name}
                </span>
                <span className="shrink-0 text-right text-xs text-muted-foreground">
                  <span className="text-sm font-medium text-foreground">{runsText}</span> · {creditsText}
                </span>
              </div>
              <div aria-hidden className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-chart-1" style={{ width: `${100 * runsCount / most}%` }} />
              </div>
            </li>
          ))}
        </ul>
      ) : <p className="py-4 text-sm text-muted-foreground">{tasksEmpty}</p>}
    </section>
  );
}

/** The report in the language it was generated in. `daily` is the current 30 days, read separately from the stored report. */
function ReportBody({ report, daily, creditUsd }: {
  report: ParsedUsageReport; daily?: UsageBreakdown["daily"]; creditUsd: string;
}) {
  const format = billingFormat(report.locale, "usd", creditUsd);
  const { copy, fill } = format;
  const metrics = [
    { label: copy.turns, value: figure(report.totals.runsText) },
    { label: copy.periodSpend, value: figure(report.totals.creditsText) },
    { label: report.timeHeading, value: report.timeValue, detail: capitalize(report.timeNote) },
  ];
  return (
    <>
      <dl className={METRICS}>
        {metrics.map(({ label, value, detail }) => (
          <div key={label} className="min-w-0 rounded-xl border border-border bg-card p-4 sm:p-5">
            <dt className="text-sm font-medium text-muted-foreground">{label}</dt>
            <dd className="mt-2 text-2xl font-semibold tracking-tight tabular-nums wrap-anywhere">{value}</dd>
            {detail ? <dd className="mt-1 text-xs text-muted-foreground">{detail}</dd> : null}
          </div>
        ))}
      </dl>
      {report.highlights ? (
        <div className="flex gap-3 rounded-xl border border-primary/15 bg-primary/[0.03] px-5 py-4">
          <Sparkles aria-hidden className="size-4 shrink-0 text-primary" />
          <div className="min-w-0 space-y-1">
            <h3 className="text-xs font-medium text-primary">{report.highlightsHeading}</h3>
            <p className="text-[14.5px] leading-relaxed text-foreground wrap-anywhere">{report.highlights}</p>
          </div>
        </div>
      ) : null}
      {daily?.some(row => row.turnCount) ? (
        <DailyChart title={copy.dailyRuns} label={fill(copy.dailyRunsLabel, { range: dailyRange(daily, format) })}
          daily={daily} value={row => row.turnCount} format={format}
          tip={(row, date) => fill(copy.dailyRunsTip, { date, runs: format.number(row.turnCount), credits: spend(row.totalMicros, format) })} />
      ) : null}
      <div className={BREAKDOWN}>
        <Channels report={report} format={format} />
        <RecurringWork report={report} />
      </div>
    </>
  );
}

function Header({ title, meta, children }: { title?: ReactNode; meta: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 space-y-1">
        {title}
        <p className="text-xs text-muted-foreground tabular-nums">{meta}</p>
      </div>
      {children ? <div className="flex gap-2">{children}</div> : null}
    </div>
  );
}

function Generating({ message }: { message: string }) {
  return (
    <div className="space-y-5">
      <div role="status"><Header title={<Skeleton className="h-7 w-44" />} meta={message} /></div>
      <div aria-hidden className="space-y-5">
        <div className={METRICS}>{[0, 1, 2].map(i => <Skeleton key={i} className="h-24 rounded-xl sm:h-[138px]" />)}</div>
        <Skeleton className="h-[78px] rounded-xl" />
        <Skeleton className="h-[250px] rounded-xl" />
        <div className={BREAKDOWN}>{[0, 1].map(i => <Skeleton key={i} className="h-64 rounded-xl" />)}</div>
      </div>
    </div>
  );
}

export function BillingReportView({ orgId, format }: { orgId: string; format: BillingFormat }) {
  const { copy, fill, locale } = format;
  const [pending, setPending] = useState(false);
  const { copied, copy: copyText } = useCopy();
  const resource = orgResources.billingReport(orgId);
  const { data, error, reload } = useOrgResource(resource, {
    refreshInterval: (latest) => latest?.status === "generating" ? POLL_MS : 0,
  });
  const report = data as Report | undefined;
  // Only for the daily chart: without it the report is still complete.
  const usage = useOrgResource(report?.reportMarkdown ? orgResources.billingUsage(orgId, "30d", true) : null);
  const daily = (usage.data as UsageBreakdown | undefined)?.daily;

  async function generate() {
    setPending(true);
    const response = await fetch(resource.key, { method: "POST" }).catch(() => null);
    // 409: another admin is generating the report. The reload shows its progress.
    if (!response?.ok && response?.status !== 409) toast.error(copy.reportFailed);
    await Promise.all([reload(), usage.reload()]).catch(() => undefined);
    setPending(false);
  }

  async function copyReport(markdown: string) {
    const done = await copyText(markdown, "report");
    trackProductEvent("waka_result_action", {
      org_id: orgId, action: "copy", object_kind: "usage_report", surface: "billing", evidence: "clipboard", outcome: done ? "success" : "failure",
    });
    if (!done) toast.error(copy.copyReportFailed);
  }

  if (error) return <PageLoadError message={copy.reportLoadError} onRetry={() => void reload().catch(() => undefined)} />;
  if (!report) return <Skeleton className="h-60 w-full" />;
  if (pending || report.status === "generating") return <Generating message={copy.generatingReport} />;

  const { reportMarkdown, generatedAt } = report;
  const failed = report.status === "failed";
  if (!reportMarkdown || !generatedAt) {
    return (
      <section aria-label={copy.reports}
        className="flex flex-col items-center gap-4 rounded-xl border border-dashed border-border bg-card/60 px-5 py-14 text-center">
        <FileText aria-hidden className="size-6 text-muted-foreground" />
        <p role={failed ? "alert" : undefined} className={failed ? "text-sm text-destructive" : "font-medium"}>
          {failed ? copy.reportFailed : copy.noReport}
        </p>
        <Button onClick={() => void generate()}>{copy.generateReport}</Button>
      </section>
    );
  }
  const parsed = parseUsageReportMarkdown(reportMarkdown);
  const generated = (
    <time dateTime={generatedAt} className="inline-block">
      {fill(copy.reportGenerated, { date: new Date(generatedAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }) })}
    </time>
  );
  return (
    <section aria-label={copy.reports} className="space-y-5">
      <Header
        title={parsed ? <h2 className="text-xl font-semibold tracking-tight">{parsed.title}</h2> : null}
        meta={parsed ? <>{parsed.period} · {generated}</> : generated}
      >
        <Button variant="ghost" size="sm" onClick={() => void copyReport(reportMarkdown)}>
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          <span aria-live="polite">{copied ? copy.reportCopied : copy.copyReport}</span>
        </Button>
        <Button variant="outline" size="sm" onClick={() => void generate()}>
          <RefreshCw aria-hidden />
          {copy.regenerateReport}
        </Button>
      </Header>
      {failed ? <p role="alert" className="text-sm text-destructive">{copy.reportFailed}</p> : null}
      {parsed ? <ReportBody report={parsed} daily={daily} creditUsd={format.creditUsd} /> : (
        <div className="rounded-xl border border-border bg-card p-5 sm:p-8">
          <Markdown source={reportMarkdown} variant="document" className="[&_h2]:mt-0" />
        </div>
      )}
    </section>
  );
}
