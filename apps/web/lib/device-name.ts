import { hostApp } from "./in-app-browser";

/** The Setall app itself. Every other app is a browser and goes by its own name. */
const WAKA_APP = "Setall";

/** What a session's user agent says about where it is used. Null for what it does not say, or what it only seems to say. */
export type DeviceKind = { app: string | null; system: string | null };

// The first match wins: other browsers name Chrome and Safari as well.
const BROWSERS = [
  ["Edge", /\bEdg(?:e|A|iOS)?\//],
  ["Opera", /\b(?:OPR|OPT|OPiOS)\//],
  ["Samsung Internet", /\bSamsungBrowser\//],
  ["Firefox", /\b(?:Firefox|FxiOS)\//],
  ["Chrome", /(?:Chrome|CriOS)\//],
  // Without Version/ it is the browser inside another app, which has cookies of its own.
  ["Safari", /\bVersion\/\S+.* Safari\//],
] as const;

const SYSTEMS = [
  // An iPad asks for desktop pages as a Mac, so it counts as one here.
  ["iPhone", /\b(?:iPhone|iPod)\b/],
  ["iPad", /\biPad\b/],
  ["Android", /\bAndroid\b/],
  ["Windows", /\bWindows\b/],
  ["Chromebook", /\bCrOS\b/],
  ["Mac", /\bMacintosh\b/],
  ["Linux", /\bLinux\b/],
] as const;

/**
 * The Setall app names itself and its device (apps/client/src/session.ts). Versions from before that send what their system's
 * network library sends, which is the same on an iPhone and a Mac. No browser sends any of these.
 */
function wakaApp(userAgent: string): DeviceKind | null {
  const own = /^(?:Setall|Waka) \((iPhone|iPad|Mac|Windows|Android)\)$/.exec(userAgent);
  if (own) return { app: WAKA_APP, system: own[1]! };
  if (/^(?:Setall|Waka)\/\S+ CFNetwork\//.test(userAgent)) return { app: WAKA_APP, system: null };
  if (/^Dalvik\//.test(userAgent)) return { app: WAKA_APP, system: "Android" };
  return /^ureq\//.test(userAgent) ? { app: WAKA_APP, system: "Windows" } : null;
}

/** Only names from this file come back, never text from the user agent, which anyone can write. */
export function deviceKind(userAgent: string | null): DeviceKind {
  if (!userAgent) return { app: null, system: null };
  const waka = wakaApp(userAgent);
  if (waka) return waka;
  const embedded = userAgent.includes("; wv)");
  return {
    app: hostApp(userAgent) ?? (embedded ? null : BROWSERS.find(([, pattern]) => pattern.test(userAgent))?.[0] ?? null),
    system: SYSTEMS.find(([, pattern]) => pattern.test(userAgent))?.[0] ?? null,
  };
}

const ENGLISH = { waka: "Setall app", unknown: "Unknown device", on: (app: string, system: string) => `${app} on ${system}` };

/** "Chrome on Mac", or as much of it as is known. */
export function deviceName({ app, system }: DeviceKind, words = ENGLISH): string {
  const name = app === WAKA_APP ? words.waka : app;
  return name && system ? words.on(name, system) : name ?? system ?? words.unknown;
}
