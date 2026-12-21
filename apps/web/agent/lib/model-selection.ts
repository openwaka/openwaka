import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";

import { modelEndpoint, statedContextWindow } from "../../lib/model-endpoint";

const DEFAULT_MODEL = "anthropic/claude-sonnet-5.5";

type Env = Readonly<Record<string, string | undefined>>;

/** An AI Gateway model ID, or the model of WAKA_MODEL_BASE_URL, with its context window when WAKA_MODEL_CONTEXT_TOKENS states one. */
export type ModelSelection = string | { model: string | LanguageModel; modelContextWindowTokens: number };

export { statedContextWindow };

/**
 * The agent's model. Eve reads a model's context window from the AI Gateway catalog recorded by `eve build`, and
 * fails every turn for a model that catalog does not list: one published after the build, or any model when the
 * build could not reach the gateway. A stated window makes the selection independent of the catalog. With
 * WAKA_MODEL_BASE_URL the model is served by that OpenAI-compatible endpoint instead of the AI Gateway.
 */
export function modelSelection(env: Env): ModelSelection {
  const endpoint = modelEndpoint(env);
  if (endpoint) {
    const provider = createOpenAICompatible({ name: "waka-model", baseURL: endpoint.baseURL, apiKey: endpoint.apiKey, includeUsage: true });
    return { model: provider(endpoint.model), modelContextWindowTokens: endpoint.contextWindowTokens };
  }
  const model = env.WAKA_MODEL?.trim() || DEFAULT_MODEL;
  const tokens = statedContextWindow(env);
  return tokens === undefined ? model : { model, modelContextWindowTokens: tokens };
}
