import assert from "node:assert/strict";
import { describe, it } from "node:test";
import vm from "node:vm";

import { parseAppearance, serializeAppearance, showsDark, THEME_SCRIPT, type Appearance } from "./appearance";

const DEFAULTS: Appearance = { theme: "light", font: "inter", sidebar: "narrow", chatWidth: "standard" };

describe("appearance cookie", () => {
  it("keeps the console as it was without a cookie", () => {
    assert.deepEqual(parseAppearance(undefined), DEFAULTS);
    assert.deepEqual(parseAppearance(""), DEFAULTS);
    assert.equal(serializeAppearance(DEFAULTS), "");
  });

  it("reads back what it wrote", () => {
    const chosen: Appearance = { theme: "system", font: "system", sidebar: "icons", chatWidth: "wide" };
    assert.deepEqual(parseAppearance(serializeAppearance(chosen)), chosen);
    assert.equal(serializeAppearance({ ...DEFAULTS, theme: "dark" }), "theme=dark");
  });

  it("falls back per setting for values it does not know", () => {
    assert.deepEqual(parseAppearance('theme="><script>&font=comic&sidebar=icons&constructor=x'), { ...DEFAULTS, sidebar: "icons" });
  });
});

describe("theme before the first paint", () => {
  const scriptShowsDark = (theme: Appearance["theme"], systemDark: boolean, pathname: string) => {
    const classes = new Set<string>();
    vm.runInNewContext(THEME_SCRIPT, {
      document: { documentElement: { dataset: { theme }, classList: classes } },
      location: { pathname },
      matchMedia: () => ({ matches: systemDark }),
    });
    return classes.has("dark");
  };

  it("follows the device only when asked to, and never on a page with its own light design", () => {
    for (const [theme, systemDark, pathname, expected] of [
      ["light", true, "/chat", false],
      ["dark", false, "/chat", true],
      ["system", true, "/chat", true],
      ["system", false, "/chat", false],
      ["dark", true, "/welcome/token", false],
      ["system", true, "/welcome/token", false],
    ] as const) {
      assert.equal(showsDark(theme, systemDark, pathname), expected, `${theme} ${pathname}`);
      assert.equal(scriptShowsDark(theme, systemDark, pathname), expected, `script: ${theme} ${pathname}`);
    }
  });
});
