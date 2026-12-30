import { calls, type SessionView } from "eve/events";

import { record } from "./tool-support";

/** Only confirmed posts stand in for the text reply that Eve skips when a tool ends a turn. */
export function toolReply(name: string, input: unknown, output: unknown) {
  const result = record(output);
  const text = name === "goal" && result?.resultPosted === true ? record(input)?.result
    : name === "send_slack_chart" && result?.sent === true && result.final === true ? record(input)?.takeaway : undefined;
  return typeof text === "string" ? text.trim() : undefined;
}

export function postedToolReply(view: SessionView, turnId: string) {
  for (const call of calls(view, { turnId })) {
    if (call.state !== "completed") continue;
    const text = toolReply(call.name, call.input, call.output);
    if (text) return text;
  }
}
