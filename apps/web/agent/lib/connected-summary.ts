import { readyCustomApis } from "@waka/db";
import { mcpServersByReadiness } from "../../lib/mcp-oauth-lock";
import { oomolProjectConfigFromEnv, oomolTeamConfigFromEnv } from "@waka/connector-client";

import type { Locale } from "../../lib/locale";
import { departmentReader } from "@waka/db";
import { chatConnectionAccounts } from "./connector-accounts";

export const MAX_GREETING_ITEMS = 6;
export const MAX_PROMPT_ITEMS = 24;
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
  sharedBy?: string;
  /** Through their department: they may only read with it. */
  readOnly?: true;
};

export type ConnectedSummary = {
  accounts: ActiveConnectedAccount[];
  mcpServers: string[];
  personalMcpServers?: string[];
  /** Enabled MCP servers whose tools are missing until an admin (or owner, for personal servers) signs in to them. */
  mcpSignIn?: Array<{ id: string; name: string; personal?: boolean; pluginInstallationId?: string }>;
  customApis?: string[];
  personalCustomApis?: string[];
  /** The deployment can open a sign-in for a new account from a chat. */
  canConnect?: boolean;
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
  return Boolean(summary && (
    summary.accounts.length > 0 ||
    summary.mcpServers.length > 0 ||
    summary.personalMcpServers?.length ||
    summary.customApis?.length ||
    summary.personalCustomApis?.length
  ));
}

/**
 * Load active (`status === "active"`) connector accounts and enabled MCP servers visible in the given scope.
 * - Pass `userId` for 1:1 chats (team accounts, the member's own and those a teammate shares with them).
 * - Pass `userId: null` for shared channels (team accounts only; never leaks personal accounts).
 * - Pass `personalOnly: true` to exclude team connector accounts (returns requester personal accounts when `userId` is set, or no connector accounts when `userId` is `null`; `includeMcp` defaults to `!personalOnly`).
 * - Pass `externalOnly: true` in verified external rooms to include only team accounts, MCP servers and REST APIs marked for external channels.
 * - Pass `personalCustomOwnerMemberId` only in verified 1:1 direct turns where `allowMemberCustomTools` is enabled.
 */
export async function activeConnectedSummary(input: {
  orgId: string;
  userId: string | null;
  /** Adds the accounts shared with the member's department. Pass departmentAccountsAllowed. */
  department?: boolean;
  personalOnly?: boolean;
  includeMcp?: boolean;
  externalOnly?: boolean;
  personalCustomOwnerMemberId?: string;
  env?: NodeJS.ProcessEnv;
}): Promise<ConnectedSummary> {
  const env = input.env ?? process.env;
  const personalOnly = Boolean(input.personalOnly);
  const externalOnly = Boolean(input.externalOnly);
  const includeMcp = input.includeMcp ?? !personalOnly;
  const ownerMemberId = !externalOnly && !personalOnly ? input.personalCustomOwnerMemberId : undefined;
  const connectorsEnabled = Boolean(oomolTeamConfigFromEnv(env));

  const [rawAccounts, mcp, apis] = await Promise.all([
    connectorsEnabled
      ? chatConnectionAccounts(input.orgId, input.userId, personalOnly, undefined, externalOnly, input.department).catch(() => [])
      : Promise.resolve([]),
    includeMcp
      ? mcpServersByReadiness(input.orgId, externalOnly ? { externalOnly: true } : ownerMemberId ? { ownerMemberId } : undefined).catch(() => null)
      : null,
    personalOnly ? [] : readyCustomApis(input.orgId, externalOnly, ownerMemberId ? { ownerMemberId } : undefined).catch(() => []),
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
      ...(account.sharedBy ? { sharedBy: sanitizeDisplayText(account.sharedBy) } : {}),
      ...(departmentReader(account) && { readOnly: true as const }),
    });
  }

  const mcpServers = (mcp?.ready ?? [])
    .filter((server) => !server.ownerMemberId)
    .map((server) => sanitizeDisplayText(server.name))
    .filter(Boolean);
  const personalMcpServers = (mcp?.ready ?? [])
    .filter((server) => Boolean(server.ownerMemberId))
    .map((server) => sanitizeDisplayText(server.name))
    .filter(Boolean);
  const teamApis = apis.filter((api) => !api.ownerMemberId).map((api) => sanitizeDisplayText(api.name)).filter(Boolean);
  const personalCustomApis = apis.filter((api) => Boolean(api.ownerMemberId)).map((api) => sanitizeDisplayText(api.name)).filter(Boolean);

  return {
    accounts,
    mcpServers,
    ...(personalMcpServers.length && { personalMcpServers }),
    ...(mcp?.waiting.length && { mcpSignIn: mcp.waiting.map(({ id, name, ownerMemberId: owner, pluginInstallationId }) => ({
      id, name: sanitizeDisplayText(name), ...(owner ? { personal: true } : {}), ...(pluginInstallationId && { pluginInstallationId }),
    })) }),
    ...(teamApis.length && { customApis: teamApis }),
    ...(personalCustomApis.length && { personalCustomApis }),
    ...(connectorsEnabled && oomolProjectConfigFromEnv(env) && { canConnect: true }),
  };
}

type ConnectedServiceGroup = {
  serviceName: string;
  accounts: ActiveConnectedAccount[];
};

function groupConnectedAccounts(accounts: ActiveConnectedAccount[]): ConnectedServiceGroup[] {
  const groups = new Map<string, ConnectedServiceGroup>();
  for (const account of accounts) {
    const key = account.serviceName.toLowerCase();
    const existing = groups.get(key);
    if (existing) {
      existing.accounts.push(account);
    } else {
      groups.set(key, { serviceName: account.serviceName, accounts: [account] });
    }
  }
  return [...groups.values()];
}

function formatAccountEntry(account: ActiveConnectedAccount, includeScope: boolean): string {
  const sameAsService = !account.label || account.label.toLowerCase() === account.serviceName.toLowerCase();
  if (includeScope) {
    const access = account.sharedBy ? `${account.scope}, shared by ${account.sharedBy}${account.readOnly ? " with the department, read only" : ""}` : account.scope;
    return sameAsService
      ? `${account.serviceName} (${access})`
      : `${account.serviceName} ("${account.label}", ${access})`;
  }
  return sameAsService ? account.serviceName : `${account.serviceName} (${account.label})`;
}

function formatServiceGroup(
  group: ConnectedServiceGroup,
  options: { includeScope: boolean; accountsLabel: (serviceName: string, count: number) => string },
): string {
  if (group.accounts.length === 1) {
    return formatAccountEntry(group.accounts[0]!, options.includeScope);
  }
  const count = group.accounts.length;
  if (!options.includeScope) {
    return options.accountsLabel(group.serviceName, count);
  }
  let teamCount = 0;
  let personalCount = 0;
  for (const account of group.accounts) {
    if (account.scope === "team") teamCount += 1;
    else personalCount += 1;
  }
  if (personalCount === 0) return `${group.serviceName} (${teamCount} team accounts)`;
  if (teamCount === 0) return `${group.serviceName} (${personalCount} personal accounts)`;
  return `${group.serviceName} (${count} accounts: ${teamCount} team, ${personalCount} personal)`;
}

export type FormatConnectedListOptions = {
  includeScope?: boolean;
  maxItems?: number;
  separator?: string;
  morePrefix?: string;
  moreLabel?: (count: number) => string;
  accountsLabel?: (serviceName: string, count: number) => string;
};

export type FormattedConnectedList = {
  list: string;
  totalItems: number;
  omittedCount: number;
};

const LOCALE_CONNECTED_LIST: Record<
  Locale,
  {
    separator: string;
    morePrefix: string;
    moreLabel: (count: number) => string;
    accountsLabel: (serviceName: string, count: number) => string;
  }
> = {
  en: {
    separator: ", ",
    morePrefix: ", ",
    moreLabel: (count) => `+${count} more`,
    accountsLabel: (serviceName, count) => `${serviceName} (${count} accounts)`,
  },
  zh: {
    separator: "、",
    morePrefix: " ",
    moreLabel: (count) => `等另外 ${count} 项`,
    accountsLabel: (serviceName, count) => `${serviceName}（${count} 个账号）`,
  },
  "pt-BR": {
    separator: ", ",
    morePrefix: " ",
    moreLabel: (count) => `e mais ${count}`,
    accountsLabel: (serviceName, count) => `${serviceName} (${count} contas)`,
  },
  de: {
    separator: ", ",
    morePrefix: " ",
    moreLabel: (count) => `und ${count} weitere`,
    accountsLabel: (serviceName, count) => `${serviceName} (${count} Konten)`,
  },
};

/** Compact list grouped by service for greetings or prompts, capped to avoid oversized output. */
export function formatConnectedListDetails(
  summary: ConnectedSummary,
  options: FormatConnectedListOptions = {},
): FormattedConnectedList {
  const includeScope = options.includeScope ?? false;
  const maxItems = options.maxItems ?? MAX_GREETING_ITEMS;
  const separator = options.separator ?? ", ";
  const morePrefix = options.morePrefix ?? separator;
  const moreLabel = options.moreLabel ?? ((count: number) => `+${count} more`);
  const accountsLabel = options.accountsLabel ?? ((serviceName: string, count: number) => `${serviceName} (${count} accounts)`);

  const groups = groupConnectedAccounts(summary.accounts);
  const items = [
    ...groups.map((group) => formatServiceGroup(group, { includeScope, accountsLabel })),
    ...(summary.customApis ?? []).map(name => includeScope ? `${name} (REST API)` : name),
    ...(summary.personalCustomApis ?? []).map(name => includeScope ? `${name} (personal REST API)` : name),
    ...summary.mcpServers.map((name) => (includeScope ? `${name} (MCP)` : name)),
    ...(summary.personalMcpServers ?? []).map((name) => (includeScope ? `${name} (personal MCP)` : name)),
  ];
  const totalItems = items.length;
  if (totalItems === 0) return { list: "", totalItems: 0, omittedCount: 0 };
  if (totalItems <= maxItems) return { list: items.join(separator), totalItems, omittedCount: 0 };
  const shown = items.slice(0, maxItems);
  const omittedCount = totalItems - maxItems;
  return {
    list: `${shown.join(separator)}${morePrefix}${moreLabel(omittedCount)}`,
    totalItems,
    omittedCount,
  };
}

/** Compact comma-separated list grouped by service for greetings or prompts, capped to avoid oversized output. */
export function formatConnectedList(summary: ConnectedSummary, options: FormatConnectedListOptions = {}): string {
  return formatConnectedListDetails(summary, options).list;
}

/** Localized greeting list grouped by service and capped at MAX_GREETING_ITEMS. */
export function formatConnectedListForLocale(
  summary: ConnectedSummary,
  locale: Locale,
  maxItems = MAX_GREETING_ITEMS,
): string {
  const spec = LOCALE_CONNECTED_LIST[locale];
  return formatConnectedList(summary, {
    maxItems,
    separator: spec.separator,
    morePrefix: spec.morePrefix,
    moreLabel: spec.moreLabel,
    accountsLabel: spec.accountsLabel,
  });
}

/** One-line user-role prompt summary injected for every channel turn when active connections exist. */
export function formatConnectedSummaryForPrompt(summary: ConnectedSummary): string | null {
  const { list, omittedCount } = formatConnectedListDetails(summary, {
    includeScope: true,
    maxItems: MAX_PROMPT_ITEMS,
  });
  if (!list) return null;
  if (omittedCount > 0) {
    return `Active integrations already connected and available in this chat: ${list}. Additional active integrations are omitted above for brevity — never assume an unlisted service is unconnected; call manual or integration_search to check the full list. Use connected integrations directly when relevant instead of asking which account is connected or assuming nothing is connected.`;
  }
  return `Active integrations already connected and available in this chat: ${list}. Use them directly when relevant instead of asking which account is connected or assuming nothing is connected. For full capability/inventory questions, multiple accounts of the same service, or expired accounts, still call manual or integration_search.`;
}
