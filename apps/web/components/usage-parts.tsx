"use client";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { UsageBreakdown } from "@/lib/api/billing-usage";
import type { UsageRange } from "@/lib/billing-model";
import { deliveryChannelName, isDeliveryChannel } from "@/lib/channels-data";
import { formatCredits } from "@/lib/credits";
import { timeZoneOptions } from "@/lib/time-zone";
import type { BillingFormat } from "./billing-format";

/** The charts, tables and figures shared by Billing's Usage and Profile's Usage. Credits only, never money. */

export function spend(micros: string, format: BillingFormat) {
  return formatCredits(micros, format.locale, format.creditUsd, { rounding: "nearest" });
}

/** One tab stop for the whole chart: arrow keys move between the bars, and focus or hover shows a bar's value. */
function BarChart({ label, bars, ticks }: {
  label: string; bars: { key: string; value: number; tip: string }[]; ticks: string[];
}) {
  const peak = Math.max(...bars.map(bar => bar.value));
  return (
    <div role="group" aria-label={label} className="text-xs text-muted-foreground tabular-nums">
      <div className="relative flex h-36 items-end border-y">
        <div aria-hidden className="absolute inset-x-0 top-1/2 border-t border-dashed" />
        {bars.map(({ key, value, tip }, index) => (
          <Tooltip key={key}>
            <TooltipTrigger
              aria-label={tip}
              tabIndex={index === 0 ? 0 : -1}
              onKeyDown={event => {
                const next = event.key === "ArrowRight" ? event.currentTarget.nextElementSibling
                  : event.key === "ArrowLeft" ? event.currentTarget.previousElementSibling : null;
                if (next instanceof HTMLButtonElement) next.focus();
              }}
              className="group relative flex h-full min-w-0 flex-1 items-end justify-center focus-visible:outline-2 focus-visible:outline-ring"
            >
              <span className="w-3/4 max-w-12 rounded-t-sm bg-chart-1/75 group-hover:bg-chart-1 group-focus-visible:bg-chart-1"
                style={{ height: `${100 * value / peak}%`, minHeight: value ? 2 : 0 }} />
            </TooltipTrigger>
            <TooltipContent role="tooltip">{tip}</TooltipContent>
          </Tooltip>
        ))}
      </div>
      <div aria-hidden className="mt-2 flex justify-between">
        {ticks.map((tick, index) => <span key={index}>{tick}</span>)}
      </div>
    </div>
  );
}

function ChartPanel({ title, detail, empty, children }: {
  title: string; detail: string; empty: string | null; children: React.ReactNode;
}) {
  return (
    <figure className="space-y-4 rounded-xl border bg-card p-4 sm:p-5">
      <figcaption className="flex flex-wrap items-center justify-between gap-1">
        <h3 className="font-medium">{title}</h3>
        <span className="text-xs text-muted-foreground">{detail}</span>
      </figcaption>
      {empty ? <p className="py-10 text-center text-sm text-muted-foreground">{empty}</p> : children}
    </figure>
  );
}

export function DailySpend({ usage, format }: { usage: UsageBreakdown; format: BillingFormat }) {
  const { copy, fill } = format;
  const { daily, totals } = usage;
  // These are calendar labels, not instants in the browser's local time zone.
  const day = (index: number) => daily[index].date + "T12:00:00";
  const last = daily.length - 1;
  const ticks = Array.from(new Set([0, Math.round(last / 2), last]));
  const range = fill(copy.rangeSub, { from: format.day(day(0)), to: format.day(day(last)) });
  const total = fill(copy.creditsTotal, { credits: spend(totals.totalMicros, format) });
  return (
    <ChartPanel title={copy.dailySpend} detail={`${range} · UTC`} empty={totals.totalMicros === "0" ? copy.emptyUsage : null}>
      <BarChart
        label={fill(copy.chartLabel, { range, total })}
        bars={daily.map(({ date, totalMicros }, index) => ({
          key: date, value: Number(totalMicros), tip: fill(copy.dayTip, { date: format.day(day(index)), credits: spend(totalMicros, format) }),
        }))}
        ticks={ticks.map(index => format.day(day(index)))}
      />
    </ChartPanel>
  );
}

const clock = (hour: number) => String(hour).padStart(2, "0") + ":00";

export function WorkingHours({ timeZone, hours, format }: { timeZone: string; hours: number[]; format: BillingFormat }) {
  const { copy, fill, locale } = format;
  const detail = fill(copy.hoursRange, { zone: timeZone === "UTC" ? timeZone : timeZoneOptions(locale, [timeZone])[0]?.city ?? timeZone });
  return (
    <ChartPanel title={copy.whenYouWork} detail={detail} empty={hours.some(Boolean) ? null : copy.emptyHours}>
      <BarChart
        label={`${copy.whenYouWork}, ${detail}`}
        bars={hours.map((runs, hour) => ({
          key: String(hour), value: runs, tip: fill(copy.hourTip, { from: clock(hour), to: clock(hour + 1), runs: format.number(runs) }),
        }))}
        ticks={[0, 6, 12, 18, 24].map(clock)}
      />
    </ChartPanel>
  );
}

export type UsageRow = { key: string; label: string; totalMicros: string; count: number };

export function Breakdown({ title, rows, total, format, empty }: {
  title: string; rows: UsageRow[]; total: string; format: BillingFormat; empty?: string;
}) {
  const { copy } = format;
  const percent = new Intl.NumberFormat(format.locale, { style: "percent", maximumFractionDigits: 1 });
  return (
    <section aria-label={title} className="min-w-0 rounded-xl border bg-card p-4 sm:p-5">
      <h3 className="mb-4 font-medium">{title}</h3>
      {rows.length ? (
        <table className="w-full table-fixed text-left text-sm tabular-nums">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="w-[43%] font-normal"><span className="sr-only">{title}</span></th>
              <th scope="col" className="text-right font-normal">{copy.turns}</th>
              <th scope="col" className="text-right font-normal">{copy.share}</th>
              <th scope="col" className="w-[23%] text-right font-normal">{copy.credits}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(row => {
              const fraction = Number(row.totalMicros) / Number(total);
              return (
                <tr key={row.key} className="border-t first:border-0">
                  <th scope="row" className="py-3 pr-2 font-normal">
                    <div className="line-clamp-2 wrap-anywhere" title={row.label}>{row.label}</div>
                    <div aria-hidden className="mt-1.5 h-1 overflow-hidden rounded-full bg-muted">
                      <div className="h-full rounded-full bg-chart-1" style={{ width: `${fraction * 100}%` }} />
                    </div>
                  </th>
                  <td className="text-right text-muted-foreground">{format.number(row.count)}</td>
                  <td className="text-right text-muted-foreground">{percent.format(fraction)}</td>
                  <td className="text-right font-medium wrap-anywhere">{spend(row.totalMicros, format)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : <p className="py-4 text-sm text-muted-foreground">{empty ?? copy.emptyUsage}</p>}
    </section>
  );
}

export function channelName(channel: string, { copy, locale }: BillingFormat) {
  if (channel === "scheduled") return copy.scheduled;
  if (channel === "task_summary") return copy.taskSummary;
  if (channel === "web") return copy.web;
  return isDeliveryChannel(channel) ? deliveryChannelName(channel, locale) : copy.other;
}

export function modelRows(usage: UsageBreakdown, { copy }: BillingFormat): UsageRow[] {
  return usage.byModel.map(({ model, name, totalMicros, turnCount }) => ({
    key: model ?? "", label: name ?? copy.otherModel, totalMicros, count: turnCount,
  }));
}

export type Metric = { label: string; value: string; detail?: string | null };

/** The figures both usage pages start with. */
export function usageMetrics(usage: UsageBreakdown, format: BillingFormat): Metric[] {
  const { copy } = format;
  return [
    { label: copy.periodSpend, value: spend(usage.totals.totalMicros, format) },
    { label: copy.turns, value: format.number(usage.totals.turnCount) },
    { label: copy.scheduledRuns, value: format.number(usage.scheduledRuns) },
    { label: copy.activeDays, value: format.number(usage.activeDays) },
  ];
}

export function Metrics({ metrics, className }: { metrics: Metric[]; className: string }) {
  return (
    <dl className={`grid grid-cols-2 gap-3 ${className}`}>
      {metrics.map(({ label, value, detail }) => (
        <div key={label} className="min-w-0 rounded-xl border bg-card p-4">
          <dt className="text-sm font-medium text-muted-foreground">{label}</dt>
          <dd className="mt-2 text-2.5xl font-semibold tracking-tight tabular-nums wrap-anywhere">{value}</dd>
          {detail ? <dd className="mt-1 text-xs text-muted-foreground">{detail}</dd> : null}
        </div>
      ))}
    </dl>
  );
}

export function UsageHeader({ title, ranges, range, onRange, format }: {
  title: string; ranges: readonly UsageRange[]; range: UsageRange; onRange: (range: UsageRange) => void; format: BillingFormat;
}) {
  const { copy, fill } = format;
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      <div role="group" aria-label={copy.range} className="inline-flex max-w-full flex-wrap rounded-lg bg-accent p-0.5 dark:bg-muted">
        {ranges.map(option => (
          <button key={option} type="button" aria-pressed={range === option} onClick={() => onRange(option)}
            className="min-h-[30px] rounded-sm border border-transparent px-3 py-0.5 text-sm font-medium whitespace-nowrap text-foreground/70 transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid aria-pressed:border-border aria-pressed:bg-card aria-pressed:text-foreground dark:text-muted-foreground dark:hover:text-foreground dark:aria-pressed:border-input dark:aria-pressed:bg-input/30 dark:aria-pressed:text-foreground">
            {option === "cycle" ? copy.cycle : fill(copy.shortDays, { days: parseInt(option, 10) })}
          </button>
        ))}
      </div>
    </div>
  );
}
