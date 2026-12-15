const DEFAULT_MODEL = "anthropic/claude-sonnet-5.5";

type Env = Readonly<Record<string, string | undefined>>;

/** An AI Gateway model ID, with its context window when WAKA_MODEL_CONTEXT_TOKENS states one. */
export type ModelSelection = string | { model: string; modelContextWindowTokens: number };

/** The context window WAKA_MODEL_CONTEXT_TOKENS states, in tokens: a positive decimal integer, otherwise undefined. */
export function statedContextWindow(env: Env): number | undefined {
  const input = env.WAKA_MODEL_CONTEXT_TOKENS?.trim() ?? "";
  const tokens = Number(input);
  return /^\d+$/.test(input) && Number.isSafeInteger(tokens) && tokens > 0 ? tokens : undefined;
}

/**
 * The agent's model. Eve reads a model's context window from the AI Gateway catalog recorded by `eve build`, and
 * fails every turn for a model that catalog does not list: one published after the build, or any model when the
 * build could not reach the gateway. A stated window makes the selection independent of the catalog.
 */
export function modelSelection(env: Env): ModelSelection {
  const model = env.WAKA_MODEL?.trim() || DEFAULT_MODEL;
  const tokens = statedContextWindow(env);
  return tokens === undefined ? model : { model, modelContextWindowTokens: tokens };
}
