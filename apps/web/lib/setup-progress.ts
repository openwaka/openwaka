import type { ChatAppId } from "@/lib/chat-apps";
import { parseStarterRewards, rewardTotals, type StarterReward } from "@/lib/starter-rewards";

/** A chat app the setup page can offer. */
export type SetupChatApp = ChatAppId | "teams";

/** The member's setup progress as GET /api/orgs/{orgId}/setup returns it (`readSetupProgress` in lib/api/setup-api.ts). */
export type SetupProgress = {
  apps: SetupChatApp[]; linked: SetupChatApp[]; tools: boolean; teammates: boolean;
  /** The member has already had Waka do something. */
  tried: boolean;
  /** The team's starter credits by stage; null with billing off or for a team without the offer. */
  rewards: StarterReward[] | null;
};

export function isChatApp(value: unknown): value is SetupChatApp {
  return value === "slack" || value === "teams" || value === "telegram" || value === "whatsapp" || value === "imessage";
}

export function parseSetupProgress(body: Record<string, unknown>): SetupProgress | null {
  const apps = Array.isArray(body.apps) ? body.apps.filter(isChatApp) : null;
  const linked = Array.isArray(body.linked) ? body.linked.filter(isChatApp) : null;
  if (!apps || !linked) return null;
  return {
    apps, linked, tools: body.tools === true, teammates: body.teammates === true, tried: body.tried === true,
    rewards: parseStarterRewards(body.rewards),
  };
}

/** Whether an app is one the whole team works in. The others only give each member a handy way to reach Waka. */
export function isTeamApp(app: SetupChatApp): boolean {
  return app === "slack" || app === "teams";
}

/**
 * The setup page's three steps, in order: put Waka in a team chat app, connect a tool, invite teammates. On a
 * deployment that offers no team chat app, any chat app the member links does the first.
 */
export function setupSteps({ apps, linked, tools, teammates }: SetupProgress): [app: boolean, tools: boolean, teammates: boolean] {
  return [apps.some(isTeamApp) ? linked.some(isTeamApp) : linked.length > 0, tools, teammates];
}

/**
 * The sidebar's setup card: shown while the deployment offers a chat app and one of the setup steps is not done, with the
 * starter credits the team can still unlock.
 */
export function setupCard(progress: SetupProgress): { done: number; total: number; locked: number } | null {
  const steps = setupSteps(progress);
  const done = steps.filter(Boolean).length;
  if (progress.apps.length === 0 || done === steps.length) return null;
  return { done, total: steps.length, locked: progress.rewards ? rewardTotals(progress.rewards).locked : 0 };
}

/** Workbench pages an admin can use before setup's required steps are done: the ones that do the steps, and settings. */
export function openDuringSetup(pathname: string): boolean {
  return ["/setup", "/channels", "/connector", "/team", "/account", "/billing"]
    .some((path) => pathname === path || pathname.startsWith(`${path}/`));
}
