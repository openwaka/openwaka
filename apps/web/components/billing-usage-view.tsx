"use client";

import { useState } from "react";
import Link from "next/link";
import { CircleDashed } from "lucide-react";

import { PageLoadError } from "@/components/page-header";
import { MetaDot, TaskChannelLogo } from "@/components/reminder-parts";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { BillingReport } from "@/lib/api/billing";
import type { UsageActivity, UsageBreakdown } from "@/lib/api/billing-usage";
import { usageRanges, type UsageRange } from "@/lib/billing-model";
import { deliveryChannelName, isDeliveryChannel } from "@/lib/channels-data";
import { orgResources, useOrgResource } from "@/lib/org-data";
import { useBillingFormat, type BillingFormat } from "./billing-format";
import { Breakdown, channelName, DailySpend, Metrics, modelRows, spend, UsageHeader, usageMetrics } from "./usage-parts";

/** What an activity row is called. Another member's direct chat or personal task has no name of its own. */
function activityLabel(row: UsageActivity, format: BillingFormat) {
  const { copy, fill } = format;
  if (row.kind === "summary") return copy.taskSummary;
  if (row.kind === "other") return copy.unattributed;
  if (row.private) return row.kind === "task" ? copy.privateTask : copy.privateChat;
  if (row.kind === "task") return row.title ?? copy.scheduled;
  if (row.channel === "web") return deliveryChannelName("web", format.locale);
  return fill(row.chatType === "group" ? copy.groupChat : copy.directChat, { channel: channelName(row.channel, format) });
}

function Activity({ rows, format }: { rows: UsageActivity[]; format: BillingFormat }) {
  const { copy } = format;
  const day = new Intl.DateTimeFormat(format.locale, { month: "short", day: "numeric", timeZone: "UTC" });
  return (
    <section aria-label={copy.recentActivity} className="min-w-0 rounded-xl border bg-card p-4 sm:p-5">
      <h3 className="mb-4 font-medium">{copy.recentActivity}</h3>
      {rows.length ? (
        <table className="w-full table-fixed text-left text-sm tabular-nums">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="font-normal"><span className="sr-only">{copy.recentActivity}</span></th>
              <th scope="col" className="w-[17%] text-right font-normal">{copy.turns}</th>
              <th scope="col" className="w-[23%] text-right font-normal">{copy.credits}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index} className="border-t first:border-0">
                <th scope="row" className="py-3 pr-2 font-normal">
                  <div className="flex items-center gap-3">
                    <span title={row.kind === "other" ? undefined : channelName(row.channel, format)} className="shrink-0">
                      {row.kind !== "other" && row.kind !== "summary" && isDeliveryChannel(row.channel) ? <TaskChannelLogo channel={row.channel} className="size-4" />
                        : <CircleDashed aria-hidden className="size-4 text-muted-foreground" />}
                    </span>
                    <div className="min-w-0">
                      <div className="line-clamp-2 font-medium wrap-anywhere">{activityLabel(row, format)}</div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-2sm text-muted-foreground">
                        <time dateTime={row.at}>{day.format(new Date(row.at))}</time>
                        {row.href ? (
                          <>
                            <MetaDot />
                            <Link href={row.href} className="text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring">
                              {row.kind === "task" || row.kind === "summary" ? copy.openTask : copy.openChat}
                            </Link>
                          </>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </th>
                <td className="text-right text-muted-foreground">{format.number(row.turnCount)}</td>
                <td className="text-right font-medium wrap-anywhere">{spend(row.totalMicros, format)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className="py-4 text-sm text-muted-foreground">{copy.emptyActivity}</p>}
    </section>
  );
}

export function UsageViews({ usage, format, view, onView }: {
  usage: UsageBreakdown; format: BillingFormat; view: string; onView: (view: string) => void;
}) {
  const { copy } = format;
  const total = usage.totals.totalMicros;
  return (
    <Tabs value={view} onValueChange={onView} className="gap-4">
      <TabsList aria-label={copy.usage}>
        <TabsTrigger value="overview">{copy.overview}</TabsTrigger>
        {usage.scope === "team" ? <TabsTrigger value="team">{copy.tabTeam}</TabsTrigger> : null}
        <TabsTrigger value="activity">{copy.activity}</TabsTrigger>
        <TabsTrigger value="routines">{copy.routines}</TabsTrigger>
      </TabsList>
      <TabsContent value="overview" className="space-y-6">
        <DailySpend usage={usage} format={format} />
        {total !== "0" ? (
          <div className="grid gap-6 lg:grid-cols-2">
            <Breakdown title={copy.byChannel} format={format} total={total} rows={usage.byChannel.map(row => ({
              key: row.channel, label: channelName(row.channel, format), totalMicros: row.totalMicros, count: row.turnCount,
            }))} />
            <Breakdown title={copy.byModel} format={format} total={total} rows={modelRows(usage, format)} />
          </div>
        ) : null}
      </TabsContent>
      {usage.scope === "team" ? (
        <TabsContent value="team">
          <Breakdown title={copy.byMember} format={format} total={total} rows={usage.byMember.map(m => ({
            key: m.userId ?? "", label: m.userId ? m.name || m.email || copy.unknownSender : copy.unattributed,
            totalMicros: m.totalMicros, count: m.turnCount,
          }))} />
        </TabsContent>
      ) : null}
      <TabsContent value="activity"><Activity rows={usage.recentActivity} format={format} /></TabsContent>
      <TabsContent value="routines">
        <Breakdown title={copy.byTask} format={format} total={total} empty={copy.emptyTasks} rows={usage.byTask.map(task => {
          const id = task.reminderId ?? task.handlerId;
          return { key: id ?? "", label: id ? task.title : copy.hiddenTasks, totalMicros: task.totalMicros, count: task.runCount };
        })} />
      </TabsContent>
    </Tabs>
  );
}

export function BillingUsageView({ orgId, creditUsd, admin, report }: {
  orgId: string; creditUsd: string; admin: boolean; report?: BillingReport;
}) {
  const [range, setRange] = useState<UsageRange>("30d");
  // Kept here so the view stays open while another range loads.
  const [view, setView] = useState("overview");
  const format = useBillingFormat("usd", creditUsd);
  const { copy, fill } = format;
  const { data, error, reload } = useOrgResource(orgResources.billingUsage(orgId, range, admin));
  const usage = data as UsageBreakdown | undefined;
  const runOut = report?.runway.runOutAt;
  const balance = {
    label: copy.teamBalance, value: report ? format.credits(report.balanceMicros) : "—",
    detail: runOut && report.balanceMicros !== "0" && format.creditCount(report.runway.dailyMicros) >= 1
      ? fill(copy.runout, { date: format.day(runOut) }) : null,
  };
  return (
    <div className="space-y-6">
      <UsageHeader
        title={(usage ? usage.scope === "team" : admin) ? copy.teamUsage : copy.yourUsage}
        ranges={usageRanges} range={range} onRange={setRange} format={format}
      />
      {usage?.scope === "self" ? <p className="text-sm text-muted-foreground">{copy.selfNote}</p> : null}
      {error ? <PageLoadError message={copy.usageError} onRetry={() => void reload()} /> : !usage ? <Skeleton className="h-60" /> : (
        <>
          {usage.effectiveRange !== range ? <p className="text-sm text-muted-foreground">{copy.cycleFallback}</p> : null}
          <Metrics metrics={[...usageMetrics(usage, format), balance]} className="sm:grid-cols-3 xl:grid-cols-5 *:last:col-span-2 xl:*:last:col-span-1" />
          <UsageViews usage={usage} format={format} view={view} onView={setView} />
        </>
      )}
    </div>
  );
}
