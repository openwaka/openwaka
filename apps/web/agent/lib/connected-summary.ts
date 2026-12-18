import { oomolTeamConfigFromEnv } from "@waka/connector-client";
import { listEnabledMcpServers } from "@waka/db";

import { chatConnectionAccounts } from "./connector-accounts";

const MAX_DISPLAY_ITEMS = 8;
const MAX_LABEL_CHARS = 40;

const PROVIDER_DISPLAY_NAMES: Record<string, string> = {
  shopify: "Shopify",
  meta_ads: "Meta Ads",
  facebook_ads: "Meta Ads",
  google_ads: "Google Ads",
  google_analytics: "Google Analytics",
  google_calendar: "Google Calendar",
  google_docs: "Google Docs",
  google_drive: "Google Drive",
  google_sheets: "Google Sheets",
  gmail: "Gmail",
  github: "GitHub",
  gitlab: "GitLab",
  hubspot: "HubSpot",
  linear: "Linear",
  linkedin: "LinkedIn",
  notion: "Notion",
  salesforce: "Salesforce",
  shopee: "Shopee",
  slack: "Slack",
  stripe: "Stripe",
  tiktok: "TikTok",
  tiktok_ads: "TikTok Ads",
  tiktok_shop: "TikTok Shop",
  whatsapp: "WhatsApp",
  youtube: "YouTube",
};

type ActiveConnectedAccount = {
  provider: string;
  serviceName: string;
  label: string;
  scope: "team" | "personal";
};

export type ConnectedSummary = {
  accounts: ActiveConnectedAccount[];
  mcpServers: string[];
};

export function emptyConnectedSummary(): ConnectedSummary {
  return { accounts: [], mcpServers: [] };
}

export function sanitizeDisplayText(value: string, maxChars = MAX_LABEL_CHARS): string {
  const cleaned = value
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(cleaned);
  return chars.length > maxChars ? `${chars.slice(0, maxChars - 1).join("")}…` : cleaned;
}

export function formatProviderName(provider: string): string {
  const normalized = provider.trim().toLowerCase();
  if (!normalized) return "";
  const known = PROVIDER_DISPLAY_NAMES[normalized];
  if (known) return known;
  return normalized
    .split(/[_-]+/)
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join(" ");
}

export function hasConnectedItems(summary: ConnectedSummary | undefined): boolean {
  return Boolean(summary && (summary.accounts.length > 0 || summary.mcpServers.length > 0));
}

/**
 * Load active (`status === "active"`) connector accounts and enabled MCP servers visible in the given scope.
 * - Pass `userId` for 1:1 chats (team + member's personal accounts).
 * - Pass `userId: null` for shared channels (team accounts only; never leaks personal accounts).
 * - Pass `personalOnly: true` to exclude team connector accounts (returns requester personal accounts when `userId` is set, or no connector accounts when `userId` is `null`; `includeMcp` defaults to `!personalOnly`).
 */
export async function activeConnectedSummary(input: {
  orgId: string;
  userId: string | null;
  personalOnly?: boolean;
  includeMcp?: boolean;
  env?: NodeJS.ProcessEnv;
}): Promise<ConnectedSummary> {
  const env = input.env ?? process.env;
  const personalOnly = Boolean(input.personalOnly);
  const includeMcp = input.includeMcp ?? !personalOnly;
  const connectorsEnabled = Boolean(oomolTeamConfigFromEnv(env));

  const [rawAccounts, rawMcp] = await Promise.all([
    connectorsEnabled
      ? chatConnectionAccounts(input.orgId, input.userId, personalOnly).catch(() => [])
      : Promise.resolve([]),
    includeMcp
      ? listEnabledMcpServers(input.orgId).catch(() => [])
      : Promise.resolve([]),
  ]);

  const accounts: ActiveConnectedAccount[] = [];
  for (const account of rawAccounts) {
    if (account.status !== "active") continue;
    const serviceName = formatProviderName(account.provider);
    if (!serviceName) continue;
    const label = sanitizeDisplayText(account.label);
    accounts.push({
      provider: account.provider,
      serviceName,
      label,
      scope: account.scope,
    });
  }

  const mcpServers = rawMcp
    .map((server) => sanitizeDisplayText(server.name))
    .filter(Boolean);

  return { accounts, mcpServers };
}

function formatAccountEntry(account: ActiveConnectedAccount, includeScope: boolean): string {
  const sameAsService = !account.label || account.label.toLowerCase() === account.serviceName.toLowerCase();
  if (includeScope) {
    return sameAsService
      ? `${account.serviceName} (${account.scope})`
      : `${account.serviceName} ("${account.label}", ${account.scope})`;
  }
  return sameAsService ? account.serviceName : `${account.serviceName} (${account.label})`;
}

/** Compact comma-separated list for greetings or prompts, capped to avoid oversized output. */
export function formatConnectedList(
  summary: ConnectedSummary,
  options: { includeScope?: boolean; maxItems?: number; moreLabel?: (count: number) => string; separator?: string } = {},
): string {
  const includeScope = options.includeScope ?? false;
  const maxItems = options.maxItems ?? MAX_DISPLAY_ITEMS;
  const separator = options.separator ?? ", ";
  const moreLabel = options.moreLabel ?? ((count: number) => `+${count} more`);

  const items = [
    ...summary.accounts.map((account) => formatAccountEntry(account, includeScope)),
    ...summary.mcpServers.map((name) => (includeScope ? `${name} (MCP)` : name)),
  ];
  if (items.length === 0) return "";
  if (items.length <= maxItems) return items.join(separator);
  const shown = items.slice(0, maxItems);
  return `${shown.join(separator)}${separator}${moreLabel(items.length - maxItems)}`;
}

/** One-line user-role prompt summary injected for every channel turn when active connections exist. */
export function formatConnectedSummaryForPrompt(summary: ConnectedSummary): string | null {
  const list = formatConnectedList(summary, { includeScope: true });
  if (!list) return null;
  return `Active integrations already connected and available in this chat: ${list}. Use them directly when relevant instead of asking which account is connected or assuming nothing is connected. For full capability/inventory questions or expired accounts, still call manual.`;
}
