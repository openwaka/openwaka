type Env = Readonly<Record<string, string | undefined>>;

/** A model served from the operator's own OpenAI-compatible endpoint instead of the AI Gateway. */
export type ModelEndpoint = { baseURL: string; apiKey: string | undefined; model: string; contextWindowTokens: number };

/** The context window WAKA_MODEL_CONTEXT_TOKENS states, in tokens: a positive decimal integer, otherwise undefined. */
export function statedContextWindow(env: Env): number | undefined {
  const input = env.WAKA_MODEL_CONTEXT_TOKENS?.trim() ?? "";
  const tokens = Number(input);
  return /^\d+$/.test(input) && Number.isSafeInteger(tokens) && tokens > 0 ? tokens : undefined;
}

/** Whether WAKA_MODEL_BASE_URL selects a custom endpoint instead of the AI Gateway. */
export const usesModelEndpoint = (env: Env): boolean => Boolean(env.WAKA_MODEL_BASE_URL?.trim());

/**
 * The endpoint WAKA_MODEL_BASE_URL selects, or null for the AI Gateway. The endpoint needs WAKA_MODEL and
 * WAKA_MODEL_CONTEXT_TOKENS too, because no catalog describes its models. Errors name a variable, never its value.
 */
export function modelEndpoint(env: Env): ModelEndpoint | null {
  const rawUrl = env.WAKA_MODEL_BASE_URL?.trim();
  if (!rawUrl) return null;
  let url: URL | undefined;
  try {
    url = new URL(rawUrl);
  } catch {}
  // Test the raw string: url.search and url.hash are empty for a bare "?" or "#".
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || /[?#]/.test(rawUrl)) {
    throw new Error("WAKA_MODEL_BASE_URL must be an http(s) URL without credentials, query or fragment.");
  }
  const model = env.WAKA_MODEL?.trim();
  if (!model) throw new Error("WAKA_MODEL is required when WAKA_MODEL_BASE_URL is set.");
  const contextWindowTokens = statedContextWindow(env);
  if (contextWindowTokens === undefined) {
    throw new Error("WAKA_MODEL_CONTEXT_TOKENS must be a positive integer when WAKA_MODEL_BASE_URL is set.");
  }
  return { baseURL: rawUrl.replace(/\/+$/, ""), apiKey: env.WAKA_MODEL_API_KEY?.trim() || undefined, model, contextWindowTokens };
}

/** Fails startup for an incomplete endpoint, or one combined with billing, which charges a cost only the AI Gateway reports. */
export function validateModelEndpoint(env: Env = process.env) {
  if (!modelEndpoint(env)) return;
  if (env.WAKA_BILLING === "1") {
    throw new Error("WAKA_BILLING=1 cannot be combined with WAKA_MODEL_BASE_URL: credits are charged from the cost only the AI Gateway reports.");
  }
}
