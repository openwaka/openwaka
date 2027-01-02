import { appBaseURL } from "./auth/origin";
import type { Locale } from "./locale";

export function siteOrigin(env: Parameters<typeof appBaseURL>[0] = process.env): string {
  return new URL(appBaseURL(env) ?? "https://setall.com").origin;
}

export const SITE_ORIGIN = siteOrigin();

export const OPENWAKA_SOCIAL_PROFILES = [
  { href: "https://x.com/setall_ai", label: "X (Twitter)" },
  { href: "https://www.linkedin.com/company/openwaka/", label: "LinkedIn" },
] as const;

export const OPEN_GRAPH_LOCALES: Record<Locale, string> = { en: "en_US", zh: "zh_CN", "pt-BR": "pt_BR", de: "de_DE" };
