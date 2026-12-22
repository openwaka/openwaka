import { appBaseURL } from "./auth/origin";
import type { Locale } from "./locale";
import { OPENWAKA_PROFILE_URLS } from "./social-profiles";

export function siteOrigin(env: Parameters<typeof appBaseURL>[0] = process.env): string {
  return new URL(appBaseURL(env) ?? "https://openwaka.com").origin;
}

export const SITE_ORIGIN = siteOrigin();

export const OPENWAKA_SOCIAL_PROFILES = [
  { href: OPENWAKA_PROFILE_URLS.X, label: "X (Twitter)" },
  { href: OPENWAKA_PROFILE_URLS.LinkedIn, label: "LinkedIn" },
] as const;

export const OPEN_GRAPH_LOCALES: Record<Locale, string> = { en: "en_US", zh: "zh_CN", "pt-BR": "pt_BR", de: "de_DE" };
