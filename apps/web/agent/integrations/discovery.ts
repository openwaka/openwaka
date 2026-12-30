import { db, departmentReader, readConnectionToolPolicy, toolPolicyStore } from "@waka/db";
import type { ToolContext } from "eve/tools";
import type { z } from "zod";
import { HIDDEN_CHAT_APP_MESSAGE, isHiddenCatalogService } from "../../lib/connector-connect-mode";
import { preferredPlatform } from "../../lib/integration-platforms";
import { connectorReadsOnly, defaultConnectorToolPolicy } from "../lib/connector-approval";
import { fitHints } from "../lib/connector-search";
import { requireMember } from "../lib/tool-support";
import { connectorAudience, departmentLimits, UNKNOWN_ACTION, UnknownActionError, visibleConnectorAccounts } from "./connectors";
import type { Dispatch } from "./dispatch";
import { actionSource, isAsaasService, notConfigured, type describeInput, type searchInput } from "./routing";

type Service = "social" | "ads";
type Row = Record<string, unknown>;
const rows = (value: unknown) => value as Row[];

async function appAccounts(ctx: ToolContext, service?: string) {
  const auth = ctx.session.auth;
  const audience = await connectorAudience(auth);
  const accounts = (await visibleConnectorAccounts(auth, service)).filter(a => a.provider !== "aisa" &&
    (audience !== "external-team" || a.status === "active"));
  const ids = accounts.flatMap(a => a.connectedByUserId ? [a.connectedByUserId] : []);
  const names = new Map(audience === "direct" && ids.length ? (await db.query.user.findMany({
    where: { id: { in: ids } }, columns: { id: true, name: true },
  })).map(u => [u.id, u.name]) : []);
  return accounts.map(a => {
    const visible = a.scope === "team" || audience === "direct";
    return { source: "oomol", service: a.provider, targetId: visible ? a.id : null,
      label: visible ? a.label : null, scope: a.scope, status: a.status, sharedBy: a.sharedBy, ...departmentLimits(a),
      connectedBy: names.get(a.connectedByUserId ?? "") ?? null };
  });
}

async function teamAccounts(d: Dispatch, ctx: ToolContext, source: Service, platform?: string) {
  const ads = source === "ads";
  const result = await d.run(ads ? "ads_list_connections" : "social_list_accounts", { platform }, ctx);
  return rows(ads ? result.connections : result.accounts).map(a => ({
    source, platform: a.platform, targetId: String(ads ? a.connectionId : a.accountId),
    label: a.name, status: a.status, scope: "team", connectedBy: null,
  }));
}

export function discovery(d: Dispatch, scheduled: boolean, aisaConfigured = true) {
  async function search(input: z.infer<typeof searchInput>, ctx: ToolContext) {
    const { query, source } = input;
    const limit = input.limit ?? (source === "mcp" || source === "custom_api" ? (query ? 20 : 50) : 10);
    const catalogLimit = Math.min(limit, 20);
    const named = input.service ?? input.platform;
    const service = named?.toLowerCase().replace(/[ -]+/g, "_");
    const preferred = service && preferredPlatform(service, source === "mcp" || source === "custom_api" ? undefined : source);
    if ((source === "social" || source === "ads") && !aisaConfigured) throw new Error(notConfigured);
    const providers = ["social", "ads", "oomol", "mcp", "custom_api", "asaas"] as const;
    const settled = await Promise.allSettled(providers.map(async provider => {
      if (source && provider !== source) return;
      if (provider === "asaas") {
        if (!d.has("asaas_search")) return;
        return await d.run("asaas_search", { query, service: named }, ctx) as { accounts: Row[]; actions: Row[]; remaining?: number; unavailable: string[] };
      }
      if (d.has("asaas_search") && isAsaasService(service)) return;
      if (provider === "mcp" || provider === "custom_api") {
        if (!d.has(provider + "_search")) {
          if (source) throw new Error("This integration is unavailable in this chat.");
          return;
        }
        return await d.run(provider + "_search", { query, service: named, limit, only: !!source }, ctx) as {
          accounts: Row[]; actions: Row[]; remaining?: number; unavailable: string[];
        };
      }
      // Only a team's own server or API can have such a name.
      if (service && !/^[a-z0-9_]+$/.test(service)) return;
      if (provider === "oomol") {
        if (!d.has("connector_search_actions") || service === "aisa") return;
        const overlap = aisaConfigured && preferred && preferred.source !== "oomol" ? preferred : null;
        const accounts = (await appAccounts(ctx, overlap ? undefined : service)).filter(a => {
          if (!overlap) return true;
          const route = preferredPlatform(a.service);
          return route.source === overlap.source && route.platform === overlap.platform;
        });
        if (overlap && !accounts.length) return;
        if (service && isHiddenCatalogService(service) && !accounts.length) return;
        const services = overlap ? [...new Set(accounts.map(a => a.service))] : [service];
        const catalogs = await Promise.all(services.map(service => query
          ? d.run("connector_search_actions", { q: query, service, limit: catalogLimit }, ctx)
          : service ? d.run("connector_list_actions", { service }, ctx) : { actions: [] }));
        const matched = catalogs.flatMap(result => rows(result.actions)).filter(a => {
          const slug = String(a.service);
          if (slug === "aisa") return false;
          if (isHiddenCatalogService(slug)) return accounts.some(t => t.service === slug);
          return !aisaConfigured || preferredPlatform(slug).source === "oomol" || accounts.some(t => t.service === slug);
        });
        const actions = matched.slice(0, catalogLimit).map(a => ({ ...a, source: provider, actionId: a.actionId ?? a.id }));
        return { accounts, actions, remaining: Math.max(0, matched.length - actions.length), unavailable: [] };
      }
      if (!d.has(provider + "_search_operations")) return;
      const route = service && preferredPlatform(service, provider);
      if (route && route.source !== provider) return;
      const platform = route ? route.platform : undefined;
      const accounts = await teamAccounts(d, ctx, provider, platform);
      const result = query ? await d.run(provider + "_search_operations", {
        q: query, platform, limit: catalogLimit, effect: scheduled ? "read" : undefined,
      }, ctx) : { operations: [] };
      const actions = rows(result.operations).map(a => ({ ...a, source: provider, actionId: provider + ":" + a.operationId }));
      return { accounts, actions, remaining: 0, unavailable: [] };
    }));
    const results = settled.flatMap(r => r.status === "fulfilled" && r.value ? [r.value] : []);
    const failure = settled.find(r => r.status === "rejected");
    if (failure && (!results.length || ctx.abortSignal.aborted)) throw failure.reason;
    const remaining = results.reduce((sum, r) => sum + (r.remaining ?? 0), 0);
    return fitHints({
      accounts: results.flatMap<Row>(r => r.accounts), actions: results.flatMap<Row>(r => r.actions),
      ...(remaining > 0 && { remaining }),
      unavailable: [...providers.filter((_, i) => settled[i].status === "rejected"), ...results.flatMap(r => r.unavailable)],
    });
  }

  async function describe(input: z.infer<typeof describeInput>, ctx: ToolContext) {
    const { orgId } = await requireMember(ctx.session.auth);
    async function policies(source: Service) {
      const accounts = await teamAccounts(d, ctx, source);
      return Promise.all(accounts.filter(a => !input.targetId || input.targetId === a.targetId).map(async ({ targetId }) => ({
        targetId, overrides: await toolPolicyStore({ organizationId: orgId, source, targetId }).list(),
      })));
    }
    // Read each server once for all of its tools.
    const custom = new Map((await Promise.all((["mcp", "custom_api", "asaas"] as const).map(async source => {
      const actionIds = input.actionIds.filter(id => actionSource(id) === source);
      return actionIds.length ? rows((await d.run(source + "_describe", { actionIds }, ctx)).actions) : [];
    }))).flat().map(action => [action.actionId, action]));
    const available = new Map<Service, ReturnType<typeof policies>>();
    const found = await Promise.allSettled(input.actionIds.map(async actionId => {
      const source = actionSource(actionId);
      if (source === "mcp" || source === "custom_api" || source === "asaas") return custom.get(actionId)!;
      if (source === "oomol") {
        const { action, tip } = await d.run("connector_get_action", { actionId }, ctx) as { action: Row; tip?: string };
        const service = String(action.service);
        if (service === "aisa") throw new Error("Use aisa_search.");
        const accounts = await visibleConnectorAccounts(ctx.session.auth, service, input.scope);
        if (isHiddenCatalogService(service) && !accounts.length) {
          const legacy = await db.query.connection.findFirst({
            where: { organizationId: orgId, provider: service, accountLabel: { isNotNull: true } }, columns: { id: true },
          });
          if (!legacy) throw new Error(HIDDEN_CHAT_APP_MESSAGE);
        }
        const fallback = defaultConnectorToolPolicy(action, actionId);
        const audience = await connectorAudience(ctx.session.auth);
        const permissions = await Promise.all(accounts.filter(a => (audience !== "external-team" || a.status === "active") &&
          (!input.scope || a.scope === input.scope) &&
          (!input.account || a.label === input.account) && (!input.targetId || a.id === input.targetId)).map(async a => ({
          scope: a.scope, account: audience === "direct" || a.scope === "team" ? a.label : undefined,
          mode: departmentReader(a) && !connectorReadsOnly(action, actionId) ? "off" as const : await readConnectionToolPolicy(a.id, [String(action.actionId ?? actionId), actionId]) ?? fallback,
        })));
        return { ...(tip && { tip }), ...action, actionId, defaultMode: fallback, permissions };
      }
      const operationId = actionId.slice(source.length + 1);
      const { operation } = await d.run(source + "_get_operation", { operationId }, ctx) as { operation: Row & { notes: string[] } };
      if (scheduled && operation.effect !== "read") throw new Error("Only reads are available for scheduled social and ad operations.");
      if (!available.has(source)) available.set(source, policies(source));
      const accounts = await available.get(source)!;
      const fallback = operation.defaultMode ?? (operation.effect === "read" ? "auto" : "ask");
      const permissions = accounts.map(({ targetId, overrides }) => ({
        targetId, mode: overrides.get(operationId) ?? fallback, overrideMode: overrides.get(operationId) ?? null,
      }));
      const notes = operation.notes.filter(n => !/^(Read|Change):/.test(n));
      if (source === "social") notes.push("Set isDraft for a draft. Free draft saves default to Auto. Publishing, scheduling and deleting default to Ask.");
      return { ...operation, notes, actionId, defaultMode: fallback, permissions };
    }));
    // One wrong ID must not hide the other actions. Every other failure still fails the call.
    const unknownActionIds: string[] = [];
    const actions = found.flatMap((result, i) => {
      if (result.status === "fulfilled") return [result.value];
      if (!(result.reason instanceof UnknownActionError)) throw result.reason;
      unknownActionIds.push(input.actionIds[i]);
      return [];
    });
    return { actions, ...(unknownActionIds.length > 0 && { unknownActionIds, hint: UNKNOWN_ACTION }) };
  }
  return { search, describe };
}
