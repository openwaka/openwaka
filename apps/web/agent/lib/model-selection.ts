const DEFAULT_MODEL = "anthropic/claude-sonnet-5.5";

export type ModelSelection = string | { model: string; modelContextWindowTokens: number };

/**
 * The model for the next call: WAKA_MODEL, an AI Gateway model ID.
 *
 * Eve reads a model's context window from the AI Gateway catalog recorded by `eve build` and fails every turn for a
 * model that catalog does not list. WAKA_MODEL_CONTEXT_TOKENS (a positive decimal integer) states the window instead,
 * for a model published after the build or a build that could not reach the catalog. Unset or malformed keeps the
 * catalog lookup.
 */
export function modelSelection(env: Readonly<Record<string, string | undefined>>): ModelSelection {
  const model = env.WAKA_MODEL?.trim() || DEFAULT_MODEL;
  const input = env.WAKA_MODEL_CONTEXT_TOKENS?.trim() ?? "";
  const tokens = Number(input);
  return /^\d+$/.test(input) && Number.isSafeInteger(tokens) && tokens > 0 ? { model, modelContextWindowTokens: tokens } : model;
}
