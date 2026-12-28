import { DEFAULT_WORKSPACE_MODEL_ID } from "./default-model";
import { usesModelEndpoint } from "./model-endpoint";

type Env = Readonly<Record<string, string | undefined>>;
export { DEFAULT_WORKSPACE_MODEL_ID };
export const DEFAULT_FAST_MODEL_ID = "anthropic/claude-haiku-5.5";
export const DEFAULT_DEEP_MODEL_ID = "anthropic/claude-opus-5.6";
export const MODEL_USE_DEFAULT = "default";

export type ModelOption = { id: string; name: string; tier?: "balanced" | "fast" | "deep" };
export const CURATED_MODELS: readonly ModelOption[] = [
  { id: DEFAULT_WORKSPACE_MODEL_ID, name: "Claude Sonnet 5.6", tier: "balanced" },
  { id: DEFAULT_FAST_MODEL_ID, name: "Claude Haiku 5.5", tier: "fast" },
  { id: DEFAULT_DEEP_MODEL_ID, name: "Claude Opus 5.6", tier: "deep" },
  { id: "openai/gpt-6.3-astra", name: "GPT-6.3 Astra", tier: "deep" },
  { id: "google/gemini-4-neon", name: "Gemini 4 Neon", tier: "balanced" },
  { id: "google/gemini-3.8-flash", name: "Gemini 3.8 Flash", tier: "fast" },
];

const RETIRED_MODELS: Readonly<Record<string, { name: string; replacement: string }>> = {
  "anthropic/claude-sonnet-5.5": { name: "Claude Sonnet 5.5", replacement: DEFAULT_WORKSPACE_MODEL_ID },
  "anthropic/claude-opus-5.5": { name: "Claude Opus 5.5", replacement: DEFAULT_DEEP_MODEL_ID },
};

export function modelDisplayName(id: string) {
  return CURATED_MODELS.find(model => model.id === id)?.name
    ?? RETIRED_MODELS[id]?.name
    ?? (id.split("/").at(-1) || id);
}

export function selectableModels(env: Env, paidModelsLocked = false): readonly ModelOption[] {
  if (usesModelEndpoint(env)) return [];
  if (paidModelsLocked) return CURATED_MODELS.filter(model => model.id === DEFAULT_WORKSPACE_MODEL_ID);
  const id = env.WAKA_MODEL?.trim();
  return id && id !== MODEL_USE_DEFAULT && !CURATED_MODELS.some(model => model.id === id)
    ? [...CURATED_MODELS, { id, name: modelDisplayName(id) }] : CURATED_MODELS;
}

export function isAllowedModelId(value: unknown, env: Env): value is string {
  return typeof value === "string" && selectableModels(env).some(model => model.id === value);
}

/** Map a retired curated model ID to its successor unless the deployment explicitly serves the old ID. */
export function upgradeRetiredModelId(value: string | null | undefined, env: Env): string | null {
  if (typeof value !== "string") return null;
  if (isAllowedModelId(value, env)) return value;
  return RETIRED_MODELS[value]?.replacement ?? value;
}

/** Resolve a stored model preference, upgrading retired curated IDs to their successor when selectable. */
export function resolveStoredModelId(value: string | null | undefined, env: Env): string | null {
  const candidate = upgradeRetiredModelId(value, env);
  return candidate && isAllowedModelId(candidate, env) ? candidate : null;
}

export function deploymentModels(env: Env) {
  return {
    workspace: env.WAKA_MODEL?.trim() || DEFAULT_WORKSPACE_MODEL_ID,
    fast: env.WAKA_MODEL_FAST?.trim() || DEFAULT_FAST_MODEL_ID,
    deep: env.WAKA_MODEL_DEEP?.trim() || DEFAULT_DEEP_MODEL_ID,
  };
}

export type ModelPreferences = {
  personalDefaultModel: string | null;
  workspaceDefaultModel: string | null;
  fastModel: string | null;
  deepModel: string | null;
};

export type ModelSettings = ModelPreferences & {
  multiModelEnabled: boolean;
  paidModelsLocked: boolean;
  catalog: readonly ModelOption[];
  deployment: ReturnType<typeof deploymentModels>;
  effectiveFastModel: string;
  effectiveDeepModel: string;
  isAdmin: boolean;
  slackConnected: boolean;
  channelModels: Record<string, string>;
};

/** What the web composer offers for the next message: the member's usual model, or the team's deep one. */
export type ComposerTier = "balanced" | "smart";

/** The model behind each tier. Null when there is nothing to choose, so the composer shows no picker. */
export function composerTiers(settings: ModelSettings | null): Record<ComposerTier, string> | null {
  if (!settings?.multiModelEnabled || settings.paidModelsLocked || settings.deepModel === MODEL_USE_DEFAULT) return null;
  const balanced = settings.personalDefaultModel ?? settings.workspaceDefaultModel ?? settings.deployment.workspace;
  return balanced === settings.effectiveDeepModel ? null : { balanced, smart: settings.effectiveDeepModel };
}
