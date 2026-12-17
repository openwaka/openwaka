import { defineAgent } from "eve";
import { defineDynamic } from "eve/models";

import { compactionThreshold } from "./lib/compaction";
import { modelSelection, statedContextWindow } from "./lib/model-selection";
import { sessionUsageReached } from "./lib/session-usage";
import { currentTurnMark, readTurnLimits, turnLimitReached } from "./lib/turn-limits";

/** Optional fixed history budget (WAKA_COMPACTION_TOKENS); unset keeps Eve's default of 90% of the model window. */
const compactionAt = compactionThreshold(process.env.WAKA_COMPACTION_TOKENS, statedContextWindow(process.env));
/** First spend prompt per session in US dollars (WAKA_SESSION_USD_LIMIT); each approval doubles the next one. */
const sessionUsdLimit = Math.max(0, Number(process.env.WAKA_SESSION_USD_LIMIT)) || 5;
/** Spend and working time one turn may use before it asks to continue (WAKA_TURN_USD_LIMIT, WAKA_TURN_MINUTES_LIMIT). */
const turnLimits = readTurnLimits(process.env);

export default defineAgent({
  // Ship the browser and print fonts with their package assets.
  build: { externalDependencies: ["@sparticuz/chromium", "@fontsource-variable/noto-sans-sc", "playwright-core"] },
  // An AI Gateway model id (AI_GATEWAY_API_KEY locally, OIDC on Vercel), read at run time. WAKA_MODEL_CONTEXT_TOKENS
  // states its context window when the catalog recorded by the build does not list it.
  model: defineDynamic(() => modelSelection(process.env)),
  ...(compactionAt !== undefined && { compaction: { threshold: compactionAt } }),
  limits: {
    sessionUsage: (usage) =>
      sessionUsageReached(sessionUsdLimit, usage) || turnLimitReached(turnLimits, currentTurnMark(), usage, Date.now()),
  },
});
