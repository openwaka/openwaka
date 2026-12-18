import type { SetupChatAppId } from "@/lib/chat-apps";

/** The member's setup progress as GET /api/orgs/{orgId}/setup returns it (`readSetupProgress` in lib/api/setup-api.ts). */
export type SetupProgress = { apps: SetupChatAppId[]; linked: SetupChatAppId[]; tools: boolean; routine: boolean; teammates: boolean };

export function isChatApp(value: unknown): value is SetupChatAppId {
  return value === "slack" || value === "telegram" || value === "whatsapp" || value === "imessage";
}

export function parseSetupProgress(body: Record<string, unknown>): SetupProgress | null {
  const apps = Array.isArray(body.apps) ? body.apps.filter(isChatApp) : null;
  const linked = Array.isArray(body.linked) ? body.linked.filter(isChatApp) : null;
  if (!apps || !linked) return null;
  return { apps, linked, tools: body.tools === true, routine: body.routine === true, teammates: body.teammates === true };
}

/**
 * The sidebar's setup card: shown while the deployment offers a chat app and the member has none linked (Slack counts
 * once the team has connected it), with the setup page's four steps counted as done the same way.
 */
export function setupCard(progress: SetupProgress): { done: number; total: number } | null {
  if (progress.apps.length === 0 || progress.linked.length > 0) return null;
  const steps = [false, progress.tools, progress.routine, progress.teammates];
  return { done: steps.filter(Boolean).length, total: steps.length };
}
