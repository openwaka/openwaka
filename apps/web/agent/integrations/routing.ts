import { z } from "zod";
import { HIDDEN_CHAT_APP_EXPIRED_MESSAGE, HIDDEN_CHAT_APP_MESSAGE, isHiddenCatalogService } from "../../lib/connector-connect-mode";
import { preferredPlatform } from "../../lib/integration-platforms";
import { draftSchema } from "../../lib/api/custom-api-config";
import { connectorBatch, integrationActionId } from "../lib/connector-batch";

const source = z.enum(["oomol", "social", "ads", "mcp", "custom_api"]);
const text = z.string().trim().min(1).max(200);
const language = z.enum(["en", "zh", "de", "pt-BR"]).optional();
const scope = z.enum(["personal", "team"]);
const target = { account: text.optional(), scope: scope.optional(), targetId: text.optional() };
const platform = { source: source.optional(), service: text.optional(), platform: text.optional() };
const fields = z.record(z.string(), z.unknown()).optional();

export const searchInput = z.object({
  ...platform, query: text.optional(),
  limit: z.number().int().min(1).max(50).optional(),
}).strict();
export const describeInput = z.object({ actionIds: z.array(integrationActionId).min(1).max(20), ...target }).strict();
export const executeInput = z.object({
  actionId: integrationActionId.optional(), ...target, language,
  input: fields, askFirst: z.boolean().optional(), service: text.optional(), items: connectorBatch.shape.items.optional(),
  pathParams: fields, query: fields, body: fields, startDelivery: z.boolean().optional(), maxPriceUsd: z.number().optional(),
}).strict();
export const connectInput = z.object({
  action: z.enum(["connect", "reconnect", "disconnect"]), ...platform, ...target, language,
  force: z.boolean().optional(), adAccountIds: z.array(text).optional(), reconnectAccountId: text.optional(),
  another: z.boolean().optional(), missingPermission: z.boolean().optional(),
  draft: draftSchema.optional(),
}).strict();
export const manageInput = z.object({
  action: z.enum(["rename_account", "share_account", "list_permissions", "update_permissions"]),
  source: source.optional(), service: text.optional(), ...target, language, query: text.optional(),
  renames: z.array(z.object({ account: text, scope, newName: text }).strict()).optional(),
  sharing: z.enum(["share", "leave_shared", "close_external_access", "open_external_access", "share_team", "make_personal", "remove_teammate", "comment_requests"]).optional(),
  teammates: z.array(text).optional(), enabled: z.boolean().optional(),
  changes: z.array(z.object({ actionId: integrationActionId, mode: z.enum(["off", "ask", "auto", "default"]) }).strict()).min(1).max(500).optional(),
  resetAll: z.boolean().optional(),
}).strict();

export function actionSource(id: string) {
  const prefix = /^(ads|social|mcp|api|asaas):/.exec(id)?.[1];
  return prefix === "api" ? "custom_api" : (prefix ?? "oomol") as Exclude<z.infer<typeof source>, "custom_api"> | "asaas";
}

const apiRequest = z.object({
  path: z.string(), query: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]).transform(String)).optional(), body: z.unknown().optional(),
}).strict();

/** A team or personal MCP tool or REST API. The action ID names the server or API, so nothing else chooses an account. */
function customExecution(source: "mcp" | "custom_api", raw: z.infer<typeof executeInput>) {
  const { actionId, targetId, scope: _scope, language, askFirst, input = {}, query, body, ...other } = raw;
  const id = actionId!.split(":")[1];
  if ((targetId && targetId !== id) || Object.values(other).some(value => value !== undefined)) {
    throw new Error("The actionId already names the server or API. Pass only actionId, input, askFirst and language.");
  }
  if (source === "mcp") {
    if (query || body) throw new Error("Put every argument of an MCP tool in input.");
    return { name: "mcp_execute", input: { actionId, input, askFirst, language } };
  }
  const request = apiRequest.safeParse({ ...(query && { query }), ...(body && { body }), ...input });
  if (!request.success) throw new Error("Put path, query and body in input. Query values are plain text.");
  const { body: content, ...rest } = request.data;
  return { name: "custom_api_execute", input: { actionId, askFirst, language, ...rest,
    ...(content !== undefined && { body: typeof content === "string" ? content : JSON.stringify(content) }) } };
}

/** Services that mean the team's Asaas account. Not in the public `source` list, because only some teams have it. */
export const isAsaasService = (service?: string) => !!service && /^(asaas|pix)$/i.test(service);

/** The team has one Asaas account. Its changes always ask, so askFirst adds nothing. */
function asaasExecution({ actionId, input, language, askFirst: _, scope, ...other }: z.infer<typeof executeInput>) {
  if (scope === "personal" || Object.values(other).some(value => value !== undefined)) throw new Error("Pass only actionId, input and language for an Asaas action.");
  return { name: "asaas_execute", input: { action: actionId!.slice("asaas:".length), input, language } };
}

export function execution(raw: unknown) {
  const parsed = executeInput.parse(raw);
  const { actionId, items, targetId, ...args } = parsed;
  if (items) {
    if (actionId || targetId || items.some(item => actionSource(item.actionId) !== "oomol")) throw new Error("Use items only for an OOMOL batch.");
    // A batch always shows an approval card, so askFirst adds nothing and its schema has no such field.
    const { askFirst: _, ...batch } = args;
    return { name: "connector_execute_batch", input: { ...batch, items } };
  }
  if (!actionId) throw new Error("Provide actionId or items.");
  const source = actionSource(actionId);
  if (source === "mcp" || source === "custom_api") return customExecution(source, parsed);
  if (source === "asaas") return asaasExecution(parsed);
  if (source === "oomol") {
    if (targetId || actionId.startsWith("aisa.")) throw new Error("Use account and scope for connected apps. Use aisa_search for AIsa data.");
    return { name: "connector_execute_action", input: { ...args, actionId } };
  }
  if (source === "social" && targetId) throw new Error("Put social accountId in query, pathParams or body as described for the operation.");
  return { name: source + "_execute", input: { ...args, operationId: actionId.slice(source.length + 1), ...(source === "ads" && { connectionId: targetId }) } };
}

export const notConfigured = "Social and ad integrations are not configured on this deployment.";
export type ConnectionAvailability = { aisaConfigured?: boolean; social?: boolean; ads?: boolean; oomol?: boolean; asaas?: boolean };

export function connection(raw: unknown, available: ConnectionAvailability = { aisaConfigured: true, social: true, ads: true, oomol: true }) {
  const { action, service, platform, targetId, source, reconnectAccountId, draft, ...args } = connectInput.parse(raw);
  if (source === "mcp") throw new Error("Add an MCP server, sign in to it or remove it on the Integrations page in the web console (admins add team servers; members can add personal servers there when enabled). Nothing here can do it.");
  if (source === "custom_api") {
    if (action !== "connect") throw new Error("Replace the key of a REST API or remove it on the Integrations page in the web console (admins for team APIs, or the owner for personal APIs).");
    if (!draft) throw new Error("Pass draft with name, baseUrl, allowedMethods and authType. Never include credentials.");
    return { name: "create_custom_api", input: { ...draft, ...(args.scope && { scope: args.scope }) } };
  }
  if (draft) throw new Error("Use draft only with source custom_api.");
  const id = platform ?? service ?? "";
  if (available.asaas && !source && isAsaasService(id)) return { name: "asaas_connect", input: { action } };
  const route = preferredPlatform(id, source);
  const sameApp = source === "oomol" && (args.missingPermission || args.another);
  let provider = action === "connect" && !sameApp ? route.source : source ?? route.source;
  if (route.platform === "aisa") throw new Error("Use the built-in AIsa data tools.");
  if ((provider === "social" || provider === "ads") && !available[provider]) {
    if (!available.aisaConfigured) {
      if (source === "social" || source === "ads") throw new Error(notConfigured);
      provider = "oomol";
    }
    else if (source === "oomol" && available.oomol) provider = "oomol";
    else throw new Error("Team social and ad accounts cannot be connected or managed from this chat. A full member of the company can connect one on the Integrations page in the web console, or in web chat or Slack. Reconnecting and disconnecting need a team admin.");
  }
  const disconnect = action === "disconnect";
  if (provider === "oomol") {
    if (!disconnect && isHiddenCatalogService(id)) {
      throw new Error(action === "reconnect" ? HIDDEN_CHAT_APP_EXPIRED_MESSAGE : HIDDEN_CHAT_APP_MESSAGE);
    }
    if (targetId || reconnectAccountId) throw new Error("Pass an account label and scope.");
    if (action === "reconnect" && (!args.account || args.another)) throw new Error("Reconnect by the existing app account label.");
    return { name: disconnect ? "connector_disconnect" : "connector_connect", input: { ...args, service: id } };
  }
  if (disconnect) return { name: provider + "_disconnect", input: { ...args, [provider === "ads" ? "connectionId" : "accountId"]: targetId } };
  const reconnect = reconnectAccountId ?? targetId;
  if (provider === "ads" && reconnect) throw new Error("Ad sign-in uses platform and optional adAccountIds, not a connection ID.");
  if (provider === "social" && action === "reconnect" && !reconnect) throw new Error("A reconnectAccountId is required.");
  return { name: provider + "_connect", input: { ...args, platform: route.platform,
    ...(reconnect && { reconnectAccountId: reconnect }), ...(provider === "ads" && action === "reconnect" && { force: true }) } };
}

export function management(raw: unknown) {
  const { action, source, sharing, ...args } = manageInput.parse(raw);
  if (source === "ads" || source === "social") {
    if (action === "rename_account" || action === "share_account") throw new Error("These accounts use their provider name and are already shared with the team.");
    return { name: "service_permissions", input: manageInput.parse(raw) };
  }
  if (source === "mcp" || source === "custom_api") {
    if (action === "rename_account" || action === "share_account") {
      throw new Error(`Use workspace_settings with ${source === "mcp" ? "manage_mcp_server" : "manage_custom_api"} to rename it, turn it on or off, or open it to external channels.`);
    }
    return { name: "service_permissions", input: manageInput.parse(raw) };
  }
  if (action === "list_permissions" || action === "update_permissions") return {
    name: action === "list_permissions" ? "connector_list_tool_permissions" : "connector_update_tool_permissions", input: args,
  };
  return { name: "connector_manage_account", input: { ...args, action: action === "rename_account" ? "rename" : sharing ?? "share" } };
}

/** Event selectors see the public name and the original input, including on other workers. */
export function underlyingName(call?: { name?: string; input?: unknown } | null) {
  try {
    if (call?.name === "tasks") {
      const input = call.input as { key?: string; action?: string };
      if (input.action === "read") return "tasks";
      if (input.key?.startsWith("event:")) return "manage_event_trigger";
      if (input.key?.startsWith("once:") && input.action === "complete") return "cancel_scheduled_task";
      if (input.key?.startsWith("schedule:") || input.key?.startsWith("once:")) return "update_scheduled_task";
    }
    if (call?.name === "integration_execute") return execution(call.input).name;
    if (call?.name === "integration_connect") return connection(call.input).name;
    if (call?.name === "integration_manage") {
      const { name } = management(call.input);
      return name === "service_permissions" ? "integration_manage" : name;
    }
  } catch {
    // Invalid calls never reached a native approval policy.
    return undefined;
  }
  return call?.name;
}
