import { calls, type SessionView } from "eve/events";

import { record } from "./tool-support";

/** Eve ends a successful final chart without emitting a separate text reply. */
export function chartTakeaway(input: unknown, output: unknown) {
  const result = record(output);
  const text = record(input)?.takeaway;
  return result?.sent === true && result.final === true && typeof text === "string" ? text.trim() : undefined;
}

export function postedChartTakeaway(view: SessionView, turnId: string) {
  const chart = calls(view, { turnId, name: "send_slack_chart" }).findLast(call => call.state === "completed");
  return chart && chartTakeaway(chart.input, chart.output);
}
