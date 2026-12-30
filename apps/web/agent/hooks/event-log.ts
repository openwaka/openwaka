import { calls } from "eve/events";
import { defineHook } from "eve/hooks";

import { postedChartTakeaway } from "../lib/slack-chart-reply";
import { eventMetricsEnabled, recordModelCost } from "../../lib/event-metrics";
import { eventLogsEnabled } from "../../lib/event-log";
import { modelFailed, turnSettled, turnStarted } from "../lib/turn-events";

/** Eve records the subscribed event names at build time. */
export function alertHook(env: Record<string, string | undefined>) {
  const logs = eventLogsEnabled(env);
  const metrics = eventMetricsEnabled(env);
  return defineHook({
    events: {
      ...(logs && {
        "turn.started"(event) {
          turnStarted(event.data.turnId);
        },
        "turn.settled"(event, ctx) {
          const noReply = calls(ctx.view, { name: "no_reply" }).some((call) => call.turnId === event.data.turnId && call.state === "completed");
          const takeaway = postedChartTakeaway(ctx.view, event.data.turnId);
          turnSettled({ ...event.data, noReply, reply: takeaway ? [takeaway] : event.data.reply }, ctx.session.auth.current);
        },
      }),
      ...(metrics && {
        "usage.recorded"({ data }) {
          // A parent also records its subagents' spend, owned by the call; the subagent's own runs already counted it.
          if (data.kind === "model" && data.owner && "runId" in data.owner) recordModelCost(data.usage.costUsd);
        },
      }),
      ...((logs || metrics) && {
        "model.retried"({ data }, ctx) {
          modelFailed(data.error, ctx.session.auth.current);
        },
        "model.settled"({ data }, ctx) {
          if (data.outcome === "failed") modelFailed(data.error, ctx.session.auth.current);
        },
      }),
    },
  });
}

export default alertHook(process.env);
