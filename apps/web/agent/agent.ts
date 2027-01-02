import { defineAgent } from "eve";
import { defaultMaxStepsHarness, defineHarness } from "eve/experimental/harness";
import { defineDynamic } from "eve/models";

import { taskInstructions } from "./lib/task-rollout";
import { approvalFollowUp, followUpPolicy } from "./lib/approval-follow-up";
import { approvalNote } from "./lib/approval-note";
import { compactionCache, compactionThreshold } from "./lib/compaction";
import { modelSelection, resolveTurnModel, statedContextWindow, turnModel } from "./lib/model-selection";
import { outputLimit } from "./lib/output-limit";
import { researchGrounding } from "./lib/research-grounding";
import { scheduledWrapUp } from "./lib/scheduled-wrap-up";
import { readSessionUsdLimit, sessionUsageReached } from "./lib/session-usage";
import { currentTurnMark, readTurnLimits, turnMustStop } from "./lib/turn-limits";

/** Build-time fraction of the model window at which Eve summarizes older history. */
const compactionAt = compactionThreshold(process.env.WAKA_COMPACTION_TOKENS, statedContextWindow(process.env));
/** Optional session spend check (WAKA_SESSION_USD_LIMIT). Each approval doubles the next threshold. */
const sessionUsdLimit = readSessionUsdLimit(process.env);
/** Spend and working time one turn may use before it asks to continue (WAKA_TURN_USD_LIMIT, WAKA_TURN_MINUTES_LIMIT). */
const turnLimits = readTurnLimits(process.env);

// Eve registers the handlers under schedules/ (including skill-refining) by filename.
export default defineAgent({
  // Ship the browser, print fonts and native image library with their package assets.
  build: { externalDependencies: ["@sparticuz/chromium", "@fontsource-variable/noto-sans-sc", "playwright-core", "sharp"] },
  // An AI Gateway model id (AI_GATEWAY_API_KEY locally, OIDC on Vercel), read at run time. WAKA_MODEL_CONTEXT_TOKENS
  // states its context window when the catalog recorded by the build does not list it.
  model: defineDynamic(async ctx => {
    const decision = await resolveTurnModel(ctx, process.env);
    const turnId = ctx.turn?.id;
    if (turnId && turnModel.get()?.turnId !== turnId) turnModel.update(() => ({ ...decision, turnId }));
    const run = ctx.session.auth.current?.attributes;
    // A goal's checks are further apart and share little with other runs.
    return modelSelection(process.env, decision, !!run?.scheduledOccurrenceId && !run.goalId);
  }),
  ...(compactionAt !== undefined && { compaction: { threshold: compactionAt } }),
  approval: followUpPolicy,
  // Eve no longer includes its 200-step guard in the default harness.
  experimental: { harness: defineHarness([approvalNote, approvalFollowUp, taskInstructions, outputLimit, scheduledWrapUp, researchGrounding, compactionCache, defaultMaxStepsHarness]) },
  limits: {
    sessionUsage: (usage) =>
      sessionUsageReached(sessionUsdLimit, usage) || turnMustStop(turnLimits, currentTurnMark(), usage, Date.now()),
  },
});
