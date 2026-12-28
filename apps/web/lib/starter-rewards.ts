import type { StarterStage } from "@waka/db/credits";

/** One stage of the team's starter offer (STARTER_STAGE_CONFIG in @waka/db/credits) in whole credits. */
export type StarterReward = { stage: StarterStage; credits: number; unlockedAt: string | null };

/** A reward granted longer ago than this is not announced to a browser that has not shown it. */
const ANNOUNCE_MS = 7 * 24 * 60 * 60_000;
const STAGES: readonly unknown[] = ["signup", "slack", "chat_app", "team"] satisfies StarterStage[];

export function parseStarterRewards(value: unknown): StarterReward[] | null {
  if (!Array.isArray(value)) return null;
  return value.flatMap((item: Partial<StarterReward> | null) =>
    item && STAGES.includes(item.stage) && typeof item.credits === "number"
      ? [{ stage: item.stage!, credits: item.credits, unlockedAt: typeof item.unlockedAt === "string" ? item.unlockedAt : null }]
      : []);
}

export function rewardTotals(rewards: StarterReward[]) {
  const total = rewards.reduce((sum, { credits }) => sum + credits, 0);
  const unlocked = rewards.reduce((sum, { credits, unlockedAt }) => sum + (unlockedAt ? credits : 0), 0);
  return { total, unlocked, locked: total - unlocked };
}

/** Rewards to announce: unlocked recently and not yet shown in this browser. The sign-up credits come with the team. */
export function newRewards(rewards: StarterReward[], seen: readonly string[], now = Date.now()): StarterReward[] {
  return rewards.filter(({ stage, unlockedAt }) =>
    stage !== "signup" && unlockedAt !== null && now - Date.parse(unlockedAt) < ANNOUNCE_MS && !seen.includes(stage));
}

const seenKey = (orgId: string) => `waka:starter-rewards-seen:${orgId}`;

/** The rewards to announce now. Each is returned once per team in this browser. */
export function takeNewRewards(orgId: string, rewards: StarterReward[]): StarterReward[] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(seenKey(orgId)) ?? "[]");
    const seen = Array.isArray(stored) ? stored.filter((stage) => typeof stage === "string") : [];
    const fresh = newRewards(rewards, seen);
    if (fresh.length > 0) window.localStorage.setItem(seenKey(orgId), JSON.stringify([...seen, ...fresh.map(({ stage }) => stage)]));
    return fresh;
  } catch {
    // Without storage every page load would announce the same reward again.
    return [];
  }
}
