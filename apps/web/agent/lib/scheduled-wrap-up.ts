import { usage } from "eve/events";
import { defineHarness } from "eve/experimental/harness";

import { isSlackGoalWake } from "./slack-auth";
import { currentTurnMark, readTurnLimits, turnLimitReached, turnMark } from "./turn-limits";

const limits = readTurnLimits(process.env);

/** What a run may still do while it wraps up: hand over files it has finished and record what is missing. */
const WRAP_UP_TOOLS = new Set(["send_file", "report_problem"]);

/** A goal wakes up again, so it also saves its progress and next check, and may end without a message. */
const GOAL_WRAP_UP_TOOLS = new Set([...WRAP_UP_TOOLS, "goal", "no_reply"]);

const NOTE = "This scheduled run has reached its limit and nobody can extend it. Write the final reply now, from what you " +
  "already have. You can only call send_file, for files that are already finished, and report_problem. Give the finished " +
  "results first. Then say what was not done and that the run reached its limit. Do not guess missing results or repeat " +
  "anything this run already posted. If it would help, suggest how to split the task.";

const GOAL_NOTE = "This check of the goal has reached its limit and nobody can extend it. Stop working on it now. You can only call " +
  "goal, send_file, for files that are already finished, report_problem and no_reply. First use goal to save the progress you " +
  "made and choose the next check, or to finish if the goal is done. Do not start anything that needs approval. Then post only " +
  "results, problems or decisions the person needs, from what you already have. Otherwise use no_reply. Do not guess missing " +
  "results or repeat anything already posted.";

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
  async selectTools(ctx, below) {
    const tools = await below();
    if (!wrappingUp()) return tools;
    const kept = isSlackGoalWake(ctx.session.auth.current) ? GOAL_WRAP_UP_TOOLS : WRAP_UP_TOOLS;
    return Object.fromEntries(Object.entries(tools).filter(([name]) => kept.has(name)));
  },
  async request(ctx, below) {
    const request = await below();
    if (ctx.purpose === "turn" && wrappingUp()) {
      ctx.announce({ key: "waka.scheduled-wrap-up", kind: "context.instruction", value: ctx.turn?.id ?? "wrap-up", render: () => ctx.session.parent ? REPORT_NOTE : isSlackGoalWake(ctx.session.auth.current) ? GOAL_NOTE : NOTE });
    }
    return request;
  },
});
