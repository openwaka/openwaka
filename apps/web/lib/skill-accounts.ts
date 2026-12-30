import { platformOf, preferredPlatform, type IntegrationPlatform, type ServiceSource } from "./integration-platforms";
import { isServiceAccount, serviceStatus, type Integrations } from "./unified-catalog";

export type SkillPlatform = { platform: IntegrationPlatform; source: ServiceSource };

export function skillPlatform(provider: string): SkillPlatform | null {
  const platform = platformOf(provider);
  const { source } = preferredPlatform(provider);
  return platform && (source === "ads" || source === "social") ? { platform, source } : null;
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
  for (const account of all.accounts) {
    if (account.source === "oomol" && account.status === "active") {
      const existing = skillPlatform(account.service);
      if (existing?.source === source && existing.platform.id === platform.id) return "connected";
    }
    if (isServiceAccount(account) && account.source === source && serviceStatus(account) === "active"
      && platformOf(account.platform, source)?.id === platform.id) return "connected";
  }
  if (all.unavailable.includes(source)) return "unavailable";
  return all.canManage ? "connect" : "admin";
}
