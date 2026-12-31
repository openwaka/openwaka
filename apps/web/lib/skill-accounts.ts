import { platformOf, preferredPlatform, type IntegrationPlatform, type ServiceSource } from "./integration-platforms";
import { isServiceAccount, platformAccounts, serviceStatus, type Integrations } from "./unified-catalog";

export type SkillPlatform = { platform: IntegrationPlatform; source: ServiceSource };

export function skillPlatform(provider: string): SkillPlatform | null {
  const platform = platformOf(provider);
  const { source } = preferredPlatform(provider);
  return platform && (source === "ads" || source === "social") ? { platform, source } : null;
}

export function pluginProviders(providers: string[]) {
  const rows = new Map<string, string>();
  for (const provider of providers) {
    const target = skillPlatform(provider);
    if (!target) {
      rows.set("app:" + provider, provider);
      continue;
    }
    // Prefer the catalog ID when declared. Otherwise use a stable alias for the same platform and account type.
    const id = target.platform.id;
    const key = target.source + ":" + id;
    const prior = rows.get(key);
    if (!prior || provider === id || (prior !== id && provider < prior)) rows.set(key, provider);
  }
  return [...rows.values()];
}

export function catalogApp<T>(provider: string, services: ReadonlyMap<string, T>) {
  const exact = services.get(provider.toLowerCase());
  if (exact !== undefined) return exact;
  const target = skillPlatform(provider);
  if (!target) return;
  for (const [id, entry] of services) {
    const candidate = skillPlatform(id);
    if (candidate?.source === target.source && candidate.platform.id === target.platform.id) return entry;
  }
}

// A social account cannot satisfy an ad requirement on the same platform, or vice versa.
export function platformState({ platform, source }: SkillPlatform, all: Integrations) {
  const accounts = platformAccounts(all, platform).filter(account =>
    account.source === "oomol" ? skillPlatform(account.service)?.source === source : account.source === source);
  if (accounts.some(account => (isServiceAccount(account) ? serviceStatus(account) : account.status) === "active")) return "connected";
  if (all.unavailable.includes(source)) return "unavailable";
  if (!all.canManage) return "admin";
  if (!accounts.length) return "connect";
  // The platform page handles multiple matches and legacy app-specific sign-ins.
  return accounts.length === 1 && isServiceAccount(accounts[0]) ? accounts[0] : "choose";
}
