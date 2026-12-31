/** How the console looks in one browser. The server reads the cookie, so the first paint already has it. */
export const APPEARANCE_COOKIE = "waka_appearance";

/** Every setting with its values. The first one is the default and is not stored. */
export const APPEARANCE_OPTIONS = {
  theme: ["light", "dark", "system"],
  font: ["inter", "system"],
  sidebar: ["narrow", "wide", "icons"],
  chatWidth: ["standard", "wide"],
} as const;

export type AppearanceKey = keyof typeof APPEARANCE_OPTIONS;
export type Appearance = { [Key in AppearanceKey]: (typeof APPEARANCE_OPTIONS)[Key][number] };

const KEYS = Object.keys(APPEARANCE_OPTIONS) as AppearanceKey[];

export function isAppearanceValue<Key extends AppearanceKey>(key: Key, value: unknown): value is Appearance[Key] {
  return (APPEARANCE_OPTIONS[key] as readonly unknown[]).includes(value);
}

/** Reads the cookie's value. Anything unknown becomes the default. */
export function parseAppearance(cookie: string | undefined): Appearance {
  const saved = new URLSearchParams(cookie);
  return Object.fromEntries(KEYS.map((key) => {
    const value = saved.get(key);
    return [key, isAppearanceValue(key, value) ? value : APPEARANCE_OPTIONS[key][0]];
  })) as Appearance;
}

/** The cookie's value, empty when everything is at its default. */
export function serializeAppearance(appearance: Appearance): string {
  return new URLSearchParams(KEYS.flatMap((key) => appearance[key] === APPEARANCE_OPTIONS[key][0] ? [] : [[key, appearance[key]]])).toString();
}

/** Pages drawn in the light style of the public site keep it in every theme. */
const LIGHT_PATH = "/welcome/";

export function showsDark(theme: Appearance["theme"], systemDark: boolean, pathname: string): boolean {
  return !pathname.startsWith(LIGHT_PATH) && (theme === "dark" || (theme === "system" && systemDark));
}

/**
 * showsDark, inlined. Runs before the first paint, because only the browser knows the system theme. The class stays out of the server's markup,
 * so a later server render cannot take it away.
 */
export const THEME_SCRIPT = `(function(){var r=document.documentElement,t=r.dataset.theme;if(!location.pathname.startsWith("${LIGHT_PATH}")&&(t==="dark"||t==="system"&&matchMedia("(prefers-color-scheme: dark)").matches))r.classList.add("dark")})()`;
