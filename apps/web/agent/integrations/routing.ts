import { z } from "zod";
import { connectorActionId, connectorBatch } from "../lib/connector-batch";

const source = z.enum(["oomol", "social", "ads"]);
const text = z.string().trim().min(1).max(200);
const language = z.enum(["en", "zh", "de", "pt-BR"]).optional();
const scope = z.enum(["personal", "team"]);
const target = { account: text.optional(), scope: scope.optional(), targetId: text.optional() };
const platform = { source: source.optional(), service: text.optional(), platform: text.optional() };
const fields = z.record(z.string(), z.unknown()).optional();

export const searchInput = z.object({
  ...platform, query: text.optional(), effect: z.enum(["read", "change"]).optional(),
  limit: z.number().int().min(1).max(20).optional(),
}).strict();
export const describeInput = z.object({ actionIds: z.array(connectorActionId).min(1).max(20), ...target }).strict();
export const executeInput = z.object({
  actionId: connectorActionId.optional(), ...target, language,
  input: fields, askFirst: z.boolean().optional(), service: text.optional(), items: connectorBatch.shape.items.optional(),
  pathParams: fields, query: fields, body: fields, startDelivery: z.boolean().optional(), maxPriceUsd: z.number().optional(),
}).strict();
export const connectInput = z.object({
  action: z.enum(["connect", "reconnect", "disconnect"]), ...platform, ...target, language,
  force: z.boolean().optional(), adAccountIds: z.array(text).optional(), reconnectAccountId: text.optional(),
  another: z.boolean().optional(), missingPermission: z.boolean().optional(),
}).strict();
export const manageInput = z.object({
  action: z.enum(["rename_account", "share_account", "list_permissions", "update_permissions"]),
  source: source.optional(), service: text.optional(), ...target, language, query: text.optional(),
  renames: z.array(z.object({ account: text, scope, newName: text }).strict()).optional(),
  sharing: z.enum(["share", "leave_shared", "close_external_access", "open_external_access", "share_team", "make_personal", "remove_teammate", "comment_requests"]).optional(),
  teammates: z.array(text).optional(), enabled: z.boolean().optional(),
  changes: z.array(z.object({ actionId: connectorActionId, mode: z.enum(["off", "ask", "auto", "default"]) }).strict()).min(1).max(500).optional(),
  resetAll: z.boolean().optional(),
}).strict();

const social = new Map(Object.entries({
  x: "twitter", twitter: "twitter", instagram: "instagram", facebook: "facebook", threads: "threads",
  linkedin: "linkedin", tiktok: "tiktok", youtube: "youtube", pinterest: "pinterest",
  google_business_profile: "googlebusiness", googlebusiness: "googlebusiness", google_my_business: "googlebusiness",
}));
const ads = new Map(Object.entries({
  meta: "meta", facebook: "meta", instagram: "instagram", google: "google", tiktok: "tiktok",
  microsoft: "microsoft", linkedin: "linkedin", pinterest: "pinterest", reddit: "reddit",
}));

export function preferredPlatform(value: string, requested?: "social" | "ads" | "oomol") {
  const slug = value.toLowerCase().replace(/[ -]+/g, "_");
  const ad = ads.get(slug.replace(/_ads$/, ""));
  if (ad && (requested === "ads" || slug.endsWith("_ads") || slug === "meta" || slug === "microsoft")) return { source: "ads", platform: ad };
  const account = social.get(slug);
  if (account) return { source: "social", platform: account };
  return { source: "oomol", platform: slug };
}

export function actionSource(id: string) {
  return id.startsWith("ads:") ? "ads" : id.startsWith("social:") ? "social" : "oomol";
}

export function execution(raw: unknown) {
  const { actionId, items, targetId, ...args } = executeInput.parse(raw);
  if (items) {
    if (actionId || targetId || items.some(item => actionSource(item.actionId) !== "oomol")) throw new Error("Use items only for an OOMOL batch.");
    return { name: "connector_execute_batch", input: { ...args, items } };
  }
  if (!actionId) throw new Error("Provide actionId or items.");
  const source = actionSource(actionId);
  if (source === "oomol") {
    if (targetId || actionId.startsWith("aisa.")) throw new Error("Use account and scope for connected apps. Use aisa_search for AIsa data.");
    return { name: "connector_execute_action", input: { ...args, actionId } };
  }
  if (source === "social" && targetId) throw new Error("Put social accountId in query, pathParams or body as described for the operation.");
  return { name: source + "_execute", input: { ...args, operationId: actionId.slice(source.length + 1), ...(source === "ads" && { connectionId: targetId }) } };
}

export function connection(raw: unknown) {
  const { action, service, platform, targetId, source, reconnectAccountId, ...args } = connectInput.parse(raw);
  const id = platform ?? service ?? "";
  const route = preferredPlatform(id, source);
  const provider = action === "connect" ? route.source : source ?? route.source;
  if (route.platform === "aisa") throw new Error("Use the built-in AIsa data tools.");
  const disconnect = action === "disconnect";
  if (provider === "oomol") {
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
  if (action === "list_permissions" || action === "update_permissions") return {
    name: action === "list_permissions" ? "connector_list_tool_permissions" : "connector_update_tool_permissions", input: args,
  };
  return { name: "connector_manage_account", input: { ...args, action: action === "rename_account" ? "rename" : sharing ?? "share" } };
}

/** Event selectors see the public name and the original input, including on other workers. */
export function underlyingName(call?: { name?: string; input?: unknown } | null) {
  try {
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
