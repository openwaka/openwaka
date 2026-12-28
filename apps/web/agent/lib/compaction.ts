import { defineHarness } from "eve/experimental/harness";

// Eve compiles a numeric threshold: a fraction of the model's window. The current Gateway models have a 1M-token window.
const assumedContextWindow = 1_000_000;

const DEFAULT_COMPACTION_TOKENS = 200_000;

/** An explicit zero restores Eve’s 90% threshold. Small windows keep it unless given a valid override. */
export function compactionThreshold(value: string | undefined, contextWindow: number = assumedContextWindow): number | undefined {
  const input = value?.trim() ?? "";
  if (input === "0") return undefined;
  const tokens = Number(input);
  if (/^\d+$/.test(input) && tokens > 0 && tokens <= contextWindow) return tokens / contextWindow;
  return contextWindow > DEFAULT_COMPACTION_TOKENS ? DEFAULT_COMPACTION_TOKENS / contextWindow : undefined;
}

// Eve's prompt cache layer covers turns only. A native compaction resends the whole conversation, so without this it
// pays the full input price for a prefix the turn just cached. Eve still turns caching off for text summaries.
export const compactionCache = defineHarness({
  async request(ctx, below) {
    const request = await below();
    return ctx.purpose === "compaction" && !request.promptCache ? { ...request, promptCache: { mode: "auto" } } : request;
  },
});
