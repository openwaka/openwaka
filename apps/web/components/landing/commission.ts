import { DEFAULT_TEAM_TIER_ID, TEAM_TIERS, TOP_UP_PACKS } from "./pricing-copy";

export const TOP_UP_STEP = Math.min(...TOP_UP_PACKS.map((pack) => pack.priceUsd));
export const RATE_PERCENT = 20;
export const COMMISSION_MONTHS = 12;
const PAYOUT_THRESHOLD = 50;

/** An illustration in whole USD at a constant monthly spend, before any payout or reversal. */
export function commissionEstimate(clients: number, plan: number, topUps: number, months: number) {
  const eligible = clients * (plan + topUps);
  const monthly = eligible * RATE_PERCENT / 100;
  const firstThreshold = Math.ceil(PAYOUT_THRESHOLD / monthly);
  return { eligible, monthly, total: monthly * months, firstThreshold: firstThreshold <= months ? firstThreshold : null };
}

const startingTier = TEAM_TIERS.find((tier) => tier.id === DEFAULT_TEAM_TIER_ID)!;
export const partnerExample = commissionEstimate(1, startingTier.priceUsd, TOP_UP_STEP, COMMISSION_MONTHS);
