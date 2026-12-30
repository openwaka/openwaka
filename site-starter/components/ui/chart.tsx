"use client"

import * as React from "react"
import { cn } from "cn"
import {
  Legend,
  ResponsiveContainer,
  Tooltip,
  type DefaultLegendContentProps,
  type TooltipContentProps,
} from "recharts"

/** One entry per series. Colors default to --chart-1 to --chart-5 in order; draw a series with var(--color-<key>). */
type ChartConfig = Record<string, { label: React.ReactNode; color?: string }>

const ChartContext = React.createContext<ChartConfig>({})

function ChartContainer({
  config,
  className,
  style,
  children,
  ...props
}: Omit<React.ComponentProps<"div">, "children"> & {
  config: ChartConfig
  children: React.ReactElement
}) {
  const colors = Object.fromEntries(
    Object.entries(config).map(([key, { color }], index) => [
      `--color-${key}`,
      color ?? `var(--chart-${(index % 5) + 1})`,
    ])
  )
  return (
    <ChartContext value={config}>
      <div
        data-slot="chart"
        className={cn(
          "h-64 w-full min-w-0 text-xs [&_.recharts-cartesian-axis-tick_text]:fill-muted-foreground [&_.recharts-cartesian-grid_line]:stroke-divider-subtle [&_.recharts-curve.recharts-tooltip-cursor]:stroke-border [&_.recharts-layer]:outline-hidden [&_.recharts-rectangle.recharts-tooltip-cursor]:fill-muted [&_.recharts-sector]:outline-hidden [&_.recharts-surface]:outline-hidden",
          className
        )}
        style={{ ...colors, ...style }}
        {...props}
      >
        {/* The server has no width to measure. A starting size keeps Recharts from warning. */}
        <ResponsiveContainer initialDimension={{ width: 320, height: 256 }}>
          {children}
        </ResponsiveContainer>
      </div>
    </ChartContext>
  )
}

const ChartTooltip = Tooltip

function ChartTooltipContent({
  active,
  payload,
  label,
  labelFormatter,
  valueFormatter,
  className,
}: Partial<TooltipContentProps> & {
  valueFormatter?: (value: unknown) => React.ReactNode
  className?: string
}) {
  const config = React.use(ChartContext)
  if (!active || !payload?.length) return null
  const title = labelFormatter ? labelFormatter(label, payload) : label
  return (
    <div
      className={cn(
        "grid min-w-32 gap-1.5 rounded-lg border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-overlay",
        className
      )}
    >
      {title != null && title !== "" && <div className="font-medium">{title}</div>}
      {payload.map((item, index) => (
        <div key={index} className="flex items-center gap-2">
          <span
            className="size-2 shrink-0 rounded-xs"
            style={{ background: item.payload?.fill ?? item.color }}
          />
          <span className="text-muted-foreground">
            {(config[String(item.dataKey)] ?? config[String(item.name)])?.label ?? item.name}
          </span>
          <span className="ml-auto pl-2 font-medium tabular-nums">
            {valueFormatter
              ? valueFormatter(item.value)
              : typeof item.value === "number"
                ? item.value.toLocaleString("en-US")
                : item.value}
          </span>
        </div>
      ))}
    </div>
  )
}

const ChartLegend = Legend

function ChartLegendContent({
  payload,
  className,
}: Pick<DefaultLegendContentProps, "payload"> & { className?: string }) {
  const config = React.use(ChartContext)
  return (
    <div className={cn("flex flex-wrap items-center justify-center gap-x-4 gap-y-1 pt-3", className)}>
      {payload?.map((item, index) => (
        <div key={index} className="flex items-center gap-1.5 text-muted-foreground">
          <span className="size-2 shrink-0 rounded-xs" style={{ background: item.color }} />
          {(config[String(item.dataKey)] ?? config[String(item.value)])?.label ?? item.value}
        </div>
      ))}
    </div>
  )
}

export {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
}
