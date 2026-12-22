import type messages from "@/messages/en.json";

export type CreatorCopy = typeof messages.CreatorProgram;
export const platforms = ["LinkedIn", "X", "Instagram", "YouTube", "TikTok"] as const;
export type Platform = (typeof platforms)[number];

export const creditSteps = [4_000, 12_000, 32_000, 80_000, 160_000] as const;
export const reachSteps = {
  LinkedIn: [500, 2_000, 5_000, 15_000, 30_000],
  X: [500, 3_000, 15_000, 30_000, 100_000],
  Instagram: [500, 3_000, 15_000, 30_000, 200_000],
  YouTube: [500, 2_000, 10_000, 30_000, 80_000],
  TikTok: [500, 3_000, 10_000, 30_000, 70_000],
} as const satisfies Record<Platform, readonly number[]>;

/** Accept a pasted integer in the page locale without reinterpreting decimals. */
export function normalizeReach(raw: string, locale: string) {
  const value = raw.trim();
  const grouped = locale === "de" || locale === "pt-BR"
    ? /^[1-9]\d{0,2}(?:\.\d{3})+$/
    : /^[1-9]\d{0,2}(?:,\d{3})+$/;
  if (grouped.test(value) || /^[1-9]\d{0,2}(?:[ \u00a0\u202f]\d{3})+$/.test(value)) {
    return value.replace(/\D/g, "");
  }
  return value;
}

export function estimate(platform: Platform, raw: string) {
  if (!/^\d{1,12}$/.test(raw)) return null;
  const count = Number(raw);
  const steps = reachSteps[platform];
  const index = steps.filter(threshold => count >= threshold).length - 1;
  const next = steps[index + 1];
  return { index, credits: creditSteps[index] ?? 0, remaining: next ? next - count : 0 };
}
