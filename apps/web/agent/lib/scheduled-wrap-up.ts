import { usage } from "eve/events";
import { defineHarness } from "eve/experimental/harness";

import { currentTurnMark, readTurnLimits, turnLimitReached, turnMark } from "./turn-limits";

const limits = readTurnLimits(process.env);

/** What a run may still do while it wraps up: hand over files it has finished and record what is missing. */
const WRAP_UP_TOOLS = new Set(["send_file", "report_problem"]);

const NOTE = "This scheduled run has reached its limit and nobody can extend it. Write the final reply now, from what you " +
  "already have. You can only call send_file, for files that are already finished, and report_problem. Give the finished " +
  "results first. Then say what was not done and that the run reached its limit. Do not guess missing results or repeat " +
  "anything this run already posted. If it would help, suggest how to split the task.";

/** The browser agent reports to the main agent, which still has its own wrap-up. */
const REPORT_NOTE = "This scheduled run has reached its limit and nobody can extend it. Write your report now, from what you " +
  "already have. You cannot use the browser any more. Give what you found and did first. Then say what was not done and that " +
  "the run reached its limit. Do not guess missing results.";

const wrappingUp = () => currentTurnMark()?.wrapUpSinceMs !== undefined;

/**
 * A scheduled run cannot ask to continue. When it reaches a turn limit, this takes its tools away and asks for the final
 * reply, so the finished part is delivered. turnMustStop bounds how long that may take.
 */
export const scheduledWrapUp = defineHarness({
  async next(ctx, below) {
    const action = await below();
    const mark = currentTurnMark();
    if (mark?.unattended && mark.wrapUpSinceMs === undefined && (action.model || action.call)) {
      const { total } = usage(ctx.view);
      const now = Date.now();
      // A scheduled turn has no approved continuation of its own, so its spend counts from its start.
      if (turnLimitReached(limits, mark, { total, window: total }, now)) turnMark.update(() => ({ ...mark, wrapUpSinceMs: now }));
    }
    return action;
  },
  async selectTools(_ctx, below) {
    const tools = await below();
    return wrappingUp() ? Object.fromEntries(Object.entries(tools).filter(([name]) => WRAP_UP_TOOLS.has(name))) : tools;
  },
  async request(ctx, below) {
    const request = await below();
    if (ctx.purpose === "turn" && wrappingUp()) {
      ctx.announce({ key: "waka.scheduled-wrap-up", kind: "context.instruction", value: ctx.turn?.id ?? "wrap-up", render: () => ctx.session.parent ? REPORT_NOTE : NOTE });
    }
    return request;
  },
});
