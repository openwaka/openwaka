import { billingEnabled, readStarterRewards } from "@waka/db";
import { readCreditUsd, readStarterStages, STARTER_STAGES, type StarterStage } from "@waka/db/credits";

import { canClaimStarterCredits } from "../auth/team-limit";
import { ensureStarterGrants } from "../billing/starter-grants";
import { wholeCredits } from "../credits";
import type { StarterReward } from "../starter-rewards";

/**
 * The team's starter rewards in whole credits, after granting what it has just unlocked. Null with billing off or for a
 * team without the offer. `reachable` leaves out a locked stage that this deployment gives no way to unlock.
 */
export async function claimStarterRewards(orgId: string, userId: string, reachable: (stage: StarterStage) => boolean): Promise<StarterReward[] | null> {
  if (!billingEnabled()) return null;
  await ensureStarterGrants(orgId, userId, "web");
  const rewards = await readStarterRewards(orgId);
  if (!rewards) return null;
  const creditUsd = readCreditUsd();
  return rewards
    .filter(({ stage, unlockedAt }) => unlockedAt || reachable(stage))
    .map(({ stage, amountMicros, unlockedAt }) => ({
      stage, credits: wholeCredits(amountMicros, creditUsd), unlockedAt: unlockedAt?.toISOString() ?? null,
    }));
}

/** What a team this account creates now would start with and could unlock, or null when it would get no starter offer. */
export async function previewStarterRewards(userId: string, headers?: Headers | null): Promise<StarterReward[] | null> {
  if (!billingEnabled() || !(await canClaimStarterCredits(userId, headers))) return null;
  const amounts = readStarterStages();
  const creditUsd = readCreditUsd();
  return STARTER_STAGES
    .filter((stage) => amounts[stage] > BigInt(0))
    .map((stage) => ({ stage, credits: wholeCredits(amounts[stage], creditUsd), unlockedAt: null }));
}
