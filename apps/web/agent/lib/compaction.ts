// Eve compiles a numeric threshold: a fraction of the model's window. The current Gateway models have a 1M-token window.
const assumedContextWindow = 1_000_000;

/**
 * Eve's compaction threshold for WAKA_COMPACTION_TOKENS, or undefined to keep Eve's default (90% of the model's
 * window). Unset by default: with a stable prompt cache (Claude), compacting early rewrites the cached prefix and
 * costs more than reading a long cached history. `contextWindow` is the window WAKA_MODEL_CONTEXT_TOKENS states;
 * without one the budget is a fraction of the assumed window.
 */
export function compactionThreshold(value: string | undefined, contextWindow: number = assumedContextWindow): number | undefined {
  const input = value?.trim() ?? "";
  const tokens = Number(input);
  return /^\d+$/.test(input) && tokens > 0 && tokens <= contextWindow ? tokens / contextWindow : undefined;
}
