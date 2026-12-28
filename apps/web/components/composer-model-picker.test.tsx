import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { compile } from "@tailwindcss/node";
import { build } from "esbuild";
import type { Browser } from "playwright-core";
import { renderToStaticMarkup } from "react-dom/server";
import { DICTIONARY, LocaleProvider } from "@/lib/i18n";
import { LOCALES, type Locale } from "@/lib/locale";
import { composerTiers, deploymentModels, selectableModels, type ComposerTier, type ModelSettings } from "@/lib/model-catalog";
import { openBrowser } from "../../../scripts/e2e/browser.mjs";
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
  assert.match(render(settings), /<div role="group" aria-label="Reply model" data-tier="balanced"/);
  const pressed = (html: string) => [...html.matchAll(/<button[^>]*aria-pressed="(\w+)"[^>]*>([^<]+)</g)].map(([, on, name]) => [name, on]);
  assert.deepEqual(pressed(render(settings)), [["Balanced", "true"], ["Smart", "false"]]);
  assert.deepEqual(pressed(render(settings, "smart")), [["Balanced", "false"], ["Smart", "true"]]);
  assert.deepEqual(pressed(render(settings, "smart", "zh")), [["均衡", "false"], ["深度", "true"]]);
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
    assert.doesNotMatch(render(none, "smart"), /<button|role="group"/, name);
  }
});

/** The picker with its real styles on an empty page, which keeps every choice it reports in `window.log`. */
async function pickerPage(browser: Browser) {
  const directory = fileURLToPath(new URL(".", import.meta.url));
  const { outputFiles } = await build({
    stdin: {
      resolveDir: directory, loader: "tsx", contents: `
        import * as React from "react";
        import { createRoot } from "react-dom/client";
        import { LocaleProvider, useLocale } from "@/lib/i18n";
        import { ComposerModelPicker } from "./composer-model-picker";
        window.log = [];
        function Language() {
          window.speak = useLocale().setLocale;
          return null;
        }
        function Page() {
          const [value, setValue] = React.useState("balanced");
          const [steers, setSteers] = React.useState(false);
          window.steer = setSteers;
          return <LocaleProvider initialLocale="en"><Language /><div style={{ padding: "400px 40px 40px 400px" }}>
            <ComposerModelPicker settings={${JSON.stringify(settings)}} value={value} steersCurrentReply={steers}
              onChange={next => { window.log.push(next); setValue(next); }} />
          </div></LocaleProvider>;
        }
        createRoot(document.getElementById("root")).render(<Page />);`,
    },
    bundle: true, write: false, platform: "browser", jsx: "automatic", logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
  });
  const styles = fileURLToPath(new URL("../app/globals.css", import.meta.url));
  const compiler = await compile(await readFile(styles, "utf8"), { base: fileURLToPath(new URL("../app", import.meta.url)), onDependency() {} });
  const sources = await Promise.all(["composer-model-picker.tsx", "ui/tooltip.tsx"].map(file => readFile(new URL(file, import.meta.url), "utf8")));
  const css = compiler.build(sources.join("\n").split(/[\s"]+/));
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(10_000);
  await page.setContent(`<!doctype html><style>${css}</style><div id="root"></div>`);
  await page.addScriptTag({ content: outputFiles[0]!.text });
  return page;
}

test("one click switches the model, and a tooltip names it", async t => {
  let browser: Browser;
  try {
    browser = await openBrowser();
  } catch (error) {
    // The unit test runners have no browser of their own. `pnpm e2e web-model-picker` covers the same steps there.
    return t.skip(String(error));
  }
  t.after(() => browser.close());
  const page = await pickerPage(browser);
  const group = page.getByRole("group", { name: "Reply model" }), tooltip = page.locator("[role=tooltip][data-open]");
  const segment = (name: string) => group.getByRole("button", { name, exact: true });
  const log = () => page.evaluate(() => (window as unknown as { log: string[] }).log.splice(0));
  const shows = async (tier: ComposerTier) => {
    await page.locator(`[data-tier=${tier}]`).waitFor();
    assert.equal(await group.getByRole("button", { pressed: true }).innerText(), tier === "smart" ? "Smart" : "Balanced");
  };
  const says = async (...lines: string[]) => {
    await tooltip.filter({ hasText: lines[0] }).waitFor();
    assert.deepEqual(await tooltip.locator("> span").allInnerTexts(), lines);
  };

  await shows("balanced");
  const { height, width } = (await group.boundingBox())!;
  assert.equal(height, 36, "as high as Send");
  await segment("Smart").click();
  await shows("smart");
  await segment("Smart").click();
  assert.deepEqual(await log(), ["smart"], "a click on the current choice changes nothing");
  assert.equal((await group.boundingBox())!.width, width, "nothing moves under the pointer");
  await says("Claude Opus 5.6 · $$$");
  await segment("Balanced").click();
  await segment("Balanced").click();
  await shows("balanced");
  assert.deepEqual(await log(), ["balanced"]);
  await says("Claude Sonnet 5.6 · $$");
  await page.mouse.move(5, 5);
  await tooltip.waitFor({ state: "detached" });

  // The keyboard reaches both choices and shows the same tooltips.
  await page.keyboard.press("Tab");
  await says("Claude Opus 5.6 · $$$");
  await page.keyboard.press("Space");
  await shows("smart");
  await page.keyboard.press("Shift+Tab");
  await says("Claude Sonnet 5.6 · $$");
  await page.keyboard.press("Enter");
  await shows("balanced");
  assert.deepEqual(await log(), ["smart", "balanced"]);
  await page.keyboard.press("Shift+Tab");
  await tooltip.waitFor({ state: "detached" });

  // Only Steer adds a line, only to Smart, in every language.
  await page.evaluate(() => (window as unknown as { steer(on: boolean): void }).steer(true));
  for (const locale of LOCALES) {
    await page.evaluate(next => (window as unknown as { speak(locale: Locale): void }).speak(next), locale);
    const words = DICTIONARY[locale], translated = page.getByRole("group", { name: words.modelCommands });
    assert.deepEqual(await translated.getByRole("button").allInnerTexts(), [words.modelBalanced, words.modelSmart], locale);
    await translated.getByRole("button", { name: words.modelBalanced }).hover();
    await says("Claude Sonnet 5.6 · $$");
    await translated.getByRole("button", { name: words.modelSmart }).hover();
    await says("Claude Opus 5.6 · $$$", words.modelSteersReply);
    assert.equal(await tooltip.evaluate(element => element.scrollWidth <= element.clientWidth), true, `${locale} fits`);
    await page.mouse.move(5, 5);
    await tooltip.waitFor({ state: "detached" });
  }
});
