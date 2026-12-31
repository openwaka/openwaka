import { db, tables, toolPolicyStore, type ToolPolicyUpdate } from "@waka/db";
import { and, eq } from "drizzle-orm";
import { adsDefaultMode } from "../../agent/lib/ads-catalog";
import { listOrgConnections, loadAdsCatalog } from "../../agent/lib/ads-client";
import { listTeamAccounts, loadSocialCatalog } from "../../agent/lib/social-client";
import { aisaApiConfigFromEnv, findOrgProfileId } from "../../agent/lib/aisa-api";
import type { ConnectorTool } from "./connector-tools";
import { mcpServerTools } from "./mcp-servers";

export type ServiceTarget = { organizationId: string; source: "ads" | "social" | "mcp"; targetId: string };

export async function serviceAccounts(organizationId: string, source: "ads" | "social", signal: AbortSignal, env = process.env) {
  const config = aisaApiConfigFromEnv(env);
  if (!config) return [];
  const profile = await findOrgProfileId(config, organizationId, signal);
  if (!profile) return [];
  const accounts = await (source === "ads" ? listOrgConnections : listTeamAccounts)(config, organizationId, profile, signal);
  return accounts.map(a => ({
    source, targetId: a.id, platform: a.platform, scope: "team" as const,
    label: a.displayName ?? a.username ?? a.id, status: a.status, connectedBy: null,
  }));
}

export async function serviceTools(target: ServiceTarget, signal: AbortSignal, env = process.env, viewerMemberId?: string) {
  const { source, organizationId, targetId } = target;
  if (source === "mcp") return mcpServerTools(organizationId, targetId, signal, viewerMemberId);
  const config = aisaApiConfigFromEnv(env);
  if (!config) return null;
  const account = (await serviceAccounts(organizationId, source, signal, env)).find(a => a.targetId === targetId);
  if (!account) return null;
  const catalog = await (source === "ads" ? loadAdsCatalog : loadSocialCatalog)(config, signal);
  const overrides = await toolPolicyStore(target).list();
  const tools = Array.from(new Set([...catalog.byId.keys(), ...overrides.keys()]), (actionId): ConnectorTool => {
    const op = catalog.byId.get(actionId);
    const defaultMode = op && "spendWhenActivating" in op ? adsDefaultMode(op) : op?.scope === "social:read" ? "auto" : "ask";
    const overrideMode = overrides.get(actionId) ?? null;
    return { actionId, name: op?.summary ?? actionId, description: op?.description ?? "", available: !!op,
      defaultMode, overrideMode, effectiveMode: overrideMode ?? defaultMode };
  });
  return { account, tools, overrides };
}

export function validChanges(tools: ConnectorTool[], updates: ToolPolicyUpdate[]) {
  const available = new Set(tools.filter(t => t.available).map(t => t.actionId));
  return updates.every(row => !row.mode || available.has(row.actionId)) &&
    new Set(updates.map(row => row.actionId)).size === updates.length;
}

export async function saveServiceTools(target: ServiceTarget, userId: string, updates: ToolPolicyUpdate[], previous?: Map<string, string>) {
  return db.transaction(async tx => {
    // Serialize editors even for the first override, and recheck membership / ownership after review.
    const { organization, member, mcpServer } = tables;
    const [caller] = await tx.select({ id: member.id, role: member.role }).from(organization).innerJoin(member, eq(organization.id, member.organizationId))
      .where(and(eq(organization.id, target.organizationId), eq(member.userId, userId))).for("no key update");
    if (!caller) return null;
    if (target.source === "mcp") {
      const [server] = await tx.select({ ownerMemberId: mcpServer.ownerMemberId }).from(mcpServer)
        .where(and(eq(mcpServer.organizationId, target.organizationId), eq(mcpServer.id, target.targetId))).for("update");
      if (!server) return null;
      if (server.ownerMemberId ? server.ownerMemberId !== caller.id : caller.role !== "admin") return null;
    } else if (caller.role !== "admin") {
      return null;
    }
    const store = toolPolicyStore(target, tx);
    if (previous) {
      const current = await store.list();
      if (current.size !== previous.size || [...previous].some(([k, v]) => current.get(k) !== v)) return null;
    }
    await store.save(userId, updates.length ? updates : "resetAll");
    return Object.fromEntries(await store.list());
  });
}
