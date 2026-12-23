/**
 * Shipped hosted pricing catalog and copy contract for `/pricing` (`Pricing` in messages/<locale>.json).
 * Reflects live openwaka.com plans and top-up packs only; do not add unshipped tiers or discounts.
 * The free plan's starter figures are placeholders, filled from the deployment's settings (starter-offer-copy.ts).
 */

import type { StarterStage } from "@waka/db/credits";

export type PricingTierId = "20k" | "40k" | "80k" | "200k" | "400k";

export type PricingTierSpec = {
  id: PricingTierId;
  priceUsd: number;
  credits: number;
};

/** Monthly Team subscription tiers, matching openwaka.com Stripe catalog. */
export const TEAM_TIERS: readonly PricingTierSpec[] = [
  { id: "20k", priceUsd: 25, credits: 20_000 },
  { id: "40k", priceUsd: 50, credits: 40_000 },
  { id: "80k", priceUsd: 100, credits: 80_000 },
  { id: "200k", priceUsd: 250, credits: 200_000 },
  { id: "400k", priceUsd: 500, credits: 400_000 },
] as const;

/** Default selected Team tier in the interactive pricing picker ($50/mo, 40,000 credits/mo). */
export const DEFAULT_TEAM_TIER_ID: PricingTierId = "40k";

/** One-time top-up packs (never expire). */
export const TOP_UP_PACKS: readonly PricingTierSpec[] = [
  { id: "20k", priceUsd: 25, credits: 20_000 },
  { id: "40k", priceUsd: 50, credits: 40_000 },
  { id: "80k", priceUsd: 100, credits: 80_000 },
  { id: "200k", priceUsd: 250, credits: 200_000 },
  { id: "400k", priceUsd: 500, credits: 400_000 },
] as const;

/** Packs eligible for automatic top-up (all packs except the largest). */
export const AUTO_TOP_UP_PACK_IDS: readonly PricingTierId[] = ["20k", "40k", "80k", "200k"] as const;

export type PricingCopy = {
  hero: {
    title: string;
    body: string;
    enterPromotion: string;
  };
  plans: {
    sectionLabel: string;
    free: {
      name: string;
      subtitle: string;
      price: string;
      cadence: string;
      ctaStart: string;
      ctaSignedIn: string;
      /** `features[0]` lists the starter stages through `{freeSteps}`, built from `steps` (starter-offer-copy.ts). */
      features: readonly string[];
      steps: Record<StarterStage, string>;
    };
    team: {
      name: string;
      subtitle: string;
      perMonth: string;
      creditsPerMonth: string;
      creditsShort: string;
      tierLabel: string;
      ctaStart: string;
      ctaSignedIn: string;
      features: readonly string[];
    };
    selfHosted: {
      name: string;
      subtitle: string;
      price: string;
      cadence: string;
      cta: string;
      features: readonly string[];
    };
  };
  usage: { title: string; body: string; examples: readonly { title: string; prompt: string; detail: string }[] };
  topUps: {
    title: string;
    body: string;
    ctaStart: string;
    ctaSignedIn: string;
    packs: {
      title: string;
      caption: string;
      colPack: string;
      colCredits: string;
      colPrice: string;
      note: string;
    };
    auto: {
      title: string;
      body: string;
      rows: readonly { k: string; v: string }[];
    };
  };
  howItWorks: {
    title: string;
    body: string;
    spendOrderLabel: string;
    spendOrder: readonly string[];
    items: readonly { title: string; body: string }[];
  };
  faq: {
    title: string;
    items: readonly { q: string; a: string }[];
  };
  cta: {
    title: string;
    body: string;
    start: string;
    openConsole: string;
  };
};
