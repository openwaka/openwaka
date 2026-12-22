"use client";

import { useState } from "react";

import { PageLoadError } from "@/components/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import type { UsageBreakdown } from "@/lib/api/billing-usage";
import type { UsageRange } from "@/lib/billing-model";
import { orgResources, useOrgResource } from "@/lib/org-data";
import { useBillingFormat, type BillingFormat } from "./billing-format";
import { Breakdown, DailySpend, Metrics, modelRows, UsageHeader, usageMetrics, WorkingHours } from "./usage-parts";

const RANGES = ["7d", "30d", "cycle"] as const satisfies readonly UsageRange[];

export function OwnUsage({ usage, format }: { usage: UsageBreakdown; format: BillingFormat }) {
  const hours = usage.scope === "self" ? usage.whenYouWork : undefined;
  return (
    <>
      <Metrics metrics={usageMetrics(usage, format)} className="lg:grid-cols-4" />
      <DailySpend usage={usage} format={format} />
      {hours ? <WorkingHours {...hours} format={format} /> : null}
      <Breakdown title={format.copy.models} rows={modelRows(usage, format)} total={usage.totals.totalMicros} format={format} />
    </>
  );
}

/** The member's own usage in the active team, for every member. */
export function AccountUsage({ orgId, creditUsd }: { orgId: string; creditUsd: string }) {
  const [range, setRange] = useState<UsageRange>("30d");
  const format = useBillingFormat("usd", creditUsd);
  const { copy } = format;
  const { data, error, reload } = useOrgResource(orgResources.ownUsage(orgId, range));
  const usage = data as UsageBreakdown | undefined;
  return (
    <div className="space-y-5 text-sm">
      <UsageHeader title={copy.yourUsage} ranges={RANGES} range={range} onRange={setRange} format={format} />
      {error ? <PageLoadError message={copy.usageError} onRetry={() => void reload()} /> : !usage ? <Skeleton className="h-60" /> : (
        <>
          {usage.effectiveRange !== range ? <p className="text-sm text-muted-foreground">{copy.cycleFallback}</p> : null}
          <OwnUsage usage={usage} format={format} />
        </>
      )}
    </div>
  );
}
