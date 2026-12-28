import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LocaleProvider } from "@/lib/i18n";
import { composerTiers, deploymentModels, selectableModels, type ComposerTier, type ModelSettings } from "@/lib/model-catalog";
import { ComposerModelPicker } from "./composer-model-picker";

const deployment = deploymentModels({});
const settings: ModelSettings = {
  multiModelEnabled: true, paidModelsLocked: false, catalog: selectableModels({}), deployment,
  personalDefaultModel: null, workspaceDefaultModel: null, fastModel: null, deepModel: null,
  effectiveFastModel: deployment.fast, effectiveDeepModel: deployment.deep, isAdmin: false, slackConnected: false, channelModels: {},
};
const render = (value: ModelSettings | null, tier: ComposerTier = "balanced", locale: "en" | "zh" = "en") => renderToStaticMarkup(
  <LocaleProvider initialLocale={locale}><ComposerModelPicker settings={value} value={tier} onChange={() => {}} /></LocaleProvider>,
);

test("the composer offers the member's usual model and the team's deep one", () => {
  assert.deepEqual(composerTiers(settings), { balanced: "anthropic/claude-sonnet-5.6", smart: "anthropic/claude-opus-5.6" });
  assert.deepEqual(composerTiers({ ...settings, workspaceDefaultModel: "google/gemini-4-neon", deepModel: "openai/gpt-6.3-astra", effectiveDeepModel: "openai/gpt-6.3-astra" }),
    { balanced: "google/gemini-4-neon", smart: "openai/gpt-6.3-astra" });
  assert.match(render(settings), /aria-label="Reply model: Balanced"/);
  assert.match(render(settings, "smart"), /data-tier="smart"[^>]*>Smart/);
  assert.match(render(settings, "smart", "zh"), />深度</);
});

test("no picker without a real choice", () => {
  for (const [name, none] of Object.entries({
    loading: null,
    "Free team": { ...settings, paidModelsLocked: true },
    "one model": { ...settings, multiModelEnabled: false },
    "deep turned off": { ...settings, deepModel: "default" },
    "personal default is the deep model": { ...settings, personalDefaultModel: deployment.deep },
    "team default is the deep model": { ...settings, workspaceDefaultModel: deployment.deep },
  } satisfies Record<string, ModelSettings | null>)) {
    assert.equal(composerTiers(none), null, name);
    assert.doesNotMatch(render(none, "smart"), /<button/, name);
  }
});
