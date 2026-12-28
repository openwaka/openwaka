// The model that the live runs of the five scorecard suites test. docs/testing.md ("Scorecard") explains it.
import { DEFAULT_WORKSPACE_MODEL_ID } from "../apps/web/lib/default-model.ts";
import { envPath, loadRootEnv } from "./root-env.mjs";

/** The window that e2e/slack-evals.mjs states for every model, so that history is compacted at the same size. */
const CONTEXT_TOKENS = 200_000;

/** WAKA_MODEL from the shell, then from the root .env, otherwise the product default. */
export function evalModel(env = process.env, path = envPath) {
  const file = {};
  loadRootEnv(file, path);
  return env.WAKA_MODEL?.trim() || file.WAKA_MODEL?.trim() || DEFAULT_WORKSPACE_MODEL_ID;
}

/** Call it before the first paid request. The AI Gateway's model list is public and free. */
export async function checkEvalModels(...ids) {
  const response = await fetch("https://ai-gateway.vercel.sh/v1/models", { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error("Could not read the AI Gateway model list: HTTP " + response.status);
  const { data } = await response.json();
  for (const id of ids) {
    const model = data.find(item => item.id === id);
    if (!model) throw new Error(`The AI Gateway has no model ${id}. Set WAKA_MODEL to an ID from its model list`);
    if (model.type !== "language" || !model.tags?.includes("tool-use") || !(model.context_window >= CONTEXT_TOKENS))
      throw new Error(`${id} cannot run the live evals. They need a language model with tool use and a context window of at least ${CONTEXT_TOKENS} tokens`);
  }
}
