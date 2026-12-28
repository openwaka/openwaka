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

/** The picker with its real styles on an empty page, which keeps every value it reports in `window.log`. */
async function pickerPage(browser: Browser) {
  const directory = fileURLToPath(new URL(".", import.meta.url));
  const { outputFiles } = await build({
    stdin: {
      resolveDir: directory, loader: "tsx", contents: `
        import * as React from "react";
        import { createRoot } from "react-dom/client";
        import { LocaleProvider, useLocale } from "@/lib/i18n";
        import { ComposerModelPicker } from "./composer-model-picker";
        window.log = { change: [], commit: [] };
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
              onChange={next => { window.log.change.push(next); setValue(next); }} onCommit={next => window.log.commit.push(next)} />
          </div></LocaleProvider>;
        }
        createRoot(document.getElementById("root")).render(<Page />);`,
    },
    bundle: true, write: false, platform: "browser", jsx: "automatic", logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
  });
  const styles = fileURLToPath(new URL("../app/globals.css", import.meta.url));
  const compiler = await compile(await readFile(styles, "utf8"), { base: fileURLToPath(new URL("../app", import.meta.url)), onDependency() {} });
  const css = compiler.build((await readFile(new URL("composer-model-picker.tsx", import.meta.url), "utf8")).split(/[\s"]+/));
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(10_000);
  await page.setContent(`<!doctype html><style>${css}</style><div id="root"></div>`);
  await page.addScriptTag({ content: outputFiles[0]!.text });
  return page;
}

test("the slider moves by dragging, by a click on the track or a label, and with the keyboard", async t => {
  let browser: Browser;
  try {
    browser = await openBrowser();
  } catch (error) {
    // The unit test runners have no browser of their own. `pnpm e2e web-model-picker` covers the same steps there.
    return t.skip(String(error));
  }
  t.after(() => browser.close());
  const page = await pickerPage(browser);
  const popup = page.getByRole("dialog", { name: "Reply model" }), slider = popup.getByRole("slider", { name: "Reply model" });
  const trigger = page.getByRole("button", { name: /^Reply model: / });
  const focused = () => trigger.evaluate(element => element === document.activeElement);
  const log = () => page.evaluate(() => {
    const { log } = window as unknown as { log: { change: string[]; commit: string[] } };
    return { change: log.change.splice(0), commit: log.commit.splice(0) };
  });
  const once = (tier: ComposerTier) => ({ change: [tier], commit: [tier] });
  const shows = async (tier: ComposerTier) => {
    const [name, model, price] = tier === "smart" ? ["Smart", "Claude Opus 5.6", 3] as const : ["Balanced", "Claude Sonnet 5.6", 2] as const;
    await popup.getByText(model, { exact: true }).waitFor();
    assert.equal(await slider.getAttribute("aria-valuetext"), `${name}, ${model}`);
    assert.equal(await popup.getByRole("button", { pressed: true }).innerText(), name);
    assert.equal(await popup.locator("[data-price]").getAttribute("data-price"), String(price));
    assert.equal(await trigger.getAttribute("data-tier"), tier);
  };

  await trigger.click();
  await shows("balanced");
  assert.equal(await popup.innerText().then(text => text.replace(/\s+/g, " ")), "Claude Sonnet 5.6 $$$ Balanced Smart", "nothing but the model, its price and the stops");
  const [panel, pill] = [(await popup.boundingBox())!, (await trigger.boundingBox())!];
  assert.deepEqual([panel.width, Math.round(panel.x + panel.width)], [224, Math.round(pill.x + pill.width)], "the popover ends where the pill ends");
  const control = popup.locator("[data-slot=model-slider]");
  const { x, y, width, height } = (await control.boundingBox())!;
  const middle = y + height / 2;
  const thumb = async () => (await popup.locator("[data-slot=model-slider-thumb]").boundingBox())!;
  assert.deepEqual([Math.round((await thumb()).x - x), height], [0, 24], "the thumb rests flush with the left end");

  // One drag is one choice, however far the pointer goes.
  await page.mouse.move(x + 8, middle);
  await page.mouse.down();
  await page.mouse.move(x + 60, middle, { steps: 4 });
  assert.deepEqual(await log(), { change: [], commit: [] }, "not over the middle yet");
  await page.mouse.move(x + width + 30, middle, { steps: 8 });
  await shows("smart");
  assert.deepEqual(await log(), { change: ["smart"], commit: [] }, "nothing is final during the drag");
  await page.mouse.up();
  assert.deepEqual(await log(), { change: [], commit: ["smart"] });
  assert.equal(Math.round(x + width - (await thumb()).x - (await thumb()).width), 0, "the thumb rests flush with the right end");

  // The very ends of the track count too.
  await page.mouse.click(x + 2, middle);
  await shows("balanced");
  assert.deepEqual(await log(), once("balanced"));
  await page.mouse.click(x + width - 2, middle);
  assert.deepEqual(await log(), once("smart"));
  await popup.getByRole("button", { name: "Balanced" }).click();
  await popup.getByRole("button", { name: "Balanced" }).click();
  await shows("balanced");
  assert.deepEqual(await log(), once("balanced"), "a click on the current label changes nothing");

  await slider.focus();
  for (const [key, tier] of [["ArrowRight", "smart"], ["ArrowLeft", "balanced"], ["End", "smart"], ["Home", "balanced"]] as const) {
    await page.keyboard.press(key);
    await shows(tier);
    assert.deepEqual(await log(), once(tier), key);
  }
  await page.keyboard.press("ArrowLeft");
  assert.deepEqual(await log(), { change: [], commit: [] }, "nothing beyond the first stop");

  // Only Steer adds a line, in every language.
  const steer = (on: boolean) => page.evaluate(value => (window as unknown as { steer(on: boolean): void }).steer(value), on);
  const joins = popup.getByText("Joins the current reply on its model. Switch to Queue to use Smart.");
  assert.equal(await joins.count(), 0);
  await steer(true);
  await joins.waitFor();
  const gap = async () => Math.round((await trigger.boundingBox())!.y - (await popup.boundingBox())!.y - (await popup.boundingBox())!.height);
  assert.equal(await gap(), 8, "the taller popover still stands above the pill");
  for (const locale of [...LOCALES.filter(locale => locale !== "en"), "en"] as const) {
    await page.evaluate(next => (window as unknown as { speak(locale: Locale): void }).speak(next), locale);
    const words = DICTIONARY[locale], translated = page.getByRole("dialog", { name: words.modelCommands });
    await translated.getByText(words.modelSteersReply, { exact: true }).waitFor();
    assert.deepEqual(await translated.getByRole("button").allInnerTexts(), [words.modelBalanced, words.modelSmart], locale);
    assert.equal(await translated.evaluate(element => element.scrollWidth <= element.clientWidth), true, `${locale} fits`);
  }
  await steer(false);
  await joins.waitFor({ state: "detached" });
  assert.equal(await gap(), 8);

  await page.keyboard.press("Escape");
  await popup.waitFor({ state: "hidden" });
  assert.equal(await focused(), true, "Escape gives the focus back");
  await page.keyboard.press("Enter");
  await popup.locator("input[type=range]:focus").waitFor({ state: "attached" });
  await page.keyboard.press("ArrowRight");
  await shows("smart");
  await page.mouse.click(700, 20);
  await popup.waitFor({ state: "hidden" });
  assert.equal(await trigger.getAttribute("data-tier"), "smart", "a click outside closes it and keeps the choice");
});
