import type { FlagsClient } from "@vercel/flags-core";

export type FlagEntities = {
  team?: { id: string };
  user?: { id: string; email?: string };
};

const clients = new Map<string, FlagsClient<FlagEntities>>();

async function evaluateRemote(sdkKey: string, key: string, defaultValue: boolean, entities?: FlagEntities) {
  const { createClient } = await import("@vercel/flags-core");
  let client = clients.get(sdkKey);
  if (!client) {
    client = createClient<FlagEntities>(sdkKey, { staleIfError: 0, disableMetrics: true });
    clients.set(sdkKey, client);
  }
  return client.evaluate<boolean>(key, defaultValue, entities);
}

export async function evaluateBooleanFlag(
  key: string, defaultValue: boolean, entities?: FlagEntities, env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const override = env[`WAKA_FLAG_${key.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`]?.trim();
  if (override) {
    if (["1", "true", "on", "*"].includes(override)) return true;
    if (["0", "false", "off"].includes(override)) return false;
    const email = entities?.user?.email?.toLowerCase();
    return override.split(",").some(entry => {
      const value = entry.trim();
      return !!value && (value === entities?.team?.id || value === entities?.user?.id || value.toLowerCase() === email);
    });
  }

  const sdkKey = env.FLAGS?.trim();
  if (!sdkKey) return defaultValue;

  // Bound the wait for this turn without cancelling a shared SDK refresh.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 2_000); });
    const result = await Promise.race([evaluateRemote(sdkKey, key, defaultValue, entities), timeout]);
    if (result && result.reason !== "error" && typeof result.value === "boolean") return result.value;
  } catch {
    // SDK errors may contain credentials or targeting data.
  } finally {
    clearTimeout(timer);
  }
  console.warn("Feature flag evaluation failed, using default", { key });
  return defaultValue;
}

export function isTaskSummaryEnabled(organizationId: string): Promise<boolean> {
  return evaluateBooleanFlag("task-summaries", true, { team: { id: organizationId } });
}

export const SLACK_EXTERNAL_UX_FLAG = "slack-external-ux";

export function isSlackExternalUxEnabled(entities?: FlagEntities): Promise<boolean> {
  return evaluateBooleanFlag(SLACK_EXTERNAL_UX_FLAG, false, entities);
}

const SLACK_EXTERNAL_PERMISSIONS_FLAG = "slack-external-permissions";

export function isSlackExternalPermissionsEnabled(entities?: FlagEntities): Promise<boolean> {
  return evaluateBooleanFlag(SLACK_EXTERNAL_PERMISSIONS_FLAG, true, entities);
}

/** Lets a team start goals in Slack. Goals that already run continue while this is off. */
export function isSlackGoalsEnabled(organizationId: string): Promise<boolean> {
  return evaluateBooleanFlag("slack-goals", true, { team: { id: organizationId } });
}

export function isWebGoalsEnabled(organizationId: string): Promise<boolean> {
  return evaluateBooleanFlag("web-goals", true, { team: { id: organizationId } });
}

export function isUnifiedGoalsEnabled(organizationId: string): Promise<boolean> {
  return evaluateBooleanFlag("unified-goals", false, { team: { id: organizationId } });
}

/** Shows Activity in the console menu. Waiting approvals are recorded either way, so the page is complete once it is on. */
export function isActivityEnabled(organizationId: string): Promise<boolean> {
  return evaluateBooleanFlag("activity", false, { team: { id: organizationId } });
}

/** Lets members ask Waka in comments on their Google files. */
export function isGoogleCommentsEnabled(organizationId: string): Promise<boolean> {
  return evaluateBooleanFlag("google-comments", false, { team: { id: organizationId } });
}

/** Lets members submit a skill draft to the team's admins. Drafts that already wait can still be decided while this is off. */
export function isSkillSubmissionsEnabled(organizationId: string): Promise<boolean> {
  return evaluateBooleanFlag("skill-submissions", false, { team: { id: organizationId } });
}

/**
 * Offers the first steps on a phone: the tools page behind a Slack invitation, and the pages after an ad. A visitor from an
 * ad has no team yet, so without one this is on only when it is on for everyone. While it is off, links that were already
 * sent still connect tools, and whoever asked for no messages still gets none.
 */
export function isPhoneOnboardingEnabled(organizationId?: string): Promise<boolean> {
  return evaluateBooleanFlag("phone-onboarding", false, organizationId ? { team: { id: organizationId } } : undefined);
}

/**
 * Opens the Waka app to a team, and lets Waka read a member's private chats in other chat apps when they refer to one. Without a team
 * this is on only when it is on for everyone. Apps that are already signed in stay signed in while it is off.
 */
export function isNativeClientEnabled(organizationId?: string): Promise<boolean> {
  return evaluateBooleanFlag("native-client", false, organizationId ? { team: { id: organizationId } } : undefined);
}

/** Offers the Asaas integration for Pix charges. While this is off its key is kept but not used, and an admin can still delete it. */
export function isAsaasPixEnabled(organizationId: string): Promise<boolean> {
  return evaluateBooleanFlag("asaas-pix", false, { team: { id: organizationId } });
}

/** Lets members connect US bank accounts through Plaid and read them. Connected accounts can still be disconnected while this is off. */
export function isBankAccountsEnabled(organizationId: string): Promise<boolean> {
  return evaluateBooleanFlag("bank-accounts", false, { team: { id: organizationId } });
}

const CLOUD_BROWSER_FLAG = "cloud-browser";

/** The build installs the browser only with WAKA_FLAG_CLOUD_BROWSER, so FLAGS alone cannot turn on a browser that is not there. */
export function cloudBrowserInstalled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !["", "0", "false", "off"].includes(env.WAKA_FLAG_CLOUD_BROWSER?.trim() ?? "");
}

/** Whether the operator offers the cloud browser to this team: listed in WAKA_FLAG_CLOUD_BROWSER, or `1` for every team. The team's own switch decides next (team-settings.ts). */
export async function isCloudBrowserOffered(organizationId: string): Promise<boolean> {
  return cloudBrowserInstalled() && evaluateBooleanFlag(CLOUD_BROWSER_FLAG, false, { team: { id: organizationId } });
}

export const pluginPreviewEnabled = (orgId: string) =>
  evaluateBooleanFlag("plugin-preview", false, { team: { id: orgId } });
