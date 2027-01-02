import type { CatalogList, CatalogListItem } from "@/components/connector-view";
import type { CreditPricing } from "@/lib/aisa-price";
import type { TranslationKey } from "@/lib/i18n";
import { platformOf, platformSources, PLATFORMS, type IntegrationPlatform, type ServiceSource } from "@/lib/integration-platforms";

type AppAccount = {
  source: "oomol";
  service: string;
  targetId: string;
  label: string;
  status: "active" | "reconnecting" | "expired";
  accessScope: "team" | "department" | "shared" | "personal";
  /** The name of the teammate who shares it. */
  sharedBy: string | null;
};
export type ServiceAccount = { source: ServiceSource; targetId: string; platform: string; label: string; status: string | null };
type CustomIntegration = { source: "mcp" | "custom_api"; targetId: string; label: string; scope?: "team" | "personal"; status: string };
/** The team's own Asaas account. `available` means that the team may connect one. */
type Asaas = { source: "asaas"; targetId: "asaas"; status: "active" | "available" };
type BuiltIn = { source: "aisa_data"; targetId: string; status: "active" | "disabled" };

/** GET /api/orgs/:orgId/integrations: every account the member can use and what is built in. */
export type Integrations = {
  pluginPreview?: boolean;
  accounts: (AppAccount | ServiceAccount | CustomIntegration | Asaas | BuiltIn)[];
  canManage: boolean;
  aisaTurnLimitMicros: number;
  aisaPricing: CreditPricing;
  /** Sources that did not answer, so their accounts are missing here. */
  unavailable: ServiceSource[];
};

export const AISA_ICON = "/brands/aisa-mark.svg";

export function isCatalogList(value: unknown): value is CatalogList {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return (row.runtime === "ready" || row.runtime === "unconfigured") && Array.isArray(row.services) && Array.isArray(row.categories);
}

export function isIntegrations(value: unknown): value is Integrations {
  const body = value as Partial<Integrations> | null;
  return Array.isArray(body?.accounts) && Array.isArray(body.unavailable) && typeof body.canManage === "boolean";
}

export function isServiceList(value: unknown): value is { accounts: ServiceAccount[]; unavailable: ServiceSource[] } {
  const body = value as Partial<Integrations> | null;
  return Array.isArray(body?.accounts) && body.accounts.every(a => a && isServiceAccount(a)) &&
    Array.isArray(body.unavailable) && body.unavailable.every(source => source === "social" || source === "ads");
}

export const isServiceAccount = (account: Integrations["accounts"][number]): account is ServiceAccount => account.source === "social" || account.source === "ads";

/** Without AIsa a deployment has only the app catalog, so its services keep their own cards. */
export const aisaReady = ({ accounts }: Integrations) => accounts.some(({ source, status }) => source === "aisa_data" && status === "active");

/** AIsa names no reason a sign-in stopped working. Everything but an active account needs a new one. */
export const serviceStatus = ({ status }: ServiceAccount) => status === null || status === "active" ? "active" : "expired";

/** The accounts of a platform, whichever provider holds them. */
export function platformAccounts({ accounts }: Integrations, platform: IntegrationPlatform) {
  return accounts.filter((account): account is AppAccount | ServiceAccount =>
    account.source === "oomol" ? platformOf(account.service)?.id === platform.id
      : isServiceAccount(account) && platformOf(account.platform, account.source)?.id === platform.id);
}

const SCOPES = ["team", "department", "shared", "personal"] as const;
const CATEGORY_NAMES: Record<string, string> = { data: "Data & analytics", social: "Social", marketing: "Marketing", finance: "Finance" };
const DESCRIPTIONS: Record<string, TranslationKey> = { social: "integrationSocialDesc", ads: "integrationAdsDesc", "social,ads": "integrationSocialAdsDesc" };
const CUSTOM_NOTES: Record<string, TranslationKey> = { disabled: "mcpDisabled", paused: "customPausedByAdmin", sign_in_required: "mcpOAuthNotAuthorized", setup_required: "apiPending" };

const noAccounts = () => ({ active: 0, reconnecting: 0, expired: 0 });

export function platformDescription(platform: IntegrationPlatform): TranslationKey {
  return DESCRIPTIONS[platformSources(platform).join()]!;
}

function platformCard(platform: IntegrationPlatform, apps: CatalogListItem[], accounts: ServiceAccount[], t: (key: TranslationKey) => string): CatalogListItem {
  const counts = { ...noAccounts(), team: noAccounts(), department: noAccounts(), shared: noAccounts(), personal: noAccounts() };
  for (const app of apps) {
    for (const status of ["active", "reconnecting", "expired"] as const) {
      counts[status] += app.accounts[status];
      for (const scope of SCOPES) counts[scope][status] += app.accounts[scope]?.[status] ?? 0;
    }
  }
  for (const account of accounts) {
    if (platformOf(account.platform, account.source)?.id !== platform.id) continue;
    counts[serviceStatus(account)] += 1;
    counts.team[serviceStatus(account)] += 1;
  }
  const own = [platform.social && "social", platform.ads && "marketing"].filter((id): id is string => Boolean(id));
  return {
    service: platform.id,
    displayName: platform.name,
    iconUrl: platform.icon,
    description: t(platformDescription(platform)),
    searchAliases: apps.flatMap((app) => [app.service, app.displayName, ...app.searchAliases]),
    categoryIds: [...new Set([...own, ...apps.flatMap((app) => app.categoryIds)])],
    accounts: counts,
  };
}

/**
 * The catalog with everything a team can connect or already has: AIsa first, then one card per platform in the app
 * catalog's order, then what the team added itself. A platform that several services cover takes the place of the first.
 */
export function unifyCatalog(list: CatalogList, integrations: Integrations, t: (key: TranslationKey) => string, pending = false): CatalogList {
  const ready = aisaReady(integrations);
  const apps = list.services.filter(({ service }) => service !== "aisa");
  const accounts = integrations.accounts.filter(isServiceAccount);
  const cards: CatalogListItem[] = [];
  if (!ready) cards.push(...apps);
  else {
    const groups = new Map(PLATFORMS.map((platform) => [platform.id, apps.filter(({ service }) => platformOf(service)?.id === platform.id)]));
    const card = (platform: IntegrationPlatform) => {
      const item = platformCard(platform, groups.get(platform.id)!, accounts, t);
      if (platformSources(platform).some(source => integrations.unavailable.includes(source))) {
        item.accountState = pending ? "loading" : "unavailable";
      }
      return item;
    };
    for (const app of apps) {
      const platform = platformOf(app.service);
      if (!platform) cards.push(app);
      else if (groups.get(platform.id)![0] === app) cards.push(card(platform));
    }
    // A platform the app catalog does not have follows the one before it in the list.
    for (const [index, platform] of PLATFORMS.entries()) {
      if (groups.get(platform.id)!.length) continue;
      const before = PLATFORMS[index - 1]?.id;
      cards.splice(cards.findIndex(({ service }) => service === before) + 1, 0, card(platform));
    }
    cards.unshift({
      service: "aisa", displayName: "AIsa", iconUrl: AISA_ICON, description: t("integrationAisaDesc"), builtIn: true,
      searchAliases: ["web search", "finance", "image", "video"], categoryIds: ["data"], accounts: noAccounts(),
    });
  }
  const asaas = integrations.accounts.find(({ source }) => source === "asaas");
  if (asaas) {
    const active = { ...noAccounts(), active: asaas.status === "active" ? 1 : 0 };
    const same = cards.findIndex(({ service }) => service === "asaas");
    cards.splice(same < 0 ? cards.length : same, same < 0 ? 0 : 1, {
      service: "asaas", displayName: "Asaas", iconUrl: null, description: t("asaasDesc"), searchAliases: ["pix", "brasil", "brazil", "cobrança"],
      categoryIds: ["finance"], accounts: { ...active, team: active, shared: noAccounts(), personal: noAccounts() },
    });
  }
  for (const item of integrations.accounts) {
    if (item.source !== "mcp" && item.source !== "custom_api") continue;
    const active = { ...noAccounts(), active: item.status === "active" ? 1 : 0 };
    const personal = item.scope === "personal";
    cards.push({
      service: `${item.source}:${item.targetId}`, displayName: item.label, iconUrl: null, categoryIds: [], searchAliases: [],
      description: item.source === "mcp" ? t("customServer") : "REST API",
      accounts: { ...active, team: personal ? noAccounts() : active, shared: noAccounts(), personal: personal ? active : noAccounts() },
      custom: { kind: item.source, href: `/connector/${item.source === "mcp" ? "mcp" : "api"}/${encodeURIComponent(item.targetId)}`, note: CUSTOM_NOTES[item.status] },
    });
  }
  const known = new Map(list.categories.map((category) => [category.id, category]));
  const ids = new Set([...known.keys(), ...cards.flatMap(({ categoryIds }) => categoryIds)]);
  return {
    runtime: ready ? "ready" : list.runtime,
    canManage: list.canManage,
    categories: [...ids].flatMap((id) => {
      const count = cards.filter(({ categoryIds }) => categoryIds.includes(id)).length;
      return count ? [{ id, displayName: known.get(id)?.displayName ?? CATEGORY_NAMES[id] ?? id, count }] : [];
    }),
    services: cards,
  };
}
