import { defineAgent } from "eve";
import { defineHarness } from "eve/experimental/harness";
import { defineDynamic } from "eve/models";

import { approvalNote } from "../../lib/approval-note";
import { compactionCache, compactionThreshold } from "../../lib/compaction";
import { modelSelection, resolveTurnModel, statedContextWindow, turnModel } from "../../lib/model-selection";
import { scheduledWrapUp } from "../../lib/scheduled-wrap-up";
import { readSessionUsdLimit, sessionUsageReached } from "../../lib/session-usage";
import { currentTurnMark, readTurnLimits, turnMustStop } from "../../lib/turn-limits";

const compactionAt = compactionThreshold(process.env.WAKA_COMPACTION_TOKENS, statedContextWindow(process.env));
const sessionUsdLimit = readSessionUsdLimit(process.env);
const turnLimits = readTurnLimits(process.env);

/** Runs in its own session and sandbox. It has no shell, files, memory or connected accounts, and inherits nothing from the main agent. */
export default defineAgent({
  description: "Operates one website in a cloud browser.",
  // Only the use_browser tool opens this agent.
  tool: false,
  defaultTools: false,
  model: defineDynamic(async ctx => {
    const decision = await resolveTurnModel(ctx, process.env);
    const turnId = ctx.turn?.id;
    if (turnId && turnModel.get()?.turnId !== turnId) turnModel.update(() => ({ ...decision, turnId }));
    return modelSelection(process.env, decision);
  }),
  ...(compactionAt !== undefined && { compaction: { threshold: compactionAt } }),
  experimental: { harness: defineHarness([approvalNote, scheduledWrapUp, compactionCache]) },
  limits: {
    sessionUsage: usage =>
      sessionUsageReached(sessionUsdLimit, usage) || turnMustStop(turnLimits, currentTurnMark(), usage, Date.now()),
  },
});
